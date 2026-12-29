import {
  addCalendarDays,
  extractIsoDate,
  nowTimeHHmm,
  todayIsoDate,
} from "@/shared/lib/business-days";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { PreciseDecimal } from "@/shared/lib/precise-decimal";
import {
  isEmptyRichText,
  isRichTextHtml,
  richTextToPlainText,
} from "@/shared/lib/rich-text";
import {
  CURRENT_USER_CONDITION_FIELD_ID,
  CURRENT_USER_ROLE_CONDITION_FIELD_ID,
  type EntityCondition,
  type EntityValueKind,
} from "./condition";
import { getEntityDeadlineState } from "./deadline";
import { isTaskOverdueDeadlineField } from "./task-overdue";
import {
  ENTITY_DEPENDENCY_TYPE_LABELS,
  ENTITY_LIST_OTHER_OPTION_ID,
  formatEntityDependencyLag,
  formatEntityDaysCountDisplay,
  formatEntityFieldScalarValue,
  isEntityDaysCountField,
  parseEntityDaysCount,
  serializeEntityDaysCount,
  formatEntityNumberDisplay,
  formatEntityNumberSumDisplay,
  getEntityFieldDisplayName,
  getEntityFieldNumericValue,
  getEntityRelationTargetId,
  getEntityFormulaResultType,
  isEntityComputedFieldType,
  isEntityComputedListField,
  isEntityFieldManualInputEnabled,
  isEntityFormulaDateField,
  isEntityFormulaTextField,
  isEntityListOtherValue,
  isEntityRelationLikeFieldType,
  normalizeEntityNumberDecimals,
  normalizeEntitySumFieldIds,
  parseEntityDecimal,
  parseEntityDependencies,
  collectRelationGroupsIdsAtDepth,
  collectRelationGroupsLeafIds,
  getRelationGroupsLeafEntityId,
  getRelationGroupsLevelEntityId,
  isEntityAutoNumberField,
  isEntityRelationGroupsConfigReady,
  parseEntityRelationGroups,
  coerceEntityDatetimeDate,
  coerceEntityDatetimeStoredValue,
  parseEntityPeriod,
  formatEntityPeriodDisplay,
  serializeEntityPeriod,
  parseEntityListValueIds,
  parseEntityRelationIds,
  pruneEntityRelationGroupsValue,
  serializeEntityRelationIds,
  withEntityRelationGroupsDefaults,
  type EntityRelationGroupNode,
} from "./field";
import { getEntityRecordsLoadStatus } from "./record-load-status";
import {
  areFormulaActiveSourcesIncomplete,
  evaluateFormula,
  formulaExpressionUsesDuration,
  type FormulaValue,
} from "./formula";
import {
  isEntityListOptionFinal,
  isEntityListOptionProblem,
} from "./list-process";
import { softFillEntityNameFromTemplate } from "./name-template";
import { getEntityRecordsByRelation } from "./record-queries";
import { fetchRecordsByIds } from "../api/entity-records-api";
import {
  addPrimedRecords,
  bumpRecordPrime,
  claimRecordIdsToFetch,
  getPrimedRecords,
  getRecordPrimeVersion,
} from "./record-prime-store";
import {
  applyEntityScheduleFieldSync,
  getEntityScheduleFieldIds,
  resolveEntityScheduleFields,
} from "./schedule-fields";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import { resolveEntityTabParentLinkFieldId } from "./parent-visibility";
import { getAutomationTimeHours } from "./automation-time-hours-store";
import { getEntityTimeTracking, sumRecordTimeHours } from "./time-tracking";
import {
  buildEntityTabDefaultFileEntries,
  getEntityTabFilesValueKey,
  isEntityFilesTab,
  serializeEntityTabFileEntries,
  type Entity,
  type EntityField,
  type EntityFormulaConfig,
  type EntityNumberDecimals,
  type EntityRecord,
  type EntityRelationFilter,
  type EntityTab,
  type RelationRecordOption,
} from "./types";
import {
  formatEntityListFieldValue,
  getEntityListOption,
  getEntityListOptions,
  getVisibleListOptions,
  isEntityNameField,
  isEntityRelationRecordGhost,
  resolveEntityListFieldOptions,
  resolveRelationRecordLabel,
  sanitizeListValueAgainstOptions,
} from "./types";

type RecordRef = { entity: Entity; record: EntityRecord };

/**
 * Hours on the host record for `timeHours` fields.
 * When «Учёт времени» is configured, the journal is the source of truth
 * (task timer sessions are mirrored into it). Otherwise fall back to closed
 * automation-task session totals. `null` when neither source is ready.
 */
function sumRecordCombinedTimeHours(
  entity: Entity,
  recordId: string,
  entities: readonly Entity[],
): number | null {
  const journal = sumRecordTimeHours(entity, recordId, entities);
  if (journal != null) return journal;
  return getAutomationTimeHours(entity.id, recordId);
}

/** A stored value location (lookups resolve to the target field's cells). */
export type EntityFieldCell = {
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
};

/**
 * Per-config index and caches for computed values. Created once per
 * `entities` array (the store replaces the array on every change).
 */
export type EntityValueContext = {
  entities: readonly Entity[];
  currentUserRecordId: string | null;
  today: string;
  entityById: Map<string, Entity>;
  recordById: Map<string, RecordRef>;
  /** Mutable per-entity record lists (seeded from the store; primed from DB). */
  recordsByEntity: Map<string, EntityRecord[]>;
  /** Per-entity id index mirroring `recordsByEntity`. */
  recordIndexByEntity: Map<string, Map<string, EntityRecord>>;
  /** Records of `entityId` (store + anything primed into the index). */
  getRecords: (entityId: string) => readonly EntityRecord[];
  /**
   * When set, linked aggregates (rollup, related hours) skip other ids.
   * Absent — no extra filter. Display code fills this for the current role.
   */
  visibleRecordIds?: ReadonlyMap<string, ReadonlySet<string>>;
  /** A single record of `entityId` by id, or `undefined`. */
  getRecord: (entityId: string, id: string) => EntityRecord | undefined;
  linkIndexes: Map<string, Map<string, EntityRecord[]>>;
  formulaCache: Map<string, FormulaValue>;
  rollupCache: Map<string, number | null>;
  pending: Set<string>;
  /** Record id → fieldId → computed value. Present only in server-backed contexts. */
  serverCells?: ReadonlyMap<string, ReadonlyMap<string, FormulaValue>>;
  /** Record id → fieldId → record ids (lookup → relations). */
  serverCellIds?: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  /** Record id → fieldId → server error code for failed computed cells. */
  serverCellErrors?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** `"server"` (display) reads formula cells from the server; `"local"` (form preview) recomputes them. */
  formulaSource?: "server" | "local";
};

function shouldUseServerCell(
  ctx: EntityValueContext,
  field: EntityField,
): boolean {
  if (!ctx.serverCells) return false;
  if (!isEntityComputedFieldType(field.type)) return false;
  if (
    (field.type === "formula" || field.type === "numberSum") &&
    ctx.formulaSource === "local"
  ) {
    return false;
  }
  return true;
}

function readServerCell(
  ctx: EntityValueContext,
  record: EntityRecord,
  field: EntityField,
): FormulaValue {
  if (ctx.serverCellErrors?.get(record.id)?.has(field.id)) return null;
  return ctx.serverCells?.get(record.id)?.get(field.id) ?? null;
}

const LOOKUP_DEPTH_LIMIT = 4;
const EMPTY_RECORDS: readonly EntityRecord[] = [];
const contextCache = new WeakMap<readonly Entity[], EntityValueContext>();
/** Prime version the cached context was built with (WeakMap keeps the type clean). */
const contextPrimeVersion = new WeakMap<EntityValueContext, number>();

export function getEntityValueContext(
  entities: readonly Entity[],
  currentUserRecordId: string | null = null,
): EntityValueContext {
  const today = todayIsoDate();
  const primeVersion = getRecordPrimeVersion();
  const cached = contextCache.get(entities);
  if (
    cached &&
    cached.today === today &&
    cached.currentUserRecordId === currentUserRecordId &&
    contextPrimeVersion.get(cached) === primeVersion
  ) {
    return cached;
  }
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const recordById = new Map<string, RecordRef>();
  const recordsByEntity = new Map<string, EntityRecord[]>();
  const recordIndexByEntity = new Map<string, Map<string, EntityRecord>>();
  for (const entity of entities) {
    const list = [...entity.records];
    const index = new Map<string, EntityRecord>();
    for (const record of entity.records) {
      recordById.set(record.id, { entity, record });
      index.set(record.id, record);
    }
    // Overlay DB-primed records not held in the store, so a context rebuilt
    // after a prior fill keeps those relation labels (store wins on conflict).
    for (const record of getPrimedRecords(entity.id)) {
      if (index.has(record.id)) continue;
      list.push(record);
      index.set(record.id, record);
      recordById.set(record.id, { entity, record });
    }
    recordsByEntity.set(entity.id, list);
    recordIndexByEntity.set(entity.id, index);
  }
  const context: EntityValueContext = {
    entities,
    currentUserRecordId,
    today,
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
  };
  contextCache.set(entities, context);
  contextPrimeVersion.set(context, primeVersion);
  return context;
}

/**
 * Context for unsaved values: shares indexes, but formulas and rollups are
 * recomputed (their caches are keyed by record id).
 */
export function getEntityPreviewValueContext(
  ctx: EntityValueContext,
): EntityValueContext {
  return {
    ...ctx,
    ...(ctx.serverCells ? { formulaSource: "local" as const } : {}),
    formulaCache: new Map(),
    rollupCache: new Map(),
    pending: new Set(),
  };
}

function findField(entity: Pick<Entity, "fields">, fieldId: string | null) {
  if (!fieldId) return null;
  return entity.fields.find((item) => item.id === fieldId) ?? null;
}

export type RecordLabelRefs = { entityId: string; ids: readonly string[] };

function addRecordLabelRef(
  byEntity: Map<string, Set<string>>,
  entityId: string | null | undefined,
  raw: string | undefined,
) {
  const targetId = entityId?.trim() ?? "";
  if (!targetId) return;
  let bucket = byEntity.get(targetId);
  if (!bucket) {
    bucket = new Set<string>();
    byEntity.set(targetId, bucket);
  }
  for (const id of parseEntityRelationIds(raw)) {
    if (id) bucket.add(id);
  }
}

/**
 * Relation/belonging/lookup target ids referenced by the given records, grouped
 * by target entity — the records whose labels a view needs to display.
 *
 * Lookup fields do not store a relation target themselves: the bridge record
 * and, when the lookup lands on a relation, the copied id on the host record
 * are both collected.
 */
export function collectRelationLabelRefs(
  entity: Entity,
  records: readonly EntityRecord[],
  entities: readonly Entity[] = [entity],
): RecordLabelRefs[] {
  const byEntity = new Map<string, Set<string>>();
  for (const field of entity.fields) {
    if (field.type === "relation" || field.type === "belonging") {
      const targetId = getEntityRelationTargetId(field);
      for (const record of records) {
        addRecordLabelRef(byEntity, targetId, record.values[field.id]);
      }
      continue;
    }
    if (field.type === "relationGroups" && field.relationGroups) {
      const levels = field.relationGroups.levels;
      for (const record of records) {
        const nodes = parseEntityRelationGroups(record.values[field.id]);
        for (let depth = 0; depth < levels.length; depth += 1) {
          const targetId = resolveRelationGroupsBridgeEntityId(
            field,
            entities,
            depth,
          );
          if (!targetId) continue;
          for (const id of collectRelationGroupsIdsAtDepth(nodes, depth)) {
            addRecordLabelRef(byEntity, targetId, id);
          }
        }
      }
      continue;
    }
    if (field.type !== "lookup") continue;

    const bridge = findField(entity, field.lookup?.relationFieldId ?? null);
    if (bridge && (bridge.type === "relation" || bridge.type === "belonging")) {
      const bridgeTargetId = getEntityRelationTargetId(bridge);
      for (const record of records) {
        addRecordLabelRef(byEntity, bridgeTargetId, record.values[bridge.id]);
      }
    }

    const source = resolveEntityFieldSource(entity, field, entities);
    if (
      !source ||
      (source.field.type !== "relation" && source.field.type !== "belonging")
    ) {
      continue;
    }
    const labelTargetId = getEntityRelationTargetId(source.field);
    for (const record of records) {
      addRecordLabelRef(byEntity, labelTargetId, record.values[field.id]);
    }
  }
  return [...byEntity]
    .filter(([, ids]) => ids.size > 0)
    .map(([entityId, ids]) => ({ entityId, ids: [...ids] }));
}

/** Store records plus records primed for labels, without duplicates. */
function recordsForLabelRefs(entity: Entity): EntityRecord[] {
  const primed = getPrimedRecords(entity.id);
  if (primed.length === 0) return entity.records;
  const seen = new Set(entity.records.map((record) => record.id));
  const extra = primed.filter((record) => !seen.has(record.id));
  return extra.length === 0 ? entity.records : [...entity.records, ...extra];
}

/**
 * Insert fetched records of `entityId` into the context index (idempotent).
 * Returns `true` when anything new landed (callers notify subscribers).
 */
export function primeContextRecords(
  ctx: EntityValueContext,
  entityId: string,
  records: readonly EntityRecord[],
): boolean {
  const entity = ctx.entityById.get(entityId);
  if (!entity) return false;
  let list = ctx.recordsByEntity.get(entityId);
  if (!list) {
    list = [];
    ctx.recordsByEntity.set(entityId, list);
  }
  let index = ctx.recordIndexByEntity.get(entityId);
  if (!index) {
    index = new Map();
    ctx.recordIndexByEntity.set(entityId, index);
  }
  let changed = false;
  for (const record of records) {
    if (index.has(record.id)) continue;
    list.push(record);
    index.set(record.id, record);
    ctx.recordById.set(record.id, { entity, record });
    changed = true;
  }
  return changed;
}

const primeInFlight = new WeakSet<EntityValueContext>();

/**
 * Fetch relation targets referenced across the config that aren't in the local
 * store and prime them, so sync label resolvers find a name even for records of
 * growing relation targets. Each referenced id is fetched at most once per
 * session, and fills land in the stable `record-prime-store` so a context
 * rebuilt afterwards re-seeds them instead of re-fetching.
 */
export async function primeMissingContextRecords(
  ctx: EntityValueContext,
  entities: readonly Entity[],
): Promise<void> {
  if (primeInFlight.has(ctx)) return;
  primeInFlight.add(ctx);
  try {
    // Phase 1 (sync): collect referenced ids absent from the context, claiming
    // the not-yet-attempted ones up front so concurrent contexts don't re-fetch.
    const byEntity = new Map<string, string[]>();
    for (const entity of entities) {
      for (const { entityId, ids } of collectRelationLabelRefs(
        entity,
        recordsForLabelRefs(entity),
        entities,
      )) {
        const missing = ids.filter((id) => id && !ctx.getRecord(entityId, id));
        const toFetch = claimRecordIdsToFetch(missing);
        if (toFetch.length === 0) continue;
        const bucket = byEntity.get(entityId);
        if (bucket) bucket.push(...toFetch);
        else byEntity.set(entityId, toFetch);
      }
    }
    if (byEntity.size === 0) return;
    // Phase 2 (async): fetch claimed ids, persist them to the stable store
    // (survives ctx churn) and reflect them in the current context.
    let changed = false;
    for (const [entityId, ids] of byEntity) {
      const records = await fetchRecordsByIds(ids);
      if (records.length > 0) addPrimedRecords(entityId, records);
      if (primeContextRecords(ctx, entityId, records)) changed = true;
    }
    if (changed) bumpRecordPrime();
  } catch {
    // Claimed ids stay marked: a transient failure degrades a label to "Без
    // названия" until reload rather than reopening a refetch storm.
  }
}

/** Records of `sourceEntityId` whose relation `linkFieldId` contains the parent. */
export function getEntityLinkedRecords(
  ctx: EntityValueContext,
  sourceEntityId: string,
  linkFieldId: string,
  parentRecordId: string,
): EntityRecord[] {
  const key = `${sourceEntityId}:${linkFieldId}`;
  let index = ctx.linkIndexes.get(key);
  if (!index) {
    index = new Map();
    for (const record of ctx.getRecords(sourceEntityId)) {
      for (const parentId of parseEntityRelationIds(
        record.values[linkFieldId],
      )) {
        const bucket = index.get(parentId);
        if (bucket) bucket.push(record);
        else index.set(parentId, [record]);
      }
    }
    ctx.linkIndexes.set(key, index);
  }
  const linked = index.get(parentRecordId) ?? [];
  const allowed = ctx.visibleRecordIds?.get(sourceEntityId);
  if (!allowed) return linked;
  return linked.filter((record) => allowed.has(record.id));
}

