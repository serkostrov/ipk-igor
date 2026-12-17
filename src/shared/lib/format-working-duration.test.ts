/**
 * Run: npx --yes vite-node src/shared/lib/format-working-duration.test.ts
 */
import { formatWorkingDuration } from "./format-working-duration";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(formatWorkingDuration(45_000) === "45 секунд", "seconds");
assert(formatWorkingDuration(60_000) === "1 минута", "one minute");
assert(formatWorkingDuration(53 * 60_000) === "53 минуты", "minutes");
assert(
  formatWorkingDuration(4 * 3_600_000 + 53 * 60_000) === "4 часа 53 минуты",
  "hours and minutes",
);
assert(
  formatWorkingDuration(24 * 3_600_000 + 4 * 3_600_000 + 53 * 60_000) ===
    "1 день, 4 часа 53 минуты",
  "days hours minutes",
);
assert(formatWorkingDuration(2 * 24 * 3_600_000) === "2 дня", "days only");

console.log("format-working-duration: ok");
