/**
 * Run: npx --yes vite-node src/features/hardcode/project-schedule/model/link-rules.hop.test.ts
 */
import { blocksToImportRows } from "./parse-department-tasks";
import type { ParsedDepartmentBlock } from "./parse-department-tasks";
import { normalizeDepartmentCode } from "./catalog";
import {
  findUnlinkedNonStartTasks,
  generateScheduleLinks,
  type LinkRuleTask,
} from "./link-rules";
import { DEPARTMENT_TASKS_FIXTURE } from "./fixtures/department-tasks";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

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
      unknownDepartment: false,
    };
  },
);

const rows = blocksToImportRows(blocks);
const tasks: LinkRuleTask[] = rows.map((row, index) => ({
  id: `t${index}`,
  name: row.name,
  departmentId: String(row.departmentCode),
  taskType: row.taskType,
  documentType: row.documentType,
  rowOrder: index,
}));

const links = generateScheduleLinks(tasks);
assert(links.length > 0, "expected generated links");

const orphans = findUnlinkedNonStartTasks(tasks, links);
// Rule 1 chains departments, so most non-starts should have predecessors.
assert(
  orphans.length < tasks.length * 0.15,
  `too many tasks without predecessors: ${orphans.length}`,
);

const hasRule3 = links.some((l) => l.ruleCode === "rule_3");
const hasRule5 = links.some((l) => l.ruleCode === "rule_5");
assert(hasRule3, "rule_3 assignment links expected");
assert(hasRule5, "rule_5 ASO calc links expected");

console.log(
  `link-rules.hop.test.ts OK (tasks=${tasks.length}, links=${links.length}, orphans=${orphans.length})`,
);
