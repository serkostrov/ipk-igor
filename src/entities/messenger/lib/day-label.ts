import { addCalendarDays, todayIsoDate } from "@/shared/lib/business-days";
import {
  formatDateDisplay,
  getLocalTimestampParts,
} from "@/shared/lib/format-date";

/** Project-zone calendar day `YYYY-MM-DD` for a message timestamp. */
export function messengerMessageDayKey(createdAt: string): string | null {
  return getLocalTimestampParts(createdAt)?.date ?? null;
}

/** «Сегодня» / «Вчера» / `DD.MM.YYYY` for chat day separators. */
export function formatMessengerDayLabel(dayIso: string): string {
  const today = todayIsoDate();
  if (dayIso === today) return "Сегодня";
  if (dayIso === addCalendarDays(today, -1)) return "Вчера";
  return formatDateDisplay(dayIso);
}

/** Time under a bubble (`HH:mm`). */
export function formatMessengerMessageTime(createdAt: string): string {
  return getLocalTimestampParts(createdAt)?.time ?? createdAt;
}

/** Chat list: today → `HH:mm`, other days → `DD.MM`. */
export function formatMessengerChatListTime(createdAt: string): string {
  const parts = getLocalTimestampParts(createdAt);
  if (!parts) return createdAt;
  if (parts.date === todayIsoDate()) return parts.time;
  const [, month, day] = parts.date.split("-");
  if (!month || !day) return parts.time;
  return `${day}.${month}`;
}
