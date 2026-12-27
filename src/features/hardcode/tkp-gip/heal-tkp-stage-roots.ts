/**
 * Ensure «Стадия/отделы» on «Разбор ТКП» keeps every stage from the launch
 * protocol. Missing roots are added; existing department choices stay.
 */

import { collectRecordsLinkedToParent } from "@/entities/automation";
import {
  findTkpLeadRelationField,
  getEntityConfig,
  getEntityRecordById,
  getEntityRecordsByFieldText,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  getEntityValueContext,
  getRelationGroupsLevelEntityId,
  isEntityNameField,
  isEntityRelationRecordGhost,
  isTkpAnalysisEntity,
  parseEntityListValueIds,
  relatedLeadAllowedStageIds,
  parseEntityRelationGroups,
  parseEntityRelationIds,
  primeEntityRecordsByIds,
  serializeEntityRelationGroups,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityRelationGroupNode,
} from "@/entities/entity";

const PROTO_STAGE_FIELD_KEYS = [
  "стадии проекта",
  "стадии",
  "stages",
  "project stages",
] as const;

const PROTO_ENTITY_KEYS = [
  "протокол запуска",
  "протоколы запуска",
  "протокол",
  "launch protocol",
] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function nameMatches(
  candidates: readonly string[],
  keys: readonly string[],
): boolean {
  const normalized = candidates
    .map((item) => normalizeName(item))
    .filter(Boolean);
  return keys.some((key) => {
    const needle = normalizeName(key);
    return normalized.some(
      (value) => value === needle || value.includes(needle),
    );
  });
}

function findTkpGroupsField(entity: Entity) {
  return (
    entity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length) &&
        normalizeName(field.name).includes("отдел"),
    ) ??
    entity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ??
    null
  );
}

function findProtocolEntity(entities: readonly Entity[]): Entity | null {
  return (
    entities.find((entity) =>
      nameMatches(
        [entity.id, entity.name, entity.namePlural],
        PROTO_ENTITY_KEYS,
      ),
    ) ?? null
  );
}

function findProtocolStagesField(protocol: Entity) {
  return (
    protocol.fields.find(
      (field) =>
        (field.type === "list" ||
          field.type === "relation" ||
          field.type === "belonging") &&
        nameMatches([field.name], PROTO_STAGE_FIELD_KEYS),
    ) ??
    protocol.fields.find(
      (field) =>
        field.type === "list" &&
        field.listMultiple &&
        nameMatches([field.name], ["стади"]),
    ) ??
    null
  );
}

function stageIdsFromProtocolValue(
  field: { type: string },
  raw: string | undefined,
): string[] {
  if (field.type === "list") return parseEntityListValueIds(raw);
  return parseEntityRelationIds(raw);
}

function liveEntity(entity: Entity): Entity {
  return (
    getEntityConfig().entities.find((item) => item.id === entity.id) ?? entity
  );
}

function catalogEntityForGroups(
  field: EntityField,
  entities: readonly Entity[],
): Entity | null {
  const level = field.relationGroups?.levels[0];
  if (!level) return null;
  const entityId = getRelationGroupsLevelEntityId(level, null, () => null);
  if (!entityId) return null;
  return entities.find((item) => item.id === entityId) ?? null;
}

function isCatalogRoot(
  catalog: Entity,
  recordId: string,
  entities: readonly Entity[],
): boolean {
  const live = liveEntity(catalog);
  const ctx = getEntityValueContext(entities);
  if (!ctx.getRecord(live.id, recordId)) return false;
  return !isEntityRelationRecordGhost(live, recordId, entities, ctx);
}

function mergeChildNodes(
  left: readonly EntityRelationGroupNode[],
  right: readonly EntityRelationGroupNode[],
): EntityRelationGroupNode[] {
  const byId = new Map<string, EntityRelationGroupNode>();
  for (const node of [...left, ...right]) {
    const id = node.id.trim();
    if (!id) continue;
    const prev = byId.get(id);
    byId.set(id, {
      id,
      children: prev
        ? mergeChildNodes(prev.children, node.children)
        : node.children,
    });
  }
  return [...byId.values()];
}

/**
 * Keep chosen departments, remap protocol option ids onto catalog stages,
 * and append protocol stages that are missing from the tree.
 */
