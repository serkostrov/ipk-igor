import { parseEntityDaysCount } from "@/entities/entity";
import type { DaysKind } from "./types";

/** Map entity `daysCount` kind → payment-calendar day arithmetic. */
export function toPaymentDaysKind(
  kind: "calendar" | "work" | undefined,
): DaysKind {
  return kind === "work" ? "business" : "calendar";
}

/**
 * Read a `{days, kind}` period from a `daysCount` (or legacy plain number)
 * stored value. Empty → `null`.
 */
export function readDaysCountPeriod(
  raw: string | undefined,
): { days: number; kind: DaysKind } | null {
  const parsed = parseEntityDaysCount(raw);
  if (!parsed) return null;
  return {
    days: Math.max(0, Math.trunc(parsed.days)),
    kind: toPaymentDaysKind(parsed.kind),
  };
}
