import { isBusinessDay, toIsoDate } from "./business-days";

const FEDERAL_HOLIDAYS = new Set([
  "01-01",
  "01-02",
  "01-03",
  "01-04",
  "01-05",
  "01-06",
  "01-07",
  "01-08",
  "02-23",
  "03-08",
  "05-01",
  "05-09",
  "06-12",
  "11-04",
]);

// Five-day workweek. Federal transfers for 2025–2027 (decrees 1335, 1466, 1187).
const TRANSFERRED_DAYS_OFF = new Set([
  "2025-05-02",
  "2025-05-08",
  "2025-06-13",
  "2025-11-03",
  "2025-12-31",
  "2026-01-09",
  "2026-03-09",
  "2026-05-11",
  "2026-12-31",
  "2027-02-22",
  "2027-05-03",
  "2027-05-10",
  "2027-06-14",
  "2027-11-05",
  "2027-12-31",
]);
const WORKING_WEEKENDS = new Set(["2025-11-01", "2027-02-20"]);

export function isRussianBusinessDay(date: Date): boolean {
  const iso = toIsoDate(date);
  return (
    WORKING_WEEKENDS.has(iso) ||
    (isBusinessDay(date) &&
      !FEDERAL_HOLIDAYS.has(iso.slice(5)) &&
      !TRANSFERRED_DAYS_OFF.has(iso))
  );
}
