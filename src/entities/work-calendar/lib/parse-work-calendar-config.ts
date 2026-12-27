import {
  createDefaultWorkCalendarConfig,
  type WorkCalendarConfig,
  type WorkCalendarSpecialDay,
  type WorkCalendarWeekday,
} from "../model/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeWeekday(value: unknown): WorkCalendarWeekday | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 0 || value > 6) return null;
  return value as WorkCalendarWeekday;
}

function normalizeIsoDate(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : "";
}

function normalizeSpecialDay(value: unknown): WorkCalendarSpecialDay | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) return null;
  const date = normalizeIsoDate(value.date);
  const rawEnd = normalizeIsoDate(value.endDate) || date;
  const endDate = date && rawEnd && rawEnd < date ? date : rawEnd;
  const title = typeof value.title === "string" ? value.title : "";
  const description =
    typeof value.description === "string" ? value.description : "";
  const kind = value.kind === "workday" ? "workday" : "holiday";
  return { id, date, endDate, title, description, kind };
}

export function parseWorkCalendarConfig(value: unknown): WorkCalendarConfig {
  const fallback = createDefaultWorkCalendarConfig();
  if (!isRecord(value)) return fallback;

  const rawWeekends = Array.isArray(value.weekendDays)
    ? value.weekendDays
    : fallback.weekendDays;
  const weekendDays = [
    ...new Set(
      rawWeekends
        .map(normalizeWeekday)
        .filter((day): day is WorkCalendarWeekday => day != null),
    ),
  ];

  const specialDays = Array.isArray(value.specialDays)
    ? value.specialDays
        .map(normalizeSpecialDay)
        .filter((day): day is WorkCalendarSpecialDay => day != null)
        .sort(
          (a, b) =>
            a.date.localeCompare(b.date) ||
            a.endDate.localeCompare(b.endDate) ||
            a.id.localeCompare(b.id),
        )
    : [];

  const regions: WorkCalendarConfig["regions"] = {};
  if (isRecord(value.regions)) {
    for (const [regionId, days] of Object.entries(value.regions)) {
      if (!Array.isArray(days)) continue;
      regions[regionId as keyof WorkCalendarConfig["regions"]] = days
        .map(normalizeSpecialDay)
        .filter((day): day is WorkCalendarSpecialDay => day != null);
    }
  }

  return {
    weekendDays: weekendDays.length > 0 ? weekendDays : fallback.weekendDays,
    specialDays,
    regions,
  };
}

export function normalizeWorkCalendarConfig(
  config: WorkCalendarConfig,
): WorkCalendarConfig {
  return parseWorkCalendarConfig(config);
}
