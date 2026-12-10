import { extractIsoDate } from "@/shared/lib/business-days";
import { getProjectZonedParts } from "@/shared/lib/datetime";

/** Formats a stored date as `DD.MM.YYYY` (accepts ISO date or datetime). */
export function formatDateDisplay(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  // Already project display format.
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(trimmed)) return trimmed;
  const iso = extractIsoDate(trimmed);
  if (!iso) {
    // Don't leak JSON / garbage (e.g. legacy period payload) into the UI.
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "";
    return trimmed;
  }
  const [year, month, day] = iso.split("-");
  return `${day}.${month}.${year}`;
}

/** Parse UI or storage date into ISO `YYYY-MM-DD`, or null. */
export function parseDateDisplay(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(trimmed);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]);
    const year = Number(dotted[3]);
    if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(year, month - 1, day);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${year}-${pad(month)}-${pad(day)}`;
  }
  return extractIsoDate(trimmed);
}

/**
 * Soft mask for typing dates as `ДД.ММ.ГГГГ` (digits + dots / slashes).
 * Keeps partial input while the user types.
 *
 * When separators are present, day / month / year stay independent so editing
 * or deleting the month does not pull digits from the year (and vice versa).
 */
export function maskDateDisplayInput(raw: string): string {
  const normalized = raw.replace(/\//g, ".");
  if (normalized.includes(".")) {
    const parts = normalized.split(".");
    if (parts.length >= 3) {
      const day = (parts[0] ?? "").replace(/\D/g, "").slice(0, 2);
      const month = (parts[1] ?? "").replace(/\D/g, "").slice(0, 2);
      const year = parts.slice(2).join("").replace(/\D/g, "").slice(0, 4);
      // Keep three slots while editing (e.g. `01..2026`, `01.02.`).
      return `${day}.${month}.${year}`;
    }

    // Two slots: first may still hold day+month while typing, second is the rest.
    const head = (parts[0] ?? "").replace(/\D/g, "");
    const tail = (parts[1] ?? "").replace(/\D/g, "");
    if (head.length <= 2) {
      const day = head;
      if (tail.length <= 2) return `${day}.${tail}`;
      return `${day}.${tail.slice(0, 2)}.${tail.slice(2, 6)}`;
    }
    const day = head.slice(0, 2);
    const month = head.slice(2, 4);
    const year = `${head.slice(4)}${tail}`.slice(0, 4);
    if (year || tail.length > 0) return `${day}.${month}.${year}`;
    return `${day}.${month}`;
  }

  const digits = normalized.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
  return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
}

/** Map caret after remasking so mid-field edits do not jump to the end. */
export function caretAfterDateMask(
  raw: string,
  caret: number,
  masked: string,
): number {
  const safeCaret = Math.max(0, Math.min(caret, raw.length));
  const digitsBefore = raw.slice(0, safeCaret).replace(/\D/g, "").length;
  if (digitsBefore === 0) {
    // Caret before any digit — keep it near the start / leading separators.
    let pos = 0;
    while (pos < masked.length && masked[pos] === ".") pos += 1;
    return Math.min(safeCaret, pos);
  }

  let seen = 0;
  for (let i = 0; i < masked.length; i += 1) {
    if (/\d/.test(masked[i] ?? "")) {
      seen += 1;
      if (seen === digitsBefore) return i + 1;
    }
  }
  return masked.length;
}

/**
 * Commit a typed date field: empty → `""`, valid → ISO `YYYY-MM-DD`,
 * otherwise `null` (incomplete / invalid).
 */
export function commitDateDisplayInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Paste of ISO / display formats.
  const iso = parseDateDisplay(trimmed);
  if (iso) return iso;
  const masked = maskDateDisplayInput(trimmed);
  return parseDateDisplay(masked);
}

/**
 * Formats stored datetime values for UI.
 * Accepts `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm`, or `YYYY-MM-DD HH:mm`.
 * Naive strings are already project-zone wall time — no conversion.
 */
export function formatDatetimeDisplay(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";

  const normalized = trimmed.replace(" ", "T");
  const [date = "", timePart = ""] = normalized.split("T");
  const time = timePart.slice(0, 5);
  const formattedDate = formatDateDisplay(date);

  if (formattedDate && time) return `${formattedDate} ${time}`;
  return formattedDate || trimmed;
}

export function formatDatetimeOrDash(value: string | undefined) {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "—";
  return formatDatetimeDisplay(trimmed) || trimmed;
}

export function splitDatetime(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return { date: "", time: "" };

  const normalized = trimmed.replace(" ", "T");
  const [date = "", timePart = ""] = normalized.split("T");
  return { date, time: timePart.slice(0, 5) };
}

export function joinDatetime(date: string, time: string) {
  if (!date) return "";
  if (!time) return date;
  return `${date}T${time}`;
}

/** Timestamp with zone (e.g. `timestamptz`) → project-zone `{ date, time }`. */
export function getLocalTimestampParts(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = getProjectZonedParts(date);
  const pad = (part: number) => String(part).padStart(2, "0");
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/** Timestamp with zone → project-zone `DD.MM.YYYY HH:mm`. */
export function formatTimestampDisplay(value: string) {
  const parts = getLocalTimestampParts(value);
  return parts
    ? formatDatetimeDisplay(joinDatetime(parts.date, parts.time))
    : value;
}
