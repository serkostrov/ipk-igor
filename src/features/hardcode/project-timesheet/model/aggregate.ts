import type {
  ProjectTimesheetAutomationGroup,
  ProjectTimesheetDayTotal,
  ProjectTimesheetEmployee,
  ProjectTimesheetEntry,
  ProjectTimesheetFilterOption,
  ProjectTimesheetPayload,
  ProjectTimesheetRow,
  ProjectTimesheetRowSeed,
  ProjectTimesheetTotal,
  TimesheetColumn,
} from "./contracts";
import { isAutomationTimesheetSession } from "./config";

const MOSCOW_OFFSET = "+03:00";
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"] as const;

export type TimesheetSessionSliceInput = Omit<
  ProjectTimesheetEntry,
  "key" | "date" | "durationSeconds"
> & {
  startedAt: string | null;
  endedAt: string | null;
  occurredAt: string;
  durationSeconds: number;
};

export type TimesheetAggregationOptions = {
  month: string;
  employeeId?: string | null;
  departmentId?: string | null;
  projectId?: string | null;
  page: number;
  pageSize: number;
  accessScope: ProjectTimesheetPayload["access"]["scope"];
  columns: TimesheetColumn[];
  /** Entity id → display name, for automation group labels. */
  entityNames: Record<string, string>;
};

export function latestProjectTaskAcceptances(
  transitions: Array<{ taskId: string; action: string; createdAt: string }>,
): Map<string, string> {
  const acceptedAt = new Map<string, string>();
  for (const transition of transitions) {
    if (transition.action !== "accept" && transition.action !== "complete")
      continue;
    const current = acceptedAt.get(transition.taskId);
    if (!current || transition.createdAt > current) {
      acceptedAt.set(transition.taskId, transition.createdAt);
    }
  }
  return acceptedAt;
}

function parseDateKey(value: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid date key: ${value}`);
  const parts: [number, number, number] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (
    date.getUTCFullYear() !== parts[0] ||
    date.getUTCMonth() !== parts[1] - 1 ||
    date.getUTCDate() !== parts[2]
  ) {
    throw new Error(`Invalid date key: ${value}`);
  }
  return parts;
}

function parseMonthKey(value: string): [number, number] {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid month key: ${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error(`Invalid month key: ${value}`);
  return [year, month];
}

export function addCalendarDays(date: string, amount: number): string {
  const [year, month, day] = parseDateKey(date);
  const next = new Date(Date.UTC(year, month - 1, day + amount));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(
    next.getUTCDate(),
  ).padStart(2, "0")}`;
}

export function shiftProjectTimesheetMonth(
  monthKey: string,
  amount: number,
): string {
  const [year, month] = parseMonthKey(monthKey);
  const next = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function projectTimesheetMonthBounds(monthKey: string): {
  month: string;
  dateFrom: string;
  dateTo: string;
} {
  const [year, month] = parseMonthKey(monthKey);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    month: monthKey,
    dateFrom: `${monthKey}-01`,
    dateTo: `${monthKey}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function projectTimesheetMonthDays(
  monthKey: string,
): ProjectTimesheetPayload["period"]["days"] {
  const bounds = projectTimesheetMonthBounds(monthKey);
  const [, , lastDay] = parseDateKey(bounds.dateTo);
  return Array.from({ length: lastDay }, (_, index) => {
    const dayOfMonth = index + 1;
    const date = `${monthKey}-${String(dayOfMonth).padStart(2, "0")}`;
    const [year, month, day] = parseDateKey(date);
    const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return {
      date,
      dayOfMonth,
      weekday: WEEKDAYS[weekdayIndex] ?? "",
      isWeekend: weekdayIndex === 0 || weekdayIndex === 6,
    };
  });
}

export function moscowPeriodBounds(
  dateFrom: string,
  dateTo: string,
): {
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
} {
  parseDateKey(dateFrom);
  parseDateKey(dateTo);
  const startIso = new Date(
    `${dateFrom}T00:00:00${MOSCOW_OFFSET}`,
  ).toISOString();
  const endIso = new Date(
    `${addCalendarDays(dateTo, 1)}T00:00:00${MOSCOW_OFFSET}`,
  ).toISOString();
  return {
    startMs: new Date(startIso).getTime(),
    endMs: new Date(endIso).getTime(),
    startIso,
    endIso,
  };
}

export function moscowDateKey(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`;
}

function lifecycleDateKey(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    parseDateKey(value);
    return value;
  }
  return moscowDateKey(value);
}

