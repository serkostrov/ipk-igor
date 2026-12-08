import {
  getWorkCalendarConfig,
  getWorkCalendarDayInfo,
} from "@/entities/work-calendar";
import {
  addBusinessDays,
  addCalendarDays,
  extractIsoDate,
  parseIsoDate,
  toIsoDate,
} from "@/shared/lib/business-days";
import { isRussianBusinessDay } from "@/shared/lib/russian-business-days";
import type { DaysKind } from "./types";

/**
 * Working day for payment plan dates.
 * Settings «Календарь» wins for weekends / special days; the Russian
 * production calendar covers federal holidays not listed there.
 */
export function isPaymentWorkingDay(date: Date): boolean {
  const iso = toIsoDate(date);
  const info = getWorkCalendarDayInfo(getWorkCalendarConfig(), iso);
  if (info?.kind === "forcedWorkday") return true;
  if (info?.kind === "holiday" || info?.kind === "weekend") return false;
  return isRussianBusinessDay(date);
}

/**
 * If `iso` falls on a non-working day, move to the next working day
 * (ГК РФ ст. 193 for term deadlines). Working days stay as is.
 */
export function toNextPaymentWorkingDay(iso: string): string {
  const start = extractIsoDate(iso);
  if (!start) return iso;
  const date = parseIsoDate(start);
  if (!date) return iso;
  let guard = 0;
  while (!isPaymentWorkingDay(date) && guard < 370) {
    date.setDate(date.getDate() + 1);
    guard += 1;
  }
  return toIsoDate(date);
}

/**
 * Add a payment period, then land on a working day when the result is off.
 * - calendar — every day counts, then snap off weekends/holidays;
 * - business — only working days count (settings calendar + РФ).
 */
export function addPaymentPeriodDays(
  iso: string,
  days: number,
  kind: DaysKind,
): string {
  const base = extractIsoDate(iso);
  if (!base) return iso;
  if (days <= 0) return toNextPaymentWorkingDay(base);
  const shifted =
    kind === "business"
      ? addBusinessDays(base, days, isPaymentWorkingDay)
      : addCalendarDays(base, days);
  return toNextPaymentWorkingDay(shifted);
}
