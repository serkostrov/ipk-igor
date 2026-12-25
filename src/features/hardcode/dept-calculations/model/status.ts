/**
 * «Расчет отдела» status labels from the department-approval TZ.
 * Match by display name so TEST and PROD option ids can differ.
 */

import {
  getEntityFieldDisplayName,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";

export const DEPT_CALC_STATUS_NEW = "новый";
export const DEPT_CALC_STATUS_AWAITING = "на утверждении ГИПом";
/** GIP calculation submitted and waiting for the chief engineer. */
export const DEPT_CALC_STATUS_AWAITING_GI = "на утверждении ГИ";
export const DEPT_CALC_STATUS_REWORK = "на доработке";
export const DEPT_CALC_STATUS_APPROVED = "утвержден";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export function findDeptCalcStatusField(entity: Entity): EntityField | null {
  return (
    entity.fields.find((field) => {
      if (field.type !== "list") return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name === "статус" || name.startsWith("статус ");
    }) ?? null
  );
}

export function findDeptCalcStatusOptionId(
  field: EntityField,
  label: string,
): string | null {
  const needle = normalizeName(label);
  return (
    field.listOptions.find((option) => normalizeName(option.name) === needle)
      ?.id ?? null
  );
}

export function readDeptCalcStatusName(
  entity: Entity,
  record: EntityRecord,
): string {
  const field = findDeptCalcStatusField(entity);
  if (!field) return "";
  const raw = (record.values[field.id] ?? "").trim();
  if (!raw) return "";
  return field.listOptions.find((option) => option.id === raw)?.name ?? raw;
}

export function deptCalcStatusIs(
  entity: Entity,
  record: EntityRecord,
  label: string,
): boolean {
  return (
    normalizeName(readDeptCalcStatusName(entity, record)) ===
    normalizeName(label)
  );
}

/** New department and GIP calculation rows start as «новый». */
export function withNewDeptCalcStatus(
  entity: Entity,
  values: Record<string, string>,
): Record<string, string> {
  const field = findDeptCalcStatusField(entity);
  if (!field) return values;
  if ((values[field.id] ?? "").trim()) return values;
  const optionId = findDeptCalcStatusOptionId(field, DEPT_CALC_STATUS_NEW);
  if (!optionId) return values;
  return { ...values, [field.id]: optionId };
}