/**
 * Entity reached by a relation, relationGroups (nested side), or by a lookup
 * whose value is itself a relation (e.g. «Отдел» via «Руководитель»).
 */
function resolveRelationGroupsFieldTarget<
  T extends Pick<Entity, "id" | "fields">,
>(entities: readonly T[], entityId: string, fieldId: string): string | null {
  const host = entities.find((item) => item.id === entityId);
  const source = host?.fields.find((item) => item.id === fieldId);
  return source ? getEntityRelationTargetId(source) : null;
}

/** Entity id at a relationGroups level (0 = rows, 1 = nested). */
export function resolveRelationGroupsBridgeEntityId<
  T extends Pick<Entity, "id" | "fields">,
>(
  bridge: Pick<EntityField, "type" | "relationGroups">,
  entities: readonly T[],
  depth?: number,
): string | null {
  if (bridge.type !== "relationGroups" || !bridge.relationGroups) return null;
  const resolve = (entityId: string, fieldId: string) =>
    resolveRelationGroupsFieldTarget(entities, entityId, fieldId);
  if (depth == null || !Number.isFinite(depth)) {
    return getRelationGroupsLeafEntityId(bridge.relationGroups, resolve);
  }
  const targetDepth = Math.max(0, Math.floor(depth));
  let previous: string | null = null;
  for (let i = 0; i <= targetDepth; i += 1) {
    const level = bridge.relationGroups.levels[i];
    if (!level) return null;
    const entityId = getRelationGroupsLevelEntityId(level, previous, resolve);
    if (!entityId) return null;
    if (i === targetDepth) return entityId;
    previous = entityId;
  }
  return null;
}

export function resolveEntityRelationBridgeTarget<
  T extends Pick<Entity, "id" | "fields">,
>(
  entity: T,
  bridge: EntityField,
  entities: readonly T[],
  relationGroupsDepth?: number,
): T | null {
  if (bridge.type === "relation") {
    const targetId = getEntityRelationTargetId(bridge);
    return entities.find((item) => item.id === targetId) ?? null;
  }
  if (bridge.type === "relationGroups") {
    const targetId = resolveRelationGroupsBridgeEntityId(
      bridge,
      entities,
      relationGroupsDepth,
    );
    return targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
  }
  if (bridge.type !== "lookup") return null;
  const source = resolveEntityFieldSource(entity, bridge, entities);
  if (!source || source.field.type !== "relation") return null;
  const targetId = getEntityRelationTargetId(source.field);
  return entities.find((item) => item.id === targetId) ?? null;
}

/**
 * Valid lookup bridge: relation, configured relationGroups,
 * or a lookup that itself resolves to relation ids.
 */
export function isEntityLookupBridgeField<
  T extends Pick<Entity, "id" | "fields">,
>(entity: T, field: EntityField, entities: readonly T[]): boolean {
  if (field.type === "relation") return true;
  if (field.type === "relationGroups") {
    if (isEntityRelationGroupsConfigReady(field.relationGroups)) return true;
    return Boolean(resolveRelationGroupsBridgeEntityId(field, entities));
  }
  if (field.type !== "lookup") return false;
  const source = resolveEntityFieldSource(entity, field, entities);
  return source?.field.type === "relation";
}

/**
 * Follow a lookup that uses only relation / relationGroups bridges until a
 * non-lookup field. Used when nesting lookups without recursion through
 * `resolveEntityLookupTarget`.
 */
function resolveLookupChainLeaf<T extends Pick<Entity, "id" | "fields">>(
  entity: T,
  field: EntityField,
  entities: readonly T[],
): { entity: T; field: EntityField } | null {
  let currentEntity = entity;
  let currentField = field;
  const seen = new Set<string>();
  for (let depth = 0; depth < LOOKUP_DEPTH_LIMIT; depth += 1) {
    if (seen.has(`${currentEntity.id}:${currentField.id}`)) return null;
    seen.add(`${currentEntity.id}:${currentField.id}`);
    if (currentField.type !== "lookup") {
      return { entity: currentEntity, field: currentField };
    }
    if (!currentField.lookup) return null;
    const bridge = findField(
      currentEntity,
      currentField.lookup.relationFieldId,
    );
    // Nested lookup bridges are resolved at runtime via record cells; for
    // static target resolution the inner bridge must be relation or groups.
    if (!bridge) return null;
    const relatedId =
      bridge.type === "relation"
        ? getEntityRelationTargetId(bridge)
        : bridge.type === "relationGroups"
          ? getRelationGroupsLeafEntityId(
              bridge.relationGroups,
              (entityId, fieldId) => {
                const host = entities.find((item) => item.id === entityId);
                const source = host?.fields.find((item) => item.id === fieldId);
                return source ? getEntityRelationTargetId(source) : null;
              },
            )
          : null;
    if (!relatedId) return null;
    const related = entities.find((item) => item.id === relatedId);
    if (!related) return null;
    const leafEntity = resolveLookupViaEntity(
      related,
      currentField.lookup,
      entities,
    );
    if (!leafEntity) return null;
    const next = findField(leafEntity, currentField.lookup.targetFieldId);
    if (!next) return null;
    currentEntity = leafEntity;
    currentField = next;
  }
  return null;
}

/**
 * Entity reached by an optional via-hop (`relation` / `relationGroups`)
 * on the bridge target. Without via — the bridge target itself.
 */
function resolveLookupViaEntity<T extends Pick<Entity, "id" | "fields">>(
  bridgeTarget: T,
  lookup: NonNullable<EntityField["lookup"]>,
  entities: readonly T[],
): T | null {
  const viaFieldId = lookup.viaFieldId?.trim();
  if (!viaFieldId) return bridgeTarget;
  const viaField = findField(bridgeTarget, viaFieldId);
  if (!viaField) return null;
  if (viaField.type === "relation") {
    const targetId = getEntityRelationTargetId(viaField);
    return entities.find((item) => item.id === targetId) ?? null;
  }
  if (viaField.type === "relationGroups") {
    const targetId = resolveRelationGroupsBridgeEntityId(
      viaField,
      entities,
      lookup.viaRelationGroupsDepth,
    );
    return targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
  }
  return null;
}

function resolveLookupTargetOnBridgeEntity<
  T extends Pick<Entity, "id" | "fields">,
>(
  bridge: EntityField,
  bridgeTarget: T,
  lookup: NonNullable<EntityField["lookup"]>,
  entities: readonly T[],
): { relationField: EntityField; entity: T; field: EntityField } | null {
  const leafEntity = resolveLookupViaEntity(bridgeTarget, lookup, entities);
  if (!leafEntity) return null;
  const targetField = findField(leafEntity, lookup.targetFieldId);
  if (!targetField) return null;
  return { relationField: bridge, entity: leafEntity, field: targetField };
}

function isUsersRelationField(field: EntityField): boolean {
  return (
    isEntityRelationLikeFieldType(field.type) &&
    getEntityRelationTargetId(field) === SYSTEM_USERS_ENTITY_ID
  );
}

/** Related entity reached by a lookup bridge (before optional via-hop). */
function resolveLookupBridgeTargetEntity<
  T extends Pick<Entity, "id" | "fields">,
>(
  entity: T,
  bridge: EntityField,
  entities: readonly T[],
  relationGroupsDepth?: number,
): T | null {
  if (bridge.type === "relation" || bridge.type === "belonging") {
    const targetId = getEntityRelationTargetId(bridge);
    return entities.find((item) => item.id === targetId) ?? null;
  }
  if (bridge.type === "relationGroups") {
    const targetId = resolveRelationGroupsBridgeEntityId(
      bridge,
      entities,
      relationGroupsDepth,
    );
    return targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
  }
  if (bridge.type === "lookup") {
    const leaf = resolveLookupChainLeaf(entity, bridge, entities);
    if (!leaf || !isEntityRelationLikeFieldType(leaf.field.type)) return null;
    const targetId = getEntityRelationTargetId(leaf.field);
    return entities.find((item) => item.id === targetId) ?? null;
  }
  return null;
}

/**
 * Users relation that lookup conditions should match (via-bridge or nested
 * chain ending in a user relation, not a display attribute like «Имя»).
 */
export function resolveLookupUserRelationAnchor<
  T extends Pick<Entity, "id" | "fields">,
>(
  entity: T,
  field: Pick<EntityField, "type" | "lookup">,
  entities: readonly T[],
  depth = 0,
): { entity: T; field: EntityField } | null {
  if (field.type !== "lookup" || !field.lookup || depth >= LOOKUP_DEPTH_LIMIT) {
    return null;
  }
  const bridge = findField(entity, field.lookup.relationFieldId);
  if (!bridge) return null;
  const lookup = field.lookup;

  if (isUsersRelationField(bridge)) {
    const displayTarget = resolveEntityLookupTarget(entity, field, entities);
    if (
      displayTarget?.entity.id === SYSTEM_USERS_ENTITY_ID &&
      getEntityFieldValueKind(
        displayTarget.entity,
        displayTarget.field,
        entities,
        depth + 1,
      ) !== "relation"
    ) {
      return { entity, field: bridge };
    }
  }

  const viaFieldId = lookup.viaFieldId?.trim();
  if (viaFieldId) {
    const bridgeTarget = resolveLookupBridgeTargetEntity(
      entity,
      bridge,
      entities,
      lookup.relationGroupsDepth,
    );
    const viaField = bridgeTarget ? findField(bridgeTarget, viaFieldId) : null;
    if (viaField && isUsersRelationField(viaField)) {
      const displayTarget = resolveEntityLookupTarget(entity, field, entities);
      if (
        displayTarget?.entity.id === SYSTEM_USERS_ENTITY_ID &&
        getEntityFieldValueKind(
          displayTarget.entity,
          displayTarget.field,
          entities,
          depth + 1,
        ) !== "relation"
      ) {
        return { entity: bridgeTarget!, field: viaField };
      }
    }
  }

  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) return null;

  if (isUsersRelationField(target.field)) {
    return { entity: target.entity, field: target.field };
  }

  if (target.field.type === "lookup") {
    return resolveLookupUserRelationAnchor(
      target.entity,
      target.field,
      entities,
      depth + 1,
    );
  }

  return null;
}

/** Target entity + field of a lookup (settings and runtime). */
export function resolveEntityLookupTarget<
  T extends Pick<Entity, "id" | "fields">,
>(
  entity: T,
  field: Pick<EntityField, "type" | "lookup">,
  entities: readonly T[],
): { relationField: EntityField; entity: T; field: EntityField } | null {
  if (field.type !== "lookup" || !field.lookup) return null;
  const bridge = findField(entity, field.lookup.relationFieldId);
  if (!bridge) return null;
  const lookup = field.lookup;

  if (bridge.type === "relation") {
    const targetId = getEntityRelationTargetId(bridge);
    const target = entities.find((item) => item.id === targetId);
    if (!target) return null;
    return resolveLookupTargetOnBridgeEntity(bridge, target, lookup, entities);
  }

  // Records from a relationGroups field (chosen level or deepest).
  if (bridge.type === "relationGroups") {
    const targetId = resolveRelationGroupsBridgeEntityId(
      bridge,
      entities,
      lookup.relationGroupsDepth,
    );
    const target = targetId
      ? entities.find((item) => item.id === targetId)
      : undefined;
    if (!target) return null;
    return resolveLookupTargetOnBridgeEntity(bridge, target, lookup, entities);
  }

  // Bridge is a lookup of relation ids (e.g. «Отдел» via «Руководитель»).
  if (bridge.type === "lookup") {
    const leaf = resolveLookupChainLeaf(entity, bridge, entities);
    if (!leaf || leaf.field.type !== "relation") return null;
    const targetId = getEntityRelationTargetId(leaf.field);
    const target = entities.find((item) => item.id === targetId);
    if (!target) return null;
    return resolveLookupTargetOnBridgeEntity(bridge, target, lookup, entities);
  }

  return null;
}

/** Stored field behind a chain of lookups (the field itself otherwise). */
export function resolveEntityFieldSource<
  T extends Pick<Entity, "id" | "fields">,
>(
  entity: T,
  field: EntityField,
  entities: readonly T[],
): { entity: T; field: EntityField } | null {
  let current = { entity, field };
  for (let depth = 0; depth < LOOKUP_DEPTH_LIMIT; depth += 1) {
    if (current.field.type !== "lookup") return current;
    const target = resolveEntityLookupTarget(
      current.entity,
      current.field,
      entities,
    );
    if (!target) return null;
    current = { entity: target.entity, field: target.field };
  }
  return current.field.type === "lookup" ? null : current;
}

/**
 * True when a field has no usable value as a formula/manual source.
 * Manual-enabled computed fields count only by stored value — never recurse
 * into their formula graph (avoids circular VAT-style deadlocks).
 */
function isFieldMissingForManualSource(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  fieldId: string,
  depth: number,
): boolean {
  if (depth > 8) return true;
  const ref = findField(entity, fieldId);
  if (!ref) return true;
  if (isEntityFieldManualInputEnabled(ref)) {
    return !(record.values[ref.id] ?? "").trim();
  }
  if (ref.type === "formula") {
    return isFormulaAutoSourceEmpty(ctx, entity, record, ref, depth + 1);
  }
  if (isEntityComputedFieldType(ref.type)) {
    return isEntityComputedAutoValueEmpty(ctx, entity, record, ref);
  }
  return !(record.values[ref.id] ?? "").trim();
}

/**
 * Formula arithmetic coerces empty operands to 0, so a numeric result alone
 * does not mean sources were filled. Auto value is incomplete when a source
 * on the *evaluated* path is empty (e.g. «Ставка НДС» = 22 but amounts blank
 * must not count as a real «0 ₽» / block manual input).
 *
 * IF/COALESCE unused branches may stay blank on purpose — e.g. dept line
 * «Стоимость» = IF(тип = «Часы»; часы × ставка; сумма).
 */
function isFormulaAutoSourceEmpty(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  depth = 0,
): boolean {
  const expression = field.formula?.expression ?? "";
  if (!expression.trim()) return true;
  return areFormulaActiveSourcesIncomplete(
    expression,
    (fieldId) =>
      isFieldMissingForManualSource(ctx, entity, record, fieldId, depth),
    (fieldId) => {
      const ref = findField(entity, fieldId);
      return ref ? getRecordFieldFormulaValue(ctx, entity, record, ref) : null;
    },
    ctx.today,
  );
}

/**
 * True when the derived auto value is empty (manual fallback may apply).
 * Does not consider a stored manual override on `field` itself.
 */
export function isEntityComputedAutoValueEmpty(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): boolean {
  if (shouldUseServerCell(ctx, field)) {
    const val = readServerCell(ctx, record, field);
    if (val == null) return true;
    return typeof val === "string" ? val.trim().length === 0 : false;
  }
  switch (field.type) {
    case "lookup": {
      const parts = resolveRecordFieldCells(ctx, entity, record, field)
        .map((cell) =>
          formatRecordFieldValue(ctx, cell.entity, cell.record, cell.field),
        )
        .filter((value) => value && value !== "—");
      if (parts.length > 0) return false;
      return (
        lookupStoredFallbackField(entity, record, field, ctx.entities ?? []) ==
        null
      );
    }
    case "formula":
      return isFormulaAutoSourceEmpty(ctx, entity, record, field);
    case "rollup":
      return getRollupResult(ctx, record, field) == null;
    case "timeHours":
      return (
        sumRecordCombinedTimeHours(entity, record.id, ctx.entities) == null
      );
    case "relatedTimeHours":
      return getRelatedTimeHoursResult(ctx, entity, record, field) == null;
    case "numberSum": {
      const ids = normalizeEntitySumFieldIds(field.sumFieldIds);
      return !ids.some((id) => (record.values[id] ?? "").trim().length > 0);
    }
    default:
      return true;
  }
}

function formatNumberForSoftFill(
  value: number,
  decimals: EntityNumberDecimals | undefined,
): string {
  const digits = normalizeEntityNumberDecimals(decimals);
  let rounded: number;
  try {
    rounded = PreciseDecimal.from(value).toRoundedNumber(digits);
  } catch {
    const factor = 10 ** digits;
    rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  }
  if (Object.is(rounded, -0)) rounded = 0;
  if (digits === 0) return String(Math.trunc(rounded));
  const fixed = rounded.toFixed(digits);
  return fixed.replace(".", ",").replace(/,?0+$/, "").replace(/,$/, "") || "0";
}

