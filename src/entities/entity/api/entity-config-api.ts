import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { assertClientCurrent } from "@/shared/lib/app-build-version";
import type { Entity, EntityConfig } from "../model/types";
import {
  normalizeEntity,
  normalizeEntitySchemaVersion,
  parseEntityConfig,
  toEntityStructure,
} from "../lib/parse-entity-config";

type EntityRow = {
  id: string;
  definition: unknown;
  published_version?: number | null;
};

function rowToDefinition(row: EntityRow): Record<string, unknown> {
  const definition =
    typeof row.definition === "object" &&
    row.definition !== null &&
    !Array.isArray(row.definition)
      ? { ...(row.definition as Record<string, unknown>) }
      : {};

  return {
    ...definition,
    id: row.id,
    publishedVersion: normalizeEntitySchemaVersion(row.published_version),
  };
}

/** Parse one `entities` row into a structure-only Entity (records = []). */
export function parseEntityStructureRow(row: EntityRow): Entity | null {
  if (typeof row.id !== "string" || row.id.trim().length === 0) return null;
  const parsed = parseEntityConfig({ entities: [rowToDefinition(row)] });
  const entity = parsed.entities[0];
  return entity ? normalizeEntity(entity) : null;
}

export async function fetchEntityConfig(): Promise<EntityConfig | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const { data, error } = await supabase
    .from("entities")
    .select("id, definition, published_version")
    .order("created_at", { ascending: true });

  if (error) {
    // Pre-migration: column may be missing.
    if (isMissingPublishedVersionColumn(error)) {
      const legacy = await supabase
        .from("entities")
        .select("id, definition")
        .order("created_at", { ascending: true });
      if (legacy.error) throw legacy.error;
      const rows = (legacy.data ?? []) as EntityRow[];
      if (rows.length === 0) return { entities: [] };
      return parseEntityConfig({
        entities: rows.map(rowToDefinition),
      });
    }
    throw error;
  }

  const rows = (data ?? []) as EntityRow[];
  if (rows.length === 0) return { entities: [] };

  return parseEntityConfig({
    entities: rows.map(rowToDefinition),
  });
}

function isMissingPublishedVersionColumn(
  error: {
    code?: string;
    message?: string;
    hint?: string;
    details?: string;
  } | null,
) {
  if (!error) return false;
  if (error.code !== "42703") return false;
  const text = [error.message, error.hint, error.details]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .toLowerCase();
  return text.includes("published_version");
}

export async function saveEntityConfig(config: EntityConfig): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const client = supabase;
  const nextIds = new Set(config.entities.map((entity) => entity.id));
  const now = new Date().toISOString();

  const rows = config.entities.map((entity) => {
    const definition = toEntityStructure(entity);
    return {
      id: entity.id,
      definition,
      published_version: normalizeEntitySchemaVersion(entity.publishedVersion),
      updated_at: now,
    };
  });

  if (rows.length > 0) {
    const { error: upsertError } = await client
      .from("entities")
      .upsert(rows, { onConflict: "id" });
    if (upsertError) {
      if (isMissingPublishedVersionColumn(upsertError)) {
        const legacyRows = rows.map((row) => ({
          id: row.id,
          definition: row.definition,
          updated_at: row.updated_at,
        }));
        const { error: legacyError } = await client
          .from("entities")
          .upsert(legacyRows, { onConflict: "id" });
        if (legacyError) throw legacyError;
      } else {
        throw upsertError;
      }
    }
  }

  const { data: existing, error: existingError } = await client
    .from("entities")
    .select("id");
  if (existingError) throw existingError;

  const existingIds = ((existing ?? []) as Array<{ id: string }>).map(
    (row) => row.id,
  );
  const staleIds = existingIds.filter((id) => !nextIds.has(id));

  // Never mass-delete on a suspiciously small payload (e.g. empty fetch
  // before auth + ensureSystemEntities → only «Пользователи»). Upsert still
  // updates rows that are present; orphans stay until an intentional delete.
  const wouldWipeMost =
    existingIds.length > 1 &&
    staleIds.length >= Math.max(1, existingIds.length - 1);
  if (staleIds.length > 0 && !wouldWipeMost) {
    const { error: deleteError } = await client
      .from("entities")
      .delete()
      .in("id", staleIds);
    if (deleteError) throw deleteError;
  } else if (wouldWipeMost) {
    console.warn(
      "[entity] skip mass delete of stale entities",
      staleIds.length,
      "of",
      existingIds.length,
    );
  }
}

