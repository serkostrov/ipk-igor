import { parseEntityRelationIds } from "@/entities/entity";
import type {
  PayrollTimesheetMonth,
  PayrollTimesheetRow,
} from "../model/types";
import {
  payrollEmptyGroupLabel,
  type PayrollEmployeeProfile,
} from "./employee-profile";

export const PAYROLL_FILTER_ALL = "all";
export const PAYROLL_FILTER_NONE = "__none__";

export type PayrollGroupBy =
  "legal-department" | "legal" | "department" | "role" | "staff" | "none";

export type PayrollDayRange = {
  from: string;
  to: string;
};

export const EMPTY_PAYROLL_DAY_RANGE: PayrollDayRange = {
  from: "",
  to: "",
};

export function normalizePayrollDayRange(
  range: PayrollDayRange,
): PayrollDayRange {
  const from = range.from.trim();
  const to = range.to.trim();
  if (from && to && from > to) return { from: to, to: from };
  return { from, to };
}

export function payrollDayRangeActive(range: PayrollDayRange): boolean {
  const next = normalizePayrollDayRange(range);
  return Boolean(next.from || next.to);
}

export function payrollDateMatchesRange(
  date: string,
  range: PayrollDayRange,
): boolean {
  const next = normalizePayrollDayRange(range);
  if (next.from && date < next.from) return false;
  if (next.to && date > next.to) return false;
  return true;
}

export function payrollIntervalOverlapsRange(
  intervalFrom: string,
  intervalTo: string,
  range: PayrollDayRange,
): boolean {
  const next = normalizePayrollDayRange(range);
  if (next.from && intervalTo < next.from) return false;
  if (next.to && intervalFrom > next.to) return false;
  return true;
}

const TIMESHEET_STATUS_ORDER = ["forming", "review", "approved", "closed"];

function earlierTimesheetStatus(left: string, right: string): string {
  const leftIndex = TIMESHEET_STATUS_ORDER.indexOf(left);
  const rightIndex = TIMESHEET_STATUS_ORDER.indexOf(right);
  if (leftIndex === -1) return left;
  if (rightIndex === -1) return right;
  return leftIndex <= rightIndex ? left : right;
}

export function mergePayrollTimesheetMonths(
  parts: readonly PayrollTimesheetMonth[],
): PayrollTimesheetMonth {
  const first = parts[0];
  if (!first) return { month: "", scope: "own", rows: [] };
  if (parts.length === 1) return first;

  const rows = new Map<string, PayrollTimesheetRow>();
  for (const part of parts) {
    for (const row of part.rows) {
      const current = rows.get(row.employeeId);
      if (!current) {
        rows.set(row.employeeId, { ...row, days: [...row.days] });
        continue;
      }
      const currentFormed = current.days.length > 0;
      const nextFormed = row.days.length > 0;
      rows.set(row.employeeId, {
        ...current,
        status:
          currentFormed && !nextFormed
            ? current.status
            : !currentFormed && nextFormed
              ? row.status
              : earlierTimesheetStatus(current.status, row.status),
        legalEntityId: current.legalEntityId ?? row.legalEntityId,
        departmentId: current.departmentId ?? row.departmentId,
        normDays: current.normDays + row.normDays,
        normHours: current.normHours + row.normHours,
        factDays: current.factDays + row.factDays,
        factHours: current.factHours + row.factHours,
        vacationDays: current.vacationDays + row.vacationDays,
        unpaidDays: current.unpaidDays + row.unpaidDays,
        sickDays: current.sickDays + row.sickDays,
        deviations: current.deviations + row.deviations,
        days: [...current.days, ...row.days].sort((left, right) =>
          left.date.localeCompare(right.date),
        ),
      });
    }
  }

  return {
    month: first.month,
    scope: first.scope,
    rows: [...rows.values()],
  };
}

export type PayrollViewFilters = {
  search: string;
  legalId: string;
  departmentId: string;
  roleId: string;
  staffKind: string;
  status: string;
  deviationsOnly: boolean;
};

export type PayrollViewRow = PayrollTimesheetRow & {
  roleId: string;
  roleName: string;
  legalId: string | null;
  departmentKey: string | null;
  staffKind: string;
  legalName: string;
  departmentName: string;
};

