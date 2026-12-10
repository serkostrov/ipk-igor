/**
 * Periods and columns of the DDS report: calendar periods around today with
 * the totals of their groups, and the clipped periods of a date filter.
 * Run: npx --yes vite-node src/features/hardcode/dds-report/model/periods.hop.test.ts
 */
import { todayIsoDate } from "@/shared/lib/business-days";
import {
  buildDdsReportColumns,
  buildDdsReportPeriods,
  ddsReportDefaultWindow,
  type DdsReportColumn,
} from "./periods";

function assert(
  condition: boolean,
  message = "assertion failed",
): asserts condition {
  if (!condition) throw new Error(message);
}

const count = (columns: DdsReportColumn[], kind: DdsReportColumn["kind"]) =>
  columns.filter((column) => column.kind === kind).length;

// --- months: the window around today, a totals column after every December
{
  const periods = buildDdsReportPeriods("month", { before: 3, after: 4 }, null);
  const columns = buildDdsReportColumns(periods, false);
  assert(periods.length === 7, `7 months, got ${periods.length}`);
  assert(
    periods.every((period, index) =>
      index === 0 ? true : period.from > periods[index - 1].from,
    ),
    "months go in order",
  );
  assert(
    periods.every((period) => period.from.endsWith("-01")),
    "a month starts on its first day",
  );
  const thisMonth = todayIsoDate().slice(0, 7);
  assert(
    periods[3].from.startsWith(thisMonth),
    "today's month closes the months before it",
  );
  const decembers = periods.filter(
    (period) => period.from.slice(5) === "12-01",
  );
  const totals = columns.filter((column) => column.kind === "total");
  assert(decembers.length >= 1, "the window covers a December");
  assert(
    totals.length === decembers.length,
    `a totals column per December, got ${totals.length} for ${decembers.length}`,
  );
  for (const column of totals) {
    assert(column.kind === "total");
    const last = periods[column.indexes[column.indexes.length - 1]];
    assert(
      last.from.slice(5) === "12-01",
      "the totals column follows December",
    );
    assert(
      column.indexes.every(
        (index) => periods[index].from.slice(0, 4) === last.from.slice(0, 4),
      ),
      "…and sums up that year only",
    );
    assert(column.label === `Итого ${last.from.slice(0, 4)}`, "«Итого YYYY»");
  }
}

// --- weeks: a totals column after the last week of a month
{
  const periods = buildDdsReportPeriods("week", { before: 2, after: 3 }, null);
  const columns = buildDdsReportColumns(periods, false);
  assert(periods.length === 5, `5 weeks, got ${periods.length}`);
  const mondays = periods.map((period) =>
    new Date(`${period.from}T00:00:00Z`).getUTCDay(),
  );
  assert(
    mondays.every((day) => day === 1),
    "weeks start on Monday",
  );
  assert(
    periods.every(
      (period, index) => index === 0 || periods[index - 1].to < period.from,
    ),
    "weeks go in order without gaps",
  );
  assert(count(columns, "period") === 5, "a column per week");
  for (const column of columns) {
    if (column.kind !== "total") continue;
    const last = periods[column.indexes[column.indexes.length - 1]];
    const next = periods[column.indexes[column.indexes.length - 1] + 1];
    assert(
      next == null || next.from.slice(0, 7) !== last.from.slice(0, 7),
      "the totals column closes a month",
    );
  }
}

// --- years: one column per year, no totals inside
{
  const periods = buildDdsReportPeriods("year", { before: 1, after: 2 }, null);
  const columns = buildDdsReportColumns(periods, false);
  assert(periods.length === 3, `3 years, got ${periods.length}`);
  assert(
    periods.every(
      (period) =>
        period.from.endsWith("-01-01") && period.to.endsWith("-12-31"),
    ),
    "whole years",
  );
  assert(count(columns, "total") === 0, "no totals column for years");
}