/** Allow-manual formula fields other than `keepFieldId` (for last-edit soft-fill). */
export function clearSiblingAllowManualFormulaValues(
  entity: Entity,
  values: Record<string, string>,
  keepFieldId: string,
): Record<string, string> {
  const scheduleIds = getEntityScheduleFieldIds(entity);
  const keepIsSchedule = scheduleIds?.has(keepFieldId) ?? false;
  let next = values;
  for (const field of entity.fields) {
    if (field.id === keepFieldId) continue;
    if (field.type !== "formula" || !isEntityFieldManualInputEnabled(field)) {
      continue;
    }
    // Start ↔ duration ↔ end stay linked; clearing would break reverse sync.
    if (keepIsSchedule && scheduleIds?.has(field.id)) continue;
    if (!(next[field.id] ?? "").trim()) continue;
    if (next === values) next = { ...values };
    next[field.id] = "";
  }
  return next;
}

/**
 * Iteratively fill empty allow-manual formula fields from each other and from
 * user-entered anchors (e.g. VAT: enter «С НДС» → soft-fill «НДС» / «Без НДС»).
 * Keys are fields that received a computed value (not the locked anchor).
 *
 * `anchorFieldId` — last manually edited allow-manual formula; only it stays
 * locked so a later edit of a sibling can recompute the earlier one.
 * Without an anchor, every non-empty allow-manual formula stays locked
 * (existing records until the user edits one).
 */
export function computeAllowManualFormulaSoftFill(input: {
  ctx: EntityValueContext;
  entity: Entity;
  values: Record<string, string | undefined>;
  recordId: string;
  anchorFieldId?: string | null;
}): Record<string, string> {
  // Schedule trio (start / duration / end) is owned by applyEntityScheduleFieldSync.
  // Soft-filling those formulas would overwrite reverse sync (end → duration).
  const scheduleIds = getEntityScheduleFieldIds(input.entity);
  const manualFormulaFields = input.entity.fields.filter(
    (field) =>
      field.type === "formula" &&
      isEntityFieldManualInputEnabled(field) &&
      !scheduleIds?.has(field.id),
  );
  // Date-returning formulas (even without «ручной ввод») must soft-fill so
  // the ISO date is persisted on save — live display alone does not store it.
  // Prefer declared `resultType: "date"`; also soft-fill when live result is ISO
  // (legacy formulas without resultType).
  const dateFormulaFields = input.entity.fields.filter(
    (field) =>
      field.type === "formula" &&
      !isEntityFieldManualInputEnabled(field) &&
      !scheduleIds?.has(field.id) &&
      (isEntityFormulaDateField(field) || field.formula?.resultType == null),
  );

  if (manualFormulaFields.length === 0 && dateFormulaFields.length === 0) {
    return {};
  }

  const formulaIds = new Set(manualFormulaFields.map((field) => field.id));
  const anchorId =
    input.anchorFieldId && formulaIds.has(input.anchorFieldId)
      ? input.anchorFieldId
      : null;
  const anchorLocked =
    anchorId != null && (input.values[anchorId] ?? "").trim().length > 0;

  const userLocked = new Set<string>();
  if (anchorLocked && anchorId) {
    userLocked.add(anchorId);
  } else {
    for (const field of manualFormulaFields) {
      if ((input.values[field.id] ?? "").trim().length > 0) {
        userLocked.add(field.id);
      }
    }
  }

  const working: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.values)) {
    if (value != null) working[key] = value;
  }

  // Keep full floating precision during fixed-point iterations so cyclic
  // formulas (e.g. VAT 22%: net = gross - vat, vat = net * 0.22) converge to
  // the exact mathematical solution (`gross * 0.22 / 1.22`) instead of
  // oscillating by ±0.01 due to premature per-round rounding.
  const numericSolutions = new Map<string, number>();

  for (let round = 0; round < 60; round += 1) {
    let changed = false;
    const roundCtx = getEntityPreviewValueContext(input.ctx);
    for (const field of manualFormulaFields) {
      if (userLocked.has(field.id)) continue;
      const draft = createEntityDraftRecord(working, input.recordId);
      const raw = getFormulaResult(roundCtx, input.entity, draft, field);
      if (isEntityFormulaDateField(field)) {
        if (typeof raw !== "string") continue;
        const date = extractIsoDate(raw);
        if (!date) continue;
        if ((working[field.id] ?? "") === date) continue;
        working[field.id] = date;
        changed = true;
        continue;
      }
      if (typeof raw === "string") {
        const date = extractIsoDate(raw);
        if (date) {
          if ((working[field.id] ?? "") === date) continue;
          working[field.id] = date;
          changed = true;
          continue;
        }
      }
      const numeric =
        typeof raw === "number"
          ? raw
          : typeof raw === "boolean"
            ? raw
              ? 1
              : 0
            : null;
      if (numeric == null || !Number.isFinite(numeric)) continue;
      // Empty operands coerce to 0 in evaluateFormula — do not soft-fill that.
      if (
        numeric === 0 &&
        isFormulaAutoSourceEmpty(roundCtx, input.entity, draft, field)
      ) {
        continue;
      }
      const prevNumeric = numericSolutions.get(field.id);
      if (prevNumeric != null && Math.abs(prevNumeric - numeric) <= 1e-11) {
        continue;
      }
      numericSolutions.set(field.id, numeric);
      // Plain decimal string (no scientific notation) so parseEntityDecimal
      // always reads full intermediate precision cleanly.
      working[field.id] = numeric.toFixed(12);
      changed = true;
    }
    for (const field of dateFormulaFields) {
      const draft = createEntityDraftRecord(working, input.recordId);
      const raw = getFormulaResult(roundCtx, input.entity, draft, field);
      if (typeof raw !== "string") continue;
      const date = extractIsoDate(raw);
      if (!date) continue;
      if ((working[field.id] ?? "") === date) continue;
      working[field.id] = date;
      changed = true;
    }
    if (!changed) break;
  }

  const soft: Record<string, string> = {};
  const finalWorking: Record<string, string> = { ...working };
  for (const field of manualFormulaFields) {
    if (userLocked.has(field.id)) continue;
    const solved = numericSolutions.get(field.id);
    if (solved != null) {
      const formatted = formatNumberForSoftFill(
        solved,
        field.formula?.decimals,
      );
      soft[field.id] = formatted;
      finalWorking[field.id] = formatted;
      continue;
    }
    const next = (working[field.id] ?? "").trim();
    if (!next) continue;
    soft[field.id] = next;
    finalWorking[field.id] = next;
  }

  // Reconcile half-cent rounding ties: if a non-anchor manual formula directly
  // references the locked anchor (e.g. `net = gross - vat` when both exact
  // halves end in `.xx5`), re-evaluate it once from the rounded siblings so
  // `net + vat === gross` to the last kopeck.
  if (anchorLocked && anchorId && numericSolutions.size > 1) {
    const reconcileCtx = getEntityPreviewValueContext(input.ctx);
    const finalDraft = createEntityDraftRecord(finalWorking, input.recordId);
    for (const field of manualFormulaFields) {
      if (userLocked.has(field.id)) continue;
      if (!numericSolutions.has(field.id)) continue;
      const expr = field.formula?.expression ?? "";
      if (!expr.includes(`{{${anchorId}}}`)) continue;
      const raw = getFormulaResult(
        reconcileCtx,
        input.entity,
        finalDraft,
        field,
      );
      if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
      const reconciled = formatNumberForSoftFill(raw, field.formula?.decimals);
      soft[field.id] = reconciled;
      finalWorking[field.id] = reconciled;
    }
  }

  for (const field of dateFormulaFields) {
    const next = (working[field.id] ?? "").trim();
    if (!next) continue;
    soft[field.id] = next;
  }
  return soft;
}

/**
 * Editable stand-in for a computed field when manual input is allowed and
 * the auto value is empty. Stores under the computed field’s id.
 *
 * Schedule trio formulas (start / duration / end) are always editable so
 * bidirectional sync works even without «Возможен ручной ввод».
 */
export function resolveEntityComputedManualEditField(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): EntityField | null {
  const schedule = resolveEntityScheduleFields(entity);
  const isScheduleOwned =
    schedule != null &&
    (field.id === schedule.startField.id ||
      field.id === schedule.durationField.id ||
      field.id === schedule.endField.id);
  if (!isEntityFieldManualInputEnabled(field) && !isScheduleOwned) return null;

  if (
    field.type === "formula" ||
    field.type === "rollup" ||
    field.type === "numberSum" ||
    field.type === "timeHours" ||
    field.type === "relatedTimeHours"
  ) {
    const isScheduleDateFormula =
      field.type === "formula" &&
      (schedule?.endField.id === field.id ||
        schedule?.startField.id === field.id);
    if (
      field.type === "formula" &&
      (isEntityFormulaDateField(field) || isScheduleDateFormula)
    ) {
      return {
        ...field,
        type: "datetime",
        formula: undefined,
        rollup: undefined,
        lookup: undefined,
        allowManualInput: undefined,
        sumFieldIds: [],
        datetimeWithTime: false,
        deadline: undefined,
        datetimeRestrictions: undefined,
        numberDisplay: undefined,
        numberSignColor: undefined,
        unitSuffix: null,
        includeInTotal: false,
      };
    }
    const decimals =
      field.type === "formula"
        ? normalizeEntityNumberDecimals(field.formula?.decimals)
        : field.type === "rollup"
          ? normalizeEntityNumberDecimals(field.rollup?.decimals)
          : normalizeEntityNumberDecimals(field.decimals);
    return {
      ...field,
      type: "number",
      formula: undefined,
      rollup: undefined,
      lookup: undefined,
      allowManualInput: undefined,
      sumFieldIds: [],
      decimals,
      numberDisplay: undefined,
    };
  }

  if (field.type !== "lookup") return null;
  return resolveEntityLookupStoredEditField(entity, field, entities);
}

/**
 * Stand-in that reads a lookup slot stored on the host record.
 * Used for manual overrides and for copied values when the live lookup
 * cannot resolve (related records missing from the value context).
 */
export function resolveEntityLookupStoredEditField(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): EntityField | null {
  if (field.type !== "lookup") return null;
  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) {
    return {
      ...field,
      type: "text",
      formula: undefined,
      rollup: undefined,
      lookup: undefined,
      allowManualInput: undefined,
    };
  }
  return {
    ...target.field,
    id: field.id,
    name: field.name,
    hint: field.hint,
    group: field.group,
    tabId: field.tabId,
    required: field.required,
    locked: false,
    systemKey: null,
    showInTable: field.showInTable,
    showInFilters: field.showInFilters,
    showOnRecord: field.showOnRecord,
    showOnCreate: field.showOnCreate,
    visibilityConditions: field.visibilityConditions,
    includeInTotal: false,
    tableOrder: field.tableOrder,
    tableWidthPercent: field.tableWidthPercent,
    formula: undefined,
    rollup: undefined,
    lookup: undefined,
    allowManualInput: undefined,
    defaultValue: undefined,
    colSpan: field.colSpan,
    rowSpan: field.rowSpan,
  };
}

function lookupStoredFallbackField(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  entities: readonly Entity[],
): EntityField | null {
  if (field.type !== "lookup") return null;
  if (!(record.values[field.id] ?? "").trim()) return null;
  return resolveEntityLookupStoredEditField(entity, field, entities);
}

/** Value family (lookups take the family of their target field). */
export function getEntityFieldValueKind(
  entity: Pick<Entity, "id" | "fields">,
  field: EntityField,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">>,
  depth = 0,
): EntityValueKind {
  switch (field.type) {
    case "list":
      return "list";
    case "relation":
    case "belonging":
      return "relation";
    case "relationGroups":
      // Conditions / filters treat nested sets as relation ids (leaf level).
      return "relation";
    case "boolean":
      return "boolean";
    case "number":
    case "numberSum":
    case "rollup":
    case "timeHours":
    case "relatedTimeHours":
    case "daysCount":
      return "number";
    case "formula": {
      const resultType = getEntityFormulaResultType(field);
      if (resultType === "date") return "date";
      if (resultType === "text") return "text";
      return "number";
    }
    case "datetime":
      return "date";
    case "period":
      return "date";
    case "time":
      return "text";
    case "lookup": {
      if (depth >= LOOKUP_DEPTH_LIMIT) return "text";
      if (resolveLookupUserRelationAnchor(entity, field, entities, depth)) {
        return "relation";
      }
      const target = resolveEntityLookupTarget(entity, field, entities);
      return target
        ? getEntityFieldValueKind(
            target.entity,
            target.field,
            entities,
            depth + 1,
          )
        : "text";
    }
    default:
      return "text";
  }
}

/**
 * Related record ids for a lookup bridge: stored on a relation, nested ids
 * from relationGroups, or pulled from a relation-valued lookup (so nested
 * lookups work when the bridge is hidden on create and never written).
 */
function getLookupBridgeRelationIds(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  bridge: EntityField,
  depth: number,
  relationGroupsDepth?: number,
): string[] {
  if (bridge.type === "relation") {
    return parseEntityRelationIds(record.values[bridge.id]);
  }
  if (bridge.type === "relationGroups") {
    const nodes = parseEntityRelationGroups(record.values[bridge.id]);
    if (relationGroupsDepth != null && Number.isFinite(relationGroupsDepth)) {
      return collectRelationGroupsIdsAtDepth(
        nodes,
        Math.max(0, Math.floor(relationGroupsDepth)),
      );
    }
    return collectRelationGroupsLeafIds(nodes);
  }
  if (bridge.type !== "lookup") return [];
  return [
    ...new Set(
      resolveRecordFieldCells(ctx, entity, record, bridge, depth + 1).flatMap(
        (cell) =>
          cell.field.type === "relation"
            ? parseEntityRelationIds(cell.record.values[cell.field.id])
            : [],
      ),
    ),
  ];
}

/** Record ids from a via-hop field on a bridge-target record. */
function getLookupViaRecordIds(
  viaField: EntityField,
  values: Record<string, string>,
  viaRelationGroupsDepth?: number,
): string[] {
  if (viaField.type === "relation") {
    return parseEntityRelationIds(values[viaField.id]);
  }
  if (viaField.type === "relationGroups") {
    const nodes = parseEntityRelationGroups(values[viaField.id]);
    if (
      viaRelationGroupsDepth != null &&
      Number.isFinite(viaRelationGroupsDepth)
    ) {
      return collectRelationGroupsIdsAtDepth(
        nodes,
        Math.max(0, Math.floor(viaRelationGroupsDepth)),
      );
    }
    return collectRelationGroupsLeafIds(nodes);
  }
  return [];
}

/** Cells that hold the value of `field` for `record` (one for plain fields). */
export function resolveRecordFieldCells(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  depth = 0,
): EntityFieldCell[] {
  if (field.type !== "lookup") return [{ entity, record, field }];
  if (depth >= LOOKUP_DEPTH_LIMIT) return [];
  const target = resolveEntityLookupTarget(entity, field, ctx.entities);
  if (!target) return [];
  const bridgeRecords = getLookupBridgeRelationIds(
    ctx,
    entity,
    record,
    target.relationField,
    depth,
    field.lookup?.relationGroupsDepth,
  );
  const viaFieldId = field.lookup?.viaFieldId?.trim();
  if (!viaFieldId) {
    return bridgeRecords.flatMap((recordId) => {
      const ref = ctx.recordById.get(recordId);
      if (!ref || ref.entity.id !== target.entity.id) return [];
      return resolveRecordFieldCells(
        ctx,
        ref.entity,
        ref.record,
        target.field,
        depth + 1,
      );
    });
  }

  return bridgeRecords.flatMap((recordId) => {
    const bridgeRef = ctx.recordById.get(recordId);
    if (!bridgeRef) return [];
    const viaField = findField(bridgeRef.entity, viaFieldId);
    if (!viaField) return [];
    return getLookupViaRecordIds(
      viaField,
      bridgeRef.record.values,
      field.lookup?.viaRelationGroupsDepth,
    ).flatMap((viaId) => {
      const viaRef = ctx.recordById.get(viaId);
      if (!viaRef || viaRef.entity.id !== target.entity.id) return [];
      return resolveRecordFieldCells(
        ctx,
        viaRef.entity,
        viaRef.record,
        target.field,
        depth + 1,
      );
    });
  });
}

