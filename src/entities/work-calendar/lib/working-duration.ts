import { parseIsoDate } from "@/shared/lib/business-days";
import {
  getProjectZonedParts,
  projectZonedPartsToDate,
} from "@/shared/lib/datetime";
import { formatWorkingDuration } from "@/shared/lib/format-working-duration";
import { isRussianBusinessDay } from "@/shared/lib/russian-business-days";
import { getWorkCalendarConfig } from "../store/work-calendar-store";
import { getWorkCalendarDayInfo } from "./work-calendar";

/**
 * Working day for duration math: settings calendar first, then the Russian
 * production calendar for federal holidays not listed there.
 */
export function isAppWorkingDayIso(iso: string): boolean {
  const info = getWorkCalendarDayInfo(getWorkCalendarConfig(), iso);
  if (info?.kind === "forcedWorkday") return true;
  if (info?.kind === "holiday" || info?.kind === "weekend") return false;
  const date = parseIsoDate(iso);
  if (!date) return false;
  return isRussianBusinessDay(date);
}

function projectDayBounds(iso: string): { start: Date; end: Date } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = projectZonedPartsToDate({
    year,
    month,
    day,
    hour: 0,
    minute: 0,
    second: 0,
  });
  if (Number.isNaN(start.getTime())) return null;
  // Moscow has no DST — +24h from midnight is the next calendar midnight.
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

/**
 * Elapsed milliseconds between two instants, counting only time that falls on
 * working days (weekends / holidays contribute 0).
 */
export function workingDurationMs(
  from: number | string | Date,
  to: number | string | Date,
): number {
  const startMs =
    typeof from === "number"
      ? from
      : from instanceof Date
        ? from.getTime()
        : Date.parse(from);
  const endMs =
    typeof to === "number"
      ? to
      : to instanceof Date
        ? to.getTime()
        : Date.parse(to);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return 0;
  }

  let total = 0;
  const cursorParts = getProjectZonedParts(new Date(startMs));
  let guard = 0;
  while (guard < 3700) {
    guard += 1;
    const iso = `${cursorParts.year}-${String(cursorParts.month).padStart(2, "0")}-${String(cursorParts.day).padStart(2, "0")}`;
    const bounds = projectDayBounds(iso);
    if (!bounds) break;
    if (bounds.start.getTime() >= endMs) break;

    if (isAppWorkingDayIso(iso)) {
      const sliceStart = Math.max(startMs, bounds.start.getTime());
      const sliceEnd = Math.min(endMs, bounds.end.getTime());
      if (sliceEnd > sliceStart) total += sliceEnd - sliceStart;
    }

    const nextParts = getProjectZonedParts(bounds.end);
    cursorParts.year = nextParts.year;
    cursorParts.month = nextParts.month;
    cursorParts.day = nextParts.day;
  }

  return total;
}

/** Formatted working duration between two instants, or `null` when empty. */
export function formatWorkingDurationBetween(
  from: number | string | Date | null | undefined,
  to: number | string | Date | null | undefined,
): string | null {
  if (from == null || to == null) return null;
  if (typeof from === "string" && !from.trim()) return null;
  if (typeof to === "string" && !to.trim()) return null;
  const ms = workingDurationMs(from, to);
  if (ms <= 0) return null;
  return formatWorkingDuration(ms);
}