export function mergeProtocolStageRoots(
  existing: readonly EntityRelationGroupNode[],
  protocolRootIds: readonly string[],
  catalogIdByStoredId: ReadonlyMap<string, string>,
): EntityRelationGroupNode[] {
  const merged = new Map<string, EntityRelationGroupNode>();
  const order: string[] = [];

  const remember = (id: string, children: EntityRelationGroupNode[]) => {
    const prev = merged.get(id);
    if (!prev) {
      merged.set(id, { id, children });
      order.push(id);
      return;
    }
    merged.set(id, {
      id,
      children: mergeChildNodes(prev.children, children),
    });
  };

  for (const node of existing) {
    const storedId = node.id.trim();
    if (!storedId) continue;
    const catalogId = catalogIdByStoredId.get(storedId) ?? storedId;
    remember(catalogId, node.children);
  }
  for (const rootId of protocolRootIds) {
    const id = rootId.trim();
    if (!id || merged.has(id)) continue;
    remember(id, []);
  }

  const protocolOrder = protocolRootIds
    .map((id) => id.trim())
    .filter((id, index, all) => id && all.indexOf(id) === index);
  const protocolSet = new Set(protocolOrder);
  const extras = order.filter((id) => !protocolSet.has(id));
  return [...protocolOrder, ...extras]
    .map((id) => merged.get(id))
    .filter((node): node is EntityRelationGroupNode => Boolean(node));
}

async function resolveCatalogRootIds(
  catalog: Entity,
  stagesField: EntityField,
  stageIds: readonly string[],
  entities: readonly Entity[],
): Promise<string[]> {
  await primeEntityRecordsByIds(stageIds);
  const nameField = liveEntity(catalog).fields.find((field) =>
    isEntityNameField(field),
  );
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const id of stageIds) {
    const optionName =
      stagesField.type === "list"
        ? (stagesField.listOptions
            .find((option) => option.id === id)
            ?.name.trim() ?? "")
        : "";
    let nextId = "";
    // Protocol list ids can collide with a different catalog stage id
    // (list option «ТР» equals the catalog id of «ОСК»). Match by name first.
    if (optionName && nameField) {
      const matches = await getEntityRecordsByFieldText(
        liveEntity(catalog),
        nameField.id,
        optionName,
      );
      const named = matches.find((record) => {
        if (!isCatalogRoot(catalog, record.id, entities)) return false;
        const ctx = getEntityValueContext(entities);
        const name = (
          ctx.getRecord(catalog.id, record.id)?.values[nameField.id] ??
          record.values[nameField.id] ??
          ""
        ).trim();
        return normalizeName(name) === normalizeName(optionName);
      });
      if (named) nextId = named.id;
    }
    if (!nextId && isCatalogRoot(catalog, id, entities)) {
      nextId = id;
    }
    if (!nextId || seen.has(nextId)) continue;
    seen.add(nextId);
    resolved.push(nextId);
  }

  if (resolved.length > 0) await primeEntityRecordsByIds(resolved);
  return resolved;
}

async function loadProtocolRecords(options: {
  protocolEntity: Entity;
  hostEntity: Entity;
  hostRecord: EntityRecord;
  leadEntity: Entity;
  leadRecord: EntityRecord;
}): Promise<EntityRecord[]> {
  const { protocolEntity, hostEntity, hostRecord, leadEntity, leadRecord } =
    options;
  const byId = new Map<string, EntityRecord>();

  const absorb = async (ids: readonly string[]) => {
    for (const id of ids) {
      if (!id || byId.has(id)) continue;
      const row = await getEntityRecordById(protocolEntity, id);
      if (row) byId.set(row.id, row);
    }
  };

  await absorb(
    await collectRecordsLinkedToParent({
      childEntity: protocolEntity,
      parentEntityId: hostEntity.id,
      parentRecordId: hostRecord.id,
      host: hostEntity,
    }),
  );
  await absorb(
    await collectRecordsLinkedToParent({
      childEntity: protocolEntity,
      parentEntityId: leadEntity.id,
      parentRecordId: leadRecord.id,
      host: leadEntity,
    }),
  );
  if (byId.size > 0) return [...byId.values()];

  for (const field of protocolEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (targetId !== leadEntity.id && targetId !== hostEntity.id) continue;
    for (const parentId of [hostRecord.id, leadRecord.id]) {
      for (const row of await getEntityRecordsLinkedByField(
        protocolEntity,
        field.id,
        parentId,
      )) {
        byId.set(row.id, row);
      }
    }
  }
  return [...byId.values()];
}

async function resolveStoredRootCatalogIds(
  catalog: Entity,
  stagesField: EntityField,
  storedIds: readonly string[],
  entities: readonly Entity[],
): Promise<Map<string, string>> {
  await primeEntityRecordsByIds(storedIds);
  const nameField = liveEntity(catalog).fields.find((field) =>
    isEntityNameField(field),
  );
  const byStored = new Map<string, string>();
  for (const storedId of storedIds) {
    // Already a catalog stage: keep it. Do not reinterpret the id as a
    // protocol list option — «ОСК» catalog id equals protocol option «ТР».
    if (isCatalogRoot(catalog, storedId, entities)) {
      byStored.set(storedId, storedId);
      continue;
    }
    const optionName =
      stagesField.listOptions
        .find((option) => option.id === storedId)
        ?.name.trim() ?? "";
    if (!optionName || !nameField) continue;
    const matches = await getEntityRecordsByFieldText(
      liveEntity(catalog),
      nameField.id,
      optionName,
    );
    const named = matches.find((record) =>
      isCatalogRoot(catalog, record.id, entities),
    );
    if (named) byStored.set(storedId, named.id);
  }
  return byStored;
}