function sumOrNull(values: Array<number | null>): number | null {
  const numbers = values.filter((value): value is number => value != null);
  if (numbers.length === 0) return null;
  return numbers.reduce((sum, value) => sum + value, 0);
}

/**
 * Calendar `YYYY-MM-DD` for date-valued fields (datetime, date formula,
 * lookup→date, period start). `null` when empty / not a date kind.
 */
export function getRecordFieldIsoDate(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string | null {
  if (getEntityFieldValueKind(entity, field, ctx.entities) !== "date") {
    return null;
  }
  if (field.type === "period") {
    return parseEntityPeriod(record.values[field.id])?.start ?? null;
  }
  const value = getRecordFieldFormulaValue(ctx, entity, record, field);
  return typeof value === "string" ? extractIsoDate(value) : null;
}

/** Numeric value for totals, sorting, rollups and formulas (`null` — empty). */
export function getRecordFieldNumber(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): number | null {
  if (shouldUseServerCell(ctx, field)) {
    if (
      field.type === "formula" &&
      (isEntityFormulaDateField(field) || isEntityFormulaTextField(field))
    ) {
      return null;
    }
    const value = readServerCell(ctx, record, field);
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : null;
    }
    if (typeof value === "boolean") return value ? 1 : 0;
    return null;
  }
  switch (field.type) {
    case "number":
    case "text": {
      if (isEntityDaysCountField(field)) {
        const parsed = parseEntityDaysCount(record.values[field.id]);
        return parsed ? parsed.days : null;
      }
      if (field.type !== "number") return null;
      const raw = record.values[field.id] ?? "";
      if (raw.trim().startsWith("{")) {
        const parsed = parseEntityDaysCount(raw);
        if (parsed) return parsed.days;
      }
      const value = parseEntityDecimal(raw);
      return Number.isFinite(value) ? value : null;
    }
    case "daysCount": {
      const parsed = parseEntityDaysCount(record.values[field.id]);
      return parsed ? parsed.days : null;
    }
    case "numberSum": {
      const ids = normalizeEntitySumFieldIds(field.sumFieldIds);
      const hasAny = ids.some(
        (id) => (record.values[id] ?? "").trim().length > 0,
      );
      if (hasAny) {
        const value = getEntityFieldNumericValue(field, record.values);
        return Number.isFinite(value) ? value : null;
      }
      return readManualNumberFallback(field, record);
    }
    case "formula":
      if (isEntityFormulaDateField(field) || isEntityFormulaTextField(field)) {
        return null;
      }
      return resolveFormulaNumber(ctx, entity, record, field);
    case "rollup": {
      const rolled = getRollupResult(ctx, record, field);
      if (rolled != null) return rolled;
      return readManualNumberFallback(field, record);
    }
    case "timeHours": {
      const hours = sumRecordCombinedTimeHours(entity, record.id, ctx.entities);
      if (hours != null) return hours;
      return readManualNumberFallback(field, record);
    }
    case "relatedTimeHours": {
      const hours = getRelatedTimeHoursResult(ctx, entity, record, field);
      if (hours != null) return hours;
      return readManualNumberFallback(field, record);
    }
    case "lookup": {
      const fromCells = sumOrNull(
        resolveRecordFieldCells(ctx, entity, record, field).map((cell) =>
          getRecordFieldNumber(ctx, cell.entity, cell.record, cell.field),
        ),
      );
      if (fromCells != null) return fromCells;
      const storedField = lookupStoredFallbackField(
        entity,
        record,
        field,
        ctx.entities ?? [],
      );
      if (storedField) {
        return getRecordFieldNumber(ctx, entity, record, storedField);
      }
      return readManualNumberFallback(field, record);
    }
    case "boolean":
      return record.values[field.id] === "true" ? 1 : 0;
    default:
      return null;
  }
}

/** Option / record ids stored by list, relation (and their lookups). */
export function getRecordFieldIds(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string[] {
  if (field.type === "list") {
    if (isEntityComputedListField(field)) {
      const optionId = getEntityComputedListOptionId(
        ctx,
        entity,
        record,
        field,
      );
      return optionId ? [optionId] : [];
    }
    return parseEntityListValueIds(record.values[field.id]);
  }
  if (field.type === "relation" || field.type === "belonging") {
    return parseEntityRelationIds(record.values[field.id]);
  }
  if (field.type === "relationGroups") {
    return collectRelationGroupsLeafIds(
      parseEntityRelationGroups(record.values[field.id]),
    );
  }
  if (field.type === "lookup") {
    if (ctx.serverCells || ctx.serverCellIds) {
      const ids = ctx.serverCellIds?.get(record.id)?.get(field.id);
      return ids ? [...ids] : [];
    }
    const entities = ctx.entities ?? [];
    const lookup = field.lookup;
    if (lookup) {
      const bridge = findField(entity, lookup.relationFieldId);
      if (bridge) {
        const resolved = resolveEntityLookupTarget(entity, field, entities);
        const displayOnUsers =
          resolved?.entity.id === SYSTEM_USERS_ENTITY_ID &&
          getEntityFieldValueKind(resolved.entity, resolved.field, entities) !==
            "relation";

        const viaFieldId = lookup.viaFieldId?.trim();
        if (viaFieldId && displayOnUsers) {
          const bridgeTarget = resolveLookupBridgeTargetEntity(
            entity,
            bridge,
            entities,
            lookup.relationGroupsDepth,
          );
          const viaField = bridgeTarget
            ? findField(bridgeTarget, viaFieldId)
            : null;
          if (viaField && isUsersRelationField(viaField)) {
            const bridgeField = resolved.relationField ?? bridge;
            const bridgeRecords = getLookupBridgeRelationIds(
              ctx,
              entity,
              record,
              bridgeField,
              0,
              lookup.relationGroupsDepth,
            );
            const viaIds = bridgeRecords.flatMap((recordId) => {
              const bridgeRef = ctx.recordById.get(recordId);
              if (!bridgeRef || bridgeRef.entity.id !== bridgeTarget!.id) {
                return [];
              }
              return getLookupViaRecordIds(
                viaField,
                bridgeRef.record.values,
                lookup.viaRelationGroupsDepth,
              );
            });
            if (viaIds.length > 0) {
              return [...new Set(viaIds)];
            }
          }
        }

        if (!viaFieldId && displayOnUsers && isUsersRelationField(bridge)) {
          const directIds = parseEntityRelationIds(record.values[bridge.id]);
          if (directIds.length > 0) return directIds;
        }
      }
    }
    const fromCells = [
      ...new Set(
        resolveRecordFieldCells(ctx, entity, record, field).flatMap((cell) => {
          const nested = getRecordFieldIds(
            ctx,
            cell.entity,
            cell.record,
            cell.field,
          );
          if (nested.length > 0) return nested;
          // Lookup landed on a scalar of a related record (e.g. department
          // name via manager) — match/filter by that related record's id.
          if (cell.entity.id !== entity.id && cell.record.id.trim()) {
            return [cell.record.id.trim()];
          }
          return [];
        }),
      ),
    ];
    if (fromCells.length > 0) return fromCells;
    const storedField = lookupStoredFallbackField(
      entity,
      record,
      field,
      ctx.entities ?? [],
    );
    if (storedField) {
      return getRecordFieldIds(ctx, entity, record, storedField);
    }
    if (!isEntityFieldManualInputEnabled(field)) return [];
    const editField = resolveEntityComputedManualEditField(
      entity,
      field,
      ctx.entities ?? [],
    );
    if (!editField) return [];
    return getRecordFieldIds(ctx, entity, record, editField);
  }
  return [];
}

function readStoredNumberRaw(
  field: EntityField,
  record: EntityRecord,
): number | null {
  const raw = (record.values[field.id] ?? "").trim();
  if (!raw) return null;
  const value = parseEntityDecimal(raw);
  return value == null || !Number.isFinite(value) ? null : value;
}

function readManualNumberFallback(
  field: EntityField,
  record: EntityRecord,
): number | null {
  if (!isEntityFieldManualInputEnabled(field)) return null;
  return readStoredNumberRaw(field, record);
}

/**
 * Formula arithmetic coerces blank operands to 0. Treat that as empty so it
 * does not hide a stored amount (allow-manual or leftover from a number field).
 */
function resolveFormulaNumber(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): number | null {
  const stored = readManualNumberFallback(field, record);
  if (stored != null) return stored;

  const value = getFormulaResult(ctx, entity, record, field);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") {
    // Empty operands coerce to 0 in evaluateFormula — e.g. amount − blank cost
    // becomes the full amount. Treat incomplete sources as empty unless a
    // manual override is stored on the formula field itself.
    if (isFormulaAutoSourceEmpty(ctx, entity, record, field)) {
      return readStoredNumberRaw(field, record);
    }
    return value;
  }
  return readStoredNumberRaw(field, record);
}

function formatManualNumberDisplay(
  field: EntityField,
  record: EntityRecord,
  decimals: EntityNumberDecimals | undefined,
): string {
  const value = readManualNumberFallback(field, record);
  if (value == null) return "—";
  return formatEntityComputedNumber(
    value,
    normalizeEntityNumberDecimals(decimals),
    field.unitSuffix,
  );
}

function getRelationLabel(
  ctx: EntityValueContext,
  field: EntityField,
  recordId: string,
): string | null {
  const target = ctx.entityById.get(getEntityRelationTargetId(field) ?? "");
  return target
    ? resolveRelationRecordLabel(target, recordId, undefined, ctx)
    : null;
}

/** Resolve a formula field as an operand (preserves date results). */
function resolveFormulaOperandValue(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): FormulaValue {
  if (isEntityFormulaTextField(field)) {
    const live = getFormulaResult(ctx, entity, record, field);
    return typeof live === "string" && live.trim() ? live.trim() : null;
  }
  if (isEntityFormulaDateField(field)) {
    const live = getFormulaResult(ctx, entity, record, field);
    if (typeof live === "string") {
      const date = extractIsoDate(live);
      if (date) return date;
    }
    const stored = extractIsoDate(record.values[field.id]);
    if (stored) return stored;
    return null;
  }
  return resolveFormulaNumber(ctx, entity, record, field);
}

/** Value of a field as a formula operand. */
export function getRecordFieldFormulaValue(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): FormulaValue {
  if (shouldUseServerCell(ctx, field)) {
    return readServerCell(ctx, record, field);
  }
  switch (field.type) {
    case "number":
    case "numberSum":
    case "rollup":
    case "timeHours":
    case "relatedTimeHours":
    case "daysCount":
      return getRecordFieldNumber(ctx, entity, record, field);
    case "formula":
      return resolveFormulaOperandValue(ctx, entity, record, field);
    case "boolean":
      return record.values[field.id] === "true";
    case "datetime":
      return coerceEntityDatetimeDate(record.values[field.id]);
    case "period": {
      const period = parseEntityPeriod(record.values[field.id]);
      return period ? `${period.start}/${period.end}` : null;
    }
    case "time": {
      const raw = (record.values[field.id] ?? "").trim();
      return /^([01]?\d|2[0-3]):[0-5]\d$/.test(raw) ? raw : null;
    }
    case "list": {
      if (isEntityComputedListField(field)) {
        const optionId = getEntityComputedListOptionId(
          ctx,
          entity,
          record,
          field,
        );
        if (!optionId) return null;
        return (
          getEntityListOption(
            resolveEntityListFieldOptions(field, ctx.entities),
            optionId,
          )?.name ?? null
        );
      }
      const option = getEntityListOptions(
        resolveEntityListFieldOptions(field, ctx.entities),
        record.values[field.id],
      )[0];
      return option?.name ?? null;
    }
    case "relation":
    case "belonging": {
      const id = parseEntityRelationIds(record.values[field.id])[0];
      return id ? getRelationLabel(ctx, field, id) : null;
    }
    case "lookup": {
      const cells = resolveRecordFieldCells(ctx, entity, record, field);
      if (cells.length > 0) {
        if (getEntityFieldValueKind(entity, field, ctx.entities) === "number") {
          return sumOrNull(
            cells.map((cell) =>
              getRecordFieldNumber(ctx, cell.entity, cell.record, cell.field),
            ),
          );
        }
        const first = cells[0];
        return first
          ? getRecordFieldFormulaValue(
              ctx,
              first.entity,
              first.record,
              first.field,
            )
          : null;
      }
      const storedField = lookupStoredFallbackField(
        entity,
        record,
        field,
        ctx.entities ?? [],
      );
      if (storedField) {
        return getRecordFieldFormulaValue(ctx, entity, record, storedField);
      }
      if (!isEntityFieldManualInputEnabled(field)) return null;
      const editField = resolveEntityComputedManualEditField(
        entity,
        field,
        ctx.entities ?? [],
      );
      return editField
        ? getRecordFieldFormulaValue(ctx, entity, record, editField)
        : null;
    }
    case "dependencies":
    case "relationGroups":
    case "file":
      return null;
    default: {
      const raw = (record.values[field.id] ?? "").trim();
      return raw || null;
    }
  }
}

function withCycleGuard<T>(
  ctx: EntityValueContext,
  cache: Map<string, T>,
  key: string,
  fallback: T,
  compute: () => T,
): T {
  if (cache.has(key)) return cache.get(key)!;
  if (ctx.pending.has(key)) return fallback;
  ctx.pending.add(key);
  try {
    const value = compute();
    cache.set(key, value);
    return value;
  } finally {
    ctx.pending.delete(key);
  }
}

function roundComputed(value: FormulaValue): FormulaValue {
  if (typeof value !== "number") return value;
  return Math.round(value * 1e8) / 1e8;
}

function findFormulaRefField(
  ctx: EntityValueContext,
  entity: Entity,
  fieldId: string,
): EntityField | null {
  return (
    findField(entity, fieldId) ??
    findField(ctx.entityById.get(entity.id) ?? entity, fieldId)
  );
}

function evaluateRecordFormula(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  expression: string,
): FormulaValue {
  if (!expression) return null;
  const keepDatetimeTime = formulaExpressionUsesDuration(expression);
  return roundComputed(
    evaluateFormula(
      expression,
      (fieldId) => {
        const ref = findFormulaRefField(ctx, entity, fieldId);
        if (!ref) return null;
        if (keepDatetimeTime && ref.type === "datetime") {
          const stamp = coerceEntityDatetimeStoredValue(
            record.values[ref.id],
          ).trim();
          return stamp || null;
        }
        return getRecordFieldFormulaValue(ctx, entity, record, ref);
      },
      ctx.today,
    ),
  );
}

