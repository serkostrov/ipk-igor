/**
 * Aggregation of the project timesheet: regular rows, the automation-task
 * groups per source entity and the totals that include both.
 * Run: npx --yes vite-node src/features/hardcode/project-timesheet/model/aggregate.hop.test.ts
 */
import {
  aggregateProjectTimesheet,
  splitTimesheetSessionByMoscowDay,
} from "./aggregate";
import type { TimesheetSessionSliceInput } from "./aggregate";
import type {
  ProjectTimesheetEntry,
  ProjectTimesheetRow,
} from "./contracts";

function assert(
  condition: boolean,
  message = "assertion failed",
): asserts condition {
  if (!condition) throw new Error(message);
}

function approx(actual: number, expected: number, message: string) {
  assert(
    Math.abs(actual - expected) < 0.5,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

const HOUR = 3_600;
const DECEMBER = { dateFrom: "2026-12-01", dateTo: "2026-12-31" };

let seq = 0;

/** A manual session of the regular «задачи» source. */
function manualSession(
  overrides: Partial<TimesheetSessionSliceInput> = {},
): TimesheetSessionSliceInput {
  seq += 1;
  return {
    source: "src-tasks",
    rowKey: "src-tasks:task-1:emp-1",
    sessionId: `rec-${seq}`,
    entryKind: "manual",
    employeeId: "emp-1",
    employeeName: "Анна",
    employeeArchived: false,
    departmentId: "dept-1",
    departmentName: "Отдел",
    projectId: null,
    projectTitle: "",
    projectArchived: false,
    stageId: null,
    stageTitle: null,
    workItemId: null,
    workItemTitle: null,
    taskId: "task-1",
    taskTitle: "Задача",
    taskNumber: null,
    plannedHours: 8,
    startDate: null,
    acceptedAt: null,
    note: null,
    createdAt: "2026-12-10T12:00:00+03:00",
    adjustedAt: null,
    adjustedById: null,
    adjustedByName: null,
    cells: {},
    startedAt: "2026-12-10T10:00:00+03:00",
    endedAt: "2026-12-10T12:00:00+03:00",
    occurredAt: "2026-12-10T10:00:00+03:00",
    durationSeconds: 2 * HOUR,
    ...overrides,
  };
}

/** A session mirrored from an automation task (`record-atj-…`). */
function automationSession(
  overrides: Partial<TimesheetSessionSliceInput> = {},
): TimesheetSessionSliceInput {
  seq += 1;
  return manualSession({
    source: "entity-lead",
    rowKey: "entity-lead:lead-1:emp-1",
    sessionId: `record-atj-${seq}`,
    entryKind: "timer",
    taskId: "lead-1",
    taskTitle: "Иванов",
    plannedHours: null,
    projectId: "proj-1",
    projectTitle: "Проект",
    ...overrides,
  });
}

function splitOf(
  session: TimesheetSessionSliceInput,
): ProjectTimesheetEntry[] {
  return splitTimesheetSessionByMoscowDay(session, DECEMBER);
}

const ENTRIES: ProjectTimesheetEntry[] = [
  // Regular manual time — stays a regular row.
  ...splitOf(manualSession()),
  // Лид, host #1: two days.
  ...splitOf(
    automationSession({
      sessionId: "record-atj-1",
      startedAt: "2026-12-10T09:00:00+03:00",
      endedAt: "2026-12-10T10:00:00+03:00",
      durationSeconds: HOUR,
    }),
  ),
  ...splitOf(
    automationSession({
      sessionId: "record-atj-2",
      startedAt: "2026-12-11T09:00:00+03:00",
      endedAt: "2026-12-11T09:30:00+03:00",
      durationSeconds: 0.5 * HOUR,
    }),
  ),
  // Лид, host #2.
  ...splitOf(
    automationSession({
      sessionId: "record-atj-3",
      rowKey: "entity-lead:lead-2:emp-1",
      taskId: "lead-2",
      taskTitle: "Петрова",
      startedAt: "2026-12-10T11:00:00+03:00",
      endedAt: "2026-12-10T12:30:00+03:00",
      durationSeconds: 1.5 * HOUR,
    }),
  ),
  // Разбор ТКП — the second group, sorted after «Лид».
  ...splitOf(
    automationSession({
      sessionId: "record-atj-4",
      source: "entity-tkp",
      rowKey: "entity-tkp:tkp-1:emp-1",
      taskId: "tkp-1",
      taskTitle: "Расчёт",
      startedAt: "2026-12-10T14:00:00+03:00",
      endedAt: "2026-12-10T16:00:00+03:00",
      durationSeconds: 2 * HOUR,
    }),
  ),
  // An employee whose only fact is automation time.
  ...splitOf(
    automationSession({
      sessionId: "record-atj-5",
      rowKey: "entity-lead:lead-3:emp-2",
      employeeId: "emp-2",
      employeeName: "Борис",
      taskId: "lead-3",
      taskTitle: "Сидоров",
      startedAt: "2026-12-10T09:00:00+03:00",
      endedAt: "2026-12-10T12:00:00+03:00",
      durationSeconds: 3 * HOUR,
    }),
  ),
];

const PAYLOAD = aggregateProjectTimesheet([], ENTRIES, {
  month: "2026-12",
  page: 1,
  pageSize: 10,
  accessScope: "global",
  columns: [],
  entityNames: { "entity-lead": "Лид", "entity-tkp": "Разбор ТКП" },
});

function employee(id: string) {
  const found = PAYLOAD.employees.find((item) => item.id === id);
  assert(found != null, `no employee ${id}`);
  return found;
}

function groupByName(employeeId: string, name: string) {
  const found = employee(employeeId).automationGroups.find(
    (group) => group.entityName === name,
  );
  assert(found != null, `no automation group "${name}" of ${employeeId}`);
  return found;
}

function daySeconds(
  days: Array<{ date: string; durationSeconds: number }>,
  date: string,
): number {
  return days.find((day) => day.date === date)?.durationSeconds ?? 0;
}

// --- groups: one per source entity, sorted by name, hours summed per day

const anna = employee("emp-1");
assert(
  anna.automationGroups.length === 2,
  `Anna has 2 groups, got ${anna.automationGroups.length}`,
);
assert(
  anna.automationGroups[0].entityName === "Лид" &&
    anna.automationGroups[1].entityName === "Разбор ТКП",
  "groups sorted by entity name",
);

const leads = groupByName("emp-1", "Лид");
approx(leads.durationSeconds, 3 * HOUR, "Лид group fact");
assert(leads.rows.length === 2, "Лид group has 2 detail rows");
approx(daySeconds(leads.days, "2026-12-10"), 2.5 * HOUR, "Лид on the 10th");
approx(daySeconds(leads.days, "2026-12-11"), 0.5 * HOUR, "Лид on the 11th");
approx(
  daySeconds(groupByName("emp-1", "Разбор ТКП").days, "2026-12-10"),
  2 * HOUR,
  "ТКП on the 10th",
);

// --- employee totals include automation time; regular rows do not

approx(
  anna.durationSeconds,
  2 * HOUR + 3 * HOUR + 2 * HOUR,
  "Anna fact total",
);
approx(
  daySeconds(anna.days, "2026-12-10"),
  2 * HOUR + 2.5 * HOUR + 2 * HOUR,
  "Anna on the 10th",
);
assert(
  anna.rows.every(
    (row: ProjectTimesheetRow) => row.durationSeconds === 2 * HOUR,
  ),
  "regular rows keep only manual time",
);

// --- an employee whose only fact is automation time still gets a summary row

const boris = employee("emp-2");
assert(boris.rows.length === 0, "Boris has no regular rows");
assert(boris.automationGroups.length === 1, "Boris has 1 group");
approx(boris.durationSeconds, 3 * HOUR, "Boris fact total");

// --- period totals include automation time

approx(
  PAYLOAD.period.durationSeconds,
  5 * HOUR + 3 * HOUR + 2 * HOUR,
  "period fact",
);
approx(
  daySeconds(PAYLOAD.period.dayTotals, "2026-12-10"),
  9.5 * HOUR,
  "period on the 10th",
);
approx(
  daySeconds(PAYLOAD.period.dayTotals, "2026-12-11"),
  0.5 * HOUR,
  "period on the 11th",
);

// --- filters and department totals see automation-only data

assert(
  PAYLOAD.filters.projects.some((option) => option.id === "proj-1"),
  "automation projects appear in the filter options",
);
const department = PAYLOAD.departmentTotals.find(
  (total) => total.id === "dept-1",
);
assert(department != null, "department total exists");
approx(
  department.durationSeconds,
  PAYLOAD.period.durationSeconds,
  "department fact includes automation",
);

console.log("aggregate.hop.test.ts: ok");