/**
 * Copy missing protocol stages into «Стадия/отделы» and remap protocol
 * option ids to catalog stage records. Existing department choices stay.
 */
export async function maybeHealTkpStageDepartmentRoots(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  entities: readonly Entity[];
}): Promise<{ values: Record<string, string>; healed: boolean } | null> {
  const { hostEntity, hostRecord, entities } = options;
  if (!isTkpAnalysisEntity(hostEntity)) return null;

  const groupsField = findTkpGroupsField(hostEntity);
  if (!groupsField) return null;

  const existing = parseEntityRelationGroups(hostRecord.values[groupsField.id]);
  const catalog = catalogEntityForGroups(groupsField, entities);
  if (existing.length > 0 && !catalog) {
    return { values: hostRecord.values, healed: false };
  }

  const leadField = findTkpLeadRelationField(hostEntity, entities);
  if (!leadField) return null;
  const leadEntityId = getEntityRelationTargetId(leadField);
  const leadEntity = leadEntityId
    ? (entities.find((item) => item.id === leadEntityId) ?? null)
    : null;
  const leadRecordId = parseEntityRelationIds(
    hostRecord.values[leadField.id],
  )[0];
  if (!leadEntity || !leadRecordId) return null;
  const leadRecord = await getEntityRecordById(leadEntity, leadRecordId);
  if (!leadRecord) return null;

  const protocolEntity = findProtocolEntity(entities);
  if (!protocolEntity) return null;
  const stagesField = findProtocolStagesField(protocolEntity);
  if (!stagesField) return null;

  const protocolRecords = await loadProtocolRecords({
    protocolEntity,
    hostEntity,
    hostRecord,
    leadEntity,
    leadRecord,
  });

  const stageIds: string[] = [];
  const seen = new Set<string>();
  for (const protocol of protocolRecords) {
    for (const id of stageIdsFromProtocolValue(
      stagesField,
      protocol.values[stagesField.id],
    )) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      stageIds.push(id);
    }
  }
  if (stageIds.length === 0) {
    return existing.length > 0
      ? { values: hostRecord.values, healed: false }
      : null;
  }

  const rootIds = catalog
    ? await resolveCatalogRootIds(catalog, stagesField, stageIds, entities)
    : stageIds;
  if (rootIds.length === 0) return null;
  if (catalog && rootIds.length !== stageIds.length) {
    return { values: hostRecord.values, healed: false };
  }

  // Связанный лид ОСК, ЦАИ или рисков считает только стадии основного лида.
  // Протокол основного лида не должен возвращать остальные стадии.
  const allowedStageIds = await relatedLeadAllowedStageIds(hostRecord.id);
  const allowedRootIds =
    allowedStageIds == null
      ? rootIds
      : rootIds.filter((id) => allowedStageIds.includes(id));
  if (allowedStageIds != null && allowedRootIds.length === 0) {
    return { values: hostRecord.values, healed: false };
  }

  const catalogIdByStoredId = catalog
    ? await resolveStoredRootCatalogIds(
        catalog,
        stagesField,
        existing.map((node) => node.id),
        entities,
      )
    : new Map(existing.map((node) => [node.id, node.id]));

  const nextNodes = mergeProtocolStageRoots(
    existing,
    allowedRootIds,
    catalogIdByStoredId,
  );
  const nextGroups = serializeEntityRelationGroups(nextNodes);
  const currentGroups = serializeEntityRelationGroups(existing);
  if (!nextGroups || nextGroups === currentGroups) {
    return { values: hostRecord.values, healed: false };
  }

  await updateEntityRecord(hostEntity.id, hostRecord.id, {
    [groupsField.id]: nextGroups,
  });

  return {
    values: { ...hostRecord.values, [groupsField.id]: nextGroups },
    healed: true,
  };
}

/** True when nested ask has no stage roots to hang departments on. */
export function tkpStageDepartmentRootsMissing(
  hostEntity: Entity,
  values: Record<string, string | undefined>,
): boolean {
  const groupsField = findTkpGroupsField(hostEntity);
  if (!groupsField) return false;
  return parseEntityRelationGroups(values[groupsField.id]).length === 0;
}
