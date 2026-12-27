import { extractIsoDate } from "@/shared/lib/business-days";

const MS_PER_HOUR = 3_600_000;
const HOURS_PER_DAY = 24;

type ParsedStamp = {
  ms: number;
  hasTime: boolean;
};

function pluralRu(count: number, one: string, few: string, many: string) {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

function parseTimePart(value: string): { hour: number; minute: number } | null {
  const iso = /(?:T|\s)(\d{1,2}):(\d{2})(?::\d{2})?/.exec(value);
  const dotted = /^\d{1,2}\.\d{1,2}\.\d{4}(?:T|\s)(\d{1,2}):(\d{2})/.exec(
    value,
  );
  const match = iso ?? dotted;
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

/** Naive stamp. Date-only values count as 00:00 and `hasTime: false`. */
export function parseFormulaStamp(
  value: string | null | undefined,
): ParsedStamp | null {
  const raw = value?.trim() ?? "";
  if (!raw) return null;
  const isoDate = extractIsoDate(raw);
  if (!isoDate) return null;
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return null;
  const time = parseTimePart(raw.replace(" ", "T"));
  const hour = time?.hour ?? 0;
  const minute = time?.minute ?? 0;
  const stamp = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    stamp.getFullYear() !== year ||
    stamp.getMonth() !== month - 1 ||
    stamp.getDate() !== day
  ) {
    return null;
  }
  return { ms: stamp.getTime(), hasTime: time != null };
}

export function formatFormulaDuration(startMs: number, endMs: number) {
  const elapsedHours = Math.max(0, Math.floor((endMs - startMs) / MS_PER_HOUR));
  const days = Math.floor(elapsedHours / HOURS_PER_DAY);
  const hours = elapsedHours % HOURS_PER_DAY;
  return `${days} ${pluralRu(days, "день", "дня", "дней")} ${hours} ${pluralRu(hours, "час", "часа", "часов")}`;
}

/**
 * Calendar duration between two stamps.
 * Hours are counted only when both values include time; otherwise the span
 * is whole calendar days and 0 hours. Minutes are not rounded up.
 */
export function formatFormulaDurationBetween(
  startRaw: string | null | undefined,
  endRaw: string | null | undefined,
): string | null {
  const start = parseFormulaStamp(startRaw);
  const end = parseFormulaStamp(endRaw);
  if (!start || !end) return null;
  if (start.hasTime && end.hasTime) {
    return formatFormulaDuration(start.ms, end.ms);
  }
  const startDay = parseFormulaStamp(extractIsoDate(startRaw ?? "") ?? "");
  const endDay = parseFormulaStamp(extractIsoDate(endRaw ?? "") ?? "");
  if (!startDay || !endDay) return formatFormulaDuration(start.ms, end.ms);
  return formatFormulaDuration(startDay.ms, endDay.ms);
}
