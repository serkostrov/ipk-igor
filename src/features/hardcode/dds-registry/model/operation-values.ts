/**
 * Field values of an operation for the linking features (transfers, splits),
 * prepared the way the record form saves them: the form's own field rules,
 * field defaults for a new operation, and the «ручной ввод» formulas
 * soft-filled from the amount the user entered. Nothing here knows a field
 * by name — every slot comes from the admin `dds_settings` mapping.
 */

import {
  applyEntityFieldDefaults,
  applyEntityFieldValue,
  clearSiblingAllowManualFormulaValues,
  computeAllowManualFormulaSoftFill,
  getEntityPreviewValueContext,
  isEntityFieldManualInputEnabled,
  isEntityNameField,
  parseEntityDecimal,
  type Entity,
  type EntityValueContext,
} from "@/entities/entity";
import { extractIsoDate } from "@/shared/lib/business-days";
import type {
  DdsFieldRef,
  DdsOperationsConfig,
} from "../../finance-dashboards/model/dds-settings";

/** Own (single-hop) field ids of the operation slots the linking features use. */
export type DdsOperationFields = {
  movement: string | null;
  wallet: string | null;
  date: string | null;
  article: string | null;
  legalEntity: string | null;
  amountWithVat: string | null;
  amountWithoutVat: string | null;
  vatRate: string | null;
  counterparty: string | null;
  project: string | null;
  rbpMonths: string | null;
  archived: string | null;
  safe: string | null;
};

/** A ref that points at the operation's own field (null when it hops a relation). */
export function ownFieldId(ref: DdsFieldRef | undefined): string | null {
  return ref?.path.length === 1 ? ref.path[0] : null;
}

/** Field ids of the operation slots, read from the stored settings. */
export function ddsOperationFields(
  operations: DdsOperationsConfig,
): DdsOperationFields {
  return {
    movement: ownFieldId(operations.movement),
    wallet: ownFieldId(operations.wallet),
    date: ownFieldId(operations.date),
    article: ownFieldId(operations.article),
    legalEntity: ownFieldId(operations.legalEntity),
    amountWithVat: ownFieldId(operations.amountWithVat),
    amountWithoutVat: ownFieldId(operations.amountWithoutVat),
    vatRate: ownFieldId(operations.vatRate),
    counterparty: ownFieldId(operations.counterparty),
    project: ownFieldId(operations.project),
    rbpMonths: ownFieldId(operations.rbpMonths),
    archived: ownFieldId(operations.archived),
    safe: ownFieldId(operations.safe),
  };
}

/** The amount the dialogs edit: with VAT when mapped, else without. */
export function ddsAmountField(fields: DdsOperationFields): string | null {
  return fields.amountWithVat ?? fields.amountWithoutVat;
}

/** The title field of an operation — the platform's own field, no slot. */
export function ddsNameFieldId(entity: Entity): string | null {
  return entity.fields.find((field) => isEntityNameField(field))?.id ?? null;
}

/** Kopecks of a typed / stored decimal (comma or dot); 0 when empty. */
export function toKopecks(value: string | null | undefined): number {
  if (!value?.trim()) return 0;
  const parsed = parseEntityDecimal(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

/** Kopecks as a number input of the operation shows it. */
export function formatKopecks(kopecks: number): string {
  return (Math.round(kopecks) / 100).toFixed(2).replace(".", ",");
}

/** `total` kopecks spread over `count` parts; the odd kopecks go to the last. */
export function splitKopecksEvenly(total: number, count: number): number[] {
  const base = count > 0 ? Math.floor(total / count) : 0;
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? total - base * (count - 1) : base,
  );
}

/** `YYYY-MM-DD` of a stored date value (empty when unset). */
export function datePartOf(value: string | null | undefined): string {
  return extractIsoDate(value) ?? "";
}

/**
 * One edited field with the form's own rules. A non-empty «ручной ввод»
 * formula also drops its sibling manual formulas, so the soft-fill below
 * recomputes them from it.
 */
export function editOperationField(input: {
  entity: Entity;
  values: Record<string, string>;
  fieldId: string;
  value: string;
  entities: readonly Entity[];
}): Record<string, string> {
  let next = applyEntityFieldValue(
    input.entity,
    input.values,
    input.fieldId,
    input.value,
    input.entities,
  );
  const field = input.entity.fields.find((item) => item.id === input.fieldId);
  if (
    field?.type === "formula" &&
    isEntityFieldManualInputEnabled(field) &&
    input.value.trim().length > 0
  ) {
    next = clearSiblingAllowManualFormulaValues(
      input.entity,
      next,
      input.fieldId,
    );
  }
  return next;
}

export type OperationValuesInput = {
  entity: Entity;
  ctx: EntityValueContext;
  values: Record<string, string>;
  /** Id of the record (the draft id for a new one) — formula caches key on it. */
  recordId: string;
  /** The amount field edited last; its sibling formulas recompute from it. */
  anchorFieldId: string | null;
};

/**
 * «Ручной ввод» formulas filled from the edited amount, exactly as the
 * record form saves them (empty formulas fill, typed ones stay).
 */
export function withSoftFilledFormulas(
  input: OperationValuesInput,
): Record<string, string> {
  const softFill = computeAllowManualFormulaSoftFill({
    ctx: getEntityPreviewValueContext(input.ctx),
    entity: input.entity,
    values: input.values,
    recordId: input.recordId,
    anchorFieldId: input.anchorFieldId,
  });
  return Object.keys(softFill).length === 0
    ? input.values
    : { ...input.values, ...softFill };
}

/** A new operation: field defaults, then the formulas. */
export function prepareNewOperationValues(
  input: OperationValuesInput & { currentUserRecordId: string | null },
): Record<string, string> {
  return withSoftFilledFormulas({
    ...input,
    values: applyEntityFieldDefaults(
      input.entity,
      input.values,
      input.currentUserRecordId,
    ),
  });
}
