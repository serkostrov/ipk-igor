/**
 * Shared rules for a «Подзадача отдела» row: sum lines need an expense
 * category; подряд needs tax status (ИП / СЗ / ГПХ / ООО). Hours lines may
 * omit category. Tax % is not required — routing uses status only.
 */

import {
  formatEntityListFieldValue,
  parseEntityListValueIds,
  type Entity,
  type EntityField,
} from "@/entities/entity";
import { reviewExpenseCategoryFromLabel } from "../../tkp-gip-cost/model/expense-category";
import type { DeptCalculationsSubtaskFields } from "../model/fields";

function listLabel(
  field: EntityField | null | undefined,
  values: Record<string, string | undefined>,
  entities: readonly Entity[],
): string {
  if (!field) return "";
  return formatEntityListFieldValue(field, values[field.id], entities).trim();
}

export function isDeptCalcLineHoursType(
  fields: DeptCalculationsSubtaskFields,
  values: Record<string, string | undefined>,
  entities: readonly Entity[],
): boolean {
  const calcLabel = listLabel(fields.calcType, values, entities);
  return calcLabel.toLocaleLowerCase("ru").includes("час");
}

/** `null` when the line is valid for «Готово» / dialog save. */
export function validateDeptCalcLineValues(options: {
  fields: DeptCalculationsSubtaskFields;
  values: Record<string, string | undefined>;
  entities: readonly Entity[];
  /** When set, kits must belong to the department template sheet. */
  departmentKits?: {
    ready: boolean;
    matched: boolean;
    departmentLabel: string;
    allowedCodes: readonly string[];
  };
}): string | null {
  const { fields, values, entities } = options;
  if (fields.kits) {
    const selected = parseEntityListValueIds(values[fields.kits.id]);
    const scope = options.departmentKits;
    if (scope && !scope.ready) {
      return "Дождитесь загрузки комплектов отдела";
    }
    if (scope) {
      const allowed = new Set(
        scope.allowedCodes.map((code) => code.trim()).filter(Boolean),
      );
      const foreign = selected.filter((code) => !allowed.has(code.trim()));
      if (foreign.length > 0) {
        return "Выберите комплекты только своего отдела";
      }
      if (scope.matched && allowed.size > 0 && selected.length === 0) {
        return "Выберите хотя бы один комплект";
      }
    } else if (selected.length === 0) {
      return "Выберите хотя бы один комплект";
    }
  }

  const isHours = isDeptCalcLineHoursType(fields, values, entities);
  const categoryLabel = listLabel(fields.category, values, entities);
  const category = reviewExpenseCategoryFromLabel(
    categoryLabel === "—" ? "" : categoryLabel,
  );

  if (!isHours && fields.category) {
    const raw = categoryLabel.toLocaleLowerCase("ru").replaceAll("ё", "е");
    if (raw.includes("трудозатрат")) {
      return "Для типа «Сумма» выберите категорию расходов — «Трудозатраты» только для типа «Часы»";
    }
    if (!category) {
      return "Укажите категорию расходов для каждой суммы — иначе подрядные блоки попадут в расходы";
    }
  }

  if (category !== "subcontractor") return null;

  const taxStatusId = fields.taxStatus
    ? (parseEntityListValueIds(values[fields.taxStatus.id])[0] ?? "")
    : "";
  if (!taxStatusId) {
    return "Для подрядных работ укажите налоговый статус (ИП / СЗ / ГПХ / ООО)";
  }

  return null;
}
