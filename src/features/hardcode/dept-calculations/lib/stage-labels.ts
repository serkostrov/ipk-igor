/**
 * Human-readable names for stages already chosen on «Разбор ТКП».
 * Roots may be catalog records or list options.
 */

import {
  findDeptCalculationsGroupsField,
  getEntityRecordsByIds,
  getEntityRelationTargetId,
  getRelationGroupsLevelEntityId,
  resolveEntityListFieldOptions,
  resolveEntityTableHierarchyGroupRecord,
  resolveRelationRecordLabel,
  type Entity,
} from "@/entities/entity";

function fillMissingFromListOptions(
  labels: Map<string, string>,
  stageIds: readonly string[],
  entities: readonly Entity[],
) {
  for (const stageId of stageIds) {
    if (!stageId || labels.has(stageId)) continue;
    for (const entity of entities) {
      for (const field of entity.fields) {
        if (field.type !== "list") continue;
        const option = resolveEntityListFieldOptions(field, entities).find(
          (entry) => entry.id === stageId,
        );
        const name = option?.name.trim();
        if (!name) continue;
        labels.set(stageId, name);
        break;
      }
      if (labels.has(stageId)) break;
    }
  }
}

function fillFromHierarchyRecords(
  labels: Map<string, string>,
  parentEntity: Entity,
  stageIds: readonly string[],
  entities: readonly Entity[],
) {
  const groupsField = findDeptCalculationsGroupsField(parentEntity);
  if (!groupsField) return;
  for (const stageId of stageIds) {
    if (!stageId || labels.has(stageId)) continue;
    const resolved = resolveEntityTableHierarchyGroupRecord(
      groupsField,
      stageId,
      entities,
      0,
    );
    const name = resolved
      ? resolveRelationRecordLabel(
          resolved.entity,
          resolved.record.id,
          entities,
        )?.trim()
      : "";
    if (name && name !== "Без названия") labels.set(stageId, name);
  }
}

export function resolveTkpStageLabelsSync(options: {
  parentEntity: Entity;
  stageIds: readonly string[];
  entities: readonly Entity[];
}): Map<string, string> {
  const { parentEntity, stageIds, entities } = options;
  const labels = new Map<string, string>();
  fillFromHierarchyRecords(labels, parentEntity, stageIds, entities);
  fillMissingFromListOptions(labels, stageIds, entities);
  return labels;
}

export async function resolveTkpStageLabels(options: {
  parentEntity: Entity;
  stageIds: readonly string[];
  entities: readonly Entity[];
}): Promise<Map<string, string>> {
  const { parentEntity, stageIds, entities } = options;
  const labels = resolveTkpStageLabelsSync(options);
  const missing = stageIds.filter((id) => id && !labels.has(id));
  if (missing.length === 0) return labels;

  const groupsField = findDeptCalculationsGroupsField(parentEntity);
  const rootLevel = groupsField?.relationGroups?.levels[0];
  const rootEntityId = rootLevel
    ? getRelationGroupsLevelEntityId(rootLevel, null, (entityId, fieldId) => {
        const entity = entities.find((item) => item.id === entityId);
        const field = entity?.fields.find((item) => item.id === fieldId);
        return field ? getEntityRelationTargetId(field) : null;
      })
    : null;
  const rootEntity = rootEntityId
    ? (entities.find((item) => item.id === rootEntityId) ?? null)
    : null;
  if (rootEntity) {
    const records = await getEntityRecordsByIds(rootEntity, missing);
    for (const record of records) {
      const name = resolveRelationRecordLabel(
        rootEntity,
        record.id,
        entities,
      )?.trim();
      if (name && name !== "Без названия") labels.set(record.id, name);
    }
  }

  fillMissingFromListOptions(labels, stageIds, entities);
  return labels;
}
