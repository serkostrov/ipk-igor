/**
 * Run: npx --yes vite-node src/features/hardcode/tkp-gip/sync-lead-tkp-departments.hop.test.ts
 */
import { serializeEntityRelationGroups } from "@/entities/entity";
import { isTkpSelectDepartmentsTask } from "./sync-lead-tkp-departments";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  isTkpSelectDepartmentsTask({
    triggerOptionId: "list-tkp-select-departments",
  }),
  "trigger id should match",
);

assert(
  isTkpSelectDepartmentsTask({
    taskName:
      "ЛОПТУЫЛОПЛОЫВПЛО_Выбрать руководителей отделов для расчета трудозатрат по лиду",
  }),
  "task name should match",
);

assert(
  !isTkpSelectDepartmentsTask({
    triggerOptionId: "list-other",
    taskName: "Заполнить разбор ТКП",
  }),
  "unrelated task should not match",
);

const groups = serializeEntityRelationGroups([
  {
    id: "stage-1",
    children: [
      { id: "dept-a", children: [] },
      { id: "dept-b", children: [] },
    ],
  },
  {
    id: "stage-2",
    children: [{ id: "dept-a", children: [] }],
  },
]);
assert(typeof groups === "string" && groups.length > 2, "groups serialize");

console.log("sync-lead-tkp-departments.hop.test.ts: ok");
