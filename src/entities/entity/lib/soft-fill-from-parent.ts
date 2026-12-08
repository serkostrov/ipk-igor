/**
 * Soft-fill empty relation fields on a child create form from the parent
 * record that opened the dialog (tab / related ask / gantt host).
 *
 * Only the structural link is filled: child relation/belonging whose target
 * is the parent entity gets the parent record id.
 *
 * Same-named relations on the parent (Исполнитель, Компания-заказчик, …) stay
 * empty — the entity field is a free picker from the linked list, not an
 * inherit-from-parent rule.
 */

import {
  getEntityRelationTargetId,
  parseEntityRelationIds,
  serializeEntityRelationIds,
  type Entity,
  type EntityRecord,
} from "../model/types";
import { sanitizeEntityRelationDependencies } from "../model/field-value";

export function softFillRelationsFromParentRecord(options: {
  childEntity: Entity;
  childValues: Record<string, string>;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  entities: readonly Entity[];
}): Record<string, string> {
  const { childEntity, childValues, parentEntity, parentRecord, entities } =
    options;

  const next = { ...childValues };
  let changed = false;

  for (const field of childEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    if (parseEntityRelationIds(next[field.id]).length > 0) continue;

    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;

    if (parentEntity.id === targetId) {
      next[field.id] = serializeEntityRelationIds([parentRecord.id]);
      changed = true;
    }
  }

  if (!changed) return childValues;
  return sanitizeEntityRelationDependencies(childEntity, next, entities);
}