export type PayrollViewGroup = {
  key: string;
  title: string;
  rows: PayrollViewRow[];
  children: PayrollViewGroup[];
};

export const PAYROLL_GROUP_BY_OPTIONS: Array<{
  id: PayrollGroupBy;
  label: string;
}> = [
  { id: "none", label: "Без группировки" },
  { id: "legal-department", label: "Юрлицо и отдел" },
  { id: "legal", label: "Юрлицо" },
  { id: "department", label: "Отдел" },
  { id: "role", label: "Роль" },
  { id: "staff", label: "Вид персонала" },
];

function firstId(value: string | null | undefined): string | null {
  return parseEntityRelationIds(value ?? "")[0] ?? null;
}

function normalizeSearch(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export function enrichPayrollTimesheetRow(
  row: PayrollTimesheetRow,
  profile: PayrollEmployeeProfile | undefined,
  labels: {
    legalName: (id: string | null) => string;
    departmentName: (id: string | null) => string;
  },
): PayrollViewRow {
  const legalId = firstId(row.legalEntityId) ?? profile?.legalId ?? null;
  const departmentKey =
    firstId(row.departmentId) ?? profile?.departmentId ?? null;
  return {
    ...row,
    roleId: profile?.roleId ?? "",
    roleName: profile?.roleName || payrollEmptyGroupLabel("role"),
    legalId,
    departmentKey,
    staffKind: profile?.staffKind || payrollEmptyGroupLabel("staff"),
    legalName: labels.legalName(legalId),
    departmentName: labels.departmentName(departmentKey),
  };
}

export function matchesPayrollViewFilters(
  row: PayrollViewRow,
  filters: PayrollViewFilters,
): boolean {
  if (
    filters.legalId !== PAYROLL_FILTER_ALL &&
    (row.legalId ?? PAYROLL_FILTER_NONE) !== filters.legalId
  ) {
    return false;
  }
  if (
    filters.departmentId !== PAYROLL_FILTER_ALL &&
    (row.departmentKey ?? PAYROLL_FILTER_NONE) !== filters.departmentId
  ) {
    return false;
  }
  if (
    filters.roleId !== PAYROLL_FILTER_ALL &&
    (row.roleId || PAYROLL_FILTER_NONE) !== filters.roleId
  ) {
    return false;
  }
  if (
    filters.staffKind !== PAYROLL_FILTER_ALL &&
    row.staffKind !== filters.staffKind
  ) {
    return false;
  }
  if (filters.status !== PAYROLL_FILTER_ALL && row.status !== filters.status) {
    return false;
  }
  if (filters.deviationsOnly && row.deviations <= 0) {
    return false;
  }
  const query = normalizeSearch(filters.search);
  if (!query) return true;
  const haystack = normalizeSearch(
    [
      row.name,
      row.roleName,
      row.legalName,
      row.departmentName,
      row.staffKind,
    ].join(" "),
  );
  return haystack.includes(query);
}

export function matchesPayrollEmployeeFilters(
  employeeId: string,
  profile: PayrollEmployeeProfile | undefined,
  filters: PayrollViewFilters,
  labels: {
    legalName: (id: string | null) => string;
    departmentName: (id: string | null) => string;
  },
): boolean {
  const row: PayrollViewRow = {
    employeeId,
    name: profile?.name ?? employeeId,
    legalEntityId: profile?.legalId ?? null,
    departmentId: profile?.departmentId ?? null,
    status: "",
    normDays: 0,
    normHours: 0,
    factDays: 0,
    factHours: 0,
    vacationDays: 0,
    unpaidDays: 0,
    sickDays: 0,
    deviations: 0,
    days: [],
    roleId: profile?.roleId ?? "",
    roleName: profile?.roleName || payrollEmptyGroupLabel("role"),
    legalId: profile?.legalId ?? null,
    departmentKey: profile?.departmentId ?? null,
    staffKind: profile?.staffKind || payrollEmptyGroupLabel("staff"),
    legalName: labels.legalName(profile?.legalId ?? null),
    departmentName: labels.departmentName(profile?.departmentId ?? null),
  };
  return matchesPayrollViewFilters(row, {
    ...filters,
    status: PAYROLL_FILTER_ALL,
    deviationsOnly: false,
  });
}

function groupTitle(
  id: string | null,
  name: string,
  emptyKind: "legal" | "department" | "role" | "staff",
): { key: string; title: string } {
  if (!id && (emptyKind === "legal" || emptyKind === "department")) {
    return {
      key: `empty-${emptyKind}`,
      title: payrollEmptyGroupLabel(emptyKind),
    };
  }
  if (!name || name === payrollEmptyGroupLabel(emptyKind)) {
    return {
      key: id || `empty-${emptyKind}`,
      title: payrollEmptyGroupLabel(emptyKind),
    };
  }
  return { key: id || name, title: name };
}

function sortGroups(groups: PayrollViewGroup[]): PayrollViewGroup[] {
  return [...groups].sort((left, right) => {
    const leftEmpty = left.key.startsWith("empty-") ? 1 : 0;
    const rightEmpty = right.key.startsWith("empty-") ? 1 : 0;
    if (leftEmpty !== rightEmpty) return leftEmpty - rightEmpty;
    return left.title.localeCompare(right.title, "ru");
  });
}

function collectGroups(
  rows: readonly PayrollViewRow[],
  keyOf: (row: PayrollViewRow) => { key: string; title: string },
): PayrollViewGroup[] {
  const map = new Map<string, PayrollViewGroup>();
  for (const row of rows) {
    const group = keyOf(row);
    const current = map.get(group.key);
    if (current) {
      current.rows.push(row);
    } else {
      map.set(group.key, {
        key: group.key,
        title: group.title,
        rows: [row],
        children: [],
      });
    }
  }
  return sortGroups([...map.values()]).map((group) => ({
    ...group,
    rows: [...group.rows].sort((left, right) =>
      left.name.localeCompare(right.name, "ru"),
    ),
  }));
}

export function groupPayrollViewRows(
  rows: readonly PayrollViewRow[],
  groupBy: PayrollGroupBy,
): PayrollViewGroup[] {
  if (groupBy === "none") {
    return [
      {
        key: "all",
        title: "",
        rows: [...rows].sort((left, right) =>
          left.name.localeCompare(right.name, "ru"),
        ),
        children: [],
      },
    ];
  }
  if (groupBy === "legal-department") {
    return collectGroups(rows, (row) =>
      groupTitle(row.legalId, row.legalName, "legal"),
    ).map((group) => ({
      ...group,
      children: collectGroups(group.rows, (row) =>
        groupTitle(row.departmentKey, row.departmentName, "department"),
      ),
      rows: [],
    }));
  }
  if (groupBy === "legal") {
    return collectGroups(rows, (row) =>
      groupTitle(row.legalId, row.legalName, "legal"),
    );
  }
  if (groupBy === "department") {
    return collectGroups(rows, (row) =>
      groupTitle(row.departmentKey, row.departmentName, "department"),
    );
  }
  if (groupBy === "role") {
    return collectGroups(rows, (row) =>
      groupTitle(row.roleId || null, row.roleName, "role"),
    );
  }
  return collectGroups(rows, (row) => ({
    key: row.staffKind,
    title: row.staffKind,
  }));
}

export function payrollGroupEmployeeCount(group: PayrollViewGroup): number {
  if (group.children.length > 0) {
    return group.children.reduce(
      (sum, child) => sum + payrollGroupEmployeeCount(child),
      0,
    );
  }
  return group.rows.length;
}

export function payrollGroupHours(group: PayrollViewGroup): {
  normHours: number;
  factHours: number;
  deviations: number;
} {
  const rows =
    group.children.length > 0
      ? group.children.flatMap((child) => child.rows)
      : group.rows;
  return {
    normHours: rows.reduce((sum, row) => sum + row.normHours, 0),
    factHours: rows.reduce((sum, row) => sum + row.factHours, 0),
    deviations: rows.reduce((sum, row) => sum + row.deviations, 0),
  };
}

export function uniqueFilterOptions(
  values: Array<{ id: string; name: string }>,
): Array<{ id: string; name: string }> {
  const map = new Map<string, string>();
  for (const value of values) {
    if (!value.id) continue;
    if (!map.has(value.id)) map.set(value.id, value.name);
  }
  return [...map.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru"));
}
