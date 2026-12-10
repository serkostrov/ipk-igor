import {
  fromDayNumber,
  toDayNumber,
  todayIsoDate,
} from "@/shared/lib/business-days";
import { DDS_REPORT_SCALES, type DdsReportScale } from "./types";

const MONTHS_SHORT = [
  "Янв",
  "Фев",
  "Мар",
  "Апр",
  "Май",
  "Июн",
  "Июл",
  "Авг",
  "Сен",
  "Окт",
  "Ноя",
  "Дек",
] as const;

const SCALE_LABELS = {
  day: "По дням",
  week: "По неделям",
  month: "По месяцам",
  year: "По годам",
} as const;

/** Noun of the scale for the balance headers: «…на начало недели». */
const SCALE_NOUN: Record<DdsReportScale, string> = {
  day: "дня",
  week: "недели",
  month: "месяца",
  year: "года",
};

/** How many periods sit before / after today, and what one extend adds. */
const WINDOW: Record<
  DdsReportScale,
  { before: number; after: number; step: number }
> = {
  day: { before: 14, after: 42, step: 14 },
  week: { before: 12, after: 24, step: 12 },
  month: { before: 6, after: 24, step: 6 },
  year: { before: 2, after: 5, step: 2 },
};

export function isDdsReportScale(value: unknown): value is DdsReportScale {
  return DDS_REPORT_SCALES.includes(value as DdsReportScale);
}

export function ddsReportScaleLabel(scale: DdsReportScale): string {
  return SCALE_LABELS[scale];
}

export function ddsReportScaleNoun(scale: DdsReportScale): string {
  return SCALE_NOUN[scale];
}

export type DdsReportWindow = { before: number; after: number };

export function ddsReportDefaultWindow(scale: DdsReportScale): DdsReportWindow {
  return { before: WINDOW[scale].before, after: WINDOW[scale].after };
}

/** The window widened by one step on one side. */
export function extendDdsReportWindow(
  scale: DdsReportScale,
  window: DdsReportWindow,
  side: "before" | "after",
): DdsReportWindow {
  return { ...window, [side]: window[side] + WINDOW[scale].step };
}

export type DdsReportPeriod = {
  key: string;
  from: string;
  to: string;
  label: string;
  /**
   * Label of the totals column that follows the period (the month in the day
   * and week modes, the year in the month mode); null when none follows.
   */
  groupLabel: string | null;
};

export type DdsReportColumn =
  | { kind: "period"; index: number; period: DdsReportPeriod }
  | {
      kind: "total";
      /** Periods the column sums up. */
      indexes: number[];
      label: string;
      /** The single «Итого за период» of a date filter. */
      trailing: boolean;
    };

function iso(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function addDays(isoDate: string, days: number): string {
  const day = toDayNumber(isoDate);
  return day == null ? isoDate : fromDayNumber(day + days);
}

/** First day of the month shifted by `offset` months from `isoDate`. */
function monthShift(isoDate: string, offset: number): string {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7)) - 1 + offset;
  return iso(year + Math.floor(month / 12), (month % 12) + 1, 1);
}

/** Last day of the month of `monthStart`. */
function monthEnd(monthStart: string): string {
  return addDays(monthShift(monthStart, 1), -1);
}

/** Monday of the week of the date. */
function mondayOf(isoDate: string): string {
  const day = toDayNumber(isoDate);
  if (day == null) return isoDate;
  const weekday = new Date(day * 86_400_000).getUTCDay();
  return fromDayNumber(day - ((weekday + 6) % 7));
}

/** `dd.mm–dd.mm` of a date range (a single day — `dd.mm`). */
function rangeLabel(from: string, to: string): string {
  const short = (value: string) => `${value.slice(8, 10)}.${value.slice(5, 7)}`;
  return from === to ? short(from) : `${short(from)}–${short(to)}`;
}

/** The date kept inside the range (the range bound where it falls outside). */
function clip(value: string, bound: string, pick: "min" | "max"): string {
  const beyond = pick === "min" ? value > bound : value < bound;
  return beyond ? bound : value;
}

function monthTitle(isoDate: string): string {
  return `${MONTHS_SHORT[Number(isoDate.slice(5, 7)) - 1]} ${isoDate.slice(0, 4)}`;
}

/**
 * Periods of the report, oldest first. Without a date range they are whole
 * calendar periods around today, each group followed by its totals; with a
 * range the periods are clipped to it and nothing is summed up inside.
 */
