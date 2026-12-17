import { getEntityRelationTargetId } from "./field";
import type { Entity, EntityField } from "./types";

const LINKING_TYPES = new Set([
  "relation",
  "belonging",
  "lookup",
  "rollup",
  "timeHours",
  "relatedTimeHours",
]);

/** Целевая/исходная сущность поля, если поле «смотрит» на другую сущность. */
function fieldTargetEntityIds(entity: Entity, field: EntityField): string[] {
  const ids = new Set<string>();
  const direct = getEntityRelationTargetId(field);
  if (direct) ids.add(direct);

  if (field.type === "lookup") {
    const anchor = entity.fields.find(
      (item) => item.id === field.lookup?.relationFieldId,
    );
    const anchorTarget = anchor ? getEntityRelationTargetId(anchor) : null;
    if (anchorTarget) ids.add(anchorTarget);
  }

  if (field.type === "rollup" && field.rollup?.sourceEntityId) {
    ids.add(field.rollup.sourceEntityId);
  }

  if (field.type === "timeHours") {
    const journalId = entity.timeTracking?.entryEntityId?.trim();
    if (journalId) ids.add(journalId);
  }

  if (field.type === "relatedTimeHours" && field.relatedTimeHours) {
    const related = field.relatedTimeHours;
    if (related.source === "relation") {
      const relation = entity.fields.find(
        (item) => item.id === related.relationFieldId,
      );
      const target = relation ? getEntityRelationTargetId(relation) : null;
      if (target) ids.add(target);
    } else if (related.source === "tab") {
      const tab = entity.tabs.find((item) => item.id === related.tabId);
      const linked = tab?.linkedEntityId?.trim();
      if (linked) ids.add(linked);
    }
  }

  return [...ids].filter((id) => id !== entity.id);
}

/** Сущности, на экранах которых что-то показывается из записей `entityId` (1 шаг вверх). */
export function erImpactEntityIds(
  entityId: string,
  entities: readonly Entity[],
): string[] {
  const ids = new Set<string>([entityId]);
  for (const entity of entities) {
    for (const field of entity.fields) {
      if (!LINKING_TYPES.has(field.type)) continue;
      if (fieldTargetEntityIds(entity, field).includes(entityId)) {
        ids.add(entity.id);
      }
    }
  }
  return [...ids];
}

/** Сущности, изменение записей которых может поменять экран `entityId`: сама + её источники. */
export function erSourceEntityIds(
  entityId: string,
  entities: readonly Entity[],
): string[] {
  const ids = new Set<string>([entityId]);
  const entity = entities.find((item) => item.id === entityId);
  if (entity) {
    for (const field of entity.fields) {
      if (!LINKING_TYPES.has(field.type)) continue;
      for (const id of fieldTargetEntityIds(entity, field)) {
        ids.add(id);
      }
    }
  }
  return [...ids];
}