export function isProjectTimesheetLifecycleVisible(
  lifecycle: { startDate: string | null; acceptedAt: string | null },
  monthKey: string,
): boolean {
  const { dateFrom, dateTo } = projectTimesheetMonthBounds(monthKey);
  const startDate = lifecycle.startDate
    ? lifecycleDateKey(lifecycle.startDate)
    : null;
  const acceptedDate = lifecycle.acceptedAt
    ? lifecycleDateKey(lifecycle.acceptedAt)
    : null;
  return (
    (!startDate || startDate <= dateTo) &&
    (!acceptedDate || acceptedDate >= dateFrom)
  );
}

function allocateSeconds(weights: number[], totalSeconds: number): number[] {
  if (weights.length === 0 || totalSeconds <= 0) return weights.map(() => 0);
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  if (totalWeight <= 0) return weights.map(() => 0);
  let remaining = totalSeconds;
  return weights.map((weight, index) => {
    if (index === weights.length - 1) return remaining;
    const value = Math.max(
      0,
      Math.floor((totalSeconds * weight) / totalWeight),
    );
    remaining -= value;
    return value;
  });
}

export function splitTimesheetSessionByMoscowDay(
  session: TimesheetSessionSliceInput,
  period: { dateFrom: string; dateTo: string },
): ProjectTimesheetEntry[] {
  const bounds = moscowPeriodBounds(period.dateFrom, period.dateTo);
  const startedMs = session.startedAt
    ? new Date(session.startedAt).getTime()
    : Number.NaN;
  const persistedEndMs = session.endedAt
    ? new Date(session.endedAt).getTime()
    : Number.NaN;
  const durationSeconds = Math.max(0, Math.round(session.durationSeconds));

  // Manual time belongs to the Moscow workday selected by the user. This is
  // also the day used by the database's eight-hour invariant, even if a long
  // manual interval happens to cross midnight.
  if (session.entryKind === "manual") {
    const occurredMs = Number.isFinite(startedMs)
      ? startedMs
      : new Date(session.occurredAt).getTime();
    if (
      !Number.isFinite(occurredMs) ||
      occurredMs < bounds.startMs ||
      occurredMs >= bounds.endMs ||
      durationSeconds <= 0
    ) {
      return [];
    }
    const date = moscowDateKey(occurredMs);
    return [
      {
        ...session,
        key: `${session.source}:${session.sessionId}:${date}`,
        date,
        durationSeconds,
      },
    ];
  }

  // A running timer has not produced persisted fact yet. Excluding its live
  // projection keeps report totals equal to the source session sum.
  if (!Number.isFinite(persistedEndMs) || durationSeconds <= 0) return [];
  const endedMs = persistedEndMs;

  if (Number.isFinite(startedMs) && endedMs > startedMs) {
    const overlapStart = Math.max(startedMs, bounds.startMs);
    const overlapEnd = Math.min(endedMs, bounds.endMs);
    if (overlapEnd <= overlapStart) return [];

    const fullElapsedMs = endedMs - startedMs;
    const overlapDurationSeconds = Math.max(
      0,
      Math.round(
        (durationSeconds * (overlapEnd - overlapStart)) / fullElapsedMs,
      ),
    );

    const segments: Array<{ date: string; weight: number }> = [];
    let cursor = overlapStart;
    while (cursor < overlapEnd) {
      const date = moscowDateKey(cursor);
      const nextBoundary = new Date(
        `${addCalendarDays(date, 1)}T00:00:00${MOSCOW_OFFSET}`,
      ).getTime();
      const segmentEnd = Math.min(overlapEnd, nextBoundary);
      segments.push({ date, weight: segmentEnd - cursor });
      cursor = segmentEnd;
    }

    const allocated = allocateSeconds(
      segments.map((segment) => segment.weight),
      overlapDurationSeconds,
    );
    return segments.flatMap((segment, index) => {
      const durationSeconds = allocated[index] ?? 0;
      if (durationSeconds <= 0) return [];
      return [
        {
          ...session,
          key: `${session.source}:${session.sessionId}:${segment.date}`,
          date: segment.date,
          durationSeconds,
        },
      ];
    });
  }

  const occurredMs = new Date(session.occurredAt).getTime();
  if (
    !Number.isFinite(occurredMs) ||
    occurredMs < bounds.startMs ||
    occurredMs >= bounds.endMs
  ) {
    return [];
  }
  const date = moscowDateKey(occurredMs);
  return [
    {
      ...session,
      key: `${session.source}:${session.sessionId}:${date}`,
      date,
      durationSeconds,
    },
  ];
}

