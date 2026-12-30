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
  fitProjectGanttTimeline,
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
      durationBusinessDays: 8,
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
      durationBusinessDays: 8,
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
assert(
  rows.every((row) => row.kind !== "department"),
  "departments are columns, not tree groups",
);
assert(
  rows
    .filter((row) => row.kind === "work_item")
    .every((row) => row.depth === 1 && row.parentId === "stage:s1"),
  "tasks nested under stages",
);
assert(
  rows
    .filter((row) => row.kind === "work_item")
    .map((row) => row.departmentName)
    .join(",") === "ГИП,ТХО",
  "department stays on the task row",
);
assert(
  rows
    .filter((row) => row.kind === "work_item")
    .every((row) => row.durationBusinessDays === 8),
  "task duration is kept for the duration column",
);

const collapsedIds = defaultCollapsedProjectGanttGroupIds();
assert(collapsedIds.length === 0, "stages stay expanded by default");
const visible = applyProjectGanttCollapse(rows, new Set(collapsedIds));
assert(
  visible.filter((row) => row.kind === "work_item").length === 2,
  "expanded stages show tasks",
);

const timeline = buildProjectGanttTimeline(rows, "week", "2026-12-22");
const stretched = fitProjectGanttTimeline(timeline, timeline.width + 240);
assert(
  stretched.width === Math.floor(timeline.width + 240),
  "short timeline stretches to leftover width",
);
assert(
  stretched.pixelsPerDay > timeline.pixelsPerDay,
  "stretched timeline widens day columns",
);
assert(
  fitProjectGanttTimeline(timeline, timeline.width - 40) === timeline,
  "wide timeline keeps its natural width",
);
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
