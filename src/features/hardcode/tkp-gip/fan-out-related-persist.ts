/**
 * Persist «Расчёты отделов» related-ask updates as one record per
 * stage×department pair (view / costs are per department row).
 */

import { resolveDeptCalculationsNestedTarget } from "../dept-calculations/model/resolve-nested";
import { withNewDeptCalcStatus } from "../dept-calculations/model/status";
import {
  getEntityRecordById,
  getEntityRecords,
  addEntityRecord,
  applyTkpGipDepartmentUsers,
  collectDeptCalculationRecordsForParent,
  collectDeptCalculationSiblingRecords,
  coerceTkpNestedIdsToDepartments,
  collectTkpStageDepartmentPairs,
  collectTkpStageRootIds,
  deptCalculationSoleStagePair,
  deptCalculationValuesMatchStagePair,
  encodeTkpStageDepartmentPair,
  findDeptCalculationParentLinkFields,
  findDeptCalculationUserFields,
  findDeptCalculationsGroupsField,
  findEntityManagerUserField,
  findGipDepartmentRecordId,
  relatedLeadForeignDepartmentIds,
  getEntityConfig,
  getEntityFieldDisplayName,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  isDeptCalculationsEntity,
  isGipDepartmentRecord,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  refreshEntityRecordsByIds,
  removeEntityRecord,
  resolveDepartmentEntity,
  serializeEntityRelationIds,
  SYSTEM_USERS_ENTITY_ID,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";

function sharesParentLink(
  left: Record<string, string | undefined>,
  right: Record<string, string | undefined>,
  linkFields: readonly EntityField[],
): boolean {
  // Without a known parent link field, never treat unrelated rows as siblings
  // (orphan cleanup would otherwise delete every «Расчёт отдела»).
  if (linkFields.length === 0) return false;
  for (const field of linkFields) {
    const leftIds = parseEntityRelationIds(left[field.id]);
    const rightIds = parseEntityRelationIds(right[field.id]);
    if (leftIds.some((id) => rightIds.includes(id))) return true;
  }
  return false;
}

function findForwardChildField(
  parent: Entity,
  childEntityId: string,
): EntityField | null {
  return (
    parent.fields.find(
      (field) =>
        (field.type === "relation" || field.type === "dependencies") &&
        getEntityRelationTargetId(field) === childEntityId,
    ) ?? null
  );
}

async function writeBackChildToParents(
  childEntityId: string,
  childRecordId: string,
  parentLinks: ReadonlyArray<{
    parentEntityId: string;
    parentRecordId: string;
  }>,
) {
  for (const link of parentLinks) {
    const parent =
      getEntityConfig().entities.find(
        (entity) => entity.id === link.parentEntityId,
      ) ?? null;
    if (!parent) continue;
    const field = findForwardChildField(parent, childEntityId);
    if (!field) continue;
    const parentRecord = await getEntityRecordById(parent, link.parentRecordId);
    const existing = parseEntityRelationIds(
      parentRecord?.values[field.id] ?? "",
    );
    if (existing.includes(childRecordId)) continue;
    await updateEntityRecord(link.parentEntityId, link.parentRecordId, {
      [field.id]: serializeEntityRelationIds([...existing, childRecordId]),
    });
  }
}

/** Drop removed fan-out child ids from the parent forward relation. */
async function stripChildrenFromParents(
  childEntityId: string,
  childRecordIds: readonly string[],
  parentLinks: ReadonlyArray<{
    parentEntityId: string;
    parentRecordId: string;
  }>,
) {
  if (childRecordIds.length === 0 || parentLinks.length === 0) return;
  const removeSet = new Set(childRecordIds);
  for (const link of parentLinks) {
    const parent =
      getEntityConfig().entities.find(
        (entity) => entity.id === link.parentEntityId,
      ) ?? null;
    if (!parent) continue;
    const field = findForwardChildField(parent, childEntityId);
    if (!field) continue;
    const parentRecord = await getEntityRecordById(parent, link.parentRecordId);
    if (!parentRecord) continue;
    const existing = parseEntityRelationIds(
      parentRecord.values[field.id] ?? "",
    );
    const next = existing.filter((id) => !removeSet.has(id));
    if (next.length === existing.length) continue;
    await updateEntityRecord(link.parentEntityId, link.parentRecordId, {
      [field.id]: serializeEntityRelationIds(next),
    });
  }
}

function collectParentLinksFromValues(
  linkFields: readonly EntityField[],
  values: Record<string, string | undefined>,
): Array<{ parentEntityId: string; parentRecordId: string }> {
  const links: Array<{ parentEntityId: string; parentRecordId: string }> = [];
  const seen = new Set<string>();
  for (const field of linkFields) {
    const parentEntityId = getEntityRelationTargetId(field);
    if (!parentEntityId) continue;
    for (const parentRecordId of parseEntityRelationIds(values[field.id])) {
      const key = `${parentEntityId}:${parentRecordId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ parentEntityId, parentRecordId });
    }
  }
  return links;
}

async function findSiblingForPair(
  entity: Entity,
  sourceRecordId: string,
  sourceValues: Record<string, string | undefined>,
  groupsFieldId: string,
  pair: { stageId: string; departmentId: string },
  linkFields: readonly EntityField[],
  parent?: { entity: Entity; recordId: string } | null,
): Promise<EntityRecord | null> {
  const match = (record: EntityRecord) =>
    record.id !== sourceRecordId &&
    deptCalculationValuesMatchStagePair(record.values[groupsFieldId], pair);

  // Sibling collector covers rows linked only via the parent forward relation.
  for (const record of await collectDeptCalculationSiblingRecords(
    entity,
    [sourceRecordId],
    parent,
  )) {
    if (match(record)) return record;
  }
  for (const record of await getEntityRecords(entity)) {
    if (!match(record)) continue;
    if (!sharesParentLink(sourceValues, record.values, linkFields)) continue;
    return record;
  }
  return null;
}

function pairKey(pair: { stageId: string; departmentId: string }) {
  return `${pair.stageId}\0${pair.departmentId}`;
}

/**
 * Drop sibling rows that are not exactly one keep stage×department pair.
 * Awaits remote deletes and strips parent forward links — otherwise a refresh
 * merges orphans back into «Стадия/отделы».
 */
async function removeOrphanDeptCalculationSiblings(options: {
  entity: Entity;
  sourceRecordId: string;
  sourceValues: Record<string, string | undefined>;
  groupsFieldId: string;
  keepPairs: ReadonlyArray<{ stageId: string; departmentId: string }>;
  linkFields: readonly EntityField[];
  parentLinks: ReadonlyArray<{
    parentEntityId: string;
    parentRecordId: string;
  }>;
  parent?: { entity: Entity; recordId: string } | null;
}) {
  const {
    entity,
    sourceRecordId,
    sourceValues,
    groupsFieldId,
    keepPairs,
    linkFields,
    parentLinks,
    parent = null,
  } = options;
  const keep = new Set(keepPairs.map(pairKey));
  const live =
    getEntityConfig().entities.find((item) => item.id === entity.id) ?? entity;

  const candidates = new Map<string, EntityRecord>();
  for (const record of await collectDeptCalculationSiblingRecords(
    live,
    [sourceRecordId],
    parent,
  )) {
    candidates.set(record.id, record);
  }
  for (const record of await getEntityRecords(live)) {
    if (record.id === sourceRecordId) continue;
    if (!sharesParentLink(sourceValues, record.values, linkFields)) continue;
    candidates.set(record.id, record);
  }

  // Fan-out model: every sibling must be exactly one keep pair. Legacy/full
  // trees and deleted departments fail that check and must go.
  const toRemove: string[] = [];
  const claimed = new Set<string>();
  for (const record of candidates.values()) {
    if (record.id === sourceRecordId) continue;
    const recordPairs = collectTkpStageDepartmentPairs(
      record.values[groupsFieldId],
    );
    const sole = recordPairs.length === 1 ? pairKey(recordPairs[0]!) : null;
    if (!sole || !keep.has(sole) || claimed.has(sole)) {
      toRemove.push(record.id);
      continue;
    }
    claimed.add(sole);
  }

  // DB-first: confirm every remote delete before detaching from parents.
  await Promise.all(
    toRemove.map((recordId) => removeEntityRecord(entity.id, recordId)),
  );
  await stripChildrenFromParents(entity.id, toRemove, parentLinks);
}

/**
 * Drop «Расчёты отделов» rows whose stage×department is no longer selected on
 * the parent «Стадия/отделы». Ensure only creates missing pairs — without this
 * prune, unchecked departments keep rows and still get fan-out fill tasks.
 */
async function pruneDeptCalculationRowsToParentSelection(options: {
  entity: Entity;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  groupsFieldId: string;
  keepPairs: ReadonlyArray<{ stageId: string; departmentId: string }>;
}): Promise<void> {
  const { entity, parentEntity, parentRecord, groupsFieldId, keepPairs } =
    options;

  const frozenField = parentEntity.fields.find(
    (field) =>
      field.type === "boolean" &&
      field.name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е") ===
        "заморожено",
  );
  const frozenValue = frozenField
    ? (parentRecord.values[frozenField.id] ?? "").trim().toLowerCase()
    : "";
  if (frozenValue === "true" || frozenValue === "1" || frozenValue === "да") {
    return;
  }

  const siblings = await resolveDeptCalculationHealSiblings({
    entity,
    records: [],
    parentEntity,
    parentRecord,
  });
  if (siblings.length === 0) return;

  // Stages without nested departments are an incomplete tree, not a command
  // to wipe every calculation. Production TKP reviews historically stored
  // ГИП rows even when «ГИП» was not nested under the stage.
  if (keepPairs.length === 0) return;

  const entities = getEntityConfig().entities;
  const departmentEntity = resolveDepartmentEntity(entity, entities);
  const gipId = departmentEntity
    ? await findGipDepartmentRecordId(departmentEntity, entities)
    : null;

  const keep = new Set(keepPairs.map(pairKey));
  const toRemove: string[] = [];
  const claimed = new Set<string>();
  for (const record of siblings) {
    const recordPairs = collectTkpStageDepartmentPairs(
      record.values[groupsFieldId],
    );
    // Production TKP labor lives on «ГИП» rows even when the picker omitted
    // that department. Never auto-drop those rows from a stale parent tree.
    if (
      gipId &&
      recordPairs.some((pair) => pair.departmentId.trim() === gipId)
    ) {
      continue;
    }
    const sole = recordPairs.length === 1 ? pairKey(recordPairs[0]!) : null;
    if (!sole || !keep.has(sole) || claimed.has(sole)) {
      toRemove.push(record.id);
      continue;
    }
    claimed.add(sole);
  }
  if (toRemove.length === 0) return;

  const removable: string[] = [];
  for (const recordId of toRemove) {
    const labor = await deptCalculationLaborState(entity, recordId, entities);
    // Keep filled labor, and do not delete when the line lookup is unavailable.
    if (labor !== "empty") continue;
    removable.push(recordId);
  }
  if (removable.length === 0) return;

  const parentLinks = [
    { parentEntityId: parentEntity.id, parentRecordId: parentRecord.id },
  ];
  await Promise.all(
    removable.map((recordId) => removeEntityRecord(entity.id, recordId)),
  );
  await stripChildrenFromParents(entity.id, removable, parentLinks);
}

function findDeptCalculationLineLink(
  host: Entity,
  entities: readonly Entity[],
): { entity: Entity; fieldId: string } | null {
  const nested = resolveDeptCalculationsNestedTarget(host, entities);
  if (nested) {
    return { entity: nested.entity, fieldId: nested.parentLinkFieldId };
  }
  for (const child of entities) {
    const text = `${child.name} ${child.namePlural}`
      .trim()
      .toLocaleLowerCase("ru");
    if (!text.includes("подзадач")) continue;
    const link = child.fields.find(
      (field) =>
        (field.type === "relation" || field.type === "belonging") &&
        getEntityRelationTargetId(field) === host.id,
    );
    if (link) return { entity: child, fieldId: link.id };
  }
  return null;
}

async function deptCalculationLaborState(
  host: Entity,
  recordId: string,
  entities: readonly Entity[],
): Promise<"filled" | "empty" | "unknown"> {
  const lineLink = findDeptCalculationLineLink(host, entities);
  if (!lineLink) return "unknown";
  try {
    const lines = await getEntityRecordsLinkedByField(
      lineLink.entity,
      lineLink.fieldId,
      recordId,
    );
    return lines.length > 0 ? "filled" : "empty";
  } catch (error) {
    console.error("[dept-calc] labor lookup failed", recordId, error);
    return "unknown";
  }
}

async function withGipUsers(options: {
  entity: Entity;
  values: Record<string, string>;
  entities: readonly Entity[];
  groupsFieldId: string;
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): Promise<Record<string, string>> {
  const {
    entity,
    values,
    entities,
    groupsFieldId,
    parentEntity,
    parentRecord,
  } = options;
  if (!parentEntity || !parentRecord) return values;
  return (
    await applyTkpGipDepartmentUsers({
      childEntity: entity,
      childValues: values,
      entities,
      parentEntity,
      parentRecord,
      changedFieldId: groupsFieldId,
    })
  ).values;
}

/** Department catalog «Руководитель» (users) for soft-fill into calc rows. */
function resolveDepartmentCatalogManagerField(
  departmentEntity: Entity,
): EntityField | null {
  let named =
    departmentEntity.fields.find((field) => {
      if (field.type !== "relation" && field.type !== "belonging") return false;
      if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) {
        return false;
      }
      const name = getEntityFieldDisplayName(field)
        .trim()
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е");
      return name === "руководитель" || name.startsWith("руководитель ");
    }) ?? null;
  if (!named) named = findEntityManagerUserField(departmentEntity);
  if (!named) return null;
  if (getEntityRelationTargetId(named) !== SYSTEM_USERS_ENTITY_ID) return null;
  return named;
}

/**
 * Soft-fill empty calc «Руководитель» from the paired department catalog.
 * «ГИП» rows stay for `withGipUsers` (lead). Used so spawn assignees can
 * resolve after fan-out even when the ask only stores stage×department ids.
 */
async function applyCatalogManagerToValues(options: {
  entity: Entity;
  values: Record<string, string>;
  entities: readonly Entity[];
  groupsFieldId: string;
}): Promise<Record<string, string>> {
  const { entity, values, entities, groupsFieldId } = options;
  const { manager } = findDeptCalculationUserFields(entity);
  if (!manager) return values;
  if (parseEntityRelationIds(values[manager.id]).length > 0) return values;
  const departmentEntity = resolveDepartmentEntity(entity, entities);
  if (!departmentEntity) return values;
  const deptManager = resolveDepartmentCatalogManagerField(departmentEntity);
  if (!deptManager) return values;
  let catalogIds: string[] = [];
  for (const pair of collectTkpStageDepartmentPairs(values[groupsFieldId])) {
    if (!pair.departmentId.trim()) continue;
    const deptRecord = await getEntityRecordById(
      departmentEntity,
      pair.departmentId,
    );
    if (!deptRecord) continue;
    if (isGipDepartmentRecord(departmentEntity, deptRecord, entities)) continue;
    catalogIds = parseEntityRelationIds(deptRecord.values[deptManager.id]);
    if (catalogIds.length > 0) break;
  }
  if (catalogIds.length === 0) return values;
  const value =
    manager.relationMultiple === true
      ? serializeEntityRelationIds(catalogIds)
      : serializeEntityRelationIds(catalogIds.slice(0, 1));
  return { ...values, [manager.id]: value };
}

async function withCatalogManagerIfEmpty(options: {
  entity: Entity;
  values: Record<string, string>;
  entities: readonly Entity[];
  groupsFieldId: string;
}): Promise<Record<string, string>> {
  const { entity, values, entities, groupsFieldId } = options;
  const { manager } = findDeptCalculationUserFields(entity);
  if (!manager) return values;
  if (parseEntityRelationIds(values[manager.id]).length > 0) return values;

  const departmentEntity = resolveDepartmentEntity(entity, entities);
  if (!departmentEntity) return values;
  const deptManager = resolveDepartmentCatalogManagerField(departmentEntity);
  if (!deptManager) return values;

  for (const pair of collectTkpStageDepartmentPairs(values[groupsFieldId])) {
    if (!pair.departmentId.trim()) continue;
    const deptRecord = await getEntityRecordById(
      departmentEntity,
      pair.departmentId,
    );
    if (!deptRecord) continue;
    if (isGipDepartmentRecord(departmentEntity, deptRecord, entities)) {
      continue;
    }
    const catalogIds = parseEntityRelationIds(
      deptRecord.values[deptManager.id],
    );
    if (catalogIds.length === 0) continue;
    return {
      ...values,
      [manager.id]:
        manager.relationMultiple === true
          ? serializeEntityRelationIds(catalogIds)
          : serializeEntityRelationIds(catalogIds.slice(0, 1)),
    };
  }
  return values;
}

function userFieldPatch(
  entity: Entity,
  values: Record<string, string>,
): Record<string, string> {
  const { manager, performer } = findDeptCalculationUserFields(entity);
  const patch: Record<string, string> = {};
  for (const field of [manager, performer]) {
    if (!field || values[field.id] === undefined) continue;
    patch[field.id] = values[field.id]!;
  }
  return patch;
}

/**
 * Sibling «Расчёты отделов» for this parent (or the passed record set).
 * Unions parent-scoped discovery (child→parent + forward) with UI seeds so
 * ГИП heal works when either side is incomplete.
 */
async function resolveDeptCalculationHealSiblings(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): Promise<EntityRecord[]> {
  const { entity, records, parentEntity, parentRecord } = options;
  const live =
    getEntityConfig().entities.find((item) => item.id === entity.id) ?? entity;
  const parentRef =
    parentEntity && parentRecord
      ? { entity: parentEntity, recordId: parentRecord.id }
      : null;

  const byId = new Map<string, EntityRecord>();
  if (parentRef) {
    for (const record of await collectDeptCalculationRecordsForParent(
      live,
      parentRef,
    )) {
      byId.set(record.id, record);
    }
  }
  if (records.length > 0) {
    for (const record of await collectDeptCalculationSiblingRecords(
      live,
      records.map((item) => item.id),
      parentRef,
    )) {
      byId.set(record.id, record);
    }
  }
  return [...byId.values()];
}

/** Do not retry the same stage×dept create after a failed persist (avoids UI hang). */
const failedEnsurePairKeys = new Set<string>();

/** Serialize concurrent ensure/heal for the same parent (avoids duplicate rows). */
const ensureDeptCalcInflight = new Map<string, Promise<void>>();

function ensurePairFailKey(
  entityId: string,
  parentRecordId: string | null | undefined,
  stageId: string,
  departmentId: string,
) {
  return `${entityId}:${parentRecordId ?? ""}:${stageId}\0${departmentId}`;
}

function ensureParentLockKey(
  entityId: string,
  parentRecordId: string | null | undefined,
) {
  return `${entityId}:${parentRecordId ?? ""}`;
}

/**
 * Prefer the richer fan-out row when collapsing duplicates of the same
 * stage×department (hours / deadline / description / filled manager).
 */
function scoreDeptCalculationDuplicate(
  entity: Entity,
  record: EntityRecord,
  groupsFieldId: string,
): number {
  let score = 0;
  if (deptCalculationSoleStagePair(record.values[groupsFieldId])) score += 100;
  const { manager } = findDeptCalculationUserFields(entity);
  if (manager && parseEntityRelationIds(record.values[manager.id]).length > 0) {
    score += 10;
  }
  for (const field of entity.fields) {
    const name = getEntityFieldDisplayName(field)
      .trim()
      .toLocaleLowerCase("ru")
      .replaceAll("ё", "е");
    const raw = (record.values[field.id] ?? "").trim();
    if (!raw) continue;
    if (name.includes("срок")) score += 5;
    if (name.includes("описан")) score += 5;
    if (
      name.includes("час") ||
      name.includes("итог") ||
      name.includes("сумм")
    ) {
      const n = Number(raw.replace(",", "."));
      if (Number.isFinite(n) && n !== 0) score += 20;
    }
  }
  return score;
}

/**
 * Drop extra «Расчёты отделов» rows that share the same sole stage×department
 * under one parent. Keeps the richest row; strips parent forward links.
 */
export async function dedupeDeptCalculationSiblingPairs(options: {
  entity: Entity;
  records?: readonly EntityRecord[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): Promise<EntityRecord[]> {
  const {
    entity,
    records = [],
    parentEntity = null,
    parentRecord = null,
  } = options;
  if (!isDeptCalculationsEntity(entity)) return [...records];
  const groupsField = findDeptCalculationsGroupsField(entity);
  if (!groupsField) return [...records];

  const siblings = await resolveDeptCalculationHealSiblings({
    entity,
    records,
    parentEntity,
    parentRecord,
  });
  if (siblings.length <= 1) return siblings;

  const byPair = new Map<string, EntityRecord[]>();
  const multiPair: EntityRecord[] = [];
  for (const record of siblings) {
    const sole = deptCalculationSoleStagePair(record.values[groupsField.id]);
    if (!sole) {
      multiPair.push(record);
      continue;
    }
    const key = pairKey(sole);
    const list = byPair.get(key) ?? [];
    list.push(record);
    byPair.set(key, list);
  }

  const keepIds = new Set<string>();
  const toRemove: string[] = [];
  const entities = getEntityConfig().entities;
  for (const list of byPair.values()) {
    if (list.length === 1) {
      keepIds.add(list[0]!.id);
      continue;
    }
    const laborById = new Map<string, "filled" | "empty" | "unknown">();
    for (const record of list) {
      laborById.set(
        record.id,
        await deptCalculationLaborState(entity, record.id, entities),
      );
    }
    const ranked = [...list].sort((left, right) => {
      const laborRank = (id: string) =>
        laborById.get(id) === "filled" ? 1 : 0;
      const laborDiff = laborRank(right.id) - laborRank(left.id);
      if (laborDiff !== 0) return laborDiff;
      const scoreDiff =
        scoreDeptCalculationDuplicate(entity, right, groupsField.id) -
        scoreDeptCalculationDuplicate(entity, left, groupsField.id);
      if (scoreDiff !== 0) return scoreDiff;
      return left.id.localeCompare(right.id);
    });
    keepIds.add(ranked[0]!.id);
    for (const extra of ranked.slice(1)) {
      if (laborById.get(extra.id) !== "empty") {
        keepIds.add(extra.id);
        continue;
      }
      toRemove.push(extra.id);
    }
  }

  // Legacy multi-pair trees: drop when every pair already has a sole row.
  for (const record of multiPair) {
    const pairs = collectTkpStageDepartmentPairs(record.values[groupsField.id]);
    const covered =
      pairs.length > 0 &&
      pairs.every((pair) => {
        const key = pairKey(pair);
        const holders = byPair.get(key) ?? [];
        return holders.some((item) => keepIds.has(item.id));
      });
    if (covered || pairs.length === 0) {
      toRemove.push(record.id);
      continue;
    }
    keepIds.add(record.id);
  }

  if (toRemove.length === 0) {
    return siblings.filter((record) => keepIds.has(record.id));
  }

  const removable: string[] = [];
  for (const recordId of toRemove) {
    const labor = await deptCalculationLaborState(entity, recordId, entities);
    if (labor !== "empty") {
      keepIds.add(recordId);
      continue;
    }
    removable.push(recordId);
  }
  if (removable.length === 0) {
    return siblings.filter((record) => keepIds.has(record.id));
  }

  const linkFields = findDeptCalculationParentLinkFields(entity, parentEntity);
  const parentLinks =
    parentEntity && parentRecord
      ? [{ parentEntityId: parentEntity.id, parentRecordId: parentRecord.id }]
      : siblings.flatMap((record) =>
          collectParentLinksFromValues(linkFields, record.values),
        );

  await Promise.all(
    removable.map((recordId) => removeEntityRecord(entity.id, recordId)),
  );
  await stripChildrenFromParents(entity.id, removable, parentLinks);

  return siblings.filter((record) => keepIds.has(record.id));
}

/** Clear failed GIP creates for this parent so a new heal can finish all stages. */
function clearFailedGipEnsureKeys(
  entityId: string,
  parentRecordId: string | null | undefined,
  gipId: string,
) {
  const prefix = `${entityId}:${parentRecordId ?? ""}:`;
  const suffix = `\0${gipId}`;
  for (const key of [...failedEnsurePairKeys]) {
    if (key.startsWith(prefix) && key.endsWith(suffix)) {
      failedEnsurePairKeys.delete(key);
    }
  }
}

/**
 * Stage ids that still need a «ГИП» calculation row for this parent.
 * Uses parent «Стадия/отделы» roots + all linked siblings (not a filtered UI list).
 */
export async function missingDeptCalculationGipStageIds(options: {
  entity: Entity;
  entities: readonly Entity[];
  parentEntity: Entity;
  parentRecord: EntityRecord;
  /** Optional UI seeds — used when parent links are not written yet. */
  seedRecords?: readonly EntityRecord[];
}): Promise<string[]> {
  const {
    entity,
    entities,
    parentEntity,
    parentRecord,
    seedRecords = [],
  } = options;
  if (!isDeptCalculationsEntity(entity) || !isTkpAnalysisEntity(parentEntity)) {
    return [];
  }
  const groupsField = findDeptCalculationsGroupsField(entity);
  const departmentEntity = resolveDepartmentEntity(entity, entities);
  if (!groupsField || !departmentEntity) return [];
  const gipId = await findGipDepartmentRecordId(departmentEntity, entities);
  if (!gipId) return [];

  const siblings = await resolveDeptCalculationHealSiblings({
    entity,
    records: seedRecords,
    parentEntity,
    parentRecord,
  });

  const stages = new Set<string>();
  const gipStages = new Set<string>();
  for (const record of siblings) {
    for (const pair of collectTkpStageDepartmentPairs(
      record.values[groupsField.id],
    )) {
      const stageId = pair.stageId.trim();
      const departmentId = pair.departmentId.trim();
      if (!stageId) continue;
      stages.add(stageId);
      if (departmentId === gipId) gipStages.add(stageId);
    }
  }

  const parentGroups =
    findDeptCalculationsGroupsField(parentEntity) ??
    parentEntity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ??
    null;
  const parentValue = parentGroups
    ? parentRecord.values[parentGroups.id]
    : undefined;
  if (parentGroups) {
    for (const stageId of collectTkpStageRootIds(parentValue)) {
      stages.add(stageId);
    }
  }

  const selectedGipStages = new Set<string>();
  for (const pair of collectTkpStageDepartmentPairs(parentValue)) {
    if (pair.departmentId.trim() === gipId) {
      selectedGipStages.add(pair.stageId.trim());
    }
  }

  // «ГИП» is an explicit choice on the stage. Filling stage does not add it
  // to stages that did not select «ГИП».
  return [...stages]
    .filter((stageId) => {
      if (gipStages.has(stageId)) return false;
      return selectedGipStages.has(stageId);
    })
    .sort();
}

/**
 * Heal missing fan-out rows for this «Разбор ТКП» parent:
 * 1) stage×department pairs already selected on the parent tree, including «ГИП»
 * 2) «ГИП» is not appended to a stage that did not select it
 *
 * Existence is checked among siblings of this parent only — another ТКП
 * already having ПД×ГИП must not block creating it here.
 * Concurrent calls for the same parent share one run; afterwards duplicates
 * of the same stage×department are collapsed.
 */
export async function ensureDeptCalculationGipRows(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
  /** View heal: only create missing «ГИП» rows, not other departments. */
  gipOnly?: boolean;
  /** Task stage before the host record moves to «На заполнении ГИПа». */
  triggerOptionId?: string | null;
}): Promise<void> {
  const { entity, records, parentEntity, parentRecord } = options;
  if (!isDeptCalculationsEntity(entity)) return;
  if (records.length === 0 && !(parentEntity && parentRecord)) return;

  const lockKey = ensureParentLockKey(entity.id, parentRecord?.id ?? null);
  // Queue behind any in-flight ensure for this parent so parallel heal +
  // stage-spawn + task-open cannot each insert the same stage×department.
  const previous = ensureDeptCalcInflight.get(lockKey) ?? Promise.resolve();
  const work = previous
    .catch(() => undefined)
    .then(() => runEnsureDeptCalculationGipRows(options));
  const tracked = work.finally(() => {
    if (ensureDeptCalcInflight.get(lockKey) === tracked) {
      ensureDeptCalcInflight.delete(lockKey);
    }
  });
  ensureDeptCalcInflight.set(lockKey, tracked);
  await work;
}

async function runEnsureDeptCalculationGipRows(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
  gipOnly?: boolean;
  triggerOptionId?: string | null;
}): Promise<void> {
  const {
    entity,
    records,
    entities,
    parentEntity,
    parentRecord,
    gipOnly = false,
  } = options;

  const groupsField = findDeptCalculationsGroupsField(entity);
  const departmentEntity = resolveDepartmentEntity(entity, entities);
  if (!groupsField || !departmentEntity) return;
  const gipId = await findGipDepartmentRecordId(departmentEntity, entities);
  if (!gipId) {
    console.warn(
      "[dept-calc] GIP catalog department not found — selected departments still fan out",
    );
  }

  // Fresh view heal: allow another attempt at selected «ГИП» rows.
  if (gipOnly && gipId) {
    clearFailedGipEnsureKeys(entity.id, parentRecord?.id, gipId);
  }

  // Parent-scoped siblings (belonging + forward). Seeds only as fallback.
  const siblings = await resolveDeptCalculationHealSiblings({
    entity,
    records,
    parentEntity,
    parentRecord,
  });

  const existingKeys = new Set<string>();
  for (const record of siblings) {
    for (const pair of collectTkpStageDepartmentPairs(
      record.values[groupsField.id],
    )) {
      const stageId = pair.stageId.trim();
      const departmentId = pair.departmentId.trim();
      if (!stageId || !departmentId) continue;
      existingKeys.add(`${stageId}\0${departmentId}`);
    }
  }

  // Parent «Стадия/отделы»: stage roots (+ optional restore of selected depts).
  const missingPairs: Array<{ stageId: string; departmentId: string }> = [];
  const missingPairKeys = new Set<string>();
  const parentRecordId = parentRecord?.id ?? null;
  const pushMissing = (stageId: string, departmentId: string) => {
    const key = `${stageId}\0${departmentId}`;
    if (existingKeys.has(key) || missingPairKeys.has(key)) return;
    if (
      failedEnsurePairKeys.has(
        ensurePairFailKey(entity.id, parentRecordId, stageId, departmentId),
      )
    ) {
      return;
    }
    missingPairKeys.add(key);
    missingPairs.push({ stageId, departmentId });
  };

  const foreignDepartments =
    parentRecord && parentEntity && isTkpAnalysisEntity(parentEntity)
      ? await relatedLeadForeignDepartmentIds(parentRecord.id)
      : new Set<string>();

  if (parentEntity && parentRecord && isTkpAnalysisEntity(parentEntity)) {
    const parentGroups =
      findDeptCalculationsGroupsField(parentEntity) ??
      parentEntity.fields.find(
        (field) =>
          field.type === "relationGroups" &&
          Boolean(field.relationGroups?.levels.length),
      ) ??
      null;
    if (parentGroups) {
      const parentValue = parentRecord.values[parentGroups.id];
      for (const pair of collectTkpStageDepartmentPairs(parentValue)) {
        const stageId = pair.stageId.trim();
        const departmentId = pair.departmentId.trim();
        if (!stageId || !departmentId) continue;
        // Отдел другого юрлица считается в связанном лиде, не на основном.
        if (foreignDepartments.has(departmentId)) continue;
        // View heal restores only missing «ГИП» rows that were selected.
        if (gipOnly && departmentId !== gipId) continue;
        pushMissing(stageId, departmentId);
      }
    }
  }

  if (missingPairs.length > 0) {
    const linkFields = findDeptCalculationParentLinkFields(
      entity,
      parentEntity,
    );
    const template = siblings[0] ?? records[0] ?? null;
    const { manager, performer } = findDeptCalculationUserFields(entity);
    const templateLinks = template
      ? collectParentLinksFromValues(linkFields, template.values)
      : [];
    const ensuredParentLinks =
      templateLinks.length > 0
        ? templateLinks
        : parentEntity && parentRecord
          ? [
              {
                parentEntityId: parentEntity.id,
                parentRecordId: parentRecord.id,
              },
            ]
          : [];

    const withParentLinks = (
      values: Record<string, string>,
    ): Record<string, string> => {
      if (!parentEntity || !parentRecord || linkFields.length === 0) {
        return values;
      }
      let next = values;
      for (const field of linkFields) {
        if (getEntityRelationTargetId(field) !== parentEntity.id) continue;
        const existing = parseEntityRelationIds(next[field.id]);
        if (existing.includes(parentRecord.id)) continue;
        if (next === values) next = { ...values };
        next[field.id] = serializeEntityRelationIds([
          ...existing,
          parentRecord.id,
        ]);
      }
      return next;
    };

    for (const pair of missingPairs) {
      try {
        const live =
          getEntityConfig().entities.find((item) => item.id === entity.id) ??
          entity;
        const liveSiblings = await resolveDeptCalculationHealSiblings({
          entity: live,
          records: siblings.length > 0 ? siblings : records,
          parentEntity,
          parentRecord,
        });
        const already = liveSiblings.some((record) =>
          deptCalculationValuesMatchStagePair(
            record.values[groupsField.id],
            pair,
          ),
        );
        if (already) continue;

        const encoded = encodeTkpStageDepartmentPair(pair);
        if (!encoded) continue;
        // Only parent links — never copy nested lines / costs from a sibling.
        const seed: Record<string, string> = { [groupsField.id]: encoded };
        const deptField = entity.fields.find((field) => {
          if (field.type !== "relation" && field.type !== "belonging") {
            return false;
          }
          if (getEntityRelationTargetId(field) !== departmentEntity.id) {
            return false;
          }
          const name = getEntityFieldDisplayName(field)
            .trim()
            .toLocaleLowerCase("ru")
            .replaceAll("ё", "е");
          return name === "отдел" || name.startsWith("отдел ");
        });
        if (deptField && pair.departmentId.trim()) {
          seed[deptField.id] = serializeEntityRelationIds([
            pair.departmentId.trim(),
          ]);
        }
        if (template) {
          for (const field of linkFields) {
            const value = (template.values[field.id] ?? "").trim();
            if (value) seed[field.id] = value;
          }
        }
        for (const field of [manager, performer]) {
          if (!field) continue;
          seed[field.id] = "";
        }
        const createBase = withParentLinks(seed);
        const withUsers = await applyCatalogManagerToValues({
          entity,
          values: await withGipUsers({
            entity,
            values: createBase,
            entities,
            groupsFieldId: groupsField.id,
            parentEntity,
            parentRecord,
          }),
          entities,
          groupsFieldId: groupsField.id,
        });
        const nameField = entity.fields.find(
          (field) => field.name.trim().toLocaleLowerCase("ru") === "название",
        );
        const namedValues =
          nameField && !(withUsers[nameField.id] ?? "").trim()
            ? { ...withUsers, [nameField.id]: "Расчёт отдела" }
            : withUsers;
        const createValues = withNewDeptCalcStatus(entity, namedValues);
        const created = await addEntityRecord(entity.id, createValues);
        if (ensuredParentLinks.length > 0) {
          await writeBackChildToParents(
            entity.id,
            created.id,
            ensuredParentLinks,
          );
        }
      } catch (error: unknown) {
        failedEnsurePairKeys.add(
          ensurePairFailKey(
            entity.id,
            parentRecordId,
            pair.stageId,
            pair.departmentId,
          ),
        );
        console.warn(
          "[dept-calc] failed to ensure stage×department row",
          pair,
          error,
        );
      }
    }
  }

  // Unchecked departments on the parent must drop their calc rows — otherwise
  // linkedChild fan-out still spawns fill tasks for them.
  if (
    !gipOnly &&
    parentEntity &&
    parentRecord &&
    isTkpAnalysisEntity(parentEntity)
  ) {
    const parentGroups =
      findDeptCalculationsGroupsField(parentEntity) ??
      parentEntity.fields.find(
        (field) =>
          field.type === "relationGroups" &&
          Boolean(field.relationGroups?.levels.length),
      ) ??
      null;
    if (parentGroups) {
      // Open tabs can keep a parent snapshot from before «ГИП» was nested.
      // Prune against the live tree, not that stale in-memory copy.
      await refreshEntityRecordsByIds([parentRecord.id]);
      const liveParent =
        (await getEntityRecordById(parentEntity, parentRecord.id)) ??
        parentRecord;
      const parentValue = liveParent.values[parentGroups.id];
      const stageRoots = collectTkpStageRootIds(parentValue)
        .map((stageId) => stageId.trim())
        .filter(Boolean);
      // Empty tree — do not wipe siblings (heal may still be filling roots).
      if (stageRoots.length > 0) {
        const keepPairs: Array<{ stageId: string; departmentId: string }> = [];
        const keepSeen = new Set<string>();
        const pushKeep = (stageId: string, departmentId: string) => {
          const key = pairKey({ stageId, departmentId });
          if (!stageId || !departmentId || keepSeen.has(key)) return;
          keepSeen.add(key);
          keepPairs.push({ stageId, departmentId });
        };
        for (const pair of collectTkpStageDepartmentPairs(parentValue)) {
          pushKeep(pair.stageId.trim(), pair.departmentId.trim());
        }
        await pruneDeptCalculationRowsToParentSelection({
          entity,
          parentEntity,
          parentRecord: liveParent,
          groupsFieldId: groupsField.id,
          keepPairs,
        });
      }
    }
  }

  // Collapse race duplicates even when nothing was missing this pass.
  await dedupeDeptCalculationSiblingPairs({
    entity,
    records,
    parentEntity,
    parentRecord,
  });

  // Existing rows (including related-lead placeholders) may have been created
  // before the catalog head was known. Fill empty managers before spawn.
  if (parentEntity && parentRecord) {
    await backfillDeptCalculationManagers({
      entity,
      entities,
      parentEntity,
      parentRecord,
    });
  }
}

/**
 * Write catalog / lead-GIP heads onto calc rows whose «Руководитель» is empty.
 * Does not overwrite a manager that is already set.
 */
async function backfillDeptCalculationManagers(options: {
  entity: Entity;
  entities: readonly Entity[];
  parentEntity: Entity;
  parentRecord: EntityRecord;
}): Promise<void> {
  const { entity, entities, parentEntity, parentRecord } = options;
  const groupsField = findDeptCalculationsGroupsField(entity);
  const { manager } = findDeptCalculationUserFields(entity);
  if (!groupsField || !manager) return;

  const siblings = await resolveDeptCalculationHealSiblings({
    entity,
    records: [],
    parentEntity,
    parentRecord,
  });
  for (const record of siblings) {
    if (parseEntityRelationIds(record.values[manager.id]).length > 0) continue;
    const withUsers = await withGipUsers({
      entity,
      values: record.values,
      entities,
      groupsFieldId: groupsField.id,
      parentEntity,
      parentRecord,
    });
    const filled = await withCatalogManagerIfEmpty({
      entity,
      values: withUsers,
      entities,
      groupsFieldId: groupsField.id,
    });
    const nextManager = (filled[manager.id] ?? "").trim();
    if (!nextManager) continue;
    await updateEntityRecord(entity.id, record.id, {
      [manager.id]: nextManager,
    });
  }
}

/**
 * Soft-fill empty «Руководитель» on non-ГИП calc rows from the department
 * catalog (users relation only). Display still resolves from catalog even
 * when this cannot write (custom people target).
 */
export async function syncDeptCalculationCatalogManagers(options: {
  entity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
}): Promise<void> {
  const { entity, records, entities } = options;
  if (!isDeptCalculationsEntity(entity)) return;
  const groupsField = findDeptCalculationsGroupsField(entity);
  const { manager } = findDeptCalculationUserFields(entity);
  const departmentEntity = resolveDepartmentEntity(entity, entities);
  if (!groupsField || !manager || !departmentEntity) return;

  // Prefer a field literally named «Руководитель» that targets users.
  let deptManager =
    departmentEntity.fields.find((field) => {
      if (field.type !== "relation" && field.type !== "belonging") return false;
      if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) {
        return false;
      }
      const name = getEntityFieldDisplayName(field)
        .trim()
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е");
      return name === "руководитель" || name.startsWith("руководитель ");
    }) ?? null;
  if (!deptManager) {
    deptManager = findEntityManagerUserField(departmentEntity);
  }
  if (!deptManager) return;
  if (getEntityRelationTargetId(deptManager) !== SYSTEM_USERS_ENTITY_ID) {
    return;
  }

  for (const record of records) {
    const existing = parseEntityRelationIds(record.values[manager.id]);
    if (existing.length > 0) continue;
    let catalogIds: string[] = [];
    for (const pair of collectTkpStageDepartmentPairs(
      record.values[groupsField.id],
    )) {
      if (!pair.departmentId.trim()) continue;
      const deptRecord = await getEntityRecordById(
        departmentEntity,
        pair.departmentId,
      );
      if (!deptRecord) continue;
      if (isGipDepartmentRecord(departmentEntity, deptRecord, entities)) {
        continue;
      }
      catalogIds = parseEntityRelationIds(deptRecord.values[deptManager.id]);
      if (catalogIds.length > 0) break;
    }
    if (catalogIds.length === 0) continue;
    const value =
      manager.relationMultiple === true
        ? serializeEntityRelationIds(catalogIds)
        : serializeEntityRelationIds(catalogIds.slice(0, 1));
    await updateEntityRecord(entity.id, record.id, {
      ...record.values,
      [manager.id]: value,
    });
  }
}

/**
 * Write a related-ask patch. When «Стадия/отделы» has several departments,
 * expand into one linked row per stage×department (keeps the source row as
 * the first pair, creates/reuses siblings for the rest).
 */
export async function persistDeptCalculationRelatedUpdate(options: {
  entity: Entity;
  recordId: string;
  patch: Record<string, string>;
  entities: readonly Entity[];
  parentEntity?: Entity | null;
  parentRecord?: EntityRecord | null;
}): Promise<void> {
  const { entity, recordId, patch, entities, parentEntity, parentRecord } =
    options;
  if (!isDeptCalculationsEntity(entity)) {
    await updateEntityRecord(entity.id, recordId, patch);
    return;
  }

  const groupsField = findDeptCalculationsGroupsField(entity);
  if (!groupsField || patch[groupsField.id] === undefined) {
    await updateEntityRecord(entity.id, recordId, patch);
    return;
  }

  const ensuredGroups = await coerceTkpNestedIdsToDepartments({
    groupsValue: patch[groupsField.id] ?? "",
    hostEntity: entity,
    entities,
    parentEntity,
    parentRecord,
  });
  const pairs = collectTkpStageDepartmentPairs(ensuredGroups).filter((pair) =>
    Boolean(pair.departmentId.trim()),
  );

  const liveEntity =
    getEntityConfig().entities.find((item) => item.id === entity.id) ?? entity;
  const sourceRecord = await getEntityRecordById(liveEntity, recordId);
  const linkFields = findDeptCalculationParentLinkFields(entity, parentEntity);
  const baseValues: Record<string, string> = {
    ...(sourceRecord?.values ?? {}),
    ...patch,
  };
  const parentLinks = collectParentLinksFromValues(linkFields, baseValues);

  // Guarantee child→parent links so reload can discover fan-out siblings
  // even when the parent forward relation was never updated.
  const ensuredParentLinks =
    parentLinks.length > 0
      ? parentLinks
      : parentEntity && parentRecord
        ? [{ parentEntityId: parentEntity.id, parentRecordId: parentRecord.id }]
        : [];
  const withParentLinks = (
    values: Record<string, string>,
  ): Record<string, string> => {
    if (!parentEntity || !parentRecord || linkFields.length === 0) {
      return values;
    }
    let next = values;
    for (const field of linkFields) {
      if (getEntityRelationTargetId(field) !== parentEntity.id) continue;
      const existing = parseEntityRelationIds(next[field.id]);
      if (existing.includes(parentRecord.id)) continue;
      if (next === values) next = { ...values };
      next[field.id] = serializeEntityRelationIds([
        ...existing,
        parentRecord.id,
      ]);
    }
    return next;
  };
  const parentLinkPatch = (values: Record<string, string>) => {
    if (!parentEntity) return {};
    const entries: Array<[string, string]> = [];
    for (const field of linkFields) {
      if (getEntityRelationTargetId(field) !== parentEntity.id) continue;
      const value = (values[field.id] ?? "").trim();
      if (!value) continue;
      entries.push([field.id, value]);
    }
    return Object.fromEntries(entries);
  };

  const linkedSourceValues = withParentLinks(baseValues);
  const parentRef =
    parentEntity && parentRecord
      ? { entity: parentEntity, recordId: parentRecord.id }
      : null;
  // Never copy the merged multi-dept tree onto fan-out sibling rows.
  const siblingPatch = { ...patch };
  delete siblingPatch[groupsField.id];

  if (pairs.length <= 1) {
    const groupsValue =
      pairs.length === 1
        ? encodeTkpStageDepartmentPair(pairs[0]!)
        : ensuredGroups;
    const merged = await withCatalogManagerIfEmpty({
      entity,
      values: await withGipUsers({
        entity,
        values: withParentLinks({
          ...baseValues,
          [groupsField.id]: groupsValue,
        }),
        entities,
        groupsFieldId: groupsField.id,
        parentEntity,
        parentRecord,
      }),
      entities,
      groupsFieldId: groupsField.id,
    });
    await updateEntityRecord(entity.id, recordId, {
      ...siblingPatch,
      [groupsField.id]: groupsValue,
      ...userFieldPatch(entity, merged),
      ...parentLinkPatch(merged),
    });
    if (ensuredParentLinks.length > 0) {
      await writeBackChildToParents(entity.id, recordId, ensuredParentLinks);
    }
    await removeOrphanDeptCalculationSiblings({
      entity,
      sourceRecordId: recordId,
      sourceValues: linkedSourceValues,
      groupsFieldId: groupsField.id,
      keepPairs: pairs,
      linkFields,
      parentLinks: ensuredParentLinks,
      parent: parentRef,
    });
    return;
  }

  const first = pairs[0]!;
  const firstMerged = await withCatalogManagerIfEmpty({
    entity,
    values: await withGipUsers({
      entity,
      values: withParentLinks({
        ...baseValues,
        [groupsField.id]: encodeTkpStageDepartmentPair(first),
      }),
      entities,
      groupsFieldId: groupsField.id,
      parentEntity,
      parentRecord,
    }),
    entities,
    groupsFieldId: groupsField.id,
  });

  await updateEntityRecord(entity.id, recordId, {
    ...siblingPatch,
    [groupsField.id]: encodeTkpStageDepartmentPair(first),
    ...userFieldPatch(entity, firstMerged),
    ...parentLinkPatch(firstMerged),
  });
  if (ensuredParentLinks.length > 0) {
    await writeBackChildToParents(entity.id, recordId, ensuredParentLinks);
  }

  for (const pair of pairs.slice(1)) {
    const live =
      getEntityConfig().entities.find((item) => item.id === entity.id) ??
      entity;
    const existing = sourceRecord
      ? await findSiblingForPair(
          live,
          recordId,
          linkedSourceValues,
          groupsField.id,
          pair,
          linkFields,
          parentRef,
        )
      : null;
    const encoded = encodeTkpStageDepartmentPair(pair);

    if (existing) {
      const siblingMerged = await withCatalogManagerIfEmpty({
        entity,
        values: await withGipUsers({
          entity,
          values: withParentLinks({
            ...existing.values,
            ...siblingPatch,
            [groupsField.id]: encoded,
          }),
          entities,
          groupsFieldId: groupsField.id,
          parentEntity,
          parentRecord,
        }),
        entities,
        groupsFieldId: groupsField.id,
      });
      await updateEntityRecord(entity.id, existing.id, {
        ...siblingPatch,
        [groupsField.id]: encoded,
        ...userFieldPatch(entity, siblingMerged),
        ...parentLinkPatch(siblingMerged),
      });
      if (ensuredParentLinks.length > 0) {
        await writeBackChildToParents(
          entity.id,
          existing.id,
          ensuredParentLinks,
        );
      }
      continue;
    }

    // Do not wipe manager/performer — soft-fill from catalog / GIP below.
    const createBase = withParentLinks({
      ...baseValues,
      [groupsField.id]: encoded,
    });
    const createValues = await withCatalogManagerIfEmpty({
      entity,
      values: await withGipUsers({
        entity,
        values: createBase,
        entities,
        groupsFieldId: groupsField.id,
        parentEntity,
        parentRecord,
      }),
      entities,
      groupsFieldId: groupsField.id,
    });
    // DB-first insert — the record is persisted before we link it to parents.
    const created = await addEntityRecord(
      entity.id,
      withNewDeptCalcStatus(entity, createValues),
    );
    if (ensuredParentLinks.length > 0) {
      await writeBackChildToParents(entity.id, created.id, ensuredParentLinks);
    }
  }

  await removeOrphanDeptCalculationSiblings({
    entity,
    sourceRecordId: recordId,
    sourceValues: linkedSourceValues,
    groupsFieldId: groupsField.id,
    keepPairs: pairs,
    linkFields,
    parentLinks: ensuredParentLinks,
    parent: parentRef,
  });
}