function seedFromEntry(entry: ProjectTimesheetEntry): ProjectTimesheetRowSeed {
  return {
    key: entry.rowKey,
    source: entry.source,
    employeeId: entry.employeeId,
    employeeName: entry.employeeName,
    employeeArchived: entry.employeeArchived,
    departmentId: entry.departmentId,
    departmentName: entry.departmentName,
    projectId: entry.projectId,
    projectTitle: entry.projectTitle,
    projectArchived: entry.projectArchived,
    stageId: entry.stageId,
    stageTitle: entry.stageTitle,
    workItemId: entry.workItemId,
    workItemTitle: entry.workItemTitle,
    taskId: entry.taskId,
    taskTitle: entry.taskTitle,
    taskNumber: entry.taskNumber,
    plannedHours: entry.plannedHours,
    startDate: entry.startDate,
    acceptedAt: entry.acceptedAt,
    cells: entry.cells,
  };
}

function dayTotals(
  entries: ProjectTimesheetEntry[],
): ProjectTimesheetDayTotal[] {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    totals.set(
      entry.date,
      (totals.get(entry.date) ?? 0) + entry.durationSeconds,
    );
  }
  return Array.from(totals, ([date, durationSeconds]) => ({
    date,
    durationSeconds,
  })).sort((a, b) => a.date.localeCompare(b.date));
}

function combineDayTotals(rows: Array<{ days: ProjectTimesheetDayTotal[] }>) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    for (const day of row.days) {
      totals.set(day.date, (totals.get(day.date) ?? 0) + day.durationSeconds);
    }
  }
  return Array.from(totals, ([date, durationSeconds]) => ({
    date,
    durationSeconds,
  })).sort((a, b) => a.date.localeCompare(b.date));
}

function materializeRows(
  rowSeeds: ProjectTimesheetRowSeed[],
  sourceEntries: ProjectTimesheetEntry[],
  monthKey: string,
): ProjectTimesheetRow[] {
  const { dateTo } = projectTimesheetMonthBounds(monthKey);
  const entries = Array.from(
    new Map(sourceEntries.map((entry) => [entry.key, entry] as const)).values(),
  );
  const seeds = new Map(rowSeeds.map((seed) => [seed.key, seed] as const));
  for (const entry of entries) {
    if (!seeds.has(entry.rowKey)) seeds.set(entry.rowKey, seedFromEntry(entry));
  }
  const entriesByRow = new Map<string, ProjectTimesheetEntry[]>();
  for (const entry of entries) {
    const current = entriesByRow.get(entry.rowKey) ?? [];
    current.push(entry);
    entriesByRow.set(entry.rowKey, current);
  }

  return Array.from(seeds.values())
    .map((seed): ProjectTimesheetRow => {
      const rowEntries = entriesByRow.get(seed.key) ?? [];
      const days = dayTotals(rowEntries);
      const sessions = new Set(
        rowEntries.map((entry) => `${entry.source}:${entry.sessionId}`),
      );
      const acceptedDate = seed.acceptedAt
        ? lifecycleDateKey(seed.acceptedAt)
        : null;
      const completed = !!acceptedDate && acceptedDate <= dateTo;
      return {
        ...seed,
        finishDate: completed && acceptedDate ? acceptedDate : dateTo,
        completed,
        durationSeconds: days.reduce(
          (sum, day) => sum + day.durationSeconds,
          0,
        ),
        sessionCount: sessions.size,
        days,
      };
    })
    .sort(
      (left, right) =>
        left.employeeName.localeCompare(right.employeeName, "ru") ||
        left.projectTitle.localeCompare(right.projectTitle, "ru") ||
        (left.workItemTitle ?? "").localeCompare(
          right.workItemTitle ?? "",
          "ru",
        ) ||
        left.taskTitle.localeCompare(right.taskTitle, "ru"),
    );
}

