/**
 * Run: npx --yes vite-node src/entities/work-calendar/lib/working-duration.test.ts
 */
import { projectZonedPartsToDate } from "@/shared/lib/datetime";
import { setWorkCalendarConfig } from "../store/work-calendar-store";
import { createDefaultWorkCalendarConfig } from "../model/types";
import {
  formatWorkingDurationBetween,
  workingDurationMs,
} from "./working-duration";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

setWorkCalendarConfig(createDefaultWorkCalendarConfig());

// Friday 15:00 → Monday 10:00 Moscow: Fri 9h + Mon 10h = 19h (weekend skipped).
const friday = projectZonedPartsToDate({
  year: 2026,
  month: 3,
  day: 13,
  hour: 15,
  minute: 0,
  second: 0,
});
const monday = projectZonedPartsToDate({
  year: 2026,
  month: 3,
  day: 16,
  hour: 10,
  minute: 0,
  second: 0,
});
const weekendSpan = workingDurationMs(friday, monday);
assert(
  weekendSpan === 19 * 3_600_000,
  `expected 19h working, got ${weekendSpan / 3_600_000}h`,
);

// Same working day: 4h 53m.
const start = projectZonedPartsToDate({
  year: 2026,
  month: 3,
  day: 16,
  hour: 9,
  minute: 0,
  second: 0,
});
const end = projectZonedPartsToDate({
  year: 2026,
  month: 3,
  day: 16,
  hour: 13,
  minute: 53,
  second: 0,
});
assert(
  formatWorkingDurationBetween(start, end) === "4 часа 53 минуты",
  "same-day format",
);

console.log("working-duration: ok");
