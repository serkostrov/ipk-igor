import { addPaymentAmounts, ZERO_PAYMENT_AMOUNT } from "./amounts";
import type {
  CalendarReceipt,
  PaymentAmount,
  PaymentCalendar,
  PaymentRow,
  ReceiptShare,
} from "./types";

export type ReceiptRow = {
  receipt: CalendarReceipt;
  links: { payment: PaymentRow; share: ReceiptShare }[];
  unallocated: PaymentAmount;
};

export function buildReceiptRows(calendar: PaymentCalendar): ReceiptRow[] {
  const byId = new Map<string, ReceiptRow>(
    calendar.unallocated.map((item) => [
      item.receipt.id,
      { receipt: item.receipt, links: [], unallocated: item },
    ]),
  );
  for (const payment of calendar.rows) {
    for (const share of payment.receipts) {
      const row = byId.get(share.receiptId);
      if (row) {
        row.links.push({ payment, share });
      } else {
        const receipt = calendar.receiptsById.get(share.receiptId);
        if (!receipt) continue;
        byId.set(receipt.id, {
          receipt,
          links: [{ payment, share }],
          unallocated: ZERO_PAYMENT_AMOUNT,
        });
      }
    }
  }
  return [...byId.values()].sort(
    (a, b) =>
      b.receipt.date.localeCompare(a.receipt.date) ||
      a.receipt.id.localeCompare(b.receipt.id),
  );
}

export function summarizeReceiptRows(rows: readonly ReceiptRow[]) {
  return rows.reduce(
    (totals, row) => ({
      received: addPaymentAmounts(totals.received, row.receipt),
      unallocated: addPaymentAmounts(totals.unallocated, row.unallocated),
    }),
    { received: ZERO_PAYMENT_AMOUNT, unallocated: ZERO_PAYMENT_AMOUNT },
  );
}