/** Option id of a formula-driven list field, matched by the formula text. */
export function getEntityComputedListOptionId(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string | null {
  if (!isEntityComputedListField(field)) return null;
  const live = evaluateRecordFormula(
    ctx,
    entity,
    record,
    field.formula?.expression ?? "",
  );
  const name = typeof live === "string" ? live.trim() : "";
  if (!name) return null;
  const wanted = name.toLocaleLowerCase("ru");
  return (
    resolveEntityListFieldOptions(field, ctx.entities).find(
      (option) => option.name.trim().toLocaleLowerCase("ru") === wanted,
    )?.id ?? null
  );
}

export function getFormulaResult(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): FormulaValue {
  return withCycleGuard(
    ctx,
    ctx.formulaCache,
    `${record.id}:${field.id}`,
    null,
    () =>
      evaluateRecordFormula(
        ctx,
        entity,
        record,
        field.formula?.expression ?? "",
      ),
  );
}

function getRollupResult(
  ctx: EntityValueContext,
  record: EntityRecord,
  field: EntityField,
): number | null {
  return withCycleGuard(
    ctx,
    ctx.rollupCache,
    `${record.id}:${field.id}`,
    null,
    () => {
      const config = field.rollup;
      if (!config) return null;
      const source = ctx.entityById.get(config.sourceEntityId);
      const linkField = source ? findField(source, config.linkFieldId) : null;
      if (!source || !linkField || linkField.type !== "relation") return null;

      const children = getEntityLinkedRecords(
        ctx,
        source.id,
        linkField.id,
        record.id,
      ).filter((child) =>
        matchesEntityConditions(ctx, source, child, config.conditions),
      );

      if (config.aggregation === "count") return children.length;

      if (
        config.aggregation === "countFinal" ||
        config.aggregation === "percentFinal"
      ) {
        const listField = findField(source, config.valueFieldId);
        if (!listField || listField.type !== "list") return null;
        const options = resolveEntityListFieldOptions(listField, ctx.entities);
        const done = children.filter((child) =>
          isEntityListOptionFinal(
            getEntityListOption(options, child.values[listField.id]),
          ),
        ).length;
        if (config.aggregation === "countFinal") return done;
        return children.length > 0
          ? (roundComputed((done / children.length) * 100) as number)
          : null;
      }

      const valueField = findField(source, config.valueFieldId);
      if (!valueField) return null;
      const numbers = children
        .map((child) => getRecordFieldNumber(ctx, source, child, valueField))
        .filter((value): value is number => value != null);
      if (config.aggregation === "sum") {
        return roundComputed(
          numbers.reduce((sum, value) => sum + value, 0),
        ) as number;
      }
      if (numbers.length === 0) return null;
      if (config.aggregation === "min") return Math.min(...numbers);
      if (config.aggregation === "max") return Math.max(...numbers);
      return roundComputed(
        numbers.reduce((sum, value) => sum + value, 0) / numbers.length,
      ) as number;
    },
  );
}

function sumTimeHoursForRelatedIds(
  target: Entity,
  relatedIds: string[],
  entities: readonly Entity[],
): number | null {
  if (relatedIds.length === 0) return 0;
  let sum = 0;
  let sawTracking = false;
  for (const relatedId of relatedIds) {
    const hours = sumRecordTimeHours(target, relatedId, entities);
    if (hours == null) continue;
    sawTracking = true;
    sum += hours;
  }
  if (!sawTracking) return null;
  return Math.round(sum * 100) / 100;
}

/**
 * Sum of «Учёт времени» hours for related records:
 * - relation — forward link ids on this record
 * - tab — children from an entity tab (`parentLinkFieldId`)
 * Empty set → `0`; target has no time tracking → `null`.
 */
function getRelatedTimeHoursResult(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): number | null {
  return withCycleGuard(
    ctx,
    ctx.rollupCache,
    `relatedTimeHours:${record.id}:${field.id}`,
    null,
    () => {
      const config = field.relatedTimeHours;
      if (!config) return null;

      if (config.source === "tab") {
        const tab = entity.tabs.find((item) => item.id === config.tabId);
        if (!tab || tab.kind !== "entity") return null;
        const linkedEntityId = tab.linkedEntityId?.trim() || null;
        const target = linkedEntityId
          ? ctx.entityById.get(linkedEntityId)
          : null;
        if (!target) return null;
        const linkFieldId = resolveEntityTabParentLinkFieldId(
          tab,
          target,
          entity.id,
        );
        if (!linkFieldId) return null;
        const children = getEntityLinkedRecords(
          ctx,
          target.id,
          linkFieldId,
          record.id,
        );
        return sumTimeHoursForRelatedIds(
          target,
          children.map((child) => child.id),
          ctx.entities,
        );
      }

      const relationField = findField(entity, config.relationFieldId);
      if (
        !relationField ||
        !isEntityRelationLikeFieldType(relationField.type)
      ) {
        return null;
      }
      const targetId = getEntityRelationTargetId(relationField);
      const target = targetId ? ctx.entityById.get(targetId) : null;
      if (!target) return null;
      return sumTimeHoursForRelatedIds(
        target,
        parseEntityRelationIds(record.values[relationField.id]),
        ctx.entities,
      );
    },
  );
}

/** Relation / belonging fields whose target has «Учёт времени» configured. */
export function getEntityRelatedTimeHoursRelationOptions(
  entity: Pick<Entity, "fields"> | null | undefined,
  entities: readonly Entity[],
): Array<{ fieldId: string; label: string }> {
  if (!entity) return [];
  return entity.fields
    .filter((field) => {
      if (!isEntityRelationLikeFieldType(field.type)) return false;
      const targetId = getEntityRelationTargetId(field);
      const target = targetId
        ? entities.find((item) => item.id === targetId)
        : null;
      if (!target) return false;
      return getEntityTimeTracking(target, entities) != null;
    })
    .map((field) => ({
      fieldId: field.id,
      label: getEntityFieldDisplayName(field),
    }));
}

/** Entity tabs (`kind: "entity"`) whose linked entity has «Учёт времени». */
export function getEntityRelatedTimeHoursTabOptions(
  entity: Pick<Entity, "id" | "tabs"> | null | undefined,
  entities: readonly Entity[],
): Array<{ tabId: string; label: string }> {
  if (!entity) return [];
  return entity.tabs
    .filter((tab): tab is EntityTab & { linkedEntityId: string } => {
      if (tab.kind !== "entity") return false;
      const linkedEntityId = tab.linkedEntityId?.trim() || null;
      if (!linkedEntityId) return false;
      const target = entities.find((item) => item.id === linkedEntityId);
      if (!target || !getEntityTimeTracking(target, entities)) return false;
      return resolveEntityTabParentLinkFieldId(tab, target, entity.id) != null;
    })
    .map((tab) => ({
      tabId: tab.id,
      label: tab.name.trim() || "Без названия",
    }));
}

export function formatEntityComputedNumber(
  value: number | null,
  decimals: EntityNumberDecimals = 2,
  unitSuffix?: string | null,
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const formatted = formatEntityNumberDisplay(String(value), decimals);
  if (!formatted) return "—";
  const unit = unitSuffix?.trim() ?? "";
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatFormulaValue(
  value: FormulaValue,
  decimals: EntityNumberDecimals,
  unitSuffix: string | null | undefined,
): string {
  if (value == null) return "—";
  if (typeof value === "number") {
    return formatEntityComputedNumber(value, decimals, unitSuffix);
  }
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  const date = extractIsoDate(value);
  if (date && date === value.trim()) return formatDateDisplay(date);
  return value.trim() || "—";
}

/** Formula result on a record for the settings preview (not cached). */
export function formatEntityFormulaPreview(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  formula: EntityFormulaConfig,
  unitSuffix: string | null,
): string {
  const value = evaluateRecordFormula(ctx, entity, record, formula.expression);
  if (formula.resultType === "date") {
    if (typeof value === "string") {
      const date = extractIsoDate(value);
      if (date) return formatDateDisplay(date);
    }
    return "—";
  }
  if (formula.resultType === "text") {
    return typeof value === "string" && value.trim() ? value.trim() : "—";
  }
  return formatFormulaValue(value, formula.decimals, unitSuffix);
}

/** Extra field values for a related record (relationGroups display). */
function formatRelationGroupsExtras(
  ctx: EntityValueContext,
  entity: Entity,
  recordId: string,
  fieldIds: readonly string[],
): string {
  if (fieldIds.length === 0) return "";
  const record = ctx.getRecord(entity.id, recordId);
  if (!record) return "";
  const parts: string[] = [];
  for (const fieldId of fieldIds) {
    const extraField = entity.fields.find((item) => item.id === fieldId);
    if (!extraField) continue;
    const text = formatRecordFieldValue(ctx, entity, record, extraField);
    if (!text || text === "—") continue;
    parts.push(text);
  }
  return parts.join(" · ");
}

/** Structured node for relationGroups read-only UI. */
export type RelationGroupsDisplayNode = {
  id: string;
  title: string;
  extras: string;
  layout: "row" | "column";
  children: RelationGroupsDisplayNode[];
};

export type RelationGroupsExtrasResolver = (args: {
  entity: Entity;
  recordId: string;
  depth: number;
  fieldIds: readonly string[];
  defaultExtras: string;
}) => string | null;

/** Build a display tree for a relationGroups field value. */
export function getRelationGroupsDisplayTree(
  ctx: EntityValueContext,
  field: EntityField,
  value: string,
  resolveRecordExtras?: RelationGroupsExtrasResolver,
): RelationGroupsDisplayNode[] {
  const config = field.relationGroups;
  const levels = config?.levels ?? [];
  if (levels.length === 0) return [];

  function resolveLevelEntity(index: number): Entity | undefined {
    let previous: string | null = null;
    for (let i = 0; i <= index; i += 1) {
      const level = levels[i];
      if (!level) return undefined;
      let entityId: string | null = null;
      if (level.source.kind === "entity") {
        entityId = level.source.entityId;
      } else if (
        level.source.kind === "field" &&
        previous &&
        level.source.fieldId
      ) {
        const fieldId = level.source.fieldId;
        const host = ctx.entityById.get(previous);
        const source = host?.fields.find((item) => item.id === fieldId);
        entityId = source ? getEntityRelationTargetId(source) : null;
      }
      if (!entityId) return undefined;
      if (i === index) return ctx.entityById.get(entityId);
      previous = entityId;
    }
    return undefined;
  }

  function extrasFor(
    entity: Entity,
    recordId: string,
    depth: number,
    fieldIds: readonly string[],
  ): string {
    const defaultExtras = formatRelationGroupsExtras(
      ctx,
      entity,
      recordId,
      fieldIds,
    );
    if (!resolveRecordExtras) return defaultExtras;
    return (
      resolveRecordExtras({
        entity,
        recordId,
        depth,
        fieldIds,
        defaultExtras,
      }) ?? defaultExtras
    );
  }

  function buildNode(
    node: EntityRelationGroupNode,
    depth: number,
  ): RelationGroupsDisplayNode | null {
    const level = levels[depth];
    const entity = resolveLevelEntity(depth);
    const previousEntity =
      depth > 0 ? resolveLevelEntity(depth - 1) : undefined;
    const sourceFieldId =
      level?.source.kind === "field" ? level.source.fieldId : null;
    const sourceField =
      sourceFieldId && previousEntity
        ? previousEntity.fields.find((item) => item.id === sourceFieldId)
        : null;

    let title: string;
    if (sourceField?.type === "list") {
      const option = sourceField.listOptions.find(
        (item) => item.id === node.id,
      );
      if (!option?.name.trim()) return null;
      title = option.name;
    } else {
      if (isEntityRelationRecordGhost(entity, node.id, ctx.entities, ctx)) {
        return null;
      }
      title =
        resolveRelationRecordLabel(entity, node.id, ctx.entities, ctx) ??
        "Без названия";
    }
    const extras =
      entity && level && level.displayFieldIds.length > 0
        ? extrasFor(entity, node.id, depth, level.displayFieldIds)
        : "";
    const children =
      depth >= levels.length - 1
        ? []
        : node.children
            .map((child) => buildNode(child, depth + 1))
            .filter(
              (child): child is RelationGroupsDisplayNode => child != null,
            );
    return {
      id: node.id,
      title,
      extras,
      layout: level?.layout ?? "column",
      children,
    };
  }

  return parseEntityRelationGroups(value)
    .map((node) => buildNode(node, 0))
    .filter((node): node is RelationGroupsDisplayNode => node != null);
}

function formatRelationGroupsDisplayTree(
  nodes: readonly RelationGroupsDisplayNode[],
  depth = 0,
): string {
  if (nodes.length === 0) return "";
  const rootLayout = nodes[0]?.layout ?? "column";
  const sep = depth === 0 && rootLayout === "column" ? "\n" : "; ";
  return nodes
    .map((node) => {
      const label = node.extras ? `${node.title} · ${node.extras}` : node.title;
      if (node.children.length === 0) return label;
      const childText = formatRelationGroupsDisplayTree(
        node.children,
        depth + 1,
      );
      if (!childText) return label;
      if (depth === 0) return `${label}: ${childText.replace(/\n/g, ", ")}`;
      return `${label} → ${childText.replace(/\n/g, ", ")}`;
    })
    .join(sep);
}

/** Display text of any field value (computed types included). */
export function formatRecordFieldValue(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string {
  if (shouldUseServerCell(ctx, field)) {
    if (ctx.serverCellErrors?.get(record.id)?.has(field.id)) return "—";
    const value = readServerCell(ctx, record, field);
    if (value == null) return "—";
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "—";
      const targetField =
        field.type === "lookup"
          ? resolveEntityLookupTarget(entity, field, ctx.entities)?.field
          : null;
      const decimals =
        field.type === "formula"
          ? field.formula?.decimals
          : field.type === "rollup"
            ? field.rollup?.decimals
            : field.type === "lookup"
              ? (targetField?.formula?.decimals ??
                targetField?.rollup?.decimals ??
                targetField?.decimals ??
                field.decimals)
              : field.decimals;
      const unitSuffix =
        field.type === "lookup"
          ? (field.unitSuffix ?? targetField?.unitSuffix)
          : field.unitSuffix;
      return formatEntityComputedNumber(
        value,
        normalizeEntityNumberDecimals(decimals),
        unitSuffix,
      );
    }
    if (typeof value === "boolean") return value ? "Да" : "Нет";
    if (field.type === "formula" && isEntityFormulaTextField(field)) {
      return value.trim() || "—";
    }
    if (
      field.type === "formula" ||
      getEntityFieldValueKind(entity, field, ctx.entities) === "date"
    ) {
      const isoDate = extractIsoDate(value);
      if (isoDate) return formatDateDisplay(isoDate);
    }
    return value.trim() || "—";
  }
  switch (field.type) {
    case "numberSum": {
      const summed = formatEntityNumberSumDisplay(field, record.values);
      if (summed !== "—") return summed;
      return formatManualNumberDisplay(field, record, field.decimals);
    }
    case "formula": {
      if (isEntityFormulaTextField(field)) {
        const formulaValue = getFormulaResult(ctx, entity, record, field);
        return typeof formulaValue === "string" && formulaValue.trim()
          ? formulaValue.trim()
          : "—";
      }
      if (isEntityFormulaDateField(field)) {
        const formulaValue = getFormulaResult(ctx, entity, record, field);
        if (typeof formulaValue === "string") {
          const date = extractIsoDate(formulaValue);
          if (date) return formatDateDisplay(date);
        }
        const storedDate = extractIsoDate(record.values[field.id]);
        if (storedDate) return formatDateDisplay(storedDate);
        return "—";
      }
      const formulaValue = getFormulaResult(ctx, entity, record, field);
      if (typeof formulaValue === "string") {
        const date = extractIsoDate(formulaValue);
        if (date) return formatDateDisplay(date);
        if (formulaValue.trim()) return formulaValue.trim();
      }
      const resolved = resolveFormulaNumber(ctx, entity, record, field);
      if (resolved != null) {
        return formatEntityComputedNumber(
          resolved,
          normalizeEntityNumberDecimals(field.formula?.decimals),
          field.unitSuffix,
        );
      }
      // Soft-filled / schedule-synced ISO date stored on the formula field.
      const storedDate = extractIsoDate(record.values[field.id]);
      if (storedDate) return formatDateDisplay(storedDate);
      return "—";
    }
    case "rollup": {
      const rolled = getRollupResult(ctx, record, field);
      if (rolled != null) {
        return formatEntityComputedNumber(
          rolled,
          normalizeEntityNumberDecimals(field.rollup?.decimals),
          field.unitSuffix,
        );
      }
      return formatManualNumberDisplay(field, record, field.rollup?.decimals);
    }
    case "timeHours": {
      const hours = sumRecordCombinedTimeHours(entity, record.id, ctx.entities);
      if (hours != null) {
        return formatEntityComputedNumber(
          hours,
          normalizeEntityNumberDecimals(field.decimals),
          field.unitSuffix,
        );
      }
      return formatManualNumberDisplay(field, record, field.decimals);
    }
    case "relatedTimeHours": {
      const hours = getRelatedTimeHoursResult(ctx, entity, record, field);
      if (hours != null) {
        return formatEntityComputedNumber(
          hours,
          normalizeEntityNumberDecimals(field.decimals),
          field.unitSuffix,
        );
      }
      return formatManualNumberDisplay(field, record, field.decimals);
    }
    case "lookup": {
      const parts = resolveRecordFieldCells(ctx, entity, record, field)
        .map((cell) =>
          formatRecordFieldValue(ctx, cell.entity, cell.record, cell.field),
        )
        .filter((value) => value && value !== "—");
      if (parts.length > 0) return [...new Set(parts)].join(", ");
      const storedField = lookupStoredFallbackField(
        entity,
        record,
        field,
        ctx.entities ?? [],
      );
      if (storedField) {
        return formatRecordFieldValue(ctx, entity, record, storedField);
      }
      if (!isEntityFieldManualInputEnabled(field)) return "—";
      const editField = resolveEntityComputedManualEditField(
        entity,
        field,
        ctx.entities ?? [],
      );
      if (!editField) return "—";
      return formatRecordFieldValue(ctx, entity, record, editField);
    }
    case "list":
      return formatEntityListFieldValue(
        field,
        isEntityComputedListField(field)
          ? (getEntityComputedListOptionId(ctx, entity, record, field) ?? "")
          : record.values[field.id],
        ctx.entities,
      );
    case "daysCount":
      return formatEntityDaysCountDisplay(record.values[field.id]);
    case "number":
      if (isEntityDaysCountField(field)) {
        return formatEntityDaysCountDisplay(record.values[field.id]);
      }
      return formatEntityFieldScalarValue(field, record.values[field.id]);
    case "relation":
    case "belonging": {
      const target = ctx.entityById.get(getEntityRelationTargetId(field) ?? "");
      return (
        resolveRelationRecordLabel(
          target,
          record.values[field.id],
          undefined,
          ctx,
        ) ?? "—"
      );
    }
    case "dependencies": {
      const parts = parseEntityDependencies(record.values[field.id]).map(
        (dependency) => {
          const label =
            resolveRelationRecordLabel(
              entity,
              dependency.recordId,
              undefined,
              ctx,
            ) ?? "Без названия";
          const lag = formatEntityDependencyLag(dependency.lag);
          const kind = ENTITY_DEPENDENCY_TYPE_LABELS[dependency.type].short;
          return `${label} · ${kind}${lag ? ` ${lag}` : ""}`;
        },
      );
      return parts.length > 0 ? parts.join(", ") : "—";
    }
    case "period":
      return formatEntityPeriodDisplay(record.values[field.id]);
    case "relationGroups": {
      const tree = getRelationGroupsDisplayTree(
        ctx,
        field,
        record.values[field.id] ?? "",
      );
      if (tree.length === 0) return "—";
      return formatRelationGroupsDisplayTree(tree) || "—";
    }
    case "textarea": {
      const raw = record.values[field.id] ?? "";
      if (isEmptyRichText(raw)) return "—";
      const plain = richTextToPlainText(raw);
      return plain.length > 0 ? plain : "—";
    }
    default: {
      if (isEntityNameField(field)) {
        // Avoid importing getEntityRecordTitle (cycle with name-template).
        const nameRaw = (record.values[field.id] ?? "").trim();
        if (nameRaw) {
          if (!/\{\{[^}]+\}\}/.test(nameRaw)) {
            if (isRichTextHtml(nameRaw)) {
              if (isEmptyRichText(nameRaw)) return "—";
              return richTextToPlainText(nameRaw) || "—";
            }
            return nameRaw;
          }
          const text = nameRaw
            .replace(/\{\{([^}]+)\}\}/g, (_match, rawId: string) => {
              const ref = entity.fields.find(
                (item) => item.id === rawId.trim(),
              );
              if (!ref || isEntityNameField(ref)) return "";
              const part = formatRecordFieldValue(
                ctx,
                entity,
                record,
                ref,
              ).trim();
              return !part || part === "—" ? "" : part;
            })
            .replace(/\s+/g, " ")
            .trim();
          return text || "—";
        }
        const entityTemplate = entity.nameTemplate.trim();
        if (!entityTemplate) return "—";
        if (!/\{\{[^}]+\}\}/.test(entityTemplate)) return entityTemplate;
        const text = entityTemplate
          .replace(/\{\{([^}]+)\}\}/g, (_match, rawId: string) => {
            const ref = entity.fields.find((item) => item.id === rawId.trim());
            if (!ref || isEntityNameField(ref)) return "";
            const part = formatRecordFieldValue(
              ctx,
              entity,
              record,
              ref,
            ).trim();
            return !part || part === "—" ? "" : part;
          })
          .replace(/\s+/g, " ")
          .trim();
        return text || "—";
      }
      return formatEntityFieldScalarValue(field, record.values[field.id]);
    }
  }
}

