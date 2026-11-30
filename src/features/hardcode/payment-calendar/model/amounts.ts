import { roundMoney } from "../../deal-card/model/calculations";
import type { PaymentAmount, PaymentRow } from "./types";

export const ZERO_PAYMENT_AMOUNT: PaymentAmount = {
  amount: 0,
  amountWithoutVat: 0,
};

export function addPaymentAmounts(
  left: PaymentAmount,
  right: PaymentAmount,
): PaymentAmount {
  return {
    amount: left.amount + right.amount,
    amountWithoutVat:
      left.amountWithoutVat == null || right.amountWithoutVat == null
        ? null
        : left.amountWithoutVat + right.amountWithoutVat,
  };
}

export function getPaidAmount(row: PaymentRow): PaymentAmount {
  return { amount: row.paid, amountWithoutVat: row.paidWithoutVat };
}

export function paymentDeviation(plan: number, fact: number): number {
  return roundMoney(fact - plan) || 0;
}

export function paymentVat(amount: PaymentAmount): number | null {
  return amount.amountWithoutVat == null
    ? null
    : roundMoney(amount.amount - amount.amountWithoutVat);
}

export function resolveAmountWithoutVat(
  amount: number,
  withoutVat: number | null,
  vat: number | null,
  rate: number | null,
): number | null {
  if (withoutVat != null) return withoutVat;
  if (vat != null) return roundMoney(amount - vat);
  if (rate == null || rate < 0) return null;
  return roundMoney(amount / (1 + rate / 100));
}

/** Round at cumulative allocation boundaries so all portions add up to the source. */
export function splitPaymentAmount(
  source: PaymentAmount,
  amount: number,
  allocatedBefore = 0,
): PaymentAmount {
  const net = source.amountWithoutVat;
  if (net == null) return { amount, amountWithoutVat: null };
  const total = roundMoney(source.amount);
  const allocatedAfter = roundMoney(allocatedBefore + amount);
  const netAt = (allocated: number) =>
    allocated >= total ? net : roundMoney((net * allocated) / source.amount);
  return {
    amount,
    amountWithoutVat: roundMoney(
      netAt(allocatedAfter) - netAt(allocatedBefore),
    ),
  };
}
