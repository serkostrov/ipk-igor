import type { PaymentRow, PaymentStatus } from "./types";

const STATUS_SEVERITY: Record<PaymentStatus, number> = {
  overdue: 4,
  partial: 3,
  planned: 2,
  overpaid: 1,
  paid: 0,
};

export function summarizePlanCell(rows: readonly PaymentRow[]) {
  if (rows.length === 0) return null;
  let amount = 0;
  let status: PaymentStatus = "paid";
  for (const row of rows) {
    amount += row.amount;
    if (STATUS_SEVERITY[row.status] > STATUS_SEVERITY[status]) {
      status = row.status;
    }
  }
  return { amount, status };
}
