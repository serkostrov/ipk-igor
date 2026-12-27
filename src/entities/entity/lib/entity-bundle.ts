import {
  normalizeEntity,
  parseEntityConfig,
  toEntityStructure,
} from "./parse-entity-config";
import { type EntityCondition } from "../model/condition";
import { getEntityRelationTargetId } from "../model/field";
import { resolveEntityFieldSource } from "../model/field-value";
import { getRelationGroupsLevelEntityId } from "../model/relation-groups";
import { SYSTEM_USERS_ENTITY_ID } from "../model/system-entities";
import {
  ENTITY_OVERVIEW_TAB_ID,
  getEntityDisplayName,
  getEntityFieldDisplayName,
  isEntityFilesTab,
  isEntityTabWithLinkedEntity,
  parseEntityListValueIds,
  resolveEntityListFieldOptions,
  resolveEntityListFieldSource,
  serializeEntityListValueIds,
  type Entity,
  type EntityField,
  type EntityFieldType,
  type EntityPageLayout,
  type EntityRelationFilter,
  type EntityTab,
  type EntityTabKind,
  type EntityTimeTracking,
  type EntityTimelineConfig,
} from "../model/types";

export const ENTITY_BUNDLE_KIND = "ipk-entity-bundle" as const;
export const ENTITY_BUNDLE_VERSION = 1 as const;

export type EntityBundleRoleRef = {
  id: string;
  name: string;
};

export type EntityBundleFieldMeta = {
  name: string;
  type: EntityFieldType;
  systemKey?: string;
  listOptions?: Record<string, { name: string }>;
};

export type EntityBundleTabMeta = {
  name: string;
  kind: EntityTabKind;
  defaultFolders?: Record<string, { name: string }>;
};

export type EntityBundleEntityMeta = {
  name: string;
  systemKey?: string;
  fields: Record<string, EntityBundleFieldMeta>;
  tabs: Record<string, EntityBundleTabMeta>;
};

export type EntityBundleListSourceMeta = {
  entityId: string;
  fieldName: string;
};

export type EntityBundleMeta = {
  entities: Record<string, EntityBundleEntityMeta>;
  roles: Record<string, { name: string }>;
  listSources: Record<string, EntityBundleListSourceMeta>;
};

export type EntityStructurePayload = ReturnType<typeof toEntityStructure>;

export type EntityExportBundle = {
  kind: typeof ENTITY_BUNDLE_KIND;
  version: typeof ENTITY_BUNDLE_VERSION;
  exportedAt: string;
  meta: EntityBundleMeta;
  entities: EntityStructurePayload[];
};

export type EntityImportSyncMode = "merge" | "replace";

export type EntityImportIssueSeverity = "error" | "warning";

export type EntityImportIssue = {
  severity: EntityImportIssueSeverity;
  scope: string;
  message: string;
};

export type EntityImportDiffKind = "create" | "update" | "unchanged";

export type EntityImportFieldDiff = {
  id: string;
  name: string;
  kind: EntityImportDiffKind | "delete";
};

export type EntityImportItemPlan = {
  sourceEntityId: string;
  targetEntityId: string;
  entityName: string;
  kind: EntityImportDiffKind;
  remappedByNameCount: number;
  issues: EntityImportIssue[];
  hasErrors: boolean;
  fieldDiffs: EntityImportFieldDiff[];
  changedAreas: string[];
  removedFieldNames: string[];
  removedTabNames: string[];
  definition: EntityStructurePayload;
};

export type EntityImportPlan = {
  bundle: EntityExportBundle;
  entities: EntityImportItemPlan[];
  totalErrors: number;
  totalWarnings: number;
  totalRemappedByName: number;
};

export type ParseEntityBundleResult =
  { ok: true; bundle: EntityExportBundle } | { ok: false; error: string };

const TOKEN_RE = /\{\{([^{}]+)\}\}/g;

function normalizeLabel(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function canonicalizeForCompare(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForCompare);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalizeForCompare(v);
    }
    return sorted;
  }
  return value;
}

function canonicalEqual(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(canonicalizeForCompare(a)) ===
    JSON.stringify(canonicalizeForCompare(b))
  );
}

function buildEntityMeta(
  entity: Entity,
  allEntities: readonly Entity[],
): EntityBundleEntityMeta {
  const fields: Record<string, EntityBundleFieldMeta> = {};
  for (const field of entity.fields) {
    const meta: EntityBundleFieldMeta = {
      name: getEntityFieldDisplayName(field),
      type: field.type,
      ...(field.systemKey ? { systemKey: field.systemKey } : {}),
    };
    const resolvedListField =
      field.type === "list"
        ? field
        : field.type === "lookup"
          ? (() => {
              const source = resolveEntityFieldSource(
                entity,
                field,
                allEntities,
              );
              return source?.field.type === "list" ? source.field : null;
            })()
          : null;
    if (resolvedListField) {
      const options = resolveEntityListFieldOptions(
        resolvedListField,
        allEntities,
      );
      if (options.length > 0) {
        const listOptions: Record<string, { name: string }> = {};
        for (const opt of options) {
          listOptions[opt.id] = { name: opt.name };
        }
        meta.listOptions = listOptions;
      }
    }
    fields[field.id] = meta;
  }

  const tabs: Record<string, EntityBundleTabMeta> = {};
  for (const tab of entity.tabs) {
    const tabMeta: EntityBundleTabMeta = {
      name: tab.name,
      kind: tab.kind,
    };
    if (isEntityFilesTab(tab) && tab.defaultFolders.length > 0) {
      const defaultFolders: Record<string, { name: string }> = {};
      for (const folder of tab.defaultFolders) {
        defaultFolders[folder.id] = { name: folder.name };
      }
      tabMeta.defaultFolders = defaultFolders;
    }
    tabs[tab.id] = tabMeta;
  }

  return {
    name: getEntityDisplayName(entity),
    ...(entity.systemKey ? { systemKey: entity.systemKey } : {}),
    fields,
    tabs,
  };
}

