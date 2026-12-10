import type { EntityValueContext } from "./field-value";
import { getEntityFieldValueKind, getRecordFieldIsoDate } from "./field-value";
import type {
  Entity,
  EntityDatetimeRestrictionsConfig,
  EntityField,
  EntityRecord,
} from "./types";

/** Empty restrictions config used when the toggle is turned on. */
export function createEmptyDatetimeRestrictions(): EntityDatetimeRestrictionsConfig {
  return { rules: [{ kind: "notBeforeField", fieldId: null }] };
}

/** Fields whose effective value is a date (datetime, date formula, lookup…). */
export function getEntityDatetimeRestrictionFields(
  entity: Pick<Entity, "id" | "fields">,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">>,
  excludeFieldId?: string | null,
): EntityField[] {
  return entity.fields.filter((field) => {
    if (excludeFieldId != null && field.id === excludeFieldId) return false;
    return getEntityFieldValueKind(entity, field, entities) === "date";
  });
}

/**
 * Inclusive min `YYYY-MM-DD` from «не раньше чем» rules.
 * Uses resolved field values (formula / lookup / datetime). Missing → skip.
 */
export function getDatetimeRestrictionMinDate(
  field: Pick<EntityField, "datetimeRestrictions">,
  context: {
    ctx: EntityValueContext;
    entity: Entity;
    record: EntityRecord;
  },
): string | null {
  const rules = field.datetimeRestrictions?.rules;
  if (!rules?.length) return null;

  let min: string | null = null;
  for (const rule of rules) {
    if (rule.kind !== "notBeforeField" || !rule.fieldId) continue;
    const reference = context.entity.fields.find(
      (item) => item.id === rule.fieldId,
    );
    if (!reference) continue;
    const date = getRecordFieldIsoDate(
      context.ctx,
      context.entity,
      context.record,
      reference,
    );
    if (!date) continue;
    if (!min || date > min) min = date;
  }
  return min;
}
