import { roundMoney } from "../../deal-card/model/calculations";
import type { PaymentAmount, PaymentRow } from "./types";

export const PAYMENT_AMOUNT_MODES = [
  { value: "gross", label: "С НДС" },
  { value: "net", label: "Без НДС" },
] as const;

export type PaymentAmountMode = (typeof PAYMENT_AMOUNT_MODES)[number]["value"];

export function getPaymentAmountValue(
  amount:
    | { amount: number | null; amountWithoutVat: number | null }
    | null
    | undefined,
  mode: PaymentAmountMode,
): number | null {
  return (mode === "gross" ? amount?.amount : amount?.amountWithoutVat) ?? null;
}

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

export function paymentDeviation(
  plan: number | null,
  fact: number | null,
): number | null {
  if (plan == null || fact == null) return null;
  return roundMoney(fact - plan) || 0;
}

export function getPaymentAmountDeviation(
  plan: PaymentAmount,
  fact: PaymentAmount,
  mode: PaymentAmountMode,
): number | null {
  return paymentDeviation(
    getPaymentAmountValue(plan, mode),
    getPaymentAmountValue(fact, mode),
  );
}

export function getRemainingAmount(row: PaymentRow): PaymentAmount {
  if (row.remaining === 0) return ZERO_PAYMENT_AMOUNT;
  const net = paymentDeviation(row.paidWithoutVat, row.amountWithoutVat);
  return {
    amount: row.remaining,
    amountWithoutVat: net == null ? null : Math.max(0, net),
  };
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
