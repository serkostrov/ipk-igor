import { addPaymentAmounts, ZERO_PAYMENT_AMOUNT } from "./amounts";
import type { DdsOperationDraft } from "./collect";
import type { PaymentAmount, PaymentRow, PaymentStatus } from "./types";

const STATUS_SEVERITY: Record<PaymentStatus, number> = {
  overdue: 4,
  partial: 3,
  planned: 2,
  overpaid: 1,
  paid: 0,
};

export function summarizePlanCell(rows: readonly PaymentRow[]) {
  if (rows.length === 0) return null;
  let total = ZERO_PAYMENT_AMOUNT;
  let status: PaymentStatus = "paid";
  for (const row of rows) {
    total = addPaymentAmounts(total, row);
    if (STATUS_SEVERITY[row.status] > STATUS_SEVERITY[status]) {
      status = row.status;
    }
  }
  return { ...total, status };
}

type FactOperation = Pick<
  DdsOperationDraft,
  "amount" | "amountWithoutVat" | "income"
>;

export function summarizeFactCell(
  operations: readonly (FactOperation | undefined)[],
) {
  let total: PaymentAmount = ZERO_PAYMENT_AMOUNT;
  let comparable = true;
  for (const operation of operations) {
    if (operation?.amount == null) return { total: null, comparable: false };
    total = addPaymentAmounts(total, {
      amount: operation.amount,
      amountWithoutVat: operation.amountWithoutVat,
    });
    comparable &&= operation.income;
  }
  return { total, comparable };
}
