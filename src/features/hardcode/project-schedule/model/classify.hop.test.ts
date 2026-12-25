/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/classify.hop.test.ts
 */
import { classifyScheduleTaskName } from "./classify";
import {
  classificationRate,
  blocksToImportRows,
} from "./parse-department-tasks";
import { DEPARTMENT_TASKS_FIXTURE } from "./fixtures/department-tasks";
import type { ParsedDepartmentBlock } from "./parse-department-tasks";
import { normalizeDepartmentCode } from "./catalog";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  classifyScheduleTaskName("Запрос недостающих ИД").taskType ===
    "organizational",
  "ИД request",
);
assert(
  classifyScheduleTaskName("Подготовка задания МРО").taskType === "assignment",
  "assignment",
);
assert(
  classifyScheduleTaskName("Согласование ТС и ОЛ с заказчиком").isMilestone,
  "approval milestone",
);
assert(
  classifyScheduleTaskName("Экспертиза ГГЭ").taskType === "expertise",
  "expertise",
);
assert(
  classifyScheduleTaskName("Разработка РД ТХ", {
    departmentKits: ["ТХ", "ТР"],
  }).kitCode === "ТХ",
  "kit from name",
);

const blocks: ParsedDepartmentBlock[] = DEPARTMENT_TASKS_FIXTURE.map(
  (sheet) => {
    const code =
      normalizeDepartmentCode(sheet.department) ??
      normalizeDepartmentCode(sheet.sheet) ??
      sheet.department ??
      sheet.sheet;
    return {
      departmentRaw: sheet.department ?? sheet.sheet,
      departmentCode: code,
      departmentName: code,
      tasks: sheet.tasks,
      kits: sheet.kits,
      sections: sheet.sections,
      unknownDepartment: normalizeDepartmentCode(code) == null,
    };
  },
);

const rows = blocksToImportRows(blocks);
assert(rows.length === 168, `expected 168 schedule tasks, got ${rows.length}`);
const rate = classificationRate(rows);
assert(rate >= 0.95, `classification rate ${rate} < 0.95`);

console.log(
  `classify.hop.test.ts OK (${rows.length} rows, ${(rate * 100).toFixed(1)}%)`,
);
