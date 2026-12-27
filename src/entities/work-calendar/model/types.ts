/**
 * Weekday as in `Date.getDay()`: 0 = Sunday … 6 = Saturday.
 * Default weekends are Saturday and Sunday.
 */
export type WorkCalendarWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Extra calendar day beyond the weekly weekend pattern. */
export type WorkCalendarSpecialDay = {
  id: string;
  /** Inclusive start ISO `YYYY-MM-DD`. */
  date: string;
  /**
   * Inclusive end ISO `YYYY-MM-DD`.
   * Same as `date` (or empty before fill) means a single day.
   */
  endDate: string;
  /** Short label shown in lists (e.g. «Новый год»). */
  title: string;
  /** Free-text reason / note. */
  description: string;
  /**
   * `holiday` — non-working day (default for custom entries).
   * `workday` — forced working day (e.g. Saturday that stays open).
   */
  kind: "holiday" | "workday";
};

export type WorkCalendarRegionId =
  | "bashkortostan"
  | "tatarstan"
  | "belgorod"
  | "stavropol";

export const WORK_CALENDAR_REGIONS: Array<{
  id: WorkCalendarRegionId;
  label: string;
}> = [
  { id: "bashkortostan", label: "Башкортостан" },
  { id: "tatarstan", label: "Татарстан" },
  { id: "belgorod", label: "Белгородская область" },
  { id: "stavropol", label: "Ставропольский край" },
];

export type WorkCalendarConfig = {
  /** Weekdays treated as weekends every week. */
  weekendDays: WorkCalendarWeekday[];
  /** One-off holidays / forced workdays with notes. */
  specialDays: WorkCalendarSpecialDay[];
  /** Regional holidays added on top of the federal calendar. */
  regions: Partial<Record<WorkCalendarRegionId, WorkCalendarSpecialDay[]>>;
};

export const WORK_CALENDAR_WEEKDAYS: Array<{
  value: WorkCalendarWeekday;
  label: string;
  shortLabel: string;
}> = [
  { value: 1, label: "Понедельник", shortLabel: "Пн" },
  { value: 2, label: "Вторник", shortLabel: "Вт" },
  { value: 3, label: "Среда", shortLabel: "Ср" },
  { value: 4, label: "Четверг", shortLabel: "Чт" },
  { value: 5, label: "Пятница", shortLabel: "Пт" },
  { value: 6, label: "Суббота", shortLabel: "Сб" },
  { value: 0, label: "Воскресенье", shortLabel: "Вс" },
];

export const DEFAULT_WEEKEND_DAYS: WorkCalendarWeekday[] = [6, 0];

export function createDefaultWorkCalendarConfig(): WorkCalendarConfig {
  return {
    weekendDays: [...DEFAULT_WEEKEND_DAYS],
    specialDays: [],
    regions: {},
  };
}

export function createWorkCalendarSpecialDay(
  patch?: Partial<Omit<WorkCalendarSpecialDay, "id">> & { id?: string },
): WorkCalendarSpecialDay {
  const date = patch?.date ?? "";
  const endDate = patch?.endDate || date;
  return {
    id: patch?.id ?? `cal-day-${crypto.randomUUID()}`,
    date,
    endDate: endDate && date && endDate < date ? date : endDate,
    title: patch?.title ?? "",
    description: patch?.description ?? "",
    kind: patch?.kind ?? "holiday",
  };
}

/** Inclusive end of a special day entry (falls back to start). */
export function getSpecialDayEndDate(day: WorkCalendarSpecialDay): string {
  return day.endDate || day.date;
}

/** Whether the ISO day falls inside the special entry (inclusive). */
export function specialDayCoversIso(
  day: WorkCalendarSpecialDay,
  iso: string,
): boolean {
  if (!day.date || !iso) return false;
  const end = getSpecialDayEndDate(day);
  return iso >= day.date && iso <= end;
}
