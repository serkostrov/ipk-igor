import { resolveRecordValueOpenTargets } from "../lib/record-value-open-targets";
import type { RecordValueOpenTarget } from "../lib/record-value-open-targets";
import {
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityRecord,
  type RecordSource,
} from "../model/types";

/**
 * Same as the lib resolver, with the labels of multi-id values re-resolved
 * through the record source (the card's server context — B-04): the store
 * copy of the target entity may not carry the records in cold mode.
 */
export function resolveRecordValueOpenTargetsWithSource(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  entities: readonly Entity[],
  display: string,
  source?: RecordSource,
): RecordValueOpenTarget[] {
  const targets = resolveRecordValueOpenTargets(
    entity,
    record,
    field,
    entities,
    display,
  );
  if (!source || targets.length <= 1) return targets;
  return targets.map((target) => {
    const targetEntity =
      entities.find((item) => item.id === target.entityId) ?? null;
    const label = resolveRelationRecordLabel(
      targetEntity,
      target.recordId,
      entities,
      source,
    );
    return label ? { ...target, label } : target;
  });
}
