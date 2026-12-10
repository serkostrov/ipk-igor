import { extractIsoDate, parseIsoDate } from "@/shared/lib/business-days";
import {
  specialDayCoversIso,
  type WorkCalendarConfig,
  type WorkCalendarSpecialDay,
  type WorkCalendarWeekday,
} from "../model/types";

export type WorkCalendarDayKind =
  "workday" | "weekend" | "holiday" | "forcedWorkday";

export type WorkCalendarDayInfo = {
  iso: string;
  kind: WorkCalendarDayKind;
  isNonWorking: boolean;
  special: WorkCalendarSpecialDay | null;
};

function weekdayOfIso(iso: string): WorkCalendarWeekday | null {
  const date = parseIsoDate(iso);
  if (!date) return null;
  return date.getDay() as WorkCalendarWeekday;
}

function specialDayOn(
  config: WorkCalendarConfig,
  iso: string,
): WorkCalendarSpecialDay | null {
  return (
    config.specialDays.find((day) => specialDayCoversIso(day, iso)) ?? null
  );
}

/** Resolved status of a calendar day for display and workday math. */
export function getWorkCalendarDayInfo(
  config: WorkCalendarConfig,
  value: string | null | undefined,
): WorkCalendarDayInfo | null {
  const iso = extractIsoDate(value);
  if (!iso) return null;
  const special = specialDayOn(config, iso);
  if (special?.kind === "holiday") {
    return { iso, kind: "holiday", isNonWorking: true, special };
  }
  if (special?.kind === "workday") {
    return { iso, kind: "forcedWorkday", isNonWorking: false, special };
  }
  const weekday = weekdayOfIso(iso);
  if (weekday != null && config.weekendDays.includes(weekday)) {
    return { iso, kind: "weekend", isNonWorking: true, special: null };
  }
  return { iso, kind: "workday", isNonWorking: false, special: null };
}

/** Whether the date is a non-working day under the work calendar. */
export function isWorkCalendarNonWorkingDay(
  config: WorkCalendarConfig,
  value: string | null | undefined,
): boolean {
  return getWorkCalendarDayInfo(config, value)?.isNonWorking === true;
}

/** Whether the date counts as a working day. */
export function isWorkCalendarWorkingDay(
  config: WorkCalendarConfig,
  value: string | null | undefined,
): boolean {
  const info = getWorkCalendarDayInfo(config, value);
  return info != null && !info.isNonWorking;
}
