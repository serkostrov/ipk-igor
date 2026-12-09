import type { PlanLinkItem } from "./plan-links";
import { paymentReceiptPreset } from "./plan-records";
import type { PaymentCalendarSources } from "../match";
import type { PaymentCalendar, PaymentRow } from "./types";
import type { Entity } from "@/entities/entity";

/** Unique ДДС ids factually tied to a contract stage (plan shares + stage-tagged leftovers). */
export function collectStageReceiptIds(
  calendar: PaymentCalendar,
  stageId: string,
): string[] {
  const ids = new Set<string>();
  for (const row of calendar.rows) {
    if (row.stage.id !== stageId) continue;
    for (const share of row.receipts) ids.add(share.receiptId);
  }
  for (const item of calendar.unallocated) {
    if (item.receipt.stageId === stageId) ids.add(item.receipt.id);
  }
  return [...ids];
}

function pickStageCreateRow(
  calendar: PaymentCalendar,
  stageId: string,
): PaymentRow | null {
  const rows = calendar.rows.filter(
    (row) => row.kind !== "request" && row.stage.id === stageId,
  );
  return rows.find((row) => row.remaining > 0) ?? rows[0] ?? null;
}

/**
 * Prefill for «Добавить» on the stage Payments tab: same values the calendar
 * uses when turning a plan row into a ДДС fact, plus a plan link to that row.
 */
export function stageReceiptCreatePreset(
  entity: Entity,
  sources: PaymentCalendarSources,
  calendar: PaymentCalendar,
  stageId: string,
  today: string,
): {
  values: Record<string, string>;
  planLinks: PlanLinkItem[];
} {
  const row = pickStageCreateRow(calendar, stageId);
  if (!row || row.kind === "request") return { values: {}, planLinks: [] };
  const amount = row.remaining > 0 ? row.remaining : row.amount;
  return {
    values: paymentReceiptPreset(entity, sources, row, today),
    planLinks: [
      {
        stageId: row.stage.id,
        partKind: row.kind,
        amountText: amount > 0 ? String(amount) : "",
      },
    ],
  };
}
