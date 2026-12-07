/**
 * Soft-fill empty relation fields on a child create form from the parent
 * record that opened the dialog (tab / related ask / gantt host).
 *
 * - Child relation → parent entity: write the parent record id.
 * - Child relation → same target as a *matching* parent relation: copy ids.
 *   Match by field id, then by display name — never «first Users field on
 *   parent» (that wrongly filled Принимающий / Наблюдатель from Постановщик).
 */

import { getEntityFieldDisplayName } from "../model/field";
import {
  getEntityRelationTargetId,
  parseEntityRelationIds,
  serializeEntityRelationIds,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "../model/types";
import {
  getEntityValueContext,
  sanitizeEntityRelationDependencies,
} from "../model/field-value";

function normalizeRelationFieldName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isRelationLike(field: EntityField): boolean {
  return field.type === "relation" || field.type === "belonging";
}

/**
 * Parent field to copy from for an empty child relation with the same target.
 * Prefer identical id, then same display name among relations to that target.
 */
export function resolveSoftFillParentRelationField(
  parentEntity: Entity,
  childField: EntityField,
  targetId: string,
): EntityField | null {
  const sameId = parentEntity.fields.find(
    (candidate) =>
      candidate.id === childField.id &&
      isRelationLike(candidate) &&
      getEntityRelationTargetId(candidate) === targetId,
  );
  if (sameId) return sameId;

  const childName = normalizeRelationFieldName(
    getEntityFieldDisplayName(childField),
  );
  if (!childName) return null;

  return (
    parentEntity.fields.find(
      (candidate) =>
        isRelationLike(candidate) &&
        getEntityRelationTargetId(candidate) === targetId &&
        normalizeRelationFieldName(getEntityFieldDisplayName(candidate)) ===
          childName,
    ) ?? null
  );
}

export function softFillRelationsFromParentRecord(options: {
  childEntity: Entity;
  childValues: Record<string, string>;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  entities: readonly Entity[];
}): Record<string, string> {
  const { childEntity, childValues, parentEntity, parentRecord, entities } =
    options;

  const liveParent =
    getEntityValueContext(entities).getRecord(
      parentEntity.id,
      parentRecord.id,
    ) ?? parentRecord;
  const parentValues: Record<string, string> = {
    ...parentRecord.values,
    ...liveParent.values,
  };

  const next = { ...childValues };
  let changed = false;

  for (const field of childEntity.fields) {
    if (!isRelationLike(field)) continue;
    if (parseEntityRelationIds(next[field.id]).length > 0) continue;

    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;

    if (parentEntity.id === targetId) {
      next[field.id] = serializeEntityRelationIds([parentRecord.id]);
      changed = true;
      continue;
    }

    const parentField = resolveSoftFillParentRelationField(
      parentEntity,
      field,
      targetId,
    );
    if (!parentField) continue;

    const ids = parseEntityRelationIds(parentValues[parentField.id]);
    if (ids.length === 0) continue;

    next[field.id] = serializeEntityRelationIds(
      field.relationMultiple ? ids : ids.slice(0, 1),
    );
    changed = true;
  }

  if (!changed) return childValues;
  return sanitizeEntityRelationDependencies(childEntity, next, entities);
}