function collectReferencedMeta(input: {
  selected: readonly Entity[];
  allEntities: readonly Entity[];
  roles: readonly EntityBundleRoleRef[];
}): EntityBundleMeta {
  const entityIds = new Set<string>([SYSTEM_USERS_ENTITY_ID]);
  const roleIds = new Set<string>();
  const listSources: Record<string, EntityBundleListSourceMeta> = {};

  const entityById = new Map(input.allEntities.map((e) => [e.id, e]));

  const addEntity = (id: string | null | undefined) => {
    const trimmed = id?.trim();
    if (!trimmed || entityIds.has(trimmed)) return;
    entityIds.add(trimmed);
  };

  const inspectConditions = (
    conditions: readonly EntityCondition[] | undefined,
  ) => {
    for (const cond of conditions ?? []) {
      if (
        (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") &&
        cond.values
      ) {
        for (const rid of cond.values) {
          if (rid.trim()) roleIds.add(rid.trim());
        }
      }
    }
  };

  for (const entity of input.selected) {
    addEntity(entity.id);
    addEntity(entity.parentEntityId);
    addEntity(entity.tableNestedEntityId);
    if (entity.timeTracking) {
      addEntity(entity.timeTracking.entryEntityId);
    }

    for (const tab of entity.tabs) {
      inspectConditions(tab.visibilityConditions);
      if (isEntityTabWithLinkedEntity(tab)) {
        addEntity(tab.linkedEntityId);
      }
      if (tab.kind === "mirror" && tab.sourceRelationFieldId) {
        const relField = entity.fields.find(
          (f) => f.id === tab.sourceRelationFieldId,
        );
        if (relField) addEntity(getEntityRelationTargetId(relField));
      }
    }

    for (const field of entity.fields) {
      const relTarget = getEntityRelationTargetId(field);
      if (relTarget) addEntity(relTarget);

      if (field.listSourceFieldId) {
        const source = resolveEntityListFieldSource(field, input.allEntities);
        if (source) {
          addEntity(source.entity.id);
          listSources[field.listSourceFieldId] = {
            entityId: source.entity.id,
            fieldName: getEntityFieldDisplayName(source.field),
          };
        }
      }

      inspectConditions(field.visibilityConditions);
      inspectConditions(field.relationFilter?.conditions);

      if (field.rollup) {
        addEntity(field.rollup.sourceEntityId);
        inspectConditions(field.rollup.conditions);
      }

      if (field.lookup) {
        const relField = entity.fields.find(
          (f) => f.id === field.lookup!.relationFieldId,
        );
        const hop1Id = relField ? getEntityRelationTargetId(relField) : null;
        if (hop1Id) {
          addEntity(hop1Id);
          if (field.lookup.viaFieldId) {
            const hop1Entity = entityById.get(hop1Id);
            const viaField = hop1Entity?.fields.find(
              (f) => f.id === field.lookup!.viaFieldId,
            );
            const hop2Id = viaField
              ? getEntityRelationTargetId(viaField)
              : null;
            if (hop2Id) addEntity(hop2Id);
          }
        }
      }

      if (field.relationGroups) {
        let prevEntityId: string | null = null;
        const resolveTarget = (eid: string, fid: string) => {
          const host = entityById.get(eid);
          const f = host?.fields.find((item) => item.id === fid);
          return f ? getEntityRelationTargetId(f) : null;
        };
        for (const level of field.relationGroups.levels) {
          if (level.source.kind === "entity") {
            addEntity(level.source.entityId);
            inspectConditions(level.source.filter?.conditions);
          }
          const levelEntityId = getRelationGroupsLevelEntityId(
            level,
            prevEntityId,
            resolveTarget,
          );
          if (levelEntityId) {
            addEntity(levelEntityId);
            prevEntityId = levelEntityId;
          }
        }
      }
    }
  }

  const entitiesMeta: Record<string, EntityBundleEntityMeta> = {};
  for (const entity of input.allEntities) {
    if (!entityIds.has(entity.id)) continue;
    entitiesMeta[entity.id] = buildEntityMeta(entity, input.allEntities);
  }

  const rolesMeta: Record<string, { name: string }> = {};
  for (const role of input.roles) {
    if (!roleIds.has(role.id)) continue;
    rolesMeta[role.id] = { name: role.name };
  }

  return {
    entities: entitiesMeta,
    roles: rolesMeta,
    listSources,
  };
}

/** Build a portable JSON export bundle for the selected entities (structure only, never records). */
export function exportEntitiesBundle(input: {
  entities: readonly Entity[];
  entityIds: readonly string[];
  roles?: readonly EntityBundleRoleRef[];
}): EntityExportBundle {
  const selectedIds = new Set(input.entityIds);
  const selected = input.entities.filter((entity) =>
    selectedIds.has(entity.id),
  );

  const meta = collectReferencedMeta({
    selected,
    allEntities: input.entities,
    roles: input.roles ?? [],
  });

  return {
    kind: ENTITY_BUNDLE_KIND,
    version: ENTITY_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    meta,
    entities: selected.map((entity) =>
      structuredClone(toEntityStructure(entity)),
    ),
  };
}

function normalizeMeta(raw: unknown): EntityBundleMeta {
  const empty: EntityBundleMeta = {
    entities: {},
    roles: {},
    listSources: {},
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const entities =
    obj.entities &&
    typeof obj.entities === "object" &&
    !Array.isArray(obj.entities)
      ? (obj.entities as EntityBundleMeta["entities"])
      : {};
  const roles =
    obj.roles && typeof obj.roles === "object" && !Array.isArray(obj.roles)
      ? (obj.roles as EntityBundleMeta["roles"])
      : {};
  const listSources =
    obj.listSources &&
    typeof obj.listSources === "object" &&
    !Array.isArray(obj.listSources)
      ? (obj.listSources as EntityBundleMeta["listSources"])
      : {};
  return { entities, roles, listSources };
}

/** Parse and validate a JSON string into a normalized EntityExportBundle. */
export function parseEntitiesBundle(rawJson: string): ParseEntityBundleResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "Файл или текст JSON пустой." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Некорректный JSON — проверьте формат файла." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Ожидался JSON-объект экспорта сущностей." };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== ENTITY_BUNDLE_KIND) {
    return {
      ok: false,
      error: `Неизвестный формат файла (ожидался kind = "${ENTITY_BUNDLE_KIND}").`,
    };
  }
  if (obj.version !== ENTITY_BUNDLE_VERSION) {
    return {
      ok: false,
      error: `Неподдерживаемая версия формата: ${String(obj.version)} (поддерживается v${ENTITY_BUNDLE_VERSION}).`,
    };
  }
  if (!Array.isArray(obj.entities)) {
    return { ok: false, error: "В файле отсутствует список сущностей." };
  }

  // Filter raw array to valid objects before parseEntityConfig so fallback defaults never sneak in.
  const rawValid = obj.entities.filter(
    (item): item is Record<string, unknown> =>
      Boolean(
        item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        typeof (item as Record<string, unknown>).id === "string" &&
        ((item as Record<string, unknown>).id as string).trim().length > 0 &&
        typeof (item as Record<string, unknown>).name === "string",
      ),
  );
  if (rawValid.length === 0) {
    return {
      ok: false,
      error: "В файле нет ни одной корректной сущности.",
    };
  }

  const parsedConfig = parseEntityConfig({ entities: rawValid });
  const seen = new Set<string>();
  const entities: EntityStructurePayload[] = [];
  for (const entity of parsedConfig.entities) {
    if (seen.has(entity.id)) continue;
    seen.add(entity.id);
    entities.push(toEntityStructure(entity));
  }

  if (entities.length === 0) {
    return {
      ok: false,
      error: "В файле нет ни одной корректной сущности.",
    };
  }

  return {
    ok: true,
    bundle: {
      kind: ENTITY_BUNDLE_KIND,
      version: ENTITY_BUNDLE_VERSION,
      exportedAt:
        typeof obj.exportedAt === "string" && obj.exportedAt.trim()
          ? obj.exportedAt
          : new Date().toISOString(),
      meta: normalizeMeta(obj.meta),
      entities,
    },
  };
}

type EntityLocalMaps = {
  sourceEntityId: string;
  targetEntityId: string;
  existingEntity: Entity | null;
  fieldIdMap: Map<string, string>;
  matchedFieldBySource: Map<string, EntityField | null>;
  optionIdMapByField: Map<string, Map<string, string>>;
  tabIdMap: Map<string, string>;
  matchedTabBySource: Map<string, EntityTab | null>;
  folderIdMapByTab: Map<string, Map<string, string>>;
  localRemaps: number;
};

type MapperContext = {
  meta: EntityBundleMeta;
  existingEntities: readonly Entity[];
  roles: readonly EntityBundleRoleRef[];
  entityIdMap: Map<string, string>;
  localMapsBySource: Map<string, EntityLocalMaps>;
  issues: EntityImportIssue[];
  remappedByNameCount: number;
};

function pushIssue(
  ctx: MapperContext,
  severity: EntityImportIssueSeverity,
  scope: string,
  message: string,
) {
  const duplicate = ctx.issues.some(
    (item) =>
      item.severity === severity &&
      item.scope === scope &&
      item.message === message,
  );
  if (!duplicate) {
    ctx.issues.push({ severity, scope, message });
  }
}

function entityLabelHint(ctx: MapperContext, sourceEntityId: string): string {
  const name = ctx.meta.entities[sourceEntityId]?.name;
  return name ? `«${name}» (${sourceEntityId})` : sourceEntityId;
}

function fieldLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.name;
  return name ? `«${name}» (${sourceFieldId})` : sourceFieldId;
}

function tabLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTabId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.tabs?.[sourceTabId]?.name;
  return name ? `«${name}» (${sourceTabId})` : sourceTabId;
}

function resolveEntityRef(
  ctx: MapperContext,
  sourceEntityId: string | null | undefined,
): { targetId: string | null; targetEntity: Entity | null; found: boolean } {
  const id = sourceEntityId?.trim() ?? "";
  if (!id) return { targetId: null, targetEntity: null, found: true };

  const inBundle = ctx.entityIdMap.get(id);
  if (inBundle) {
    const existing =
      ctx.existingEntities.find((item) => item.id === inBundle) ?? null;
    return { targetId: inBundle, targetEntity: existing, found: true };
  }

  const byId = ctx.existingEntities.find((item) => item.id === id);
  if (byId) return { targetId: byId.id, targetEntity: byId, found: true };

  const meta = ctx.meta.entities[id];
  if (meta?.systemKey) {
    const bySystemKey = ctx.existingEntities.find(
      (item) => item.systemKey === meta.systemKey,
    );
    if (bySystemKey) {
      ctx.remappedByNameCount += 1;
      return {
        targetId: bySystemKey.id,
        targetEntity: bySystemKey,
        found: true,
      };
    }
  }

  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const matches = ctx.existingEntities.filter(
      (item) => normalizeLabel(getEntityDisplayName(item)) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return {
        targetId: matches[0]!.id,
        targetEntity: matches[0]!,
        found: true,
      };
    }
  }

  return { targetId: id, targetEntity: null, found: false };
}

function resolveAnyFieldRef(
  ctx: MapperContext,
  sourceEntityId: string | null | undefined,
  sourceFieldId: string | null | undefined,
): {
  targetId: string | null;
  targetField: EntityField | null;
  found: boolean;
} {
  const fid = sourceFieldId?.trim() ?? "";
  if (!fid) return { targetId: null, targetField: null, found: true };
  const eid = sourceEntityId?.trim() ?? "";

  // 1) If the owning entity is in the bundle, use its precomputed fieldIdMap.
  const local = eid ? ctx.localMapsBySource.get(eid) : undefined;
  if (local) {
    const mapped = local.fieldIdMap.get(fid);
    if (mapped) {
      const existingField =
        local.existingEntity?.fields.find((f) => f.id === mapped) ?? null;
      return { targetId: mapped, targetField: existingField, found: true };
    }
  }

  // 2) Resolve owning entity on target stand.
  const { targetEntity } = resolveEntityRef(ctx, eid);
  if (!targetEntity) {
    return { targetId: fid, targetField: null, found: false };
  }

  const byId = targetEntity.fields.find((f) => f.id === fid);
  if (byId) return { targetId: byId.id, targetField: byId, found: true };

  const meta = eid ? ctx.meta.entities[eid]?.fields?.[fid] : undefined;
  if (meta?.systemKey) {
    const bySys = targetEntity.fields.find(
      (f) => f.systemKey === meta.systemKey,
    );
    if (bySys) {
      ctx.remappedByNameCount += 1;
      return { targetId: bySys.id, targetField: bySys, found: true };
    }
  }
  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const sameType = targetEntity.fields.filter(
      (f) =>
        f.type === meta.type &&
        normalizeLabel(getEntityFieldDisplayName(f)) === targetName,
    );
    if (sameType.length === 1) {
      ctx.remappedByNameCount += 1;
      return {
        targetId: sameType[0]!.id,
        targetField: sameType[0]!,
        found: true,
      };
    }
    const byName = targetEntity.fields.filter(
      (f) => normalizeLabel(getEntityFieldDisplayName(f)) === targetName,
    );
    if (byName.length === 1) {
      ctx.remappedByNameCount += 1;
      return { targetId: byName[0]!.id, targetField: byName[0]!, found: true };
    }
  }

  return { targetId: fid, targetField: null, found: false };
}