/** Persist a single entity structure row (keeps other entities untouched). */
export async function saveEntityStructure(entity: Entity): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const row = {
    id: entity.id,
    definition: toEntityStructure(entity),
    published_version: normalizeEntitySchemaVersion(entity.publishedVersion),
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase
    .from("entities")
    .upsert(row, { onConflict: "id" });
  if (!error) return;

  if (isMissingPublishedVersionColumn(error)) {
    const { error: legacyError } = await supabase.from("entities").upsert(
      {
        id: row.id,
        definition: row.definition,
        updated_at: row.updated_at,
      },
      { onConflict: "id" },
    );
    if (legacyError) throw legacyError;
    return;
  }
  throw error;
}

export type ApplyEntitiesImportRpcItem = {
  id: string;
  definition: ReturnType<typeof toEntityStructure>;
  publishMessage?: string;
};

export type ApplyEntitiesImportRpcResult = {
  createdEntities: number;
  updatedEntities: number;
  unchangedEntities: number;
  totalApplied: number;
  entities: Array<{
    id: string;
    publishedVersion: number;
    kind: "create" | "update" | "unchanged";
  }>;
};

/**
 * Apply an entities structure import plan atomically via SQL RPC
 * (`apply_entities_import`). Never touches `entity_records` and records
 * published snapshots in `entity_schema_versions`.
 */
export async function applyEntitiesImportRpc(payload: {
  entities: ApplyEntitiesImportRpcItem[];
  actorId?: string | null;
}): Promise<ApplyEntitiesImportRpcResult> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  const { data, error } = await supabase.rpc("apply_entities_import", {
    p_payload: payload,
  });
  if (error) throw error;

  const raw = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const asCount = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const rawEntities = Array.isArray(raw.entities) ? raw.entities : [];
  const entities = rawEntities
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === "object"),
    )
    .map((item) => ({
      id: typeof item.id === "string" ? item.id : "",
      publishedVersion: normalizeEntitySchemaVersion(item.publishedVersion),
      kind:
        item.kind === "create" || item.kind === "update"
          ? (item.kind as "create" | "update")
          : ("unchanged" as const),
    }))
    .filter((item) => item.id.length > 0);

  return {
    createdEntities: asCount(raw.createdEntities, 0),
    updatedEntities: asCount(raw.updatedEntities, 0),
    unchangedEntities: asCount(raw.unchangedEntities, 0),
    totalApplied: asCount(raw.totalApplied, 0),
    entities,
  };
}

/** Subscribe to structure changes in `entities` (fields, list options, …). */
export function subscribeEntityStructureChanges(handlers: {
  onUpsert: (entity: Entity) => void;
  onDelete: (entityId: string) => void;
}): () => void {
  if (!isSupabaseConfigured || !supabase) return () => {};
  const client = supabase;
  const channel = client
    .channel("entity-structure-changes")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "entities" },
      (payload) => {
        if (payload.eventType === "DELETE") {
          const id = (payload.old as { id?: unknown } | null)?.id;
          if (typeof id === "string") handlers.onDelete(id);
          return;
        }
        const row = payload.new as EntityRow | null;
        if (!row) return;
        const entity = parseEntityStructureRow(row);
        if (entity) handlers.onUpsert(entity);
      },
    )
    .subscribe((status, err) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn(
          "[entity] structure realtime",
          status,
          err?.message ?? err,
        );
      }
    });

  return () => {
    void client.removeChannel(channel);
  };
}