function totalRows(
  rows: ProjectTimesheetRow[],
  key: "departmentId" | "projectId",
  label: "departmentName" | "projectTitle",
): ProjectTimesheetTotal[] {
  const totals = new Map<string, ProjectTimesheetTotal>();
  const groupedRows = new Map<string, ProjectTimesheetRow[]>();
  for (const row of rows) {
    const id = row[key];
    const mapKey = id ?? "__none__";
    const current = totals.get(mapKey) ?? {
      id,
      name:
        row[label] ?? (key === "departmentId" ? "Без отдела" : "Без проекта"),
      ...(key === "projectId" ? { archived: row.projectArchived } : {}),
      plannedHours: 0,
      durationSeconds: 0,
      sessionCount: 0,
      days: [],
    };
    const bucket = groupedRows.get(mapKey) ?? [];
    bucket.push(row);
    groupedRows.set(mapKey, bucket);
    current.plannedHours += row.plannedHours ?? 0;
    current.durationSeconds += row.durationSeconds;
    current.sessionCount += row.sessionCount;
    current.days = combineDayTotals(bucket);
    totals.set(mapKey, current);
  }
  return Array.from(totals.values()).sort(
    (left, right) =>
      right.durationSeconds - left.durationSeconds ||
      left.name.localeCompare(right.name, "ru"),
  );
}

function filterOptions(
  rows: ProjectTimesheetRow[],
): ProjectTimesheetPayload["filters"] {
  const employees = new Map<string, ProjectTimesheetFilterOption>();
  const departments = new Map<string, ProjectTimesheetFilterOption>();
  const projects = new Map<string, ProjectTimesheetFilterOption>();
  for (const row of rows) {
    employees.set(row.employeeId, {
      id: row.employeeId,
      name: row.employeeName,
      archived: row.employeeArchived,
    });
    if (row.departmentId && row.departmentName) {
      departments.set(row.departmentId, {
        id: row.departmentId,
        name: row.departmentName,
        archived: false,
      });
    }
    if (row.projectId) {
      projects.set(row.projectId, {
        id: row.projectId,
        name: row.projectTitle,
        archived: row.projectArchived,
      });
    }
  }
  const sorted = (values: Iterable<ProjectTimesheetFilterOption>) =>
    Array.from(values).sort((left, right) =>
      left.name.localeCompare(right.name, "ru"),
    );
  return {
    employees: sorted(employees.values()),
    departments: sorted(departments.values()),
    projects: sorted(projects.values()),
  };
}

function groupEmployees(
  rows: ProjectTimesheetRow[],
): ProjectTimesheetEmployee[] {
  const employees = new Map<string, ProjectTimesheetEmployee>();
  for (const row of rows) {
    const current = employees.get(row.employeeId) ?? {
      id: row.employeeId,
      name: row.employeeName,
      archived: row.employeeArchived,
      departmentId: row.departmentId,
      departmentName: row.departmentName,
      plannedHours: 0,
      durationSeconds: 0,
      sessionCount: 0,
      days: [],
      rows: [],
      automationGroups: [],
    };
    current.plannedHours += row.plannedHours ?? 0;
    current.durationSeconds += row.durationSeconds;
    current.sessionCount += row.sessionCount;
    current.rows.push(row);
    current.days = combineDayTotals(current.rows);
    employees.set(row.employeeId, current);
  }
  return Array.from(employees.values()).sort((left, right) =>
    left.name.localeCompare(right.name, "ru"),
  );
}

/**
 * Automation rows (already materialized from the automation sessions) rolled
 * up per employee and source entity: the group carries the entity's day sums,
 * `rows` keep the per-host-record detail. Labels fall back to the entity id
 * when the catalog has no name for it.
 */
function automationGroupsByEmployee(
  automationRows: ProjectTimesheetRow[],
  entityNames: Record<string, string>,
): Map<string, ProjectTimesheetAutomationGroup[]> {
  const grouped = new Map<string, ProjectTimesheetRow[]>();
  for (const row of automationRows) {
    const key = `${row.employeeId}:${row.source}`;
    const bucket = grouped.get(key) ?? [];
    bucket.push(row);
    grouped.set(key, bucket);
  }
  const byEmployee = new Map<string, ProjectTimesheetAutomationGroup[]>();
  for (const [key, groupRows] of grouped) {
    const days = combineDayTotals(groupRows);
    const entityId = groupRows[0].source;
    const group: ProjectTimesheetAutomationGroup = {
      key,
      entityId,
      entityName: entityNames[entityId] ?? entityId,
      durationSeconds: days.reduce(
        (sum, day) => sum + day.durationSeconds,
        0,
      ),
      sessionCount: groupRows.reduce((sum, row) => sum + row.sessionCount, 0),
      days,
      rows: groupRows,
    };
    const employeeId = groupRows[0].employeeId;
    const current = byEmployee.get(employeeId) ?? [];
    current.push(group);
    byEmployee.set(employeeId, current);
  }
  for (const groups of byEmployee.values()) {
    groups.sort((left, right) =>
      left.entityName.localeCompare(right.entityName, "ru"),
    );
  }
  return byEmployee;
}