function resolveAnyTabRef(
  ctx: MapperContext,
  sourceEntityId: string | null | undefined,
  sourceTabId: string | null | undefined,
): { targetId: string | null; found: boolean } {
  const tid = sourceTabId?.trim() ?? "";
  if (!tid) return { targetId: null, found: true };
  if (tid === ENTITY_OVERVIEW_TAB_ID) {
    return { targetId: ENTITY_OVERVIEW_TAB_ID, found: true };
  }

  const eid = sourceEntityId?.trim() ?? "";
  const local = eid ? ctx.localMapsBySource.get(eid) : undefined;
  if (local) {
    const mapped = local.tabIdMap.get(tid);
    if (mapped) return { targetId: mapped, found: true };
  }

  const { targetEntity } = resolveEntityRef(ctx, eid);
  if (!targetEntity) return { targetId: tid, found: false };

  const byId = targetEntity.tabs.find((t) => t.id === tid);
  if (byId) return { targetId: byId.id, found: true };

  const meta = eid ? ctx.meta.entities[eid]?.tabs?.[tid] : undefined;
  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const sameKind = targetEntity.tabs.filter(
      (t) => t.kind === meta.kind && normalizeLabel(t.name) === targetName,
    );
    if (sameKind.length === 1) {
      ctx.remappedByNameCount += 1;
      return { targetId: sameKind[0]!.id, found: true };
    }
  }

  return { targetId: tid, found: false };
}

