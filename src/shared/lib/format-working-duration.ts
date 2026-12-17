import { pluralRu } from "@/shared/lib/plural";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Human working-time span in Russian: `1 день, 4 часа 53 минуты`.
 * `ms` is already clipped to working days by the caller.
 */
export function formatWorkingDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms));
  if (total < MINUTE_MS) {
    const seconds = Math.max(1, Math.floor(total / 1000));
    return `${seconds} ${pluralRu(seconds, "секунда", "секунды", "секунд")}`;
  }

  const days = Math.floor(total / DAY_MS);
  const hours = Math.floor((total % DAY_MS) / HOUR_MS);
  let minutes = Math.floor((total % HOUR_MS) / MINUTE_MS);
  if (days === 0 && hours === 0 && minutes === 0) minutes = 1;

  const timeParts: string[] = [];
  if (hours > 0) {
    timeParts.push(`${hours} ${pluralRu(hours, "час", "часа", "часов")}`);
  }
  if (minutes > 0) {
    timeParts.push(
      `${minutes} ${pluralRu(minutes, "минута", "минуты", "минут")}`,
    );
  }

  if (days > 0) {
    const dayLabel = `${days} ${pluralRu(days, "день", "дня", "дней")}`;
    return timeParts.length > 0
      ? `${dayLabel}, ${timeParts.join(" ")}`
      : dayLabel;
  }
  return timeParts.join(" ");
}
