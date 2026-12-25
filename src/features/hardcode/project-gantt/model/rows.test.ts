/**
 * Run: npx --yes vite-node src/features/hardcode/project-gantt/model/rows.test.ts
 */
import {
  applyProjectGanttCollapse,
  buildProjectGanttMonthBands,
  buildProjectGanttRows,
  buildProjectGanttTimeline,
  defaultCollapsedProjectGanttGroupIds,
  filterProjectGanttRows,
} from "./rows";
import type { ProjectGanttSnapshot } from "./contracts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const snapshot: ProjectGanttSnapshot = {
  availableActions: [],
  project: {
    id: "p1",
    title: "Проект",
    status: "В работе",
    startDate: "2026-12-22",
    gip: null,
    manager: null,
    leadingDepartment: null,
  },
  stages: [
    {
      id: "s1",
      name: "ИД и изыскания",
      startDate: "2026-12-22",
      endDate: "2027-04-08",
      sortOrder: 1,
    },
  ],
  workItems: [
    {
      id: "t1",
      stageId: "s1",
      rowOrder: 1,
      name: "ППО",
      startDate: "2026-12-25",
      endDate: "2027-01-07",
      plannedHours: null,
      departmentName: "ГИП",
      departmentId: "gip",
      assignees: [],
      status: "",
      statusColor: null,
      isDone: false,
      completionPercent: 0,
    },
    {
      id: "t2",
      stageId: "s1",
      rowOrder: 2,
      name: "ППО",
      startDate: "2026-12-25",
      endDate: "2027-01-07",
      plannedHours: null,
      departmentName: "ТХО",
      departmentId: "tho",
      assignees: [],
      status: "",
      statusColor: null,
      isDone: false,
      completionPercent: 0,
    },
  ],
  subtasks: [],
  dependencies: [],
  truncated: {
    stages: false,
    workItems: false,
    subtasks: false,
    dependencies: false,
  },
};

const rows = buildProjectGanttRows(snapshot, "2026-12-22");
assert(
  rows.every((row) => row.kind !== "project"),
  "project summary row is omitted",
);
assert(
  rows[0]?.kind === "stage" && rows[0]?.depth === 0,
  "stages are top-level",
);

const departments = rows.filter((row) => row.kind === "department");
assert(departments.length === 2, "two department groups");
assert(
  departments.map((row) => row.name).join(",") === "ГИП,ТХО",
  "department order follows tasks",
);
assert(
  departments.every((row) => row.depth === 1),
  "departments nest under stages",
);
assert(
  rows
    .filter((row) => row.kind === "work_item")
    .every((row) => row.depth === 2),
  "tasks nested under departments",
);

const collapsedIds = defaultCollapsedProjectGanttGroupIds(rows);
assert(collapsedIds.length === 2, "departments collapse by default");
const visible = applyProjectGanttCollapse(rows, new Set(collapsedIds));
assert(
  visible.every((row) => row.kind !== "work_item"),
  "collapsed departments hide tasks",
);
assert(
  visible.some((row) => row.kind === "department" && row.name === "ГИП"),
  "department rows stay visible",
);

const timeline = buildProjectGanttTimeline(rows, "week", "2026-12-22");
const bands = buildProjectGanttMonthBands(timeline);
assert(bands.length >= 2, "timeline covers several months");
assert(
  bands[0]!.label.toLocaleLowerCase("ru-RU").includes("декабр") ||
    bands[0]!.label.toLocaleLowerCase("ru-RU").includes("ноябр"),
  `first month band is readable: ${bands[0]!.label}`,
);
assert(
  bands.every((band, index) =>
    index === 0 ? band.left === 0 : band.left > bands[index - 1]!.left,
  ),
  "month bands advance left to right",
);

const searched = filterProjectGanttRows(rows, {
  search: "ППО",
  assignee: "all",
  state: "all",
});
assert(
  searched
    .filter((row) => row.kind === "work_item")
    .every((row) => row.name === "ППО"),
  "search matches task names",
);

console.log("project gantt rows ok");
