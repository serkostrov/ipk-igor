export function currentPayrollMonth(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "2026";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export function shiftPayrollMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, (mon ?? 1) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatPayrollMoney(value: number | null | undefined): string {
  return new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value ?? 0);
}

export function payrollMonthStart(month: string): string {
  return `${month}-01`;
}

export function payrollMonthEnd(month: string): string {
  const [year, mon] = month.split("-").map(Number);
  if (!year || !mon) return `${month}-31`;
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

export function formatPayrollMonth(month: string): string {
  const [year, mon] = month.split("-").map(Number);
  if (!year || !mon) return month;
  const label = new Intl.DateTimeFormat("ru-RU", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, mon - 1, 1)));
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function payrollMonthOfDate(date: string): string {
  return date.slice(0, 7);
}

export function payrollMonthsBetween(
  fromMonth: string,
  toMonth: string,
): string[] {
  const start = fromMonth <= toMonth ? fromMonth : toMonth;
  const end = fromMonth <= toMonth ? toMonth : fromMonth;
  const months: string[] = [];
  let cursor = start;
  while (cursor && cursor <= end) {
    months.push(cursor);
    cursor = shiftPayrollMonth(cursor, 1);
  }
  return months;
}

export function payrollMonthsForView(
  month: string,
  range: { from: string; to: string },
): string[] {
  const from = range.from.trim();
  const to = range.to.trim();
  const start = from || to;
  const end = to || from;
  if (!start || !end) return [month];
  return payrollMonthsBetween(
    payrollMonthOfDate(start),
    payrollMonthOfDate(end),
  );
}

export function payrollWeekday(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return "";
  return new Intl.DateTimeFormat("ru-RU", {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}
