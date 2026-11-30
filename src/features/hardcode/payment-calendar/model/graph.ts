import {
  fromDayNumber,
  toDayNumber,
  todayIsoDate,
} from "@/shared/lib/business-days";
import { formatDateDisplay } from "@/shared/lib/format-date";

export type GraphScale = "day" | "week" | "month" | "year";

export const GRAPH_SCALES: ReadonlyArray<{ value: GraphScale; label: string }> =
  [
    { value: "day", label: "День" },
    { value: "week", label: "Неделя" },
    { value: "month", label: "Месяц" },
    { value: "year", label: "Год" },
  ];

export function parseGraphScale(value: unknown): GraphScale | null {
  return GRAPH_SCALES.some((item) => item.value === value)
    ? (value as GraphScale)
    : null;
}

export type GraphColumn = {
  key: string;
  label: string;
  dateRange: string;
  /** Подпись месяца над колонками дней / недель (пусто для месяцев и лет). */
  band: string;
  start: number;
  days: number;
};

export type GraphPeriod = { from: string; to: string };

export function getGraphMonthBands(columns: readonly GraphColumn[]) {
  const bands: { label: string; startIndex: number; count: number }[] = [];
  columns.forEach(({ band }, index) => {
    if (!band) return;
    const last = bands.at(-1);
    if (last?.label === band) last.count += 1;
    else bands.push({ label: band, startIndex: index, count: 1 });
  });
  return bands;
}

export function matchesGraphPeriod(
  date: string | null,
  { from, to }: GraphPeriod,
) {
  if (!from && !to) return true;
  return date != null && (!from || date >= from) && (!to || date <= to);
}

const MONTHS = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
] as const;

/** Запас дней до и после данных, пока пользователь не выбрал период. */
const RANGE_PAD: Record<GraphScale, number> = {
  day: 56,
  week: 126,
  month: 366,
  year: 365 * 3,
};

/** Предел ширины графика без фильтра периода (в днях). */
const RANGE_MAX_SPAN: Record<GraphScale, number> = {
  day: 450,
  week: 900,
  month: 1500,
  year: 365 * 20,
};

function parseYearMonth(day: number) {
  const [year, month] = fromDayNumber(day).split("-").map(Number);
  return { year: year!, month: month! };
}

function monthStart(year: number, month: number) {
  return toDayNumber(`${year}-${String(month).padStart(2, "0")}-01`)!;
}

function alignStart(day: number, scale: GraphScale) {
  if (scale === "year") return monthStart(parseYearMonth(day).year, 1);
  if (scale === "month") {
    const { year, month } = parseYearMonth(day);
    return monthStart(year, month);
  }
  let start = day;
  // 1970-01-01 — четверг: (day + 3) % 7 === 0 по понедельникам.
  while ((start + 3) % 7 !== 0) start -= 1;
  return start;
}

function bandLabel(day: number) {
  const { year, month } = parseYearMonth(day);
  return `${MONTHS[month - 1]} ${year}`;
}

function dayLabel(day: number) {
  return formatDateDisplay(fromDayNumber(day)).slice(0, 5);
}

/** Колонки выбранного периода или диапазона видимых операций с запасом. */
export function buildGraphColumns(
  scale: GraphScale,
  dates: readonly string[],
  period: GraphPeriod,
  today = todayIsoDate(),
): GraphColumn[] {
  const from = toDayNumber(period.from);
  const to = toDayNumber(period.to);
  const todayDay = toDayNumber(today) ?? toDayNumber(todayIsoDate())!;
  let min: number | null = null;
  let max: number | null = null;
  for (const iso of dates) {
    const day = toDayNumber(iso);
    if (day == null || !matchesGraphPeriod(iso, period)) continue;
    min = min == null ? day : Math.min(min, day);
    max = max == null ? day : Math.max(max, day);
  }

  let start = from ?? min ?? to ?? todayDay;
  let end = to ?? max ?? from ?? todayDay;
  if (start > end) return [];

  if (from == null && to == null) {
    const pad = RANGE_PAD[scale];
    start = alignStart(Math.min(start, todayDay) - pad, scale);
    end = Math.max(end, todayDay) + pad;
    const maxSpan = RANGE_MAX_SPAN[scale];
    if (end - start > maxSpan) {
      const centeredStart = todayDay - Math.floor(maxSpan / 2);
      start = alignStart(
        Math.max(start, Math.min(end - maxSpan, centeredStart)),
        scale,
      );
      end = start + maxSpan;
    }
  }

  const columns: GraphColumn[] = [];
  let day = scale === "day" ? start : alignStart(start, scale);
  while (day <= end) {
    let next: number;
    let label = "";
    let key: string;
    let band = "";
    const first = from == null ? day : Math.max(day, from);
    if (scale === "day") {
      next = day + 1;
      key = String(day);
      label = dayLabel(day);
      band = bandLabel(first);
    } else if (scale === "week") {
      next = day + 7;
      key = String(day);
      band = bandLabel(first);
    } else if (scale === "month") {
      const { year, month } = parseYearMonth(day);
      next =
        month === 12 ? monthStart(year + 1, 1) : monthStart(year, month + 1);
      key = `${year}-${month}`;
      label = bandLabel(day);
    } else {
      const { year } = parseYearMonth(day);
      next = monthStart(year + 1, 1);
      key = String(year);
      label = String(year);
    }
    const last = to == null ? next - 1 : Math.min(next - 1, to);
    const firstDate = formatDateDisplay(fromDayNumber(first));
    if (scale === "week") label = firstDate;
    const dateRange =
      first === last
        ? firstDate
        : `${firstDate}–${formatDateDisplay(fromDayNumber(last))}`;
    columns.push({
      key,
      label,
      dateRange,
      band,
      start: first,
      days: last - first + 1,
    });
    day = next;
  }
  return columns;
}

export function findGraphColumn(
  columns: readonly GraphColumn[],
  iso: string | null,
): GraphColumn | null {
  const day = iso ? toDayNumber(iso) : null;
  if (day == null) return null;
  return (
    columns.find(
      (column) => day >= column.start && day < column.start + column.days,
    ) ?? null
  );
}
