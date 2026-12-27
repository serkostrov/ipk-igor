/**
 * Formula editor names must stay unique when two fields share a caption.
 * Run: npx --yes vite-node src/entities/entity/model/formula-operands.test.ts
 */
import {
  compileFormulaText,
  formulaFromDisplay,
  formulaToDisplay,
} from "./formula";
import { getEntityFormulaOperands } from "./field-value";
import { getEntityFormulaResultType } from "./field";
import type { EntityField } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function field(
  id: string,
  name: string,
  extra: Partial<EntityField> = {},
): EntityField {
  return {
    id,
    name,
    type: "datetime",
    hint: "",
    group: "",
    tabId: "overview",
    required: false,
    locked: false,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 0,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: true,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 1,
    rowSpan: 1,
    ...extra,
  };
}

const assigned = field("field-assigned", "Дата назначения ответственного", {
  group: "Основное",
});
const publishedMain = field(
  "field-published-main",
  "Дата публикации на рабочую базу",
  { group: "Основное" },
);
const publishedLegacy = field(
  "field-published-legacy",
  "Дата публикации на рабочую базу",
);
const duration = field("field-duration", "Время до публикации", {
  type: "formula",
  group: "Основное",
  formula: {
    expression:
      'IF({{field-published-main}}; IF({{field-assigned}}; DURATION({{field-assigned}}; {{field-published-main}}); "Нет даты назначения"); "Не опубликовано")',
    decimals: 0,
  },
});

const operands = getEntityFormulaOperands(
  { fields: [assigned, publishedMain, publishedLegacy, duration] },
  duration.id,
);
assert(
  operands.find((item) => item.id === publishedMain.id)?.name ===
    "Дата публикации на рабочую базу · Основное",
  "main publication field keeps a unique editor name",
);
assert(
  operands.find((item) => item.id === publishedLegacy.id)?.name ===
    "Дата публикации на рабочую базу · без группы",
  "legacy publication field keeps a unique editor name",
);

const display = formulaToDisplay(
  duration.formula!.expression,
  (id) => operands.find((item) => item.id === id)?.name ?? null,
);
const compiled = compileFormulaText(display, operands);
assert(compiled.ok, "disambiguated formula compiles");
assert(
  compiled.ok && compiled.expression === duration.formula!.expression,
  "saving the editor text keeps the original field ids",
);

const ambiguous = formulaFromDisplay("[Дата публикации на рабочую базу]", [
  { id: publishedMain.id, name: publishedMain.name },
  { id: publishedLegacy.id, name: publishedLegacy.name },
]);
assert(
  !ambiguous.ok && ambiguous.error.includes("неоднозначно"),
  "duplicate captions are rejected instead of binding the last field",
);

assert(
  getEntityFormulaResultType(duration) === "text",
  "DURATION formula without resultType is treated as text",
);

console.log("formula-operands.test.ts OK");
