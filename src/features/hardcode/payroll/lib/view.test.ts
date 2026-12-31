/**
 * Run: npx --yes vite-node src/features/hardcode/payroll/lib/view.test.ts
 */
import {
  enrichPayrollTimesheetRow,
  groupPayrollViewRows,
  matchesPayrollViewFilters,
  PAYROLL_FILTER_ALL,
  PAYROLL_FILTER_NONE,
  PAYROLL_GROUP_BY_OPTIONS,
  mergePayrollTimesheetMonths,
  payrollDateMatchesRange,
  payrollIntervalOverlapsRange,
  type PayrollViewFilters,
} from "./view";
import { payrollMonthsForView } from "./month";
import type { PayrollTimesheetRow } from "../model/types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const emptyFilters: PayrollViewFilters = {
  search: "",
  legalId: PAYROLL_FILTER_ALL,
  departmentId: PAYROLL_FILTER_ALL,
  roleId: PAYROLL_FILTER_ALL,
  staffKind: PAYROLL_FILTER_ALL,
  status: PAYROLL_FILTER_ALL,
  deviationsOnly: false,
};

function row(
  partial: Partial<PayrollTimesheetRow> &
    Pick<PayrollTimesheetRow, "employeeId" | "name">,
): PayrollTimesheetRow {
  return {
    legalEntityId: null,
    departmentId: null,
    status: "review",
    normDays: 20,
    normHours: 160,
    factDays: 0,
    factHours: 0,
    vacationDays: 0,
    unpaidDays: 0,
    sickDays: 0,
    deviations: 20,
    days: [],
    ...partial,
  };
}

const labels = {
  legalName: (id: string | null) =>
    id === "le-1" ? "Центр ИПК" : id === "le-2" ? "ПБК" : "Без юрлица",
  departmentName: (id: string | null) =>
    id === "d-1" ? "ТО" : id === "d-2" ? "ПТО" : "Без отдела",
};

const rows = [
  enrichPayrollTimesheetRow(
    row({
      employeeId: "e1",
      name: "Иванов",
      legalEntityId: "le-1",
      departmentId: "d-1",
    }),
    {
      id: "e1",
      name: "Иванов",
      roleId: "role-eng",
      roleName: "Инженер",
      legalId: "le-1",
      departmentId: "d-1",
      staffKind: "производственный",
    },
    labels,
  ),
  enrichPayrollTimesheetRow(
    row({
      employeeId: "e2",
      name: "Петрова",
      legalEntityId: "le-2",
      departmentId: "d-2",
    }),
    {
      id: "e2",
      name: "Петрова",
      roleId: "role-acc",
      roleName: "Бухгалтер",
      legalId: "le-2",
      departmentId: "d-2",
      staffKind: "административный",
    },
    labels,
  ),
];

assert(
  rows.filter((item) =>
    matchesPayrollViewFilters(item, { ...emptyFilters, roleId: "role-eng" }),
  ).length === 1,
  "role filter keeps one employee",
);
assert(
  rows.filter((item) =>
    matchesPayrollViewFilters(item, { ...emptyFilters, search: "петр" }),
  )[0]?.employeeId === "e2",
  "search finds employee by name",
);
assert(
  [
    ...rows,
    enrichPayrollTimesheetRow(
      row({ employeeId: "e3", name: "Сидоров" }),
      {
        id: "e3",
        name: "Сидоров",
        roleId: "",
        roleName: "Без роли",
        legalId: null,
        departmentId: null,
        staffKind: "Без вида персонала",
      },
      labels,
    ),
  ].filter((item) =>
    matchesPayrollViewFilters(item, {
      ...emptyFilters,
      legalId: PAYROLL_FILTER_NONE,
    }),
  )[0]?.employeeId === "e3",
  "empty legal entity filter keeps employees without a company",
);

assert(
  PAYROLL_GROUP_BY_OPTIONS[0]?.id === "none",
  "no grouping is the first display option",
);
assert(
  payrollDateMatchesRange("2026-12-10", {
    from: "2026-12-10",
    to: "2026-12-10",
  }),
  "single day range keeps that date",
);
assert(
  !payrollDateMatchesRange("2026-12-11", {
    from: "2026-12-10",
    to: "2026-12-10",
  }),
  "single day range drops other dates",
);
assert(
  payrollDateMatchesRange("2026-12-12", {
    from: "2026-12-10",
    to: "2026-12-15",
  }),
  "period range keeps dates inside",
);
assert(
  payrollIntervalOverlapsRange("2026-12-08", "2026-12-11", {
    from: "2026-12-10",
    to: "2026-12-10",
  }),
  "absence overlapping a selected day stays visible",
);
assert(
  payrollMonthsForView("2027-01", {
    from: "2027-02-15",
    to: "2027-02-15",
  }).join() === "2027-02",
  "a day in another month loads that month",
);
assert(
  payrollMonthsForView("2027-01", {
    from: "2027-01-28",
    to: "2027-02-03",
  }).join() === "2027-01,2027-02",
  "a period across months loads every month in the range",
);

const merged = mergePayrollTimesheetMonths([
  {
    month: "2027-01",
    scope: "all",
    rows: [
      row({
        employeeId: "e1",
        name: "Иванов",
        status: "closed",
        normHours: 8,
        days: [
          {
            date: "2027-01-31",
            code: "Я",
            working: true,
            normHours: 8,
            factHours: 8,
            absence: null,
          },
        ],
      }),
    ],
  },
  {
    month: "2027-02",
    scope: "all",
    rows: [
      row({
        employeeId: "e1",
        name: "Иванов",
        status: "forming",
        normHours: 8,
        days: [
          {
            date: "2027-02-01",
            code: "Я",
            working: true,
            normHours: 8,
            factHours: 8,
            absence: null,
          },
        ],
      }),
    ],
  },
]);
assert(
  merged.rows[0]?.days.length === 2,
  "merged timesheet keeps days of both months",
);
assert(
  merged.rows[0]?.normHours === 16,
  "merged timesheet sums hours of both months",
);
assert(
  merged.rows[0]?.status === "forming",
  "merged timesheet keeps the least closed status",
);

const mergedWithEmptyMonth = mergePayrollTimesheetMonths([
  {
    month: "2026-12",
    scope: "all",
    rows: [
      row({
        employeeId: "e1",
        name: "Иванов",
        status: "review",
        days: [
          {
            date: "2026-12-31",
            code: "Я",
            working: true,
            normHours: 8,
            factHours: 8,
            absence: null,
          },
        ],
      }),
    ],
  },
  {
    month: "2027-01",
    scope: "all",
    rows: [
      row({
        employeeId: "e1",
        name: "Иванов",
        status: "forming",
        days: [],
      }),
    ],
  },
]);
assert(
  mergedWithEmptyMonth.rows[0]?.status === "review",
  "unformed month does not override a formed month status",
);

const grouped = groupPayrollViewRows(rows, "legal-department");
assert(grouped.length === 2, "two legal entity groups");
assert(
  grouped.some(
    (group) => group.title === "Центр ИПК" && group.children[0]?.title === "ТО",
  ),
  "department nested under legal entity",
);
console.log("payroll view ok");
