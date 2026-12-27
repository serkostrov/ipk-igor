import { todayIsoDate } from "@/shared/lib/business-days";
import type { FormulaValue } from "./formula";
import type { EntityValueContext } from "./field-value";
import type {
  ErLabels,
  ErPageResult,
  ErRecordGetResult,
  ErRecordView,
  ErRecordsByIdsResult,
  ErViewerContext,
} from "./er-types";
import { isEntityNameField, type Entity, type EntityRecord } from "./types";

export type ErRecordSource =
  | { kind: "page"; entityId: string; data: ErPageResult }
  | { kind: "record"; data: ErRecordGetResult }
  | { kind: "byIds"; data: ErRecordsByIdsResult };

const EMPTY_RECORDS: readonly EntityRecord[] = [];

export function toEntityRecord(view: ErRecordView): EntityRecord {
  return {
    id: view.id,
    values: view.values,
    authUserId: view.authUserId,
    createdBy: view.createdBy,
    createdAt: view.createdAt,
    schemaVersion: view.schemaVersion,
  };
}

/**
 * Server-backed value context built purely from RPC responses.
 * - `getRecords(entityId)` returns ONLY records delivered in `sources` (never legacy
 *   `entity.records` and never label-only stubs), enforcing T7.
 * - `getRecord(entityId, id)` resolves both delivered records and `labels` stubs
 *   so `resolveRelationRecordLabel` displays linked names without extra fetches.
 * - Computed fields read precomputed values from `serverCells` / `serverCellIds` /
 *   `serverCellErrors`; when `formulaSource === "local"`, formulas recompute from draft
 *   values while cross-record fields (`rollup`, `lookup`, `timeHours`, `relatedTimeHours`)
 *   continue reading server cells.
 */
export function createServerValueContext(args: {
  entities: readonly Entity[];
  viewer: ErViewerContext | null;
  sources: readonly ErRecordSource[];
  labels?: ErLabels | null;
  formulaSource?: "server" | "local";
}): EntityValueContext & { recordsByEntity: Map<string, EntityRecord[]> } {
  const entityById = new Map(
    args.entities.map((entity) => [entity.id, entity]),
  );
  const recordsByEntity = new Map<string, EntityRecord[]>();
  const recordById = new Map<
    string,
    { entity: Entity; record: EntityRecord }
  >();
  const recordIndexByEntity = new Map<string, Map<string, EntityRecord>>();
  const serverCells = new Map<string, Map<string, FormulaValue>>();
  const serverCellIds = new Map<string, Map<string, readonly string[]>>();
  const serverCellErrors = new Map<string, Map<string, string>>();

  const addView = (view: ErRecordView) => {
    const entity = entityById.get(view.entityId);
    if (!entity) return;
    const record = toEntityRecord(view);
    if (!recordById.has(record.id)) {
      let list = recordsByEntity.get(entity.id);
      if (!list) {
        list = [];
        recordsByEntity.set(entity.id, list);
      }
      list.push(record);
      recordById.set(record.id, { entity, record });
      let index = recordIndexByEntity.get(entity.id);
      if (!index) {
        index = new Map();
        recordIndexByEntity.set(entity.id, index);
      }
      index.set(record.id, record);
    }

    const cells = new Map<string, FormulaValue>();
    for (const [fieldId, value] of Object.entries(view.cells)) {
      cells.set(fieldId, value == null ? null : value);
    }
    serverCells.set(record.id, cells);
    serverCellIds.set(record.id, new Map(Object.entries(view.cellIds)));

    const errorEntries = Object.entries(view.cellErrors);
    if (errorEntries.length > 0) {
      serverCellErrors.set(record.id, new Map(errorEntries));
    }
  };

  const addLabels = (labels: ErLabels) => {
    for (const [id, label] of Object.entries(labels)) {
      if (recordById.has(id)) continue;
      const entity = entityById.get(label.entityId);
      if (!entity) continue;

      // Preserve the server-resolved label when the entity uses a nameTemplate
      // (whose nested relation tokens cannot be resolved locally without loaded targets).
      const values = { ...label.values };
      const nameField = entity.fields.find((item) => isEntityNameField(item));
      if (
        nameField &&
        label.label &&
        (!values[nameField.id]?.trim() ||
          /\{\{[^}]+\}\}/.test(values[nameField.id]))
      ) {
        values[nameField.id] = label.label;
      }

      const record: EntityRecord = {
        id,
        values,
        authUserId: null,
        createdBy: null,
        createdAt: null,
        schemaVersion: 1,
      };
      recordById.set(id, { entity, record });
      let index = recordIndexByEntity.get(entity.id);
      if (!index) {
        index = new Map();
        recordIndexByEntity.set(entity.id, index);
      }
      index.set(id, record);
    }
  };

  // Insert full views first so they always take precedence over label stubs.
  for (const source of args.sources) {
    if (source.kind === "page") {
      for (const item of source.data.items) addView(item);
    } else if (source.kind === "record") {
      if (source.data.record) addView(source.data.record);
      for (const item of source.data.related) addView(item);
    } else {
      for (const item of source.data.records) addView(item);
    }
  }

  for (const source of args.sources) {
    addLabels(source.data.labels);
  }
  if (args.labels) {
    addLabels(args.labels);
  }
  if (args.viewer?.profile) {
    addLabels({
      [args.viewer.profile.id]: {
        entityId: args.viewer.profile.entityId,
        label: "",
        values: args.viewer.profile.values,
      },
    });
  }

  return {
    entities: args.entities,
    currentUserRecordId: args.viewer?.profile?.id ?? null,
    today: args.viewer?.today ?? todayIsoDate(),
    entityById,
    recordById,
    recordsByEntity,
    recordIndexByEntity,
    getRecords: (entityId) => recordsByEntity.get(entityId) ?? EMPTY_RECORDS,
    getRecord: (entityId, id) => recordIndexByEntity.get(entityId)?.get(id),
    linkIndexes: new Map(),
    formulaCache: new Map(),
    rollupCache: new Map(),
    pending: new Set(),
    serverCells,
    serverCellIds,
    serverCellErrors,
    formulaSource: args.formulaSource ?? "server",
  };
}
