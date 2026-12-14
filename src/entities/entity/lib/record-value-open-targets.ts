import {
  getEntityRelationTargetId,
  isEntityRelationLikeFieldType,
  parseEntityRelationIds,
} from "../model/field";
import { resolveEntityLookupTarget } from "../model/field-value";
import {
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "../model/types";

export type RecordValueOpenTarget = {
  entityId: string;
  recordId: string;
  label: string;
};

/**
 * Related records a read-only field value can open (relation / belonging /
 * lookup through a relation bridge). Empty when the field is not linkable.
 */
export function resolveRecordValueOpenTargets(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  entities: readonly Entity[],
  display: string,
): RecordValueOpenTarget[] {
  if (isEntityRelationLikeFieldType(field.type)) {
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) return [];
    const target = entities.find((item) => item.id === targetId) ?? null;
    const ids = parseEntityRelationIds(record.values[field.id] ?? "");
    if (ids.length === 0) return [];
    if (ids.length === 1) {
      return [
        {
          entityId: targetId,
          recordId: ids[0]!,
          label: display === "—" ? "Без названия" : display,
        },
      ];
    }
    return ids.map((recordId) => ({
      entityId: targetId,
      recordId,
      label: resolveRelationRecordLabel(target, recordId) ?? "Без названия",
    }));
  }

  if (field.type === "lookup" && field.lookup) {
    const lookupTarget = resolveEntityLookupTarget(entity, field, entities);
    if (!lookupTarget) return [];
    const bridge = entity.fields.find(
      (item) => item.id === field.lookup!.relationFieldId,
    );
    if (!bridge || !isEntityRelationLikeFieldType(bridge.type)) return [];
    const targetId = getEntityRelationTargetId(bridge);
    if (!targetId) return [];
    const ids = parseEntityRelationIds(record.values[bridge.id] ?? "");
    if (ids.length === 0) return [];
    if (ids.length === 1) {
      return [
        {
          entityId: targetId,
          recordId: ids[0]!,
          label: display === "—" ? "Без названия" : display,
        },
      ];
    }
    return ids.map((recordId) => ({
      entityId: targetId,
      recordId,
      label:
        resolveRelationRecordLabel(lookupTarget.entity, recordId) ??
        "Без названия",
    }));
  }

  return [];
}