export function isRecordFieldEmpty(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): boolean {
  const kind = getEntityFieldValueKind(entity, field, ctx.entities);
  if (kind === "number") {
    return getRecordFieldNumber(ctx, entity, record, field) == null;
  }
  if (kind === "list" || kind === "relation") {
    return getRecordFieldIds(ctx, entity, record, field).length === 0;
  }
  if (field.type === "dependencies") {
    return parseEntityDependencies(record.values[field.id]).length === 0;
  }
  if (field.type === "relationGroups") {
    return parseEntityRelationGroups(record.values[field.id]).length === 0;
  }
  if (field.type === "period") {
    return parseEntityPeriod(record.values[field.id]) == null;
  }
  return formatRecordFieldValue(ctx, entity, record, field) === "—";
}

/** Comparable value for column sorting (`null` sorts last). */
export function getRecordFieldSortValue(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): number | string | null {
  const kind = getEntityFieldValueKind(entity, field, ctx.entities);
  if (kind === "number")
    return getRecordFieldNumber(ctx, entity, record, field);

  // Prefer auto lookup cells; fall back to a manual stand-in on the host.
  let cell = resolveRecordFieldCells(ctx, entity, record, field)[0];
  if (!cell && field.type === "lookup") {
    const storedField = lookupStoredFallbackField(
      entity,
      record,
      field,
      ctx.entities ?? [],
    );
    if (storedField) cell = { entity, record, field: storedField };
  }
  if (
    !cell &&
    field.type === "lookup" &&
    isEntityFieldManualInputEnabled(field)
  ) {
    const editField = resolveEntityComputedManualEditField(
      entity,
      field,
      ctx.entities ?? [],
    );
    if (editField) cell = { entity, record, field: editField };
  }
  if (!cell) return null;

  if (kind === "boolean") {
    return cell.record.values[cell.field.id] === "true" ? 1 : 0;
  }
  if (kind === "date") {
    if (cell.field.type === "period") {
      return (
        parseEntityPeriod(cell.record.values[cell.field.id])?.start ?? null
      );
    }
    return coerceEntityDatetimeDate(cell.record.values[cell.field.id]);
  }
  if (kind === "list") {
    const options = resolveEntityListFieldOptions(cell.field, ctx.entities);
    const id = parseEntityListValueIds(cell.record.values[cell.field.id])[0];
    const index = options.findIndex((option) => option.id === id);
    return index >= 0 ? index : null;
  }
  const text = formatRecordFieldValue(ctx, entity, record, field);
  return text === "—" ? null : text.toLocaleLowerCase("ru");
}

function listOptionOf(ctx: EntityValueContext, cell: EntityFieldCell) {
  if (cell.field.type !== "list") return null;
  return getEntityListOption(
    resolveEntityListFieldOptions(cell.field, ctx.entities),
    parseEntityListValueIds(cell.record.values[cell.field.id])[0],
  );
}

/** Optional parent/form record for `equalsRecordField` conditions. */
export type EntityConditionSource = {
  entity: Entity;
  record: EntityRecord;
};

/**
 * Role data-scope filters pass `missingFieldFails` so a broken condition
 * hides the record. Ordinary UI filters keep the legacy «unknown field passes».
 */
export type EntityConditionMatchMode = {
  missingFieldFails?: boolean;
  /** Session id, matched together with the Users record id. */
  authUserId?: string | null;
};

function conditionOperandMissing(condition: EntityCondition): boolean {
  const values = (condition.values ?? [])
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const scalar = (condition.value ?? "").trim();
  switch (condition.operator) {
    case "in":
    case "notIn":
    case "userRoleIn":
    case "userRoleNotIn":
      return values.length === 0;
    case "equalsCurrentUserField":
    case "notEqualsCurrentUserField":
    case "equalsRecordField":
    case "gt":
    case "lt":
    case "eq":
    case "on":
    case "before":
    case "after":
    case "contains":
    case "withinDays":
      return scalar.length === 0;
    default:
      return condition.fieldId.trim().length === 0;
  }
}

function matchesEntityCondition(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  condition: EntityCondition,
  source?: EntityConditionSource | null,
  mode?: EntityConditionMatchMode,
): boolean {
  if (condition.fieldId === CURRENT_USER_CONDITION_FIELD_ID) {
    const viewerIds = new Set<string>();
    if (ctx.currentUserRecordId) viewerIds.add(ctx.currentUserRecordId);
    if (mode?.authUserId) viewerIds.add(mode.authUserId);
    const wanted = condition.values ?? [];
    const hit = [...viewerIds].some((id) => wanted.includes(id));
    if (condition.operator === "notIn") return !hit;
    if (condition.operator === "in") return hit;
    return mode?.missingFieldFails ? false : true;
  }
  if (condition.fieldId === CURRENT_USER_ROLE_CONDITION_FIELD_ID) {
    const wanted = new Set(
      (condition.values ?? [])
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    );
    if (wanted.size === 0) {
      return condition.operator === "userRoleNotIn";
    }
    const user = ctx.currentUserRecordId
      ? ctx.recordById.get(ctx.currentUserRecordId)
      : null;
    const roleId = user
      ? (parseEntityListValueIds(
          user.record.values[SYSTEM_USERS_FIELD_ROLE_ID],
        )[0]?.trim() ?? "")
      : "";
    const hit = roleId.length > 0 && wanted.has(roleId);
    if (condition.operator === "userRoleNotIn") return !hit;
    if (condition.operator === "userRoleIn") return hit;
    return mode?.missingFieldFails ? false : true;
  }
  const field = findField(entity, condition.fieldId);
  if (!field) return mode?.missingFieldFails ? false : true;
  if (mode?.missingFieldFails && conditionOperandMissing(condition)) {
    return false;
  }
  const cells = resolveRecordFieldCells(ctx, entity, record, field);

  switch (condition.operator) {
    case "empty":
      return isRecordFieldEmpty(ctx, entity, record, field);
    case "notEmpty":
      return !isRecordFieldEmpty(ctx, entity, record, field);
    case "in":
    case "notIn": {
      // Title field: values are catalog record ids (see ConditionBuilder).
      const ids = isEntityNameField(field)
        ? [record.id]
        : getRecordFieldIds(ctx, entity, record, field).map((id) =>
            isEntityListOtherValue(id) ? ENTITY_LIST_OTHER_OPTION_ID : id,
          );
      const wanted = condition.values ?? [];
      const hit = ids.some((id) => wanted.includes(id));
      return condition.operator === "in" ? hit : !hit;
    }
    case "final":
      return cells.some((cell) =>
        isEntityListOptionFinal(listOptionOf(ctx, cell)),
      );
    case "notFinal":
      return !cells.some((cell) =>
        isEntityListOptionFinal(listOptionOf(ctx, cell)),
      );
    case "problem":
      return cells.some((cell) =>
        isEntityListOptionProblem(listOptionOf(ctx, cell)),
      );
    case "isCurrentUser": {
      const viewerIds = new Set<string>();
      if (ctx.currentUserRecordId) viewerIds.add(ctx.currentUserRecordId);
      if (mode?.authUserId) viewerIds.add(mode.authUserId);
      if (viewerIds.size === 0) return false;
      return getRecordFieldIds(ctx, entity, record, field).some((id) =>
        viewerIds.has(id),
      );
    }
    case "userRoleIn":
    case "userRoleNotIn": {
      const wanted = new Set(
        (condition.values ?? [])
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      );
      if (wanted.size === 0) {
        return condition.operator === "userRoleNotIn";
      }
      const userIds = isEntityNameField(field)
        ? [record.id]
        : getRecordFieldIds(ctx, entity, record, field);
      const hit = userIds.some((userId) => {
        const ref = ctx.recordById.get(userId);
        if (!ref) return false;
        const roleId =
          parseEntityListValueIds(
            ref.record.values[SYSTEM_USERS_FIELD_ROLE_ID],
          )[0]?.trim() ?? "";
        return roleId.length > 0 && wanted.has(roleId);
      });
      return condition.operator === "userRoleIn" ? hit : !hit;
    }
    case "equalsCurrentUserField":
    case "notEqualsCurrentUserField": {
      const user = ctx.currentUserRecordId
        ? ctx.recordById.get(ctx.currentUserRecordId)
        : null;
      const userField = user
        ? findField(user.entity, condition.value ?? null)
        : null;
      if (!user || !userField) {
        // No user / field — equality fails; exclusion stays open.
        return condition.operator === "notEqualsCurrentUserField";
      }
      const userIds = getRecordFieldIds(
        ctx,
        user.entity,
        user.record,
        userField,
      );
      // Title field: compare the record itself (catalog id), like `in` / `notIn`.
      const ids = isEntityNameField(field)
        ? [record.id]
        : getRecordFieldIds(ctx, entity, record, field);
      const hit = ids.some((id) => userIds.includes(id));
      return condition.operator === "equalsCurrentUserField" ? hit : !hit;
    }
    case "equalsRecordField": {
      if (!source) return true;
      const sourceField = findField(source.entity, condition.value ?? null);
      if (!sourceField) return true;
      const sourceIds = getRecordFieldIds(
        ctx,
        source.entity,
        source.record,
        sourceField,
      );
      // Source empty — no constraint yet (e.g. department not chosen).
      if (sourceIds.length === 0) return true;
      return getRecordFieldIds(ctx, entity, record, field).some((id) =>
        sourceIds.includes(id),
      );
    }
    case "true":
      return cells.some((cell) => cell.record.values[cell.field.id] === "true");
    case "false":
      return !cells.some(
        (cell) => cell.record.values[cell.field.id] === "true",
      );
    case "gt":
    case "lt":
    case "eq": {
      const value = getRecordFieldNumber(ctx, entity, record, field);
      const operand = parseEntityDecimal(condition.value ?? "");
      if (value == null || !Number.isFinite(operand)) return false;
      if (condition.operator === "gt") return value > operand;
      if (condition.operator === "lt") return value < operand;
      return Math.abs(value - operand) < 0.005;
    }
    case "overdue":
    case "today":
      return cells.some((cell) => {
        if (cell.field.type !== "datetime") return false;
        const state = getEntityDeadlineState(
          cell.entity,
          cell.record,
          cell.field,
          ctx.entities,
          ctx.today,
        );
        return state.status === condition.operator;
      });
    case "on":
    case "before":
    case "after": {
      const operand = extractIsoDate(condition.value ?? "");
      if (!operand) return false;
      return cells.some((cell) => {
        const date = extractIsoDate(cell.record.values[cell.field.id]);
        if (!date) return false;
        if (condition.operator === "on") return date === operand;
        if (condition.operator === "before") return date < operand;
        return date > operand;
      });
    }
    case "withinDays": {
      const days = Math.max(0, Math.round(Number(condition.value ?? "0")) || 0);
      const limit = addCalendarDays(ctx.today, days);
      return cells.some((cell) => {
        const date = extractIsoDate(cell.record.values[cell.field.id]);
        return date != null && date >= ctx.today && date <= limit;
      });
    }
    case "contains": {
      const needle = (condition.value ?? "").trim().toLocaleLowerCase("ru");
      if (!needle) return true;
      return formatRecordFieldValue(ctx, entity, record, field)
        .toLocaleLowerCase("ru")
        .includes(needle);
    }
  }
}

export function matchesEntityConditions(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  conditions: readonly EntityCondition[] | undefined,
  source?: EntityConditionSource | null,
  mode?: EntityConditionMatchMode,
): boolean {
  if (!conditions || conditions.length === 0) return true;
  return conditions.every((condition) =>
    matchesEntityCondition(ctx, entity, record, condition, source, mode),
  );
}

/** Tab visibility (`visibilityConditions`). Empty conditions always show. */
export function isEntityTabVisibleByConditions(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  tab: Pick<EntityTab, "visibilityConditions">,
): boolean {
  return matchesEntityConditions(ctx, entity, record, tab.visibilityConditions);
}

/**
 * Value-based field visibility (`visibilityConditions`).
 * Title fields and empty conditions are always visible.
 */
export function isEntityFieldVisibleByConditions(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: Pick<EntityField, "locked" | "visibilityConditions">,
): boolean {
  if (isEntityNameField(field)) return true;
  return matchesEntityConditions(
    ctx,
    entity,
    record,
    field.visibilityConditions,
  );
}

