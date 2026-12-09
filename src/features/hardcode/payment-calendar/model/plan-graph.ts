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

export function summarizePlanCell(rows: readonly PaymentRow[], signed = false) {
  if (rows.length === 0) return null;
  let total = ZERO_PAYMENT_AMOUNT;
  let status: PaymentStatus = "paid";
  for (const row of rows) {
    const sign = signed && row.direction === "expense" ? -1 : 1;
    total = addPaymentAmounts(total, {
      amount: sign * row.amount,
      amountWithoutVat:
        row.amountWithoutVat != null ? sign * row.amountWithoutVat : null,
    });
    if (STATUS_SEVERITY[row.status] > STATUS_SEVERITY[status]) {
      status = row.status;
    }
  }
  return { ...total, status };
}

type FactOperation = Pick<
  DdsOperationDraft,
  "amount" | "amountWithoutVat" | "direction"
>;

export function summarizeFactCell(
  operations: readonly (FactOperation | undefined)[],
  signed = false,
): PaymentAmount | null {
  let total: PaymentAmount = ZERO_PAYMENT_AMOUNT;
  for (const operation of operations) {
    if (operation?.amount == null || (signed && !operation.direction))
      return null;
    const sign = operation.direction === "expense" ? -1 : 1;
    total = addPaymentAmounts(total, {
      amount: signed ? sign * Math.abs(operation.amount) : operation.amount,
      amountWithoutVat:
        signed && operation.amountWithoutVat != null
          ? sign * Math.abs(operation.amountWithoutVat)
          : operation.amountWithoutVat,
    });
  }
  return total;
}
