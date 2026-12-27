/**
 * Line form order, kit options, and live cost preview ids.
 * Run: npx --yes vite-node src/features/hardcode/dept-calculations/model/line-form.test.ts
 */
import type { Entity, EntityField } from "@/entities/entity";
import {
  deptCalcLinePreviewFieldIds,
  formatDeptCalcLineKits,
  orderDeptCalcLineFormFields,
  prepareDeptCalcLineDialogEntity,
} from "./line-form";
import { validateDeptCalcLineValues } from "../lib/validate-dept-calc-line";
import { resolveDeptCalculationsSubtaskFields } from "./fields";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function field(
  partial: Partial<EntityField> & Pick<EntityField, "id" | "name" | "type">,
): EntityField {
  return {
    hint: "",
    group: "",
    tabId: "overview",
    locked: false,
    required: false,
    showOnCreate: true,
    showOnRecord: true,
    showInTable: true,
    showInFilters: false,
    listOptions: [],
    listFixed: false,
    listMultiple: false,
    ...partial,
  } as EntityField;
}

const entity = {
  id: "lines",
  name: "Подзадача отдела",
  fields: [
    field({
      id: "name",
      name: "Название",
      type: "text",
      required: true,
      locked: true,
    }),
    field({ id: "tpl", name: "Шаблон", type: "relation" }),
    field({ id: "hours", name: "Часы", type: "number" }),
    field({
      id: "rate",
      name: "Ставка",
      type: "lookup",
      showOnCreate: true,
    }),
    field({
      id: "cost",
      name: "Стоимость",
      type: "formula",
      formula: { expression: "1", decimals: 2 },
    }),
    field({ id: "kits", name: "Комплекты", type: "list" }),
    field({
      id: "calc",
      name: "Тип расчёта",
      type: "list",
      listOptions: [{ id: "h", name: "Часы", color: "", parentOptionId: null }],
    }),
  ],
} as Entity;

const ordered = orderDeptCalcLineFormFields(entity.fields);
assert(ordered[0]?.id === "tpl", "template comes before name");
assert(ordered[1]?.id === "name", "name follows template");

const prepared = prepareDeptCalcLineDialogEntity(entity, {
  kits: [{ code: "АР", name: "АР" }],
  selectedCodes: ["OLD"],
});
const kits = prepared.fields.find((item) => item.id === "kits");
assert(
  Boolean(kits?.listFixed && kits.listMultiple),
  "kits are a multi fixed list",
);
assert(
  Boolean(kits?.listOptions.some((option) => option.id === "АР")),
  "catalog kit is offered",
);
assert(
  Boolean(kits?.listOptions.some((option) => option.id === "OLD")),
  "saved kit code stays visible",
);
const cost = prepared.fields.find((item) => item.id === "cost");
assert(cost?.formula?.showOnCreate === true, "cost is shown on create");

const preview = deptCalcLinePreviewFieldIds(entity);
assert(
  preview.has("cost") && preview.has("rate"),
  "rate and cost stay visible",
);

assert(
  formatDeptCalcLineKits(entity, { kits: "АР,OLD" }, [
    { code: "АР", name: "АР" },
  ]) === "АР, OLD",
  "table shows catalog name or saved code",
);

const fields = resolveDeptCalculationsSubtaskFields(entity);
assert(
  validateDeptCalcLineValues({
    fields,
    values: { calc: "h", hours: "2" },
    entities: [entity],
  }) == null,
  "line without schedule kits stays valid",
);
assert(
  validateDeptCalcLineValues({
    fields,
    values: { calc: "h", hours: "2", kits: "АР" },
    entities: [entity],
  }) == null,
  "hours line with a kit is accepted",
);
assert(
  validateDeptCalcLineValues({
    fields,
    values: { calc: "h", hours: "2" },
    entities: [entity],
    departmentKits: {
      ready: true,
      matched: true,
      departmentLabel: "АСО",
      allowedCodes: ["АР", "КЖ"],
    },
  }) === "Выберите хотя бы один комплект",
  "matched department still requires a kit",
);
assert(
  validateDeptCalcLineValues({
    fields,
    values: { calc: "h", hours: "2", kits: "ЭО" },
    entities: [entity],
    departmentKits: {
      ready: true,
      matched: true,
      departmentLabel: "АСО",
      allowedCodes: ["АР", "КЖ", "КМ", "АС"],
    },
  }) === "Выберите комплекты только своего отдела",
  "foreign department kit is rejected",
);
assert(
  validateDeptCalcLineValues({
    fields,
    values: { calc: "h", hours: "2", kits: "АР" },
    entities: [entity],
    departmentKits: {
      ready: true,
      matched: true,
      departmentLabel: "АСО",
      allowedCodes: ["АР", "КЖ", "КМ", "АС"],
    },
  }) == null,
  "department kit is accepted",
);