// --- days: one column per day, a totals column after the last day of a month
{
  const periods = buildDdsReportPeriods("day", { before: 2, after: 3 }, null);
  const columns = buildDdsReportColumns(periods, false);
  assert(periods.length === 5, `5 days, got ${periods.length}`);
  assert(
    periods.every((period) => period.from === period.to),
    "a period is one day",
  );
  assert(
    periods.every(
      (period, index) => index === 0 || periods[index - 1].to < period.from,
    ),
    "days go in order without gaps",
  );
  assert(
    periods.every(
      (period) =>
        period.label === period.from.slice(8) + "." + period.from.slice(5, 7),
    ),
    "a day is named by its dd.mm",
  );
  assert(count(columns, "period") === 5, "a column per day");
  for (const column of columns) {
    if (column.kind !== "total") continue;
    const last = periods[column.indexes[column.indexes.length - 1]];
    const nextDay = new Date(`${last.to}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    assert(
      `${nextDay.toISOString().slice(0, 10)}`.slice(0, 7) !==
        last.to.slice(0, 7),
      "the totals column follows the month's last day",
    );
    assert(column.label.startsWith("Итого "), "«Итого <месяц>»");
  }
}

// --- a day filter: the days are clipped and summed up at the end
{
  const periods = buildDdsReportPeriods("day", ddsReportDefaultWindow("day"), {
    from: "2026-12-01",
    to: "2026-12-03",
  });
  const columns = buildDdsReportColumns(periods, true);
  assert(
    periods.length === 3 &&
      periods[0].from === "2026-12-01" &&
      periods[0].to === "2026-12-01" &&
      periods[2].from === "2026-12-03" &&
      periods[2].to === "2026-12-03",
    `the clipped days: ${JSON.stringify(periods.map((period) => [period.from, period.to]))}`,
  );
  assert(
    periods.every((period) => period.groupLabel == null),
    "no totals of groups under a filter",
  );
  const total = columns[columns.length - 1];
  assert(
    columns.length === 4 &&
      total.kind === "total" &&
      total.trailing &&
      total.label === "Итого за период" &&
      total.indexes.join() === "0,1,2",
    "one «Итого за период» over all the days",
  );
}

// --- a date filter: the periods are clipped and summed up at the end
{
  const periods = buildDdsReportPeriods(
    "month",
    ddsReportDefaultWindow("month"),
    {
      from: "2026-11-10",
      to: "2027-01-20",
    },
  );
  const columns = buildDdsReportColumns(periods, true);
  assert(
    periods.length === 3 &&
      periods[0].from === "2026-11-10" &&
      periods[0].to === "2026-11-30" &&
      periods[1].from === "2026-12-01" &&
      periods[1].to === "2026-12-31" &&
      periods[2].from === "2027-01-01" &&
      periods[2].to === "2027-01-20",
    `the clipped months: ${JSON.stringify(periods.map((period) => [period.from, period.to]))}`,
  );
  assert(
    periods.every((period) => period.groupLabel == null),
    "no totals of groups under a filter",
  );
  const total = columns[columns.length - 1];
  assert(
    columns.length === 4 &&
      total.kind === "total" &&
      total.trailing &&
      total.label === "Итого за период" &&
      total.indexes.join() === "0,1,2",
    "one «Итого за период» over all the months",
  );
  assert(
    periods[0].label !== "Ноя 2026" && periods[2].label !== "Янв 2027",
    "a cut month is named by its days",
  );
}

// --- a filter inside one month still yields the period and its total
{
  const periods = buildDdsReportPeriods(
    "week",
    ddsReportDefaultWindow("week"),
    {
      from: "2026-12-01",
      to: "2026-12-03",
    },
  );
  const columns = buildDdsReportColumns(periods, true);
  assert(
    periods.length === 1 &&
      periods[0].from === "2026-12-01" &&
      periods[0].to === "2026-12-03" &&
      periods[0].label === "01.12–03.12",
    `the cut week: ${JSON.stringify(periods)}`,
  );
  assert(columns.length === 2, "the week and its total");
}

console.log("periods.hop.test.ts: ok");
