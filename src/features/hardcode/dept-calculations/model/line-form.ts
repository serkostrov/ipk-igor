/**
 * Create/edit form of «Подзадача отдела»: template before name, live cost,
 * kit options limited to the department template sheet.
 */

import {
  getEntityFieldDisplayName,
  isEntityNameField,
  parseEntityListValueIds,
  type Entity,
  type EntityField,
  type EntityListOption,
} from "@/entities/entity";
import type { ScheduleKitRef } from "../../project-schedule/model/catalog";
import { resolveDeptCalculationsSubtaskFields } from "./fields";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isTemplateField(field: EntityField): boolean {
  if (field.type !== "relation") return false;
  const name = normalizeName(getEntityFieldDisplayName(field));
  return name === "шаблон" || name.startsWith("шаблон ");
}

/** «Шаблон» before «Название»; other fields keep their relative order. */
export function orderDeptCalcLineFormFields(
  fields: readonly EntityField[],
): EntityField[] {
  const template = fields.find(isTemplateField) ?? null;
  const name = fields.find((field) => isEntityNameField(field)) ?? null;
  if (!template || !name) return [...fields];
  const rest = fields.filter(
    (field) => field.id !== template.id && field.id !== name.id,
  );
  const templateIndex = fields.findIndex((field) => field.id === template.id);
  const nameIndex = fields.findIndex((field) => field.id === name.id);
  const insertAt = Math.min(templateIndex, nameIndex);
  const next = [...rest];
  next.splice(insertAt, 0, template, name);
  return next;
}

export function kitListOptions(
  kits: readonly ScheduleKitRef[],
  selectedCodes: readonly string[] = [],
): EntityListOption[] {
  const options: EntityListOption[] = [];
  const seen = new Set<string>();
  for (const kit of kits) {
    const code = kit.code.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    options.push({
      id: code,
      name: kit.name.trim() || code,
      color: "",
      parentOptionId: null,
    });
  }
  for (const raw of selectedCodes) {
    const code = raw.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    options.push({
      id: code,
      name: code,
      color: "",
      parentOptionId: null,
    });
  }
  return options;
}

export function selectedKitCodes(
  entity: Entity,
  values: Record<string, string | undefined> | undefined,
): string[] {
  const kits = resolveDeptCalculationsSubtaskFields(entity).kits;
  if (!kits || !values) return [];
  return parseEntityListValueIds(values[kits.id]);
}

/** Dialog entity: field order, live «Стоимость», current kit options. */
export function prepareDeptCalcLineDialogEntity(
  entity: Entity,
  options: {
    kits: readonly ScheduleKitRef[];
    selectedCodes?: readonly string[];
    kitsRequired?: boolean;
    kitsHint?: string;
  },
): Entity {
  const fields = resolveDeptCalculationsSubtaskFields(entity);
  const kitOptions = kitListOptions(options.kits, options.selectedCodes ?? []);
  const kitsRequired = options.kitsRequired ?? options.kits.length > 0;
  return {
    ...entity,
    fields: orderDeptCalcLineFormFields(entity.fields).map((field) => {
      if (
        fields.cost &&
        field.id === fields.cost.id &&
        field.type === "formula"
      ) {
        return {
          ...field,
          showOnCreate: true,
          formula: field.formula
            ? { ...field.formula, showOnCreate: true }
            : field.formula,
        };
      }
      if (fields.kits && field.id === fields.kits.id) {
        return {
          ...field,
          listFixed: true,
          listMultiple: true,
          listOptions: kitOptions,
          required: kitsRequired,
          hint: options.kitsHint ?? field.hint,
          showOnCreate: true,
        };
      }
      if (fields.rate && field.id === fields.rate.id) {
        return { ...field, showOnCreate: true };
      }
      return field;
    }),
  };
}

export function deptCalcLinePreviewFieldIds(entity: Entity): Set<string> {
  const fields = resolveDeptCalculationsSubtaskFields(entity);
  return new Set(
    [fields.rate?.id, fields.cost?.id].filter((id): id is string =>
      Boolean(id),
    ),
  );
}

export function formatDeptCalcLineKits(
  entity: Entity,
  values: Record<string, string | undefined>,
  kits: readonly ScheduleKitRef[],
): string {
  const codes = selectedKitCodes(entity, values);
  if (codes.length === 0) return "";
  const names = new Map(
    kits.map((kit) => [kit.code.trim(), kit.name.trim() || kit.code.trim()]),
  );
  return codes.map((code) => names.get(code) ?? code).join(", ");
}