export function buildDdsReportPeriods(
  scale: DdsReportScale,
  window: DdsReportWindow,
  range: { from: string; to: string } | null,
): DdsReportPeriod[] {
  const today = todayIsoDate();
  const periods: DdsReportPeriod[] = [];

  if (scale === "day") {
    const anchor = toDayNumber(range?.from ?? today) ?? 0;
    const first = range ? anchor : anchor - window.before;
    const last = range
      ? (toDayNumber(range.to) ?? 0)
      : anchor + window.after - 1;
    for (let day = first; day <= last; day += 1) {
      const from = fromDayNumber(day);
      const shownFrom = range ? clip(from, range.from, "max") : from;
      const shownTo = range ? clip(from, range.to, "min") : from;
      periods.push({
        key: `d-${from}`,
        from: shownFrom,
        to: shownTo,
        label: rangeLabel(shownFrom, shownTo),
        // The day that closes its month is followed by the month's totals.
        groupLabel:
          !range && addDays(from, 1).slice(0, 7) !== from.slice(0, 7)
            ? `Итого ${monthTitle(from)}`
            : null,
      });
    }
    return periods;
  }

  if (scale === "week") {
    const monday = toDayNumber(mondayOf(range?.from ?? today)) ?? 0;
    const first = range ? monday : monday - window.before * 7;
    const last = range
      ? (toDayNumber(range.to) ?? 0)
      : monday + window.after * 7 - 1;
    for (let start = first; start <= last; start += 7) {
      const from = fromDayNumber(start);
      const to = fromDayNumber(start + 6);
      const shownFrom = range ? clip(from, range.from, "max") : from;
      const shownTo = range ? clip(to, range.to, "min") : to;
      periods.push({
        key: `w-${from}`,
        from: shownFrom,
        to: shownTo,
        label: rangeLabel(shownFrom, shownTo),
        groupLabel:
          !range && from.slice(0, 7) !== addDays(from, 7).slice(0, 7)
            ? `Итого ${monthTitle(from)}`
            : null,
      });
    }
    return periods;
  }

  if (scale === "month") {
    const anchor = range?.from ?? today;
    // A filtered report starts with the month that opens on the filter's date.
    const first = monthShift(anchor, range ? 0 : -window.before);
    const last = range ? range.to : monthShift(anchor, window.after - 1);
    for (let start = first; start <= last; start = monthShift(start, 1)) {
      const end = monthEnd(start);
      const shownFrom = clip(start, range?.from ?? start, "max");
      const shownTo = clip(end, range?.to ?? end, "min");
      periods.push({
        key: `m-${start.slice(0, 7)}`,
        from: shownFrom,
        to: shownTo,
        label:
          shownFrom === start && shownTo === end
            ? monthTitle(start)
            : rangeLabel(shownFrom, shownTo),
        groupLabel:
          !range && start.slice(5) === "12-01"
            ? `Итого ${start.slice(0, 4)}`
            : null,
      });
    }
    return periods;
  }

  const anchorYear = Number((range?.from ?? today).slice(0, 4));
  const firstYear = range ? anchorYear : anchorYear - window.before;
  const lastYear = range
    ? Number(range.to.slice(0, 4))
    : anchorYear + window.after - 1;
  for (let year = firstYear; year <= lastYear; year += 1) {
    const start = iso(year, 1, 1);
    const end = iso(year, 12, 31);
    const shownFrom = clip(start, range?.from ?? start, "max");
    const shownTo = clip(end, range?.to ?? end, "min");
    periods.push({
      key: `y-${year}`,
      from: shownFrom,
      to: shownTo,
      label:
        shownFrom === start && shownTo === end
          ? String(year)
          : rangeLabel(shownFrom, shownTo),
      groupLabel: null,
    });
  }
  return periods;
}

/** Periods as the server sums them: neighbouring date ranges, oldest first. */
export function toDdsReportPeriodInput(
  periods: readonly DdsReportPeriod[],
): { from: string; to: string }[] {
  return periods.map((period) => ({ from: period.from, to: period.to }));
}

/**
 * Columns of the grid: one per period and a totals column after every period
 * that closes a group — or, under a date filter, one «Итого за период».
 */
export function buildDdsReportColumns(
  periods: readonly DdsReportPeriod[],
  hasRange: boolean,
): DdsReportColumn[] {
  const columns: DdsReportColumn[] = [];
  let group: number[] = [];
  periods.forEach((period, index) => {
    columns.push({ kind: "period", index, period });
    group.push(index);
    if (hasRange || period.groupLabel == null) return;
    columns.push({
      kind: "total",
      indexes: group,
      label: period.groupLabel,
      trailing: false,
    });
    group = [];
  });
  if (hasRange) {
    columns.push({
      kind: "total",
      indexes: periods.map((_, index) => index),
      label: "Итого за период",
      trailing: true,
    });
  }
  return columns;
}
