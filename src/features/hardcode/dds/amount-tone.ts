import {
  isEntityFormulaDateField,
  isEntityNumericFieldType,
  parseEntityListValueIds,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { resolveDdsCashFlowConfig } from "./wallet-summary/model";

/** Same greens/reds as wallet summary «Сумма прихода / расхода». */
export const DDS_INCOME_AMOUNT_CLASS = "text-[#16a34a]";
export const DDS_EXPENSE_AMOUNT_CLASS = "text-[#dc2626]";

const AMOUNT_FIELD_NAMES = [
  "С НДС",
  "Сумма с НДС",
  "Сумма",
  "Сумма без НДС",
  "Без НДС",
  "НДС",
] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isDdsAmountField(field: EntityField, amountFieldId: string): boolean {
  if (field.id === amountFieldId) return true;
  if (
    !isEntityNumericFieldType(field.type) ||
    isEntityFormulaDateField(field)
  ) {
    return false;
  }
  const name = normalizeName(field.name);
  return AMOUNT_FIELD_NAMES.some((label) => normalizeName(label) === name);
}

/**
 * Color class for DDS operation amount cells by «Тип движения»
 * (Поступление → green, Выбытие → red). Null when not applicable.
 */
export function resolveDdsAmountToneClass(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string | null {
  const cashFlow = resolveDdsCashFlowConfig(entity);
  if (!cashFlow) return null;
  if (!isDdsAmountField(field, cashFlow.amountFieldId)) return null;

  const directionId =
    parseEntityListValueIds(
      record.values[cashFlow.directionFieldId] ?? "",
    )[0] ?? "";
  if (!directionId) return null;
  if (cashFlow.incomeOptionIds.includes(directionId)) {
    return DDS_INCOME_AMOUNT_CLASS;
  }
  if (cashFlow.expenseOptionIds.includes(directionId)) {
    return DDS_EXPENSE_AMOUNT_CLASS;
  }
  return null;
}