/** Record shape for form values that are not saved yet. */
export function createEntityDraftRecord(
  values: Record<string, string | undefined>,
  recordId?: string,
): EntityRecord {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string") clean[key] = value;
  }
  return {
    id: recordId ?? "__draft__",
    values: clean,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

/** Relation on a sub-entity that stores the parent record id. */
export function getEntityParentLinkField(
  entity: Pick<Entity, "fields" | "parentEntityId">,
): EntityField | null {
  const parentId = entity.parentEntityId?.trim() || "";
  if (!parentId) return null;
  return (
    entity.fields.find(
      (field) =>
        field.type === "relation" &&
        getEntityRelationTargetId(field) === parentId,
    ) ?? null
  );
}

/**
 * When `field` targets a nested (sub) entity, find a sibling relation on the
 * same record that targets that sub-entity's parent — e.g. «Юрлицо» for
 * «Кошелёк» (Юрлица → Кошельки). No sibling → no cascade.
 */
export function getRelationNestedParentField(
  entity: Pick<Entity, "fields">,
  field: Pick<EntityField, "id" | "type" | "relationEntityId">,
  entities: ReadonlyArray<Pick<Entity, "id" | "parentEntityId" | "fields">>,
): EntityField | null {
  if (field.type !== "relation") return null;
  const targetId = getEntityRelationTargetId(field);
  if (!targetId) return null;
  const target = entities.find((item) => item.id === targetId);
  const parentEntityId = target?.parentEntityId?.trim() || "";
  if (!parentEntityId) return null;

  return (
    entity.fields.find(
      (candidate) =>
        candidate.type === "relation" &&
        candidate.id !== field.id &&
        getEntityRelationTargetId(candidate) === parentEntityId,
    ) ?? null
  );
}

/** Relation picker options respecting filters and field matches. */
export function getRelationFieldOptions(
  ctx: EntityValueContext,
  entity: Entity,
  values: Record<string, string | undefined>,
  field: EntityField,
  recordId?: string,
): RelationRecordOption[] {
  const target = ctx.entityById.get(getEntityRelationTargetId(field) ?? "");
  if (!target) return [];
  const nameField = target.fields.find((item) => isEntityNameField(item));
  const filter = field.relationFilter;
  const current = createEntityDraftRecord(values, recordId);
  const entities = [...ctx.entityById.values()];
  const nestedParentField = getRelationNestedParentField(
    entity,
    field,
    entities,
  );
  const parentLinkField = nestedParentField
    ? getEntityParentLinkField(target)
    : null;
  const nestedParentIds = nestedParentField
    ? parseEntityRelationIds(values[nestedParentField.id])
    : null;
  const matches = filter?.matches ?? [];
  const conditionSource: EntityConditionSource = {
    entity,
    record: current,
  };

  const belongingRecordId =
    field.type === "belonging" ? (recordId?.trim() ?? "") : "";

  return ctx
    .getRecords(target.id)
    .filter((candidate) => {
      if (belongingRecordId) {
        if (candidate.id === belongingRecordId) return false;
        // Prevent cycles: candidate must not already be under this record.
        let walk = candidate.id;
        const seen = new Set<string>();
        while (walk) {
          if (seen.has(walk)) break;
          seen.add(walk);
          const parentId =
            parseEntityRelationIds(
              (walk === candidate.id
                ? candidate
                : ctx.getRecord(target.id, walk)
              )?.values[field.id],
            )[0] ?? "";
          if (!parentId) break;
          if (parentId === belongingRecordId) return false;
          walk = parentId;
        }
      }

      if (nestedParentField && parentLinkField) {
        if (!nestedParentIds || nestedParentIds.length === 0) return false;
        const linkedParentIds = parseEntityRelationIds(
          candidate.values[parentLinkField.id],
        );
        if (!linkedParentIds.some((id) => nestedParentIds.includes(id))) {
          return false;
        }
      }

      for (const match of matches) {
        const sourceField = findField(entity, match.sourceFieldId);
        const targetField = findField(target, match.targetFieldId);
        if (!sourceField || !targetField) continue;
        const sourceIds = getRecordFieldIds(ctx, entity, current, sourceField);
        // Source empty — no constraint yet (department not chosen).
        if (sourceIds.length === 0) continue;
        const targetIds = getRecordFieldIds(
          ctx,
          target,
          candidate,
          targetField,
        );
        // No shared id → exclude (also drops records without the link filled).
        if (!targetIds.some((id) => sourceIds.includes(id))) return false;
      }

      if (!filter) return true;
      return matchesEntityConditions(
        ctx,
        target,
        candidate,
        filter.conditions,
        conditionSource,
      );
    })
    .map((candidate) => {
      const label = nameField
        ? (candidate.values[nameField.id] ?? "").trim()
        : "";
      return {
        id: candidate.id,
        label: label || "Без названия",
      };
    });
}

/**
 * Whether a catalog record passes a relationGroups level `filter`
 * (conditions + optional field matches against a parent/host record).
 */
export function recordMatchesRelationGroupsFilter(
  ctx: EntityValueContext,
  levelEntity: Entity,
  record: EntityRecord,
  filter: EntityRelationFilter | null | undefined,
  source?: EntityConditionSource | null,
): boolean {
  if (!filter) return true;
  for (const match of filter.matches) {
    if (!source) continue;
    const sourceField = findField(source.entity, match.sourceFieldId);
    const targetField = findField(levelEntity, match.targetFieldId);
    if (!sourceField || !targetField) continue;
    const sourceIds = getRecordFieldIds(
      ctx,
      source.entity,
      source.record,
      sourceField,
    );
    if (sourceIds.length === 0) continue;
    const targetIds = getRecordFieldIds(ctx, levelEntity, record, targetField);
    if (!targetIds.some((id) => sourceIds.includes(id))) return false;
  }
  return matchesEntityConditions(
    ctx,
    levelEntity,
    record,
    filter.conditions,
    source,
  );
}

/** Apply a relationGroups level filter to catalog picker options. */
export function filterRelationGroupsCatalogOptions(
  levelEntity: Entity,
  entities: readonly Entity[],
  options: readonly RelationRecordOption[],
  filter: EntityRelationFilter | null | undefined,
  source?: EntityConditionSource | null,
): RelationRecordOption[] {
  if (!filter) return [...options];
  if (filter.matches.length === 0 && filter.conditions.length === 0) {
    return [...options];
  }
  const ctx = getEntityValueContext(entities);
  return options.filter((option) => {
    const record = ctx.getRecord(levelEntity.id, option.id);
    if (!record) return false;
    return recordMatchesRelationGroupsFilter(
      ctx,
      levelEntity,
      record,
      filter,
      source,
    );
  });
}

/**
 * Soft-fill one sibling relation with `fromIds` (additive; never wipes picks).
 * Returns the next values map (same reference when unchanged).
 */
function softFillRelationFromIds(
  entity: Entity,
  values: Record<string, string>,
  next: Record<string, string>,
  bridgeId: string | null,
  relatedTargetId: string,
  fromIds: string[],
  changedFieldId: string | null,
): Record<string, string> {
  if (fromIds.length === 0) return next;

  const candidates = entity.fields.filter(
    (field) =>
      field.type === "relation" &&
      field.id !== bridgeId &&
      getEntityRelationTargetId(field) === relatedTargetId,
  );
  // Only soft-fill a sibling that is explicitly tied to this bridge
  // (match / equalsRecordField). Falling back to «the only relation to this
  // target» incorrectly filled unrelated fields (e.g. Author→department
  // lookup → «Принимающий отдел»).
  if (!bridgeId) return next;
  const filtered = candidates.filter((field) => {
    const filter = field.relationFilter;
    if (!filter) return false;
    if (filter.matches.some((match) => match.sourceFieldId === bridgeId)) {
      return true;
    }
    return filter.conditions.some(
      (condition) =>
        condition.operator === "equalsRecordField" &&
        condition.value === bridgeId,
    );
  });
  if (filtered.length !== 1) return next;
  const dest = filtered[0]!;

  const existing = parseEntityRelationIds(next[dest.id]);
  // Form open / sanitize: only seed empty destinations.
  if (changedFieldId == null && existing.length > 0) return next;

  let merged: string[];
  if (!dest.relationMultiple) {
    // Single: keep an existing pick; otherwise take the first id.
    if (existing.length > 0) return next;
    merged = fromIds.slice(0, 1);
  } else {
    // Multiple: union — suggest, user can add more or remove.
    const seen = new Set(existing);
    merged = [...existing];
    for (const id of fromIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(id);
    }
  }

  const serialized = serializeEntityRelationIds(merged);
  if ((next[dest.id] ?? "") === serialized) return next;
  if (next === values) next = { ...values };
  next[dest.id] = serialized;
  return next;
}

/**
 * Soft-fill an empty sibling `relationGroups` with the looked-up groups value
 * (same leaf entity). Never overwrites a non-empty local value.
 */
function softFillRelationGroupsFromRaw(
  entity: Entity,
  values: Record<string, string>,
  next: Record<string, string>,
  bridgeId: string | null,
  sourceGroupsField: EntityField,
  rawValue: string,
  entities: readonly Entity[],
): Record<string, string> {
  const nodes = parseEntityRelationGroups(rawValue);
  if (nodes.length === 0) return next;

  const sourceLeaf = resolveRelationGroupsBridgeEntityId(
    sourceGroupsField,
    entities,
  );
  if (!sourceLeaf) return next;

  const candidates = entity.fields.filter((field) => {
    if (field.type !== "relationGroups") return false;
    if (bridgeId && field.id === bridgeId) return false;
    return resolveRelationGroupsBridgeEntityId(field, entities) === sourceLeaf;
  });
  const onForm = candidates.filter((field) =>
    Object.prototype.hasOwnProperty.call(values, field.id),
  );
  const pool =
    onForm.length === 1 ? onForm : candidates.length === 1 ? candidates : [];
  if (pool.length !== 1) return next;
  const dest = pool[0]!;

  if (parseEntityRelationGroups(next[dest.id] ?? "").length > 0) return next;
  if ((next[dest.id] ?? "") === rawValue) return next;
  if (next === values) next = { ...values };
  next[dest.id] = rawValue;
  return next;
}

/**
 * Soft-fill a sibling relation from a lookup when that sibling is filtered by
 * the lookup bridge (e.g. «Отдел» → Users.Руководитель → «Руководители» with a
 * match on Отдел). Prefills / adds ids; never wipes values the user chose.
 *
 * Also: lookup via `relationGroups` soft-fills a relation to the nested entity
 * with the nested ids selected in the groups.
 * Lookup of a related `relationGroups` copies that whole value into an empty
 * local groups field (and soft-fills leaf relations).
 */
function syncRelationsFromLookups(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[],
  changedFieldId: string | null,
): Record<string, string> {
  const lookups = entity.fields.filter((field) => {
    if (field.type !== "lookup" || !field.lookup) return false;
    if (changedFieldId && field.lookup.relationFieldId !== changedFieldId) {
      return false;
    }
    return true;
  });
  if (lookups.length === 0) return values;

  const ctx = getEntityValueContext(entities);
  const record = createEntityDraftRecord(values);
  let next = values;

  for (const lookup of lookups) {
    const target = resolveEntityLookupTarget(entity, lookup, entities);
    if (!target) continue;

    const bridgeId = lookup.lookup?.relationFieldId ?? null;
    const bridge = bridgeId ? findField(entity, bridgeId) : null;

    // relationGroups → records of the chosen level (default: deepest).
    if (bridge?.type === "relationGroups" && bridge.relationGroups) {
      const groupsDepth = lookup.lookup?.relationGroupsDepth;
      const groupsTargetId = resolveRelationGroupsBridgeEntityId(
        bridge,
        entities,
        groupsDepth,
      );
      if (groupsTargetId && target.entity.id === groupsTargetId) {
        const nodes = parseEntityRelationGroups(
          next[bridge.id] ?? values[bridge.id],
        );
        const groupIds =
          groupsDepth != null && Number.isFinite(groupsDepth)
            ? collectRelationGroupsIdsAtDepth(
                nodes,
                Math.max(0, Math.floor(groupsDepth)),
              )
            : collectRelationGroupsLeafIds(nodes);
        next = softFillRelationFromIds(
          entity,
          values,
          next,
          bridgeId,
          groupsTargetId,
          groupIds,
          changedFieldId,
        );
      }
    }

    // Related record’s relationGroups → copy whole value + soft-fill leaf ids.
    if (target.field.type === "relationGroups") {
      const cells = resolveRecordFieldCells(ctx, entity, record, lookup);
      const raw =
        cells
          .map((cell) => cell.record.values[cell.field.id] ?? "")
          .find((value) => parseEntityRelationGroups(value).length > 0) ??
        cells[0]?.record.values[cells[0].field.id] ??
        "";
      next = softFillRelationGroupsFromRaw(
        entity,
        values,
        next,
        bridgeId,
        target.field,
        raw,
        entities,
      );
      const leafId = resolveRelationGroupsBridgeEntityId(
        target.field,
        entities,
      );
      if (leafId) {
        const leafIds = [
          ...new Set(
            cells.flatMap((cell) =>
              collectRelationGroupsLeafIds(
                parseEntityRelationGroups(
                  cell.record.values[cell.field.id] ?? "",
                ),
              ),
            ),
          ),
        ];
        next = softFillRelationFromIds(
          entity,
          values,
          next,
          bridgeId,
          leafId,
          leafIds,
          changedFieldId,
        );
      }
      continue;
    }

    if (target.field.type !== "relation") continue;
    const relatedTargetId = getEntityRelationTargetId(target.field);
    if (!relatedTargetId) continue;

    const fromLookup = getRecordFieldIds(ctx, entity, record, lookup);
    next = softFillRelationFromIds(
      entity,
      values,
      next,
      bridgeId,
      relatedTargetId,
      fromLookup,
      changedFieldId,
    );
  }

  return next;
}

/**
 * When a related record’s field is filled later, soft-fill dependents that
 * look it up (empty local relationGroups / relations). Returns patches to apply.
 */
export async function collectLookupSoftFillPatchesFromRelated(
  entities: readonly Entity[],
  sourceEntityId: string,
  sourceRecordId: string,
  changedFieldIds: readonly string[],
): Promise<
  Array<{
    entityId: string;
    recordId: string;
    values: Record<string, string>;
  }>
> {
  if (changedFieldIds.length === 0) return [];
  const changed = new Set(changedFieldIds);
  const patches: Array<{
    entityId: string;
    recordId: string;
    values: Record<string, string>;
  }> = [];

  for (const entity of entities) {
    for (const lookup of entity.fields) {
      if (lookup.type !== "lookup" || !lookup.lookup) continue;
      const viaId = lookup.lookup.viaFieldId?.trim();
      if (
        !changed.has(lookup.lookup.targetFieldId) &&
        !(viaId && changed.has(viaId))
      ) {
        continue;
      }
      const target = resolveEntityLookupTarget(entity, lookup, entities);
      if (!target || target.entity.id !== sourceEntityId) continue;
      if (
        target.field.type !== "relationGroups" &&
        target.field.type !== "relation"
      ) {
        continue;
      }
      const bridgeId = lookup.lookup.relationFieldId;
      const bridge = findField(entity, bridgeId);
      if (!bridge || bridge.type !== "relation") continue;
      if (getEntityRelationTargetId(bridge) !== sourceEntityId) continue;

      for (const record of await getEntityRecordsByRelation(
        entity,
        bridge.id,
        sourceRecordId,
      )) {
        const next = syncRelationsFromLookups(
          entity,
          record.values,
          entities,
          bridge.id,
        );
        if (next === record.values) continue;
        const dirty = Object.keys(next).some(
          (key) => (next[key] ?? "") !== (record.values[key] ?? ""),
        );
        if (!dirty) continue;
        patches.push({
          entityId: entity.id,
          recordId: record.id,
          values: next,
        });
      }
    }
  }
  return patches;
}

/**
 * Set a field value and clear dependent values that became invalid:
 * child lists filtered by this field and relations filtered by it.
 * Also soft-fills lookup→relation (department → managers; additive).
 */
export function applyEntityFieldValue(
  entity: Entity,
  values: Record<string, string>,
  fieldId: string,
  value: string,
  entities: readonly Entity[],
): Record<string, string> {
  const next = { ...values, [fieldId]: value };
  const parent = findField(entity, fieldId);
  for (const child of entity.fields) {
    if (child.type !== "list" || child.listDependsOnFieldId !== fieldId) {
      continue;
    }
    const visible = getVisibleListOptions(child, value, parent, entities);
    next[child.id] = sanitizeListValueAgainstOptions(
      next[child.id],
      visible,
      child.listMultiple,
      child.listAllowOther,
    );
  }

  const sanitized = sanitizeDependentRelationValues(
    entity,
    next,
    entities,
    fieldId,
  );
  const groupsClean = sanitizeRelationGroupsValues(entity, sanitized, entities);
  const mirrored = syncRelationsFromLookups(
    entity,
    groupsClean,
    entities,
    fieldId,
  );
  const afterDeps =
    mirrored === groupsClean
      ? groupsClean
      : sanitizeDependentRelationValues(entity, mirrored, entities);
  const cleaned = sanitizeRelationGroupsValues(entity, afterDeps, entities);
  const scheduled = applyEntityScheduleFieldSync(entity, cleaned, fieldId);
  const fromTemplate = softFillFieldsFromTemplateRelation(
    entity,
    scheduled,
    fieldId,
    entities,
  );
  if (!entity.nameTemplate.trim()) return fromTemplate;
  const ctx = getEntityValueContext(entities);
  return softFillEntityNameFromTemplate(
    ctx,
    entity,
    values,
    fromTemplate,
    fieldId,
  );
}

/** Normalized names copied from «Шаблоны работ» when «Шаблон» relation changes. */
const TEMPLATE_COPY_FIELD_NAMES = new Set([
  "тип расчета",
  "категория расходов",
  "налоговый статус",
  "коэффициент",
]);

function normalizeFieldLabel(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isWorkTemplatesEntity(
  target: Pick<Entity, "name" | "namePlural"> | null | undefined,
): boolean {
  if (!target) return false;
  const haystack = `${target.name} ${target.namePlural}`;
  const normalized = normalizeFieldLabel(haystack);
  return (
    normalized.includes("шаблон") &&
    (normalized.includes("работ") || normalized.includes("работа"))
  );
}

/**
 * When a relation to «Шаблоны работ» changes, copy calc defaults onto this
 * record (тип / категория / налоговый статус / коэффициент). Overwrites on
 * change per ТЗ. «Налог %» is not copied — not used in the line UI.
 */
function softFillFieldsFromTemplateRelation(
  entity: Entity,
  values: Record<string, string>,
  changedFieldId: string,
  entities: readonly Entity[],
): Record<string, string> {
  const bridge = findField(entity, changedFieldId);
  if (!bridge || bridge.type !== "relation") return values;
  const targetId = getEntityRelationTargetId(bridge);
  if (!targetId) return values;
  const target = entities.find((item) => item.id === targetId) ?? null;
  if (!isWorkTemplatesEntity(target)) return values;

  const relatedIds = parseEntityRelationIds(values[bridge.id]);
  const relatedId = relatedIds[0] ?? "";
  // Template selected but not in the page cache yet — do not wipe dest fields
  // with empty copies (page-scoped loads often miss the catalog row).
  if (relatedId) {
    const relatedRecord =
      getEntityValueContext(entities).getRecord(target!.id, relatedId) ?? null;
    if (!relatedRecord) return values;
  }

  const sourceByName = new Map<string, EntityField>();
  for (const field of target!.fields) {
    if (isEntityNameField(field)) continue;
    sourceByName.set(
      normalizeFieldLabel(getEntityFieldDisplayName(field)),
      field,
    );
  }

  const relatedRecord = relatedId
    ? (getEntityValueContext(entities).getRecord(target!.id, relatedId) ?? null)
    : null;

  let next = values;
  for (const dest of entity.fields) {
    if (dest.id === bridge.id) continue;
    if (isEntityNameField(dest)) continue;
    const key = normalizeFieldLabel(getEntityFieldDisplayName(dest));
    if (!TEMPLATE_COPY_FIELD_NAMES.has(key)) continue;
    const source = sourceByName.get(key);
    if (!source) continue;
    if (dest.type !== source.type) continue;
    if (dest.type !== "list" && dest.type !== "number") continue;
    const raw = relatedRecord ? (relatedRecord.values[source.id] ?? "") : "";
    if ((next[dest.id] ?? "") === raw) continue;
    if (next === values) next = { ...values };
    next[dest.id] = raw;
  }
  return next;
}

/** Drop relation values that no longer match filters / nested parent scope. */
function sanitizeDependentRelationValues(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[],
  changedFieldId?: string,
): Record<string, string> {
  const dependentRelations = entity.fields.filter((child) => {
    if (child.type !== "relation") return false;
    if (changedFieldId && child.id === changedFieldId) return false;
    if (
      changedFieldId &&
      child.relationFilter?.matches.some(
        (match) => match.sourceFieldId === changedFieldId,
      )
    ) {
      return true;
    }
    if (
      changedFieldId &&
      child.relationFilter?.conditions.some(
        (condition) =>
          condition.operator === "equalsRecordField" &&
          condition.value === changedFieldId,
      )
    ) {
      return true;
    }
    // Nested sub-entity relations stay in sync with their parent field.
    return getRelationNestedParentField(entity, child, entities) != null;
  });
  if (dependentRelations.length === 0) return values;

  const ctx = getEntityValueContext(entities);
  const next = { ...values };
  for (const child of dependentRelations) {
    const allowed = new Set(
      getRelationFieldOptions(ctx, entity, next, child).map(
        (option) => option.id,
      ),
    );
    const kept = parseEntityRelationIds(next[child.id]).filter((id) =>
      allowed.has(id),
    );
    next[child.id] = serializeEntityRelationIds(kept);
  }
  return next;
}

/**
 * Drop ghost / deleted ids from a relationGroups value using live catalogs.
 * Call on form open, field change, and persist so «Без названия» never sticks.
 */
export function sanitizeEntityRelationGroupsFieldValue(
  field: Pick<EntityField, "type" | "relationGroups">,
  value: string,
  entities: readonly Entity[],
): string {
  if (field.type !== "relationGroups" || !field.relationGroups) return value;
  const levels = field.relationGroups.levels;
  if (levels.length === 0) return value;
  const entityById = new Map(entities.map((item) => [item.id, item]));

  function levelEntityAt(depth: number): Entity | null {
    let previous: string | null = null;
    for (let i = 0; i <= depth; i += 1) {
      const level = levels[i];
      if (!level) return null;
      let entityId: string | null = null;
      if (level.source.kind === "entity") {
        entityId = level.source.entityId;
      } else if (level.source.kind === "field" && previous) {
        const sourceFieldId = level.source.fieldId;
        if (sourceFieldId) {
          const host = entityById.get(previous);
          const source = host?.fields.find((item) => item.id === sourceFieldId);
          entityId = source ? getEntityRelationTargetId(source) : null;
        }
      }
      if (!entityId) return null;
      if (i === depth) return entityById.get(entityId) ?? null;
      previous = entityId;
    }
    return null;
  }

  function isValidId(itemId: string, depth: number): boolean {
    const level = levels[depth];
    if (!level) return false;
    if (depth > 0 && level.source.kind === "field") {
      const sourceFieldId = level.source.fieldId;
      const parentEntity = levelEntityAt(depth - 1);
      const sourceField = parentEntity?.fields.find(
        (item) => item.id === sourceFieldId,
      );
      if (sourceField?.type === "list") {
        const option = sourceField.listOptions.find(
          (item) => item.id === itemId,
        );
        return Boolean(option?.name.trim());
      }
    }
    const host = levelEntityAt(depth);
    if (!host) return false;
    const ctx = getEntityValueContext(entities);
    if (ctx.getRecord(host.id, itemId)) {
      return !isEntityRelationRecordGhost(host, itemId, entities, ctx);
    }
    // Catalog rows that are not in the store yet are unknown, not deleted.
    // Dropping them here writes a truncated «Стадия/отделы» tree.
    if (getEntityRecordsLoadStatus(host.id) !== "loaded") return true;
    // Cold start marks catalogs loaded while the store is still empty.
    return ctx.getRecords(host.id).length === 0;
  }

  return pruneEntityRelationGroupsValue(value, isValidId);
}

function sanitizeRelationGroupsValues(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[],
): Record<string, string> {
  let next = values;
  for (const field of entity.fields) {
    if (field.type !== "relationGroups") continue;
    if (next[field.id] === undefined) continue;
    const cleaned = sanitizeEntityRelationGroupsFieldValue(
      field,
      next[field.id] ?? "",
      entities,
    );
    if (cleaned === (next[field.id] ?? "")) continue;
    if (next === values) next = { ...values };
    next[field.id] = cleaned;
  }
  return next;
}

/** Align relation values with nested parent scope (e.g. on form open). */
export function sanitizeEntityRelationDependencies(
  entity: Entity,
  values: Record<string, string>,
  entities: readonly Entity[],
  options?: {
    /**
     * Soft-fill empty relation destinations from lookups (default true).
     * Disable when seeding a create form from a parent record so participant
     * fields (наблюдатель, принимающий, …) stay empty for free pick.
     */
    syncLookups?: boolean;
  },
): Record<string, string> {
  const syncLookups = options?.syncLookups !== false;
  const sanitized = sanitizeDependentRelationValues(entity, values, entities);
  const groupsClean = sanitizeRelationGroupsValues(entity, sanitized, entities);
  const mirrored = syncLookups
    ? syncRelationsFromLookups(entity, groupsClean, entities, null)
    : groupsClean;
  const afterMirror =
    mirrored === groupsClean
      ? groupsClean
      : sanitizeDependentRelationValues(entity, mirrored, entities);
  const next = sanitizeRelationGroupsValues(entity, afterMirror, entities);
  if (!entity.nameTemplate.trim()) return next;
  return softFillEntityNameFromTemplate(
    getEntityValueContext(entities),
    entity,
    values,
    next,
    null,
  );
}

/** Stored default for a new record (`null` — no default). */
export function resolveEntityFieldDefaultValue(
  field: Pick<
    EntityField,
    | "type"
    | "defaultValue"
    | "relationEntityId"
    | "relationGroups"
    | "allowManualInput"
    | "formula"
  >,
  currentUserRecordId: string | null,
): string | null {
  const config = field.defaultValue;
  if (!config) return null;
  if (
    isEntityComputedFieldType(field.type) &&
    field.allowManualInput !== true
  ) {
    return null;
  }
  const formulaIsDate =
    field.type === "formula" && getEntityFormulaResultType(field) === "date";
  switch (config.kind) {
    case "today":
      if (
        field.type === "datetime" ||
        formulaIsDate ||
        field.type === "lookup"
      ) {
        return todayIsoDate();
      }
      return null;
    case "now":
      if (field.type === "time") return nowTimeHHmm();
      if (
        field.type === "datetime" ||
        formulaIsDate ||
        field.type === "lookup"
      ) {
        return `${todayIsoDate()}T${nowTimeHHmm()}`;
      }
      return null;
    case "currentUser":
      return (field.type === "relation" || field.type === "lookup") &&
        currentUserRecordId
        ? serializeEntityRelationIds([currentUserRecordId])
        : null;
    case "value":
      if (field.type === "relationGroups") {
        return withEntityRelationGroupsDefaults(
          config.value,
          field.relationGroups,
        );
      }
      if (field.type === "period") {
        const period = parseEntityPeriod(config.value);
        return period ? serializeEntityPeriod(period) : null;
      }
      if (field.type === "daysCount") {
        const daysCount = parseEntityDaysCount(config.value);
        return daysCount ? serializeEntityDaysCount(daysCount) : null;
      }
      return config.value;
  }
}

/** Field renders through `RecordValue` (computed value, progress, deadline, file). */
export function isRecordValueDecorated(
  field: EntityField,
  entity?: Pick<Entity, "name" | "namePlural" | "fields">,
) {
  return (
    field.numberDisplay === "progress" ||
    field.numberSignColor != null ||
    (field.type === "datetime" && field.deadline != null) ||
    (entity != null &&
      field.type === "datetime" &&
      isTaskOverdueDeadlineField(entity, field)) ||
    field.type === "formula" ||
    field.type === "rollup" ||
    field.type === "timeHours" ||
    field.type === "relatedTimeHours" ||
    field.type === "lookup" ||
    field.type === "dependencies" ||
    field.type === "relationGroups" ||
    field.type === "file"
  );
}

/** Fill configured defaults for keys that are not present in `values`. */
export function applyEntityFieldDefaults(
  entity: Pick<Entity, "fields">,
  values: Record<string, string>,
  currentUserRecordId: string | null,
): Record<string, string> {
  let next = values;
  for (const field of entity.fields) {
    if (!field.defaultValue || values[field.id] !== undefined) continue;
    if (
      isEntityComputedFieldType(field.type) &&
      field.allowManualInput !== true
    ) {
      continue;
    }
    const value = resolveEntityFieldDefaultValue(field, currentUserRecordId);
    if (value == null) continue;
    if (next === values) next = { ...values };
    next[field.id] = value;
  }
  return next;
}

/**
 * Seed root folders on files tabs when the record has no filesystem yet.
 * Does not overwrite existing entries (including an explicit empty array).
 */
export function applyEntityFilesTabDefaults(
  entity: Pick<Entity, "tabs">,
  values: Record<string, string>,
): Record<string, string> {
  let next = values;
  const createdAt = new Date().toISOString();
  for (const tab of entity.tabs) {
    if (!isEntityFilesTab(tab) || tab.defaultFolders.length === 0) continue;
    const key = getEntityTabFilesValueKey(tab.id);
    if (values[key] !== undefined) continue;
    const entries = buildEntityTabDefaultFileEntries(
      tab.defaultFolders,
      createdAt,
    );
    if (entries.length === 0) continue;
    if (next === values) next = { ...values };
    next[key] = serializeEntityTabFileEntries(entries);
  }
  return next;
}

/**
 * Values for «Дублировать»: fields only (no files, no record number — the
 * database gives the copy its own), name marked as a copy.
 */
export function getEntityRecordCopyValues(
  entity: Pick<Entity, "fields" | "nameTemplate">,
  record: EntityRecord,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of entity.fields) {
    if (field.type === "file" || isEntityAutoNumberField(field)) continue;
    if (
      isEntityComputedFieldType(field.type) &&
      !isEntityFieldManualInputEnabled(field)
    ) {
      continue;
    }
    const value = record.values[field.id];
    if (isEntityNameField(field)) {
      if (value === undefined) continue;
      values[field.id] = value.trim() ? `${value.trim()} (копия)` : value;
      continue;
    }
    if (value === undefined) continue;
    values[field.id] = value;
  }
  return values;
}

function formulaOperandKey(name: string) {
  return name.trim().toLocaleLowerCase("ru");
}

/** Unique editor labels: duplicate captions get the group, then an index. */
function disambiguateFormulaOperandNames(
  items: ReadonlyArray<{ id: string; name: string; group: string }>,
): Array<{ id: string; name: string }> {
  const baseCounts = new Map<string, number>();
  for (const item of items) {
    const key = formulaOperandKey(item.name);
    baseCounts.set(key, (baseCounts.get(key) ?? 0) + 1);
  }

  const labeled = items.map((item) => {
    if ((baseCounts.get(formulaOperandKey(item.name)) ?? 0) <= 1) {
      return { id: item.id, name: item.name };
    }
    const group = item.group.trim();
    return {
      id: item.id,
      name: group ? `${item.name} · ${group}` : `${item.name} · без группы`,
    };
  });

  const labeledCounts = new Map<string, number>();
  for (const item of labeled) {
    const key = formulaOperandKey(item.name);
    labeledCounts.set(key, (labeledCounts.get(key) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  return labeled.map((item) => {
    const key = formulaOperandKey(item.name);
    if ((labeledCounts.get(key) ?? 0) <= 1) return item;
    const index = (seen.get(key) ?? 0) + 1;
    seen.set(key, index);
    return { id: item.id, name: `${item.name} (${index})` };
  });
}

/** Fields a formula of `fieldId` may reference, with editor names. */
export function getEntityFormulaOperands(
  entity: Pick<Entity, "fields">,
  fieldId: string | null,
): Array<{ id: string; name: string }> {
  return disambiguateFormulaOperandNames(
    entity.fields
      .filter(
        (field) =>
          field.id !== fieldId &&
          field.type !== "file" &&
          field.type !== "dependencies" &&
          field.type !== "relationGroups" &&
          field.type !== "period" &&
          field.type !== "daysCount",
      )
      .map((field) => ({
        id: field.id,
        name: getEntityFieldDisplayName(field),
        group: field.group ?? "",
      })),
  );
}

/** Relation fields of any entity that point to `entityId` (rollup sources). */
export function getEntityRollupSources(
  entities: ReadonlyArray<
    Pick<Entity, "id" | "name" | "namePlural" | "fields">
  >,
  entityId: string,
): Array<{
  entityId: string;
  linkFieldId: string;
  label: string;
}> {
  return entities.flatMap((source) =>
    source.fields
      .filter(
        (field) =>
          field.type === "relation" &&
          getEntityRelationTargetId(field) === entityId,
      )
      .map((field) => ({
        entityId: source.id,
        linkFieldId: field.id,
        label: `${source.namePlural.trim() || source.name.trim() || "Без названия"} · по полю «${field.name.trim() || "Связь"}»`,
      })),
  );
}
