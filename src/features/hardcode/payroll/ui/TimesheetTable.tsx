import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { payrollWeekday } from "../lib/month";
import {
  payrollDateMatchesRange,
  payrollGroupEmployeeCount,
  payrollGroupHours,
  type PayrollDayRange,
  type PayrollViewGroup,
  type PayrollViewRow,
} from "../lib/view";
import { PAYROLL_DAY_CODE_CLASS } from "../model/day-codes";
import { PAYROLL_TIMESHEET_STATUSES } from "../model/labels";
import { PAYROLL_DAY_LABELS, type PayrollTimesheetDay } from "../model/types";
import { PayrollStatusBadge } from "./PayrollStatusBadge";

export function TimesheetTable({
  groups,
  dayRange,
  emptyLabel,
  expandAll = false,
}: {
  groups: PayrollViewGroup[];
  dayRange: PayrollDayRange;
  emptyLabel: string;
  expandAll?: boolean;
}) {
  const sample = firstRow(groups);
  const days = (sample?.days ?? []).filter((day) =>
    payrollDateMatchesRange(day.date, dayRange),
  );
  const showMonth = days.some(
    (day) => day.date.slice(0, 7) !== days[0]?.date.slice(0, 7),
  );
  const colSpan = 5 + days.length;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const grouped = groups.some((group) => group.title);
  const isCollapsed = (key: string) => grouped && !expandAll && !expanded[key];

  const toggle = (key: string) =>
    setExpanded((current) => ({ ...current, [key]: !current[key] }));

  if (!sample) {
    return (
      <div className="rounded-xl border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="max-h-[calc(100vh-320px)] overflow-auto rounded-md border border-border bg-card">
      <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
        <thead className="sticky top-0 z-20 bg-muted">
          <tr>
            <th className="sticky top-0 left-0 z-30 min-w-72 border-b border-r border-border bg-muted px-3 py-2 text-left font-medium">
              Сотрудник
            </th>
            <th className="sticky top-0 z-20 border-b border-r border-border bg-muted px-2 py-2 font-medium">
              Статус
            </th>
            <th className="sticky top-0 z-20 border-b border-r border-border bg-muted px-2 py-2 font-medium">
              Норма
            </th>
            <th className="sticky top-0 z-20 border-b border-r border-border bg-muted px-2 py-2 font-medium">
              Факт
            </th>
            <th className="sticky top-0 z-20 border-b border-r border-border bg-muted px-2 py-2 font-medium">
              Откл.
            </th>
            {days.map((day) => (
              <th
                key={day.date}
                className={cn(
                  "sticky top-0 z-20 border-b border-r border-border bg-muted px-1 py-1.5 text-center font-medium",
                  showMonth ? "min-w-14" : "min-w-12",
                  !day.working &&
                    "bg-[color-mix(in_oklch,var(--muted-foreground)_18%,var(--muted))]",
                )}
              >
                <span className="block tabular-nums">
                  {showMonth
                    ? `${day.date.slice(8)}.${day.date.slice(5, 7)}`
                    : day.date.slice(8)}
                </span>
                <span className="block text-[10px] font-normal text-muted-foreground">
                  {payrollWeekday(day.date)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Fragment key={group.key}>
              {grouped ? (
                <GroupHeader
                  group={group}
                  colSpan={colSpan}
                  collapsed={isCollapsed(group.key)}
                  onToggle={() => toggle(group.key)}
                />
              ) : null}
              {!isCollapsed(group.key)
                ? group.children.length > 0
                  ? group.children.map((child) => {
                      const childKey = `${group.key}/${child.key}`;
                      return (
                        <Fragment key={childKey}>
                          <GroupHeader
                            group={child}
                            colSpan={colSpan}
                            nested
                            collapsed={isCollapsed(childKey)}
                            onToggle={() => toggle(childKey)}
                          />
                          {!isCollapsed(childKey)
                            ? child.rows.map((row) => (
                                <EmployeeRow
                                  key={row.employeeId}
                                  row={row}
                                  days={days}
                                />
                              ))
                            : null}
                        </Fragment>
                      );
                    })
                  : group.rows.map((row) => (
                      <EmployeeRow key={row.employeeId} row={row} days={days} />
                    ))
                : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function firstRow(groups: PayrollViewGroup[]): PayrollViewRow | null {
  for (const group of groups) {
    if (group.rows[0]) return group.rows[0];
    for (const child of group.children) {
      if (child.rows[0]) return child.rows[0];
    }
  }
  return null;
}

function GroupHeader({
  group,
  colSpan,
  nested = false,
  collapsed,
  onToggle,
}: {
  group: PayrollViewGroup;
  colSpan: number;
  nested?: boolean;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const hours = payrollGroupHours(group);
  const count = payrollGroupEmployeeCount(group);
  return (
    <tr className="bg-muted">
      <td className="sticky left-0 z-10 min-w-72 border-b border-r border-border bg-muted px-3 py-1.5">
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2 text-left",
            nested && "pl-3",
          )}
          onClick={onToggle}
        >
          {collapsed ? (
            <ChevronRight className="size-3.5 shrink-0" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" />
          )}
          <span className={cn("font-medium", nested ? "text-xs" : "text-sm")}>
            {group.title}
          </span>
          <span className="text-[11px] text-muted-foreground">{count}</span>
        </button>
      </td>
      <td
        colSpan={colSpan - 1}
        className="border-b border-border px-2 py-1.5 text-[11px] text-muted-foreground"
      >
        норма {formatHours(hours.normHours)} · факт{" "}
        {formatHours(hours.factHours)} · откл. {hours.deviations}
      </td>
    </tr>
  );
}

function EmployeeRow({
  row,
  days,
}: {
  row: PayrollViewRow;
  days: PayrollTimesheetDay[];
}) {
  const dayByDate = useMemo(
    () => new Map(row.days.map((day) => [day.date, day])),
    [row.days],
  );
  const meta = useMemo(
    () =>
      [
        ...new Set(
          [row.roleName, row.departmentName, row.staffKind].filter(
            (item) => item && !item.startsWith("Без "),
          ),
        ),
      ].join(" · "),
    [row.departmentName, row.roleName, row.staffKind],
  );
  return (
    <tr className="hover:bg-muted/20">
      <td className="sticky left-0 z-10 border-b border-r border-border bg-card px-3 py-1.5">
        <div className="text-sm">{row.name}</div>
        {meta ? (
          <div className="text-[11px] text-muted-foreground">{meta}</div>
        ) : null}
      </td>
      <td className="border-b border-r border-border px-2 py-1.5 text-center">
        <PayrollStatusBadge
          status={row.status}
          labels={PAYROLL_TIMESHEET_STATUSES}
        />
      </td>
      <td className="border-b border-r border-border px-2 py-1.5 text-center tabular-nums">
        {row.normHours}
      </td>
      <td className="border-b border-r border-border px-2 py-1.5 text-center tabular-nums">
        {row.factHours}
      </td>
      <td className="border-b border-r border-border px-2 py-1.5 text-center tabular-nums">
        {row.deviations}
      </td>
      {days.map((column) => {
        const day = dayByDate.get(column.date);
        return (
          <td
            key={column.date}
            className={cn(
              "border-b border-r border-border px-1 py-1.5 text-center font-medium",
              day ? PAYROLL_DAY_CODE_CLASS[day.code] : undefined,
              day &&
                !day.working &&
                !PAYROLL_DAY_CODE_CLASS[day.code] &&
                "bg-muted/40",
            )}
            title={
              day
                ? `${formatDateDisplay(day.date)} · ${PAYROLL_DAY_LABELS[day.code] ?? day.code}${day.factHours ? ` · ${day.factHours} ч` : ""}`
                : formatDateDisplay(column.date)
            }
          >
            {day?.code ?? ""}
          </td>
        );
      })}
    </tr>
  );
}

function formatHours(value: number) {
  return new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 1,
  }).format(value);
}