/** Sum an employee's automation groups into their totals (fact and days). */
function attachAutomationGroups(
  employees: ProjectTimesheetEmployee[],
  groupsByEmployee: Map<string, ProjectTimesheetAutomationGroup[]>,
): void {
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  for (const [employeeId, groups] of groupsByEmployee) {
    const factSeconds = groups.reduce(
      (sum, group) => sum + group.durationSeconds,
      0,
    );
    const sessions = groups.reduce((sum, group) => sum + group.sessionCount, 0);
    const groupRows = groups.flatMap((group) => group.rows);
    const current = byId.get(employeeId);
    if (current) {
      current.automationGroups = groups;
      current.durationSeconds += factSeconds;
      current.sessionCount += sessions;
      current.days = combineDayTotals([...current.rows, ...groupRows]);
      continue;
    }
    // The employee's only fact in the period is automation time — no regular
    // rows ever built them a summary row.
    const sample = groupRows[0];
    employees.push({
      id: employeeId,
      name: sample.employeeName,
      archived: sample.employeeArchived,
      departmentId: sample.departmentId,
      departmentName: sample.departmentName,
      plannedHours: 0,
      durationSeconds: factSeconds,
      sessionCount: sessions,
      days: combineDayTotals(groupRows),
      rows: [],
      automationGroups: groups,
    });
  }
  employees.sort((left, right) => left.name.localeCompare(right.name, "ru"));
}

export function aggregateProjectTimesheet(
  rowSeeds: ProjectTimesheetRowSeed[],
  sourceEntries: ProjectTimesheetEntry[],
  options: TimesheetAggregationOptions,
): ProjectTimesheetPayload {
  // Automation-task sessions (the mirror's `record-atj-…` records) live in
  // their own per-entity groups, so they never mix into the regular rows.
  const automationEntries = sourceEntries.filter((entry) =>
    isAutomationTimesheetSession(entry),
  );
  const regularEntries = sourceEntries.filter(
    (entry) => !isAutomationTimesheetSession(entry),
  );
  const allRows = materializeRows(rowSeeds, regularEntries, options.month);
  // Automation rows carry no plan: their host already shows it in the regular
  // rows, and counting it twice would inflate the department/project totals.
  const automationRows = materializeRows(
    [],
    automationEntries,
    options.month,
  ).map((row) => ({ ...row, plannedHours: null }));
  const filters = filterOptions([...allRows, ...automationRows]);
  const matchesFilters = (
    row: Pick<
      ProjectTimesheetRow,
      "employeeId" | "departmentId" | "projectId"
    >,
  ) =>
    (!options.employeeId || row.employeeId === options.employeeId) &&
    (!options.departmentId || row.departmentId === options.departmentId) &&
    (!options.projectId || row.projectId === options.projectId);
  const rows = allRows.filter(matchesFilters);
  const activeAutomationRows = automationRows.filter(matchesFilters);
  const countedRows = [...rows, ...activeAutomationRows];
  const employees = groupEmployees(rows);
  attachAutomationGroups(
    employees,
    automationGroupsByEmployee(activeAutomationRows, options.entityNames),
  );
  const totalEmployees = employees.length;
  const totalPages = Math.max(1, Math.ceil(totalEmployees / options.pageSize));
  const page = Math.min(Math.max(1, options.page), totalPages);
  const pageStart = (page - 1) * options.pageSize;
  const bounds = projectTimesheetMonthBounds(options.month);

  return {
    period: {
      ...bounds,
      days: projectTimesheetMonthDays(options.month),
      dayTotals: combineDayTotals(countedRows),
      plannedHours: rows.reduce((sum, row) => sum + (row.plannedHours ?? 0), 0),
      durationSeconds: countedRows.reduce(
        (sum, row) => sum + row.durationSeconds,
        0,
      ),
      sessionCount: countedRows.reduce(
        (sum, row) => sum + row.sessionCount,
        0,
      ),
      rowCount: rows.length,
    },
    access: {
      scope: options.accessScope,
      readOnly: true,
      financialsVisible: false,
    },
    employees: employees.slice(pageStart, pageStart + options.pageSize),
    departmentTotals: totalRows(countedRows, "departmentId", "departmentName"),
    projectTotals: totalRows(countedRows, "projectId", "projectTitle"),
    filters,
    columns: options.columns,
    pagination: {
      page,
      pageSize: options.pageSize,
      totalEmployees,
      totalRows: rows.length,
      totalPages,
    },
  };
}
