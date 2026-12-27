/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/settings.test.ts
 */
import {
  normalizeDepartmentCode,
  resolveAssignmentTargetDepartment,
} from "./catalog";
import {
  blocksToImportRows,
  catalogRowsFromSettings,
  parseDepartmentTaskBlocks,
} from "./parse-department-tasks";
import { blankScheduleSettings, normalizeScheduleSettings } from "./settings";
import { orderDepartmentTasksByTemplates } from "./stage-templates";
import { generateScheduleLinks } from "./link-rules";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const blank = blankScheduleSettings();
assert(blank.departments.length === 11, "11 departments");
assert(blank.documentTypes.length === 11, "11 document types");
assert(
  blank.kits.some((kit) => kit.code === "АР"),
  "kit АР",
);
assert(
  blank.stageTemplates.map((item) => item.name).join("|") ===
    "РД-шаблон|ПД-шаблон|Задание-шаблон",
  "stage templates",
);
assert(blank.templateSheets.length === 11, "11 template sheets");
assert(
  blank.templateSheets.every((sheet) =>
    sheet.tasks.every(
      (task) => !task.toLocaleLowerCase("ru").includes("только в ткп"),
    ),
  ),
  "TKP-only rows excluded from schedule template",
);
assert(
  !blank.templateSheets
    .flatMap((sheet) => sheet.tasks)
    .some((task) => /командировка|подрядные работы/i.test(task)),
  "GIP TKP-only commercial rows excluded",
);

const normalized = normalizeScheduleSettings({
  departments: blank.departments,
  defaultDurations: blank.defaultDurations,
});
assert(normalized.documentTypes.length === 11, "missing document types filled");
assert(normalized.kits.length === blank.kits.length, "missing kits filled");
assert(normalized.stageTemplates.length === 3, "missing templates filled");
assert(
  normalized.templateSheets.length === 11,
  "missing template sheets filled",
);

const catalogRows = catalogRowsFromSettings(blank);
assert(catalogRows.length > 100, "catalog rows from template");
assert(
  catalogRows.every((row) => (row.durationBusinessDays ?? 0) >= 1),
  "catalog durations from settings",
);

const custom = blankScheduleSettings();
custom.departments = [
  ...custom.departments,
  { code: "ЛАБ", name: "Лаборатория", aliases: ["ЛАБ", "Лаб."] },
];
assert(
  normalizeDepartmentCode("Лаб.", custom.departments) === "ЛАБ",
  "custom department alias",
);
assert(
  resolveAssignmentTargetDepartment(
    "Подготовка задания ОВиК",
    custom.departments,
  ) === "ОВК",
  "assignment target alias",
);

const blocks = parseDepartmentTaskBlocks(
  [["Отдел Лаб."], ["Разработка РД АР"], ["Комплекты:", "АР"]],
  custom,
);
assert(blocks[0]?.departmentCode === "ЛАБ", "parse custom department");
const rows = blocksToImportRows(blocks, custom);
assert(rows[0]?.kitCode === "АР", "kit from dictionary");

const ordered = orderDepartmentTasksByTemplates(
  [
    {
      id: "1",
      name: "Запрос недостающих ИД",
      departmentId: "СМО",
      taskType: "organizational",
      documentType: "Прочее",
      rowOrder: 1,
    },
    {
      id: "2",
      name: "Разработка РД СД",
      departmentId: "СМО",
      taskType: "documentation",
      documentType: "РД",
      rowOrder: 2,
    },
    {
      id: "3",
      name: "Разработка ОТР СД",
      departmentId: "СМО",
      taskType: "documentation",
      documentType: "ОТР",
      rowOrder: 3,
    },
    {
      id: "4",
      name: "Отработка замечаний",
      departmentId: "СМО",
      taskType: "remarks",
      documentType: "Прочее",
      rowOrder: 4,
    },
  ],
  blank.stageTemplates,
);
assert(
  ordered.map((task) => task.id).join(",") === "1,3,2,4",
  `template order, got ${ordered.map((task) => task.id).join(",")}`,
);

const links = generateScheduleLinks(
  ordered.map((task, index) => ({ ...task, rowOrder: index + 1 })),
  { stageTemplates: blank.stageTemplates, departments: blank.departments },
);
assert(
  links.some(
    (link) =>
      link.ruleCode === "rule_1" &&
      link.predecessorId === "3" &&
      link.successorId === "2",
  ),
  "ОТР before РД by template",
);

const customOrderLinks = generateScheduleLinks(
  [
    {
      id: "rd",
      name: "Разработка РД СД",
      departmentId: "СМО",
      taskType: "documentation",
      documentType: "РД",
      rowOrder: 1,
    },
    {
      id: "otr",
      name: "Разработка ОТР СД",
      departmentId: "СМО",
      taskType: "documentation",
      documentType: "ОТР",
      rowOrder: 2,
    },
  ],
  {
    stageTemplates: blank.stageTemplates,
    departments: blank.departments,
    followRowOrder: true,
  },
);
assert(
  customOrderLinks.some(
    (link) =>
      link.ruleCode === "rule_1" &&
      link.predecessorId === "rd" &&
      link.successorId === "otr",
  ),
  "rule 1 follows wizard order",
);

console.log("settings.test.ts OK");
