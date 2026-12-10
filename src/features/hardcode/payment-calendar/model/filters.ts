import {
  addPaymentAmounts,
  getPaidAmount,
  getRemainingAmount,
  ZERO_PAYMENT_AMOUNT,
} from "./amounts";
import type { ReceiptRow } from "./receipt-rows";
import type {
  PaymentAmount,
  PaymentCalendar,
  PaymentCalendarFilters,
  PaymentCalendarSummary,
  PaymentRow,
  PaymentStatus,
  UnallocatedReceipt,
} from "./types";

export const EMPTY_PAYMENT_FILTERS: PaymentCalendarFilters = {
  search: "",
  dateFrom: "",
  dateTo: "",
  legalId: null,
  counterpartyId: null,
  contractId: null,
  stageId: null,
  status: null,
};

function inPeriod(date: string | null, filters: PaymentCalendarFilters) {
  if (!filters.dateFrom && !filters.dateTo) return true;
  if (!date) return false;
  if (filters.dateFrom && date < filters.dateFrom) return false;
  if (filters.dateTo && date > filters.dateTo) return false;
  return true;
}

function matchesSearch(
  texts: ReadonlyArray<string | undefined>,
  query: string,
) {
  const needle = query.trim().toLocaleLowerCase("ru");
  if (!needle) return true;
  return texts.some((text) => text?.toLocaleLowerCase("ru").includes(needle));
}

/** Фильтры платежа, общие для всех статусов. */
function matchesPaymentDetails(
  row: PaymentRow,
  filters: PaymentCalendarFilters,
) {
  const { stage } = row;
  if (filters.legalId && stage.legal?.id !== filters.legalId) return false;
  if (filters.contractId && stage.contract?.id !== filters.contractId)
    return false;
  if (filters.stageId && stage.id !== filters.stageId) return false;
  if (
    filters.counterpartyId &&
    stage.counterparty?.id !== filters.counterpartyId
  ) {
    return false;
  }
  return matchesSearch(
    [
      stage.contract?.name,
      stage.name,
      stage.legal?.name,
      stage.counterparty?.name,
    ],
    filters.search,
  );
}

function matchesBase(row: PaymentRow, filters: PaymentCalendarFilters) {
  return inPeriod(row.dueDate, filters) && matchesPaymentDetails(row, filters);
}

function matchesUnallocated(
  item: UnallocatedReceipt,
  filters: PaymentCalendarFilters,
) {
  const { receipt } = item;
  if (!inPeriod(receipt.date, filters)) return false;
  if (filters.legalId && receipt.legalId !== filters.legalId) return false;
  if (filters.contractId && receipt.contractId !== filters.contractId)
    return false;
  if (filters.stageId && receipt.stageId !== filters.stageId) return false;
  if (
    filters.counterpartyId &&
    receipt.counterpartyId !== filters.counterpartyId
  ) {
    return false;
  }
  return matchesSearch([receipt.title], filters.search);
}

export function filterPaymentRows(
  rows: readonly PaymentRow[],
  filters: PaymentCalendarFilters,
): PaymentRow[] {
  const { status } = filters;
  return rows.filter(
    (row) => matchesBase(row, filters) && (!status || row.status === status),
  );
}

export function filterUnallocated(
  items: readonly UnallocatedReceipt[],
  filters: PaymentCalendarFilters,
): UnallocatedReceipt[] {
  return items.filter((item) => matchesUnallocated(item, filters));
}

export function summarizeUnallocated(items: readonly UnallocatedReceipt[]) {
  return items.reduce(addPaymentAmounts, ZERO_PAYMENT_AMOUNT);
}

export function filterReceiptRows(
  rows: readonly ReceiptRow[],
  filters: PaymentCalendarFilters,
): ReceiptRow[] {
  return rows.filter(
    ({ receipt, links }) =>
      inPeriod(receipt.date, filters) &&
      matchesSearch(
        [
          receipt.title,
          ...links.flatMap(({ payment: { stage } }) => [
            stage.name,
            stage.contract?.name,
          ]),
        ],
        filters.search,
      ),
  );
}

export function countByStatus(
  rows: readonly PaymentRow[],
  filters: PaymentCalendarFilters,
): Record<PaymentStatus, number> {
  const counts: Record<PaymentStatus, number> = {
    planned: 0,
    partial: 0,
    paid: 0,
    overdue: 0,
    overpaid: 0,
  };
  for (const row of rows) {
    if (matchesBase(row, filters)) counts[row.status] += 1;
  }
  return counts;
}

function sum(
  rows: readonly PaymentRow[],
  pick: (row: PaymentRow) => PaymentAmount,
) {
  return rows.reduce(
    (total, row) => addPaymentAmounts(total, pick(row)),
    ZERO_PAYMENT_AMOUNT,
  );
}

export function summarizePayments(
  rows: readonly PaymentRow[],
): PaymentCalendarSummary {
  const unpaid = rows.filter((row) => row.remaining > 0);
  return {
    planned: rows.reduce(addPaymentAmounts, ZERO_PAYMENT_AMOUNT),
    received: sum(rows, getPaidAmount),
    expected: sum(
      unpaid.filter((row) => row.status !== "overdue"),
      getRemainingAmount,
    ),
    overdue: sum(
      unpaid.filter((row) => row.status === "overdue"),
      getRemainingAmount,
    ),
    partial: sum(
      unpaid.filter((row) => row.paid > 0),
      getPaidAmount,
    ),
    unpaidCount: unpaid.length,
  };
}

export function summarizePaymentPeriod(
  calendar: PaymentCalendar,
  filters: PaymentCalendarFilters,
): PaymentCalendarSummary {
  const totals = summarizePayments(filterPaymentRows(calendar.rows, filters));
  let received = ZERO_PAYMENT_AMOUNT;
  for (const row of calendar.rows) {
    if (
      !matchesPaymentDetails(row, filters) ||
      (filters.status && row.status !== filters.status)
    )
      continue;
    if (row.kind === "request") {
      if (row.paid > 0 && inPeriod(row.dueDate, filters)) {
        received = addPaymentAmounts(received, getPaidAmount(row));
      }
      continue;
    }
    for (const share of row.receipts) {
      if (
        inPeriod(
          calendar.receiptsById.get(share.receiptId)?.date ?? null,
          filters,
        )
      ) {
        received = addPaymentAmounts(received, share);
      }
    }
  }
  return { ...totals, received };
}