function resolveAnyListOptionRef(
  ctx: MapperContext,
  sourceEntityId: string | null | undefined,
  sourceFieldId: string | null | undefined,
  sourceOptionId: string | null | undefined,
): { targetId: string | null; found: boolean } {
  const oid = sourceOptionId?.trim() ?? "";
  if (!oid) return { targetId: null, found: true };
  const eid = sourceEntityId?.trim() ?? "";
  const fid = sourceFieldId?.trim() ?? "";

  const local = eid ? ctx.localMapsBySource.get(eid) : undefined;
  const localOptMap = local?.optionIdMapByField.get(fid);
  if (localOptMap) {
    const mapped = localOptMap.get(oid);
    if (mapped) return { targetId: mapped, found: true };
  }

  const { targetField } = resolveAnyFieldRef(ctx, eid, fid);
  if (!targetField || targetField.type !== "list") {
    return { targetId: oid, found: false };
  }

  const options = resolveEntityListFieldOptions(
    targetField,
    ctx.existingEntities,
  );
  const byId = options.find((o) => o.id === oid);
  if (byId) return { targetId: byId.id, found: true };

  const metaName =
    eid && fid
      ? ctx.meta.entities[eid]?.fields?.[fid]?.listOptions?.[oid]?.name
      : undefined;
  if (metaName) {
    const targetName = normalizeLabel(metaName);
    const matches = options.filter(
      (o) => normalizeLabel(o.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { targetId: matches[0]!.id, found: true };
    }
  }

  return { targetId: oid, found: false };
}

function resolveRoleRef(
  ctx: MapperContext,
  sourceRoleId: string,
): { id: string; found: boolean } {
  const id = sourceRoleId.trim();
  if (!id) return { id, found: false };
  const byId = ctx.roles.find((r) => r.id === id);
  if (byId) return { id: byId.id, found: true };
  const metaName = ctx.meta.roles[id]?.name;
  if (metaName) {
    const targetName = normalizeLabel(metaName);
    const matches = ctx.roles.filter(
      (r) => normalizeLabel(r.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true };
    }
  }
  return { id, found: false };
}

function remapOwnFieldTokenText(text: string, local: EntityLocalMaps): string {
  if (!text || !text.includes("{{")) return text;
  return text.replace(TOKEN_RE, (fullMatch, rawInner: string) => {
    const inner = rawInner.trim();
    if (!inner) return fullMatch;
    const mapped = local.fieldIdMap.get(inner);
    return mapped ? `{{${mapped}}}` : fullMatch;
  });
}

function remapConditions(
  ctx: MapperContext,
  subjectSourceEntityId: string,
  recordSourceEntityId: string,
  conditions: readonly EntityCondition[],
  scope: string,
): EntityCondition[] {
  return conditions.map((cond) => {
    if (
      cond.fieldId === "__current_user__" ||
      cond.fieldId === "__current_user_role__"
    ) {
      const next: EntityCondition = { ...cond };
      if (
        (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") &&
        cond.values
      ) {
        next.values = cond.values.map((rid) => {
          const res = resolveRoleRef(ctx, rid);
          if (!res.found) {
            const hint = ctx.meta.roles[rid]?.name;
            pushIssue(
              ctx,
              "warning",
              scope,
              `Роль ${hint ? `«${hint}» (${rid})` : rid} в условии не найдена.`,
            );
          }
          return res.id;
        });
      }
      return next;
    }
    const resolvedField = resolveAnyFieldRef(
      ctx,
      subjectSourceEntityId,
      cond.fieldId,
    );
    if (!resolvedField.found) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Поле условия ${fieldLabelHint(ctx, subjectSourceEntityId, cond.fieldId)} не найдено.`,
      );
    }

    const next: EntityCondition = {
      ...cond,
      fieldId: resolvedField.targetId ?? cond.fieldId,
    };

    if (
      (cond.operator === "equalsCurrentUserField" ||
        cond.operator === "notEqualsCurrentUserField") &&
      cond.value
    ) {
      const userField = resolveAnyFieldRef(
        ctx,
        SYSTEM_USERS_ENTITY_ID,
        cond.value,
      );
      if (!userField.found) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Поле пользователя ${fieldLabelHint(ctx, SYSTEM_USERS_ENTITY_ID, cond.value)} не найдено.`,
        );
      }
      next.value = userField.targetId ?? cond.value;
    } else if (cond.operator === "equalsRecordField" && cond.value) {
      const recField = resolveAnyFieldRef(
        ctx,
        recordSourceEntityId,
        cond.value,
      );
      if (!recField.found) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Поле записи ${fieldLabelHint(ctx, recordSourceEntityId, cond.value)} не найдено.`,
        );
      }
      next.value = recField.targetId ?? cond.value;
    } else if (
      (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") &&
      cond.values
    ) {
      next.values = cond.values.map((rid) => {
        const res = resolveRoleRef(ctx, rid);
        if (!res.found) {
          const hint = ctx.meta.roles[rid]?.name;
          pushIssue(
            ctx,
            "warning",
            scope,
            `Роль ${hint ? `«${hint}» (${rid})` : rid} в условии не найдена.`,
          );
        }
        return res.id;
      });
    } else if (
      (cond.operator === "in" || cond.operator === "notIn") &&
      cond.values &&
      cond.values.length > 0
    ) {
      const metaType =
        ctx.meta.entities[subjectSourceEntityId]?.fields?.[cond.fieldId]
          ?.type ?? resolvedField.targetField?.type;
      if (metaType === "list") {
        next.values = cond.values.map((optId) => {
          const res = resolveAnyListOptionRef(
            ctx,
            subjectSourceEntityId,
            cond.fieldId,
            optId,
          );
          return res.targetId ?? optId;
        });
      }
    }

    return next;
  });
}

function remapRelationFilter(
  ctx: MapperContext,
  targetSourceEntityId: string,
  hostSourceEntityId: string,
  filter: EntityRelationFilter | undefined,
  scope: string,
): EntityRelationFilter | undefined {
  if (!filter) return undefined;
  return {
    matches: filter.matches.map((m) => ({
      targetFieldId:
        resolveAnyFieldRef(ctx, targetSourceEntityId, m.targetFieldId)
          .targetId ?? m.targetFieldId,
      sourceFieldId:
        resolveAnyFieldRef(ctx, hostSourceEntityId, m.sourceFieldId).targetId ??
        m.sourceFieldId,
    })),
    conditions: remapConditions(
      ctx,
      targetSourceEntityId,
      hostSourceEntityId,
      filter.conditions,
      scope,
    ),
  };
}

function remapListSourceFieldId(
  ctx: MapperContext,
  sourceFieldId: string | null,
  scope: string,
): string | null {
  if (!sourceFieldId) return null;
  const trimmed = sourceFieldId.trim();
  if (!trimmed) return null;

  const meta = ctx.meta.listSources[trimmed];
  if (meta) {
    const resolved = resolveAnyFieldRef(ctx, meta.entityId, trimmed);
    if (resolved.found && resolved.targetId) return resolved.targetId;

    // Fallback: search target entity by fieldName
    const entRes = resolveEntityRef(ctx, meta.entityId);
    if (entRes.targetEntity) {
      const targetName = normalizeLabel(meta.fieldName);
      const matches = entRes.targetEntity.fields.filter(
        (f) =>
          f.type === "list" &&
          normalizeLabel(getEntityFieldDisplayName(f)) === targetName,
      );
      if (matches.length === 1) {
        ctx.remappedByNameCount += 1;
        return matches[0]!.id;
      }
    }
  }

  // Direct ID check across bundle and existing entities
  for (const local of ctx.localMapsBySource.values()) {
    const mapped = local.fieldIdMap.get(trimmed);
    if (mapped) return mapped;
  }
  for (const ent of ctx.existingEntities) {
    if (ent.fields.some((f) => f.id === trimmed)) return trimmed;
  }

  pushIssue(
    ctx,
    "warning",
    scope,
    `Источник списка ${meta ? `«${meta.fieldName}» (${trimmed})` : trimmed} не найден на целевом стенде.`,
  );
  return trimmed;
}

function buildLocalMaps(
  srcEntity: EntityStructurePayload,
  existingEntity: Entity | null,
  targetEntityId: string,
): EntityLocalMaps {
  const fieldIdMap = new Map<string, string>();
  const matchedFieldBySource = new Map<string, EntityField | null>();
  const optionIdMapByField = new Map<string, Map<string, string>>();
  const tabIdMap = new Map<string, string>([
    [ENTITY_OVERVIEW_TAB_ID, ENTITY_OVERVIEW_TAB_ID],
  ]);
  const matchedTabBySource = new Map<string, EntityTab | null>();
  const folderIdMapByTab = new Map<string, Map<string, string>>();
  let localRemaps = 0;

  if (!existingEntity) {
    for (const f of srcEntity.fields) {
      fieldIdMap.set(f.id, f.id);
      matchedFieldBySource.set(f.id, null);
      if (f.type === "list" && f.listOptions.length > 0) {
        const optMap = new Map<string, string>();
        for (const opt of f.listOptions) optMap.set(opt.id, opt.id);
        optionIdMapByField.set(f.id, optMap);
      }
    }
    for (const t of srcEntity.tabs) {
      tabIdMap.set(t.id, t.id);
      matchedTabBySource.set(t.id, null);
      if (isEntityFilesTab(t) && t.defaultFolders.length > 0) {
        const fldMap = new Map<string, string>();
        for (const fld of t.defaultFolders) fldMap.set(fld.id, fld.id);
        folderIdMapByTab.set(t.id, fldMap);
      }
    }
    return {
      sourceEntityId: srcEntity.id,
      targetEntityId,
      existingEntity: null,
      fieldIdMap,
      matchedFieldBySource,
      optionIdMapByField,
      tabIdMap,
      matchedTabBySource,
      folderIdMapByTab,
      localRemaps,
    };
  }

  // 1) Match fields: exact ID -> systemKey -> locked -> type+name -> name
  const usedFieldIds = new Set<string>();
  for (const f of srcEntity.fields) {
    const exact = existingEntity.fields.find(
      (item) => !usedFieldIds.has(item.id) && item.id === f.id,
    );
    if (exact) {
      usedFieldIds.add(exact.id);
      matchedFieldBySource.set(f.id, exact);
    }
  }
  for (const f of srcEntity.fields) {
    let matched = matchedFieldBySource.get(f.id) ?? null;
    if (!matched && f.systemKey) {
      matched =
        existingEntity.fields.find(
          (item) =>
            !usedFieldIds.has(item.id) && item.systemKey === f.systemKey,
        ) ?? null;
    }
    if (!matched && f.locked) {
      matched =
        existingEntity.fields.find(
          (item) => !usedFieldIds.has(item.id) && item.locked,
        ) ?? null;
    }
    if (!matched) {
      const targetName = normalizeLabel(getEntityFieldDisplayName(f));
      const sameType = existingEntity.fields.filter(
        (item) =>
          !usedFieldIds.has(item.id) &&
          item.type === f.type &&
          normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
      );
      if (sameType.length === 1) {
        matched = sameType[0]!;
      } else {
        const byName = existingEntity.fields.filter(
          (item) =>
            !usedFieldIds.has(item.id) &&
            normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
        );
        if (byName.length === 1) matched = byName[0]!;
      }
    }
    if (matched) {
      usedFieldIds.add(matched.id);
      if (matched.id !== f.id) localRemaps += 1;
    }
    matchedFieldBySource.set(f.id, matched);
    const targetFieldId = matched ? matched.id : f.id;
    fieldIdMap.set(f.id, targetFieldId);

    // Match list options for this field
    if (f.type === "list" && f.listOptions.length > 0) {
      const optMap = new Map<string, string>();
      const existingOpts = matched?.listOptions ?? [];
      const usedOptIds = new Set<string>();
      for (const opt of f.listOptions) {
        const exactOpt = existingOpts.find(
          (o) => !usedOptIds.has(o.id) && o.id === opt.id,
        );
        if (exactOpt) {
          usedOptIds.add(exactOpt.id);
          optMap.set(opt.id, exactOpt.id);
        }
      }
      for (const opt of f.listOptions) {
        if (optMap.has(opt.id)) continue;
        const targetName = normalizeLabel(opt.name);
        const byName = existingOpts.filter(
          (o) => !usedOptIds.has(o.id) && normalizeLabel(o.name) === targetName,
        );
        if (byName.length === 1) {
          usedOptIds.add(byName[0]!.id);
          optMap.set(opt.id, byName[0]!.id);
          localRemaps += 1;
        } else {
          optMap.set(opt.id, opt.id);
        }
      }
      optionIdMapByField.set(f.id, optMap);
    }
  }

  // 2) Match tabs: exact ID -> locked overview -> kind+name -> name
  const usedTabIds = new Set<string>();
  for (const t of srcEntity.tabs) {
    const exact = existingEntity.tabs.find(
      (item) => !usedTabIds.has(item.id) && item.id === t.id,
    );
    if (exact) {
      usedTabIds.add(exact.id);
      matchedTabBySource.set(t.id, exact);
    }
  }
  for (const t of srcEntity.tabs) {
    let matched = matchedTabBySource.get(t.id) ?? null;
    if (!matched && (t.locked || t.id === ENTITY_OVERVIEW_TAB_ID)) {
      matched =
        existingEntity.tabs.find(
          (item) =>
            !usedTabIds.has(item.id) &&
            (item.locked || item.id === ENTITY_OVERVIEW_TAB_ID),
        ) ?? null;
    }
    if (!matched) {
      const targetName = normalizeLabel(t.name);
      const sameKind = existingEntity.tabs.filter(
        (item) =>
          !usedTabIds.has(item.id) &&
          item.kind === t.kind &&
          normalizeLabel(item.name) === targetName,
      );
      if (sameKind.length === 1) {
        matched = sameKind[0]!;
      }
    }
    if (matched) {
      usedTabIds.add(matched.id);
      if (matched.id !== t.id) localRemaps += 1;
    }
    matchedTabBySource.set(t.id, matched);
    tabIdMap.set(t.id, matched ? matched.id : t.id);

    if (isEntityFilesTab(t) && t.defaultFolders.length > 0) {
      const fldMap = new Map<string, string>();
      const existingFolders =
        matched && isEntityFilesTab(matched) ? matched.defaultFolders : [];
      const usedFldIds = new Set<string>();
      for (const fld of t.defaultFolders) {
        const exactFld = existingFolders.find(
          (item) => !usedFldIds.has(item.id) && item.id === fld.id,
        );
        if (exactFld) {
          usedFldIds.add(exactFld.id);
          fldMap.set(fld.id, exactFld.id);
        }
      }
      for (const fld of t.defaultFolders) {
        if (fldMap.has(fld.id)) continue;
        const targetName = normalizeLabel(fld.name);
        const byName = existingFolders.filter(
          (item) =>
            !usedFldIds.has(item.id) &&
            normalizeLabel(item.name) === targetName,
        );
        if (byName.length === 1) {
          usedFldIds.add(byName[0]!.id);
          fldMap.set(fld.id, byName[0]!.id);
          localRemaps += 1;
        } else {
          fldMap.set(fld.id, fld.id);
        }
      }
      folderIdMapByTab.set(t.id, fldMap);
    }
  }

  return {
    sourceEntityId: srcEntity.id,
    targetEntityId,
    existingEntity,
    fieldIdMap,
    matchedFieldBySource,
    optionIdMapByField,
    tabIdMap,
    matchedTabBySource,
    folderIdMapByTab,
    localRemaps,
  };
}

function summarizeEntityChanges(
  existing: EntityStructurePayload | null,
  mapped: EntityStructurePayload,
  fieldDiffs: readonly EntityImportFieldDiff[],
): string[] {
  if (!existing) return ["новая сущность"];
  const areas: string[] = [];

  const createdFields = fieldDiffs.filter((f) => f.kind === "create").length;
  const updatedFields = fieldDiffs.filter((f) => f.kind === "update").length;
  const deletedFields = fieldDiffs.filter((f) => f.kind === "delete").length;
  const fParts: string[] = [];
  if (createdFields > 0) fParts.push(`+${createdFields}`);
  if (updatedFields > 0) fParts.push(`~${updatedFields}`);
  if (deletedFields > 0) fParts.push(`−${deletedFields}`);
  if (fParts.length > 0) areas.push(`полей ${fParts.join(" / ")}`);

  if (!canonicalEqual(existing.tabs, mapped.tabs)) {
    areas.push("вкладки");
  }
  if (!canonicalEqual(existing.fieldGroups, mapped.fieldGroups)) {
    areas.push("группы полей");
  }
  if (
    existing.name !== mapped.name ||
    existing.namePlural !== mapped.namePlural ||
    existing.description !== mapped.description ||
    existing.nameTemplate !== mapped.nameTemplate ||
    !canonicalEqual(existing.labels, mapped.labels)
  ) {
    areas.push("названия/подписи");
  }
  if (
    !canonicalEqual(existing.views, mapped.views) ||
    existing.defaultView !== mapped.defaultView ||
    existing.headerFieldId !== mapped.headerFieldId ||
    existing.kanbanFieldId !== mapped.kanbanFieldId ||
    !canonicalEqual(existing.kanbanCardFieldIds, mapped.kanbanCardFieldIds) ||
    existing.kanbanShowFilters !== mapped.kanbanShowFilters ||
    existing.kanbanSumFieldId !== mapped.kanbanSumFieldId ||
    existing.tableMassSelection !== mapped.tableMassSelection ||
    existing.tableParentFieldId !== mapped.tableParentFieldId ||
    existing.tableSubgroupFieldId !== mapped.tableSubgroupFieldId ||
    existing.tableNestedEntityId !== mapped.tableNestedEntityId ||
    existing.recordColumns !== mapped.recordColumns ||
    existing.recordsDisplay !== mapped.recordsDisplay ||
    !canonicalEqual(existing.timeline, mapped.timeline) ||
    !canonicalEqual(existing.pageLayout, mapped.pageLayout) ||
    !canonicalEqual(existing.createdAtSettings, mapped.createdAtSettings) ||
    !canonicalEqual(existing.createUpload, mapped.createUpload)
  ) {
    areas.push("виды и отображение");
  }
  if (!canonicalEqual(existing.timeTracking, mapped.timeTracking)) {
    areas.push("учёт времени");
  }
  return areas;
}

/**
 * Plan importing a parsed entities bundle into the current stand:
 * matches entities/fields/tabs/options (preserving target stand IDs so existing
 * `entity_records` keep working!), remaps every cross-entity and intra-entity
 * reference, and computes a clean diff.
 */
export function planEntitiesImport(input: {
  bundle: EntityExportBundle;
  existingEntities: readonly Entity[];
  roles?: readonly EntityBundleRoleRef[];
  syncMode?: EntityImportSyncMode;
  includedSourceEntityIds?: ReadonlySet<string>;
}): EntityImportPlan {
  const {
    bundle,
    existingEntities,
    roles = [],
    syncMode = "merge",
    includedSourceEntityIds,
  } = input;

  // Pass 1a: match source entities to existing target entities without collisions.
  const matchedExistingBySource = new Map<string, Entity | null>();
  const targetIdBySource = new Map<string, string>();
  const usedExistingIds = new Set<string>();
  const entityIdMap = new Map<string, string>();

  for (const srcEnt of bundle.entities) {
    const exact =
      existingEntities.find(
        (item) => !usedExistingIds.has(item.id) && item.id === srcEnt.id,
      ) ?? null;
    if (exact) {
      usedExistingIds.add(exact.id);
      matchedExistingBySource.set(srcEnt.id, exact);
    }
  }

  for (const srcEnt of bundle.entities) {
    let existing = matchedExistingBySource.get(srcEnt.id) ?? null;
    if (!existing && srcEnt.systemKey) {
      existing =
        existingEntities.find(
          (item) =>
            !usedExistingIds.has(item.id) &&
            item.systemKey === srcEnt.systemKey,
        ) ?? null;
    }
    if (!existing) {
      const targetDisplayName = normalizeLabel(getEntityDisplayName(srcEnt));
      const matches = existingEntities.filter(
        (item) =>
          !usedExistingIds.has(item.id) &&
          normalizeLabel(getEntityDisplayName(item)) === targetDisplayName,
      );
      if (matches.length === 1) {
        existing = matches[0]!;
      } else if (matches.length === 0 && srcEnt.name) {
        const targetSingular = normalizeLabel(srcEnt.name);
        const singularMatches = existingEntities.filter(
          (item) =>
            !usedExistingIds.has(item.id) &&
            normalizeLabel(item.name) === targetSingular,
        );
        if (singularMatches.length === 1) {
          existing = singularMatches[0]!;
        }
      }
    }
    if (existing) usedExistingIds.add(existing.id);

    matchedExistingBySource.set(srcEnt.id, existing);
    const targetId = existing
      ? existing.id
      : existingEntities.some((item) => item.id === srcEnt.id)
        ? `entity-${crypto.randomUUID()}`
        : srcEnt.id;
    targetIdBySource.set(srcEnt.id, targetId);

    if (!includedSourceEntityIds || includedSourceEntityIds.has(srcEnt.id)) {
      entityIdMap.set(srcEnt.id, targetId);
    }
  }

  // Pass 1b: precompute local field/tab/option/folder ID maps for every entity in bundle.
  const localMapsBySource = new Map<string, EntityLocalMaps>();
  for (const srcEnt of bundle.entities) {
    const existing = matchedExistingBySource.get(srcEnt.id) ?? null;
    const targetId = targetIdBySource.get(srcEnt.id) ?? srcEnt.id;
    localMapsBySource.set(
      srcEnt.id,
      buildLocalMaps(srcEnt, existing, targetId),
    );
  }

  // Pass 2: remap every entity definition cleanly.
  const entityPlans: EntityImportItemPlan[] = [];

  for (const srcEnt of bundle.entities) {
    const local = localMapsBySource.get(srcEnt.id)!;
    const existing = local.existingEntity;
    const targetId = local.targetEntityId;
    const entScope = `Сущность «${srcEnt.name || srcEnt.namePlural}»`;

    const ctx: MapperContext = {
      meta: bundle.meta,
      existingEntities,
      roles,
      entityIdMap,
      localMapsBySource,
      issues: [],
      remappedByNameCount:
        local.localRemaps + (existing && existing.id !== srcEnt.id ? 1 : 0),
    };

    const mapOwnFieldId = (fid: string | null | undefined): string | null => {
      if (!fid?.trim()) return null;
      return local.fieldIdMap.get(fid.trim()) ?? fid.trim();
    };
    const mapOwnTabId = (tid: string | null | undefined): string => {
      if (!tid?.trim()) return ENTITY_OVERVIEW_TAB_ID;
      return local.tabIdMap.get(tid.trim()) ?? tid.trim();
    };

    // Remap fields
    const mappedBundleFields: EntityField[] = srcEnt.fields.map((srcField) => {
      const targetFieldId = local.fieldIdMap.get(srcField.id) ?? srcField.id;
      const fieldScope = `${entScope} → поле «${getEntityFieldDisplayName(srcField)}»`;
      const matchedExisting =
        local.matchedFieldBySource.get(srcField.id) ?? null;

      let relationEntityId = srcField.relationEntityId;
      if (srcField.relationEntityId) {
        const res = resolveEntityRef(ctx, srcField.relationEntityId);
        if (!res.found) {
          pushIssue(
            ctx,
            "warning",
            fieldScope,
            `Связанная сущность ${entityLabelHint(ctx, srcField.relationEntityId)} не найдена на целевом стенде.`,
          );
        }
        relationEntityId = res.targetId;
      }

      const listSourceFieldId = remapListSourceFieldId(
        ctx,
        srcField.listSourceFieldId,
        fieldScope,
      );
      const listDependsOnFieldId = mapOwnFieldId(srcField.listDependsOnFieldId);

      // Remap list options (+ preserve target-only options in merge mode)
      const optMap = local.optionIdMapByField.get(srcField.id);
      const mappedOpts = srcField.listOptions.map((opt) => {
        const targetOptId = optMap?.get(opt.id) ?? opt.id;
        let parentOptionId = opt.parentOptionId ?? null;
        if (parentOptionId && srcField.listDependsOnFieldId) {
          const parentOptRes = resolveAnyListOptionRef(
            ctx,
            srcEnt.id,
            srcField.listDependsOnFieldId,
            parentOptionId,
          );
          parentOptionId = parentOptRes.targetId;
        }
        return {
          ...structuredClone(opt),
          id: targetOptId,
          parentOptionId,
        };
      });
      if (
        syncMode === "merge" &&
        matchedExisting &&
        matchedExisting.type === "list" &&
        !listSourceFieldId
      ) {
        const keptOptIds = new Set(mappedOpts.map((o) => o.id));
        for (const existingOpt of matchedExisting.listOptions) {
          if (!keptOptIds.has(existingOpt.id)) {
            mappedOpts.push(structuredClone(existingOpt));
          }
        }
      }

      const formula = srcField.formula
        ? {
            ...srcField.formula,
            expression: remapOwnFieldTokenText(
              srcField.formula.expression,
              local,
            ),
          }
        : undefined;

      const rollup = srcField.rollup
        ? (() => {
            const srcRes = resolveEntityRef(
              ctx,
              srcField.rollup.sourceEntityId,
            );
            if (!srcRes.found) {
              pushIssue(
                ctx,
                "warning",
                fieldScope,
                `Сущность источника rollup ${entityLabelHint(ctx, srcField.rollup.sourceEntityId)} не найдена.`,
              );
            }
            const linkRes = resolveAnyFieldRef(
              ctx,
              srcField.rollup.sourceEntityId,
              srcField.rollup.linkFieldId,
            );
            const valRes = srcField.rollup.valueFieldId
              ? resolveAnyFieldRef(
                  ctx,
                  srcField.rollup.sourceEntityId,
                  srcField.rollup.valueFieldId,
                )
              : { targetId: null, found: true };
            return {
              ...srcField.rollup,
              sourceEntityId: srcRes.targetId ?? srcField.rollup.sourceEntityId,
              linkFieldId: linkRes.targetId ?? srcField.rollup.linkFieldId,
              valueFieldId: valRes.targetId,
              conditions: remapConditions(
                ctx,
                srcField.rollup.sourceEntityId,
                srcEnt.id,
                srcField.rollup.conditions,
                fieldScope,
              ),
            };
          })()
        : undefined;

      const lookup = srcField.lookup
        ? (() => {
            const relFieldId =
              mapOwnFieldId(srcField.lookup.relationFieldId) ??
              srcField.lookup.relationFieldId;
            const srcRelField = srcEnt.fields.find(
              (f) => f.id === srcField.lookup!.relationFieldId,
            );
            const hop1SrcEntityId = srcRelField
              ? getEntityRelationTargetId(srcRelField)
              : null;

            let viaFieldId = srcField.lookup.viaFieldId;
            let leafSrcEntityId = hop1SrcEntityId;
            if (srcField.lookup.viaFieldId && hop1SrcEntityId) {
              const viaRes = resolveAnyFieldRef(
                ctx,
                hop1SrcEntityId,
                srcField.lookup.viaFieldId,
              );
              viaFieldId = viaRes.targetId ?? srcField.lookup.viaFieldId;
              const hop1SrcEnt = bundle.entities.find(
                (e) => e.id === hop1SrcEntityId,
              );
              const hop1Existing =
                ctx.existingEntities.find((e) => e.id === hop1SrcEntityId) ??
                null;
              const viaFieldObj =
                hop1SrcEnt?.fields.find(
                  (f) => f.id === srcField.lookup!.viaFieldId,
                ) ??
                hop1Existing?.fields.find(
                  (f) => f.id === srcField.lookup!.viaFieldId,
                );
              leafSrcEntityId = viaFieldObj
                ? getEntityRelationTargetId(viaFieldObj)
                : null;
            }
            const targetRes = leafSrcEntityId
              ? resolveAnyFieldRef(
                  ctx,
                  leafSrcEntityId,
                  srcField.lookup.targetFieldId,
                )
              : { targetId: srcField.lookup.targetFieldId, found: true };
            if (!targetRes.found) {
              pushIssue(
                ctx,
                "warning",
                fieldScope,
                `Целевое поле подстановки ${fieldLabelHint(ctx, leafSrcEntityId ?? "", srcField.lookup.targetFieldId)} не найдено.`,
              );
            }
            return {
              ...srcField.lookup,
              relationFieldId: relFieldId,
              ...(viaFieldId ? { viaFieldId } : {}),
              targetFieldId:
                targetRes.targetId ?? srcField.lookup.targetFieldId,
            };
          })()
        : undefined;

      const relatedTimeHours = srcField.relatedTimeHours
        ? srcField.relatedTimeHours.source === "tab"
          ? {
              source: "tab" as const,
              tabId: mapOwnTabId(srcField.relatedTimeHours.tabId),
            }
          : {
              source: "relation" as const,
              relationFieldId:
                mapOwnFieldId(srcField.relatedTimeHours.relationFieldId) ??
                srcField.relatedTimeHours.relationFieldId,
            }
        : undefined;

      const dependencies = srcField.dependencies
        ? {
            sameFieldId: mapOwnFieldId(srcField.dependencies.sameFieldId),
          }
        : undefined;

      const relationGroups = srcField.relationGroups
        ? (() => {
            let prevSrcEntityId: string | null = null;
            return {
              levels: srcField.relationGroups.levels.map((level) => {
                if (level.defaultIds.length > 0) {
                  pushIssue(
                    ctx,
                    "warning",
                    fieldScope,
                    `Уровень relationGroups содержит значения по умолчанию (${level.defaultIds.length} ID записей) — проверьте совпадение ID на целевом стенде.`,
                  );
                }
                if (level.source.kind === "entity") {
                  const entRes = resolveEntityRef(ctx, level.source.entityId);
                  if (level.source.entityId && !entRes.found) {
                    pushIssue(
                      ctx,
                      "warning",
                      fieldScope,
                      `Сущность уровня ${entityLabelHint(ctx, level.source.entityId)} не найдена.`,
                    );
                  }
                  const limitRes =
                    level.source.limitFieldId && prevSrcEntityId
                      ? resolveAnyFieldRef(
                          ctx,
                          prevSrcEntityId,
                          level.source.limitFieldId,
                        )
                      : { targetId: level.source.limitFieldId };
                  const filter = level.source.entityId
                    ? remapRelationFilter(
                        ctx,
                        level.source.entityId,
                        srcEnt.id,
                        level.source.filter ?? undefined,
                        fieldScope,
                      )
                    : (level.source.filter ?? undefined);
                  const curSrcEntityId = level.source.entityId;
                  const displayFieldIds = level.displayFieldIds.map(
                    (dfId) =>
                      resolveAnyFieldRef(ctx, curSrcEntityId, dfId).targetId ??
                      dfId,
                  );
                  prevSrcEntityId = curSrcEntityId;
                  return {
                    ...level,
                    source: {
                      kind: "entity" as const,
                      entityId: entRes.targetId,
                      limitFieldId: limitRes.targetId ?? null,
                      ...(filter ? { filter } : {}),
                    },
                    displayFieldIds,
                  };
                }
                const fieldSource = level.source;
                const fieldRes =
                  fieldSource.fieldId && prevSrcEntityId
                    ? resolveAnyFieldRef(
                        ctx,
                        prevSrcEntityId,
                        fieldSource.fieldId,
                      )
                    : { targetId: fieldSource.fieldId };
                const prevHost =
                  bundle.entities.find((e) => e.id === prevSrcEntityId) ??
                  ctx.existingEntities.find((e) => e.id === prevSrcEntityId) ??
                  null;
                const prevLink = prevHost?.fields.find(
                  (f) => f.id === fieldSource.fieldId,
                );
                const curSrcEntityId = prevLink
                  ? getEntityRelationTargetId(prevLink)
                  : null;
                const displayFieldIds = level.displayFieldIds.map(
                  (dfId) =>
                    resolveAnyFieldRef(ctx, curSrcEntityId, dfId).targetId ??
                    dfId,
                );
                prevSrcEntityId = curSrcEntityId;
                return {
                  ...level,
                  source: {
                    kind: "field" as const,
                    fieldId: fieldRes.targetId ?? null,
                  },
                  displayFieldIds,
                };
              }),
            };
          })()
        : undefined;

      const relationFilter =
        srcField.relationFilter && srcField.relationEntityId
          ? remapRelationFilter(
              ctx,
              srcField.relationEntityId,
              srcEnt.id,
              srcField.relationFilter,
              fieldScope,
            )
          : srcField.relationFilter;

      const relationAutofill =
        srcField.relationAutofill && srcField.relationEntityId
          ? {
              mappings: srcField.relationAutofill.mappings.map((m) => ({
                sourceFieldId:
                  resolveAnyFieldRef(
                    ctx,
                    srcField.relationEntityId,
                    m.sourceFieldId,
                  ).targetId ?? m.sourceFieldId,
                targetFieldId:
                  mapOwnFieldId(m.targetFieldId) ?? m.targetFieldId,
              })),
            }
          : srcField.relationAutofill;

      const autofillFrom = srcField.autofillFrom
        ? (() => {
            const relId =
              mapOwnFieldId(srcField.autofillFrom.relationFieldId) ??
              srcField.autofillFrom.relationFieldId;
            const srcRel = srcEnt.fields.find(
              (f) => f.id === srcField.autofillFrom!.relationFieldId,
            );
            const relTargetSrcId = srcRel
              ? getEntityRelationTargetId(srcRel)
              : null;
            const srcFieldRes = relTargetSrcId
              ? resolveAnyFieldRef(
                  ctx,
                  relTargetSrcId,
                  srcField.autofillFrom.sourceFieldId,
                )
              : { targetId: srcField.autofillFrom.sourceFieldId };
            return {
              relationFieldId: relId,
              sourceFieldId:
                srcFieldRes.targetId ?? srcField.autofillFrom.sourceFieldId,
            };
          })()
        : undefined;

      const deadline = srcField.deadline
        ? {
            doneListFieldId: mapOwnFieldId(srcField.deadline.doneListFieldId),
            doneBooleanFieldId: mapOwnFieldId(
              srcField.deadline.doneBooleanFieldId,
            ),
            preliminaryFieldId: mapOwnFieldId(
              srcField.deadline.preliminaryFieldId,
            ),
          }
        : undefined;

      const datetimeRestrictions = srcField.datetimeRestrictions
        ? {
            rules: srcField.datetimeRestrictions.rules.map((r) => ({
              ...r,
              fieldId: mapOwnFieldId(r.fieldId),
            })),
          }
        : undefined;

      const numberRestrictions = srcField.numberRestrictions
        ? {
            rules: srcField.numberRestrictions.rules.map((r) => ({
              ...r,
              fieldId: mapOwnFieldId(r.fieldId),
            })),
          }
        : undefined;

      let defaultValue = srcField.defaultValue
        ? structuredClone(srcField.defaultValue)
        : undefined;
      if (defaultValue?.kind === "value") {
        if (srcField.type === "list") {
          const ids = parseEntityListValueIds(defaultValue.value);
          const remapped = ids.map(
            (oid) =>
              resolveAnyListOptionRef(ctx, srcEnt.id, srcField.id, oid)
                .targetId ?? oid,
          );
          defaultValue = {
            kind: "value",
            value:
              remapped.length > 1
                ? serializeEntityListValueIds(remapped)
                : (remapped[0] ?? defaultValue.value),
          };
        } else if (
          srcField.type === "relation" ||
          srcField.type === "belonging" ||
          srcField.type === "relationGroups"
        ) {
          pushIssue(
            ctx,
            "warning",
            fieldScope,
            "Значение по умолчанию ссылается на конкретную запись — проверьте ID записи на целевом стенде.",
          );
        }
      }

      return {
        ...structuredClone(srcField),
        id: targetFieldId,
        tabId: mapOwnTabId(srcField.tabId),
        relationEntityId,
        sumFieldIds: srcField.sumFieldIds.map((id) => mapOwnFieldId(id) ?? id),
        listSourceFieldId,
        listDependsOnFieldId,
        listOptions: mappedOpts,
        visibilityConditions: remapConditions(
          ctx,
          srcEnt.id,
          srcEnt.id,
          srcField.visibilityConditions,
          fieldScope,
        ),
        formula,
        rollup,
        lookup,
        relatedTimeHours,
        dependencies,
        relationGroups,
        defaultValue,
        relationFilter,
        relationAutofill,
        autofillFrom,
        deadline,
        datetimeRestrictions,
        numberRestrictions,
      };
    });

    // Merge vs Replace for fields (always protect locked/systemKey fields on target!)
    const mappedFieldIds = new Set(mappedBundleFields.map((f) => f.id));
    const removedFieldNames: string[] = [];
    const finalFields: EntityField[] = [...mappedBundleFields];
    if (existing) {
      for (const existingField of existing.fields) {
        if (mappedFieldIds.has(existingField.id)) continue;
        if (
          syncMode === "merge" ||
          existingField.locked ||
          Boolean(existingField.systemKey)
        ) {
          finalFields.push(structuredClone(existingField));
        } else {
          removedFieldNames.push(getEntityFieldDisplayName(existingField));
        }
      }
    }

    // Remap tabs
    const mappedBundleTabs: EntityTab[] = srcEnt.tabs.map((srcTab) => {
      const targetTabId = local.tabIdMap.get(srcTab.id) ?? srcTab.id;
      const tabScope = `${entScope} → вкладка «${srcTab.name}»`;
      const matchedTab = local.matchedTabBySource.get(srcTab.id) ?? null;

      let linkedEntityId = srcTab.linkedEntityId;
      let parentLinkFieldId = srcTab.parentLinkFieldId;
      if (isEntityTabWithLinkedEntity(srcTab) && srcTab.linkedEntityId) {
        const res = resolveEntityRef(ctx, srcTab.linkedEntityId);
        if (!res.found) {
          pushIssue(
            ctx,
            "warning",
            tabScope,
            `Связанная сущность ${entityLabelHint(ctx, srcTab.linkedEntityId)} не найдена.`,
          );
        }
        linkedEntityId = res.targetId;
        if (srcTab.parentLinkFieldId) {
          parentLinkFieldId =
            resolveAnyFieldRef(
              ctx,
              srcTab.linkedEntityId,
              srcTab.parentLinkFieldId,
            ).targetId ?? srcTab.parentLinkFieldId;
        }
      }

      let sourceRelationFieldId = srcTab.sourceRelationFieldId;
      let sourceTabId = srcTab.sourceTabId;
      if (srcTab.kind === "mirror" && srcTab.sourceRelationFieldId) {
        sourceRelationFieldId = mapOwnFieldId(srcTab.sourceRelationFieldId);
        const relField = srcEnt.fields.find(
          (f) => f.id === srcTab.sourceRelationFieldId,
        );
        const relTargetSrcId = relField
          ? getEntityRelationTargetId(relField)
          : null;
        if (srcTab.sourceTabId && relTargetSrcId) {
          const tabRes = resolveAnyTabRef(
            ctx,
            relTargetSrcId,
            srcTab.sourceTabId,
          );
          if (!tabRes.found) {
            pushIssue(
              ctx,
              "warning",
              tabScope,
              `Исходная вкладка ${tabLabelHint(ctx, relTargetSrcId, srcTab.sourceTabId)} не найдена.`,
            );
          }
          sourceTabId = tabRes.targetId;
        }
      }

      const fldMap = local.folderIdMapByTab.get(srcTab.id);
      const defaultFolders = srcTab.defaultFolders.map((fld) => ({
        ...structuredClone(fld),
        id: fldMap?.get(fld.id) ?? fld.id,
      }));
      if (syncMode === "merge" && matchedTab && isEntityFilesTab(matchedTab)) {
        const keptIds = new Set(defaultFolders.map((f) => f.id));
        for (const existingFld of matchedTab.defaultFolders) {
          if (!keptIds.has(existingFld.id)) {
            defaultFolders.push(structuredClone(existingFld));
          }
        }
      }

      return {
        ...structuredClone(srcTab),
        id: targetTabId,
        linkedEntityId,
        parentLinkFieldId,
        sourceRelationFieldId,
        sourceTabId,
        defaultFolders,
        visibilityConditions: remapConditions(
          ctx,
          srcEnt.id,
          srcEnt.id,
          srcTab.visibilityConditions ?? [],
          tabScope,
        ),
      };
    });

    const mappedTabIds = new Set(mappedBundleTabs.map((t) => t.id));
    const removedTabNames: string[] = [];
    const finalTabs: EntityTab[] = [...mappedBundleTabs];
    if (existing) {
      for (const existingTab of existing.tabs) {
        if (mappedTabIds.has(existingTab.id)) continue;
        if (
          syncMode === "merge" ||
          existingTab.locked ||
          existingTab.id === ENTITY_OVERVIEW_TAB_ID
        ) {
          finalTabs.push(structuredClone(existingTab));
        } else {
          removedTabNames.push(existingTab.name);
        }
      }
    }

    // Remap fieldGroups
    const mappedFieldGroups = srcEnt.fieldGroups.map((g) => ({
      ...structuredClone(g),
      ...(g.tabId ? { tabId: mapOwnTabId(g.tabId) } : {}),
    }));
    if (syncMode === "merge" && existing) {
      const existingGroupNames = new Set(mappedFieldGroups.map((g) => g.name));
      for (const g of existing.fieldGroups) {
        if (!existingGroupNames.has(g.name)) {
          mappedFieldGroups.push(structuredClone(g));
        }
      }
    }

    // Remap createUpload
    const createUpload = srcEnt.createUpload
      ? {
          ...srcEnt.createUpload,
          filesTabId: mapOwnTabId(srcEnt.createUpload.filesTabId),
          folderId: srcEnt.createUpload.folderId
            ? (local.folderIdMapByTab
                .get(srcEnt.createUpload.filesTabId)
                ?.get(srcEnt.createUpload.folderId) ??
              srcEnt.createUpload.folderId)
            : "",
        }
      : null;

    // Remap timeline
    const timeline: EntityTimelineConfig | null = srcEnt.timeline
      ? {
          startFieldId:
            mapOwnFieldId(srcEnt.timeline.startFieldId) ??
            srcEnt.timeline.startFieldId,
          endFieldId:
            mapOwnFieldId(srcEnt.timeline.endFieldId) ??
            srcEnt.timeline.endFieldId,
          groupFieldId: mapOwnFieldId(srcEnt.timeline.groupFieldId),
          clusterFieldId: mapOwnFieldId(srcEnt.timeline.clusterFieldId),
          splitFieldId: mapOwnFieldId(srcEnt.timeline.splitFieldId),
          showAllGroupOptions: srcEnt.timeline.showAllGroupOptions,
          colorFieldId: mapOwnFieldId(srcEnt.timeline.colorFieldId),
          labelFieldId: mapOwnFieldId(srcEnt.timeline.labelFieldId),
          progressFieldId: mapOwnFieldId(srcEnt.timeline.progressFieldId),
          dependenciesFieldId: mapOwnFieldId(
            srcEnt.timeline.dependenciesFieldId,
          ),
        }
      : null;

    // Remap timeTracking
    const timeTracking: EntityTimeTracking | null = srcEnt.timeTracking
      ? (() => {
          const tt = srcEnt.timeTracking;
          const entryRes = resolveEntityRef(ctx, tt.entryEntityId);
          if (!entryRes.found) {
            pushIssue(
              ctx,
              "warning",
              `${entScope} → учёт времени`,
              `Сущность журнала времени ${entityLabelHint(ctx, tt.entryEntityId)} не найдена.`,
            );
          }
          const mapEntryField = (fid: string | null) =>
            fid
              ? (resolveAnyFieldRef(ctx, tt.entryEntityId, fid).targetId ?? fid)
              : null;
          return {
            ...tt,
            entryEntityId: entryRes.targetId ?? tt.entryEntityId,
            linkFieldId: mapEntryField(tt.linkFieldId) ?? tt.linkFieldId,
            employeeFieldId:
              mapEntryField(tt.employeeFieldId) ?? tt.employeeFieldId,
            startFieldId: mapEntryField(tt.startFieldId) ?? tt.startFieldId,
            endFieldId: mapEntryField(tt.endFieldId) ?? tt.endFieldId,
            hoursFieldId: mapEntryField(tt.hoursFieldId) ?? tt.hoursFieldId,
            methodFieldId: mapEntryField(tt.methodFieldId),
            timerOptionId:
              tt.timerOptionId && tt.methodFieldId
                ? (resolveAnyListOptionRef(
                    ctx,
                    tt.entryEntityId,
                    tt.methodFieldId,
                    tt.timerOptionId,
                  ).targetId ?? tt.timerOptionId)
                : tt.timerOptionId,
            manualOptionId:
              tt.manualOptionId && tt.methodFieldId
                ? (resolveAnyListOptionRef(
                    ctx,
                    tt.entryEntityId,
                    tt.methodFieldId,
                    tt.manualOptionId,
                  ).targetId ?? tt.manualOptionId)
                : tt.manualOptionId,
            commentFieldId: mapEntryField(tt.commentFieldId),
            statusFieldId: mapOwnFieldId(tt.statusFieldId),
            statusOptionIds: tt.statusFieldId
              ? tt.statusOptionIds.map(
                  (oid) =>
                    resolveAnyListOptionRef(
                      ctx,
                      srcEnt.id,
                      tt.statusFieldId,
                      oid,
                    ).targetId ?? oid,
                )
              : [...tt.statusOptionIds],
            context: tt.context.map((row) => ({
              sourceFieldId:
                mapOwnFieldId(row.sourceFieldId) ?? row.sourceFieldId,
              targetFieldId:
                mapEntryField(row.targetFieldId) ?? row.targetFieldId,
            })),
          };
        })()
      : null;

    // Remap pageLayout
    const pageLayout: EntityPageLayout | null = srcEnt.pageLayout
      ? {
          rows: structuredClone(srcEnt.pageLayout.rows),
          panels: srcEnt.pageLayout.panels.map((panel) => {
            if (panel.type === "records") return structuredClone(panel);
            if (panel.type === "filters") {
              return {
                ...structuredClone(panel),
                fieldIds: panel.fieldIds
                  ? panel.fieldIds.map((id) => mapOwnFieldId(id) ?? id)
                  : null,
              };
            }
            return {
              ...structuredClone(panel),
              groupFieldIds: panel.groupFieldIds.map(
                (id) => mapOwnFieldId(id) ?? id,
              ),
              valueFieldIds: panel.valueFieldIds.map(
                (id) => mapOwnFieldId(id) ?? id,
              ),
              ...(panel.cashFlow
                ? {
                    cashFlow: {
                      dateFieldId:
                        mapOwnFieldId(panel.cashFlow.dateFieldId) ??
                        panel.cashFlow.dateFieldId,
                      directionFieldId:
                        mapOwnFieldId(panel.cashFlow.directionFieldId) ??
                        panel.cashFlow.directionFieldId,
                      amountFieldId:
                        mapOwnFieldId(panel.cashFlow.amountFieldId) ??
                        panel.cashFlow.amountFieldId,
                      incomeOptionIds: panel.cashFlow.incomeOptionIds.map(
                        (oid) =>
                          resolveAnyListOptionRef(
                            ctx,
                            srcEnt.id,
                            panel.cashFlow!.directionFieldId,
                            oid,
                          ).targetId ?? oid,
                      ),
                      expenseOptionIds: panel.cashFlow.expenseOptionIds.map(
                        (oid) =>
                          resolveAnyListOptionRef(
                            ctx,
                            srcEnt.id,
                            panel.cashFlow!.directionFieldId,
                            oid,
                          ).targetId ?? oid,
                      ),
                    },
                  }
                : {}),
            };
          }),
        }
      : null;

    const parentEntityRes = resolveEntityRef(ctx, srcEnt.parentEntityId);
    if (srcEnt.parentEntityId && !parentEntityRes.found) {
      pushIssue(
        ctx,
        "warning",
        entScope,
        `Родительская сущность ${entityLabelHint(ctx, srcEnt.parentEntityId)} не найдена.`,
      );
    }

    const nestedEntityRes = resolveEntityRef(ctx, srcEnt.tableNestedEntityId);
    if (srcEnt.tableNestedEntityId && !nestedEntityRes.found) {
      pushIssue(
        ctx,
        "warning",
        entScope,
        `Вложенная таблица сущности ${entityLabelHint(ctx, srcEnt.tableNestedEntityId)} не найдена.`,
      );
    }

    const normalizedTarget = normalizeEntity({
      ...structuredClone(srcEnt),
      id: targetId,
      nameTemplate: remapOwnFieldTokenText(srcEnt.nameTemplate, local),
      fields: finalFields,
      tabs: finalTabs,
      fieldGroups: mappedFieldGroups,
      headerFieldId: mapOwnFieldId(srcEnt.headerFieldId),
      kanbanFieldId: mapOwnFieldId(srcEnt.kanbanFieldId),
      kanbanCardFieldIds: srcEnt.kanbanCardFieldIds
        ? srcEnt.kanbanCardFieldIds.map((id) => mapOwnFieldId(id) ?? id)
        : null,
      kanbanSumFieldId: mapOwnFieldId(srcEnt.kanbanSumFieldId),
      tableParentFieldId: mapOwnFieldId(srcEnt.tableParentFieldId),
      tableSubgroupFieldId: mapOwnFieldId(srcEnt.tableSubgroupFieldId),
      tableNestedEntityId: nestedEntityRes.targetId,
      parentEntityId: parentEntityRes.targetId,
      timeTracking,
      timeline,
      pageLayout,
      createUpload,
      records: [],
      publishedVersion: existing?.publishedVersion ?? 1,
    });

    const mappedDef = toEntityStructure(normalizedTarget);
    const existingDef = existing ? toEntityStructure(existing) : null;

    // Field-level diff
    const fieldDiffs: EntityImportFieldDiff[] = [];
    const existingFieldMap = new Map(
      (existingDef?.fields ?? []).map((f) => [f.id, f]),
    );
    for (const f of mappedDef.fields) {
      const prev = existingFieldMap.get(f.id);
      const fKind: EntityImportDiffKind = !prev
        ? "create"
        : canonicalEqual(prev, f)
          ? "unchanged"
          : "update";
      fieldDiffs.push({
        id: f.id,
        name: getEntityFieldDisplayName(f),
        kind: fKind,
      });
    }
    const nextFieldIds = new Set(mappedDef.fields.map((f) => f.id));
    for (const prev of existingDef?.fields ?? []) {
      if (!nextFieldIds.has(prev.id)) {
        fieldDiffs.push({
          id: prev.id,
          name: getEntityFieldDisplayName(prev),
          kind: "delete",
        });
      }
    }

    const kind: EntityImportDiffKind = !existingDef
      ? "create"
      : canonicalEqual(existingDef, mappedDef)
        ? "unchanged"
        : "update";

    entityPlans.push({
      sourceEntityId: srcEnt.id,
      targetEntityId: targetId,
      entityName: getEntityDisplayName(normalizedTarget),
      kind,
      remappedByNameCount: ctx.remappedByNameCount,
      issues: ctx.issues,
      hasErrors: ctx.issues.some((i) => i.severity === "error"),
      fieldDiffs,
      changedAreas: summarizeEntityChanges(existingDef, mappedDef, fieldDiffs),
      removedFieldNames,
      removedTabNames,
      definition: mappedDef,
    });
  }

  let totalErrors = 0;
  let totalWarnings = 0;
  let totalRemappedByName = 0;
  for (const plan of entityPlans) {
    for (const issue of plan.issues) {
      if (issue.severity === "error") totalErrors += 1;
      else totalWarnings += 1;
    }
    totalRemappedByName += plan.remappedByNameCount;
  }

  return {
    bundle,
    entities: entityPlans,
    totalErrors,
    totalWarnings,
    totalRemappedByName,
  };
}
