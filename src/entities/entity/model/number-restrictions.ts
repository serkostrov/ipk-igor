import {
  parseEntityDecimal,
  serializeEntityDecimal,
  type EntityNumberDecimals,
} from "./field";
import type { EntityValueContext } from "./field-value";
import { getEntityFieldValueKind, getRecordFieldNumber } from "./field-value";
import type {
  Entity,
  EntityField,
  EntityNumberRestrictionsConfig,
  EntityRecord,
} from "./types";

/** Empty restrictions config used when the toggle is turned on. */
export function createEmptyNumberRestrictions(): EntityNumberRestrictionsConfig {
  return { rules: [{ kind: "notAboveField", fieldId: null }] };
}

/** Fields whose effective value is a number (number, formula, lookup, rollup…). */
export function getEntityNumberRestrictionFields(
  entity: Pick<Entity, "id" | "fields">,
  entities: ReadonlyArray<Pick<Entity, "id" | "fields">>,
  excludeFieldId?: string | null,
): EntityField[] {
  return entity.fields.filter((field) => {
    if (excludeFieldId != null && field.id === excludeFieldId) return false;
    return getEntityFieldValueKind(entity, field, entities) === "number";
  });
}

/**
 * Inclusive max from «не больше чем» rules.
 * Uses resolved field values (formula / lookup / number). Missing → skip.
 */
export function getNumberRestrictionMaxValue(
  field: Pick<EntityField, "numberRestrictions">,
  context: {
    ctx: EntityValueContext;
    entity: Entity;
    record: EntityRecord;
  },
): number | null {
  const rules = field.numberRestrictions?.rules;
  if (!rules?.length) return null;

  let max: number | null = null;
  for (const rule of rules) {
    if (rule.kind !== "notAboveField" || !rule.fieldId) continue;
    const reference = context.entity.fields.find(
      (item) => item.id === rule.fieldId,
    );
    if (!reference) continue;
    const parsed = getRecordFieldNumber(
      context.ctx,
      context.entity,
      context.record,
      reference,
    );
    if (parsed == null || !Number.isFinite(parsed)) continue;
    if (max == null || parsed < max) max = parsed;
  }
  return max;
}

/**
 * Keep typed decimal within the restriction max.
 * Incomplete input (`""`, `-`, `1,`) is left unchanged.
 */
export function clampNumberInputToRestrictionMax(
  input: string,
  max: number | null,
  decimals: EntityNumberDecimals = 2,
): string {
  if (max == null || !Number.isFinite(max)) return input;
  const parsed = parseEntityDecimal(input);
  if (!Number.isFinite(parsed) || parsed <= max) return input;
  return serializeEntityDecimal(max, decimals);
}
