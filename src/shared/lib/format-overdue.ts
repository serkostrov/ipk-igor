/** True when `dueAt` is in the past relative to `now`. */
export function isTimestampOverdue(
  dueAt: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!dueAt?.trim()) return false;
  const due = Date.parse(dueAt);
  return Number.isFinite(due) && due < now;
}

/**
 * Human overdue span in Russian (`12 мин.`, `3 ч.`, `2 дн.`).
 * Returns `null` when not overdue against `until` (defaults to now).
 */
export function formatOverdueDuration(
  dueAt: string | null | undefined,
  until: number | string = Date.now(),
): string | null {
  if (!dueAt?.trim()) return null;
  const due = Date.parse(dueAt);
  const end = typeof until === "string" ? Date.parse(until) : until;
  if (!Number.isFinite(due) || !Number.isFinite(end) || end <= due) {
    return null;
  }

  const minutes = Math.floor((end - due) / 60_000);
  if (minutes < 60) {
    return `${Math.max(1, minutes)} ${pluralRu(Math.max(1, minutes), "мин.", "мин.", "мин.")}`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} ${pluralRu(hours, "ч.", "ч.", "ч.")}`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days} ${pluralRu(days, "день", "дня", "дней")}`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) {
    return `${months} ${pluralRu(months, "мес.", "мес.", "мес.")}`;
  }
  const years = Math.floor(days / 365);
  return `${years} ${pluralRu(years, "год", "года", "лет")}`;
}

function pluralRu(
  count: number,
  one: string,
  few: string,
  many: string,
): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}
