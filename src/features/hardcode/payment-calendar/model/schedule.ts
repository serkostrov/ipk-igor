import { parseIsoDate } from "@/shared/lib/business-days";
import { roundMoney } from "../../deal-card/model/calculations";
import {
  addPaymentAmounts,
  splitPaymentAmount,
  ZERO_PAYMENT_AMOUNT,
} from "./amounts";
import { buildStageParts } from "./plan";
import type {
  CalendarReceipt,
  CalendarRequest,
  CalendarStage,
  PaymentAllocation,
  PaymentCalendar,
  PaymentRow,
  PaymentStatus,
  PlannedPart,
  ReceiptShare,
  UnallocatedReceipt,
} from "./types";

const DAY_MS = 86_400_000;

function compareDue(a: PlannedPart, b: PlannedPart): number {
  if (a.dueDate === b.dueDate) return 0;
  if (a.dueDate == null) return 1;
  if (b.dueDate == null) return -1;
  return a.dueDate.localeCompare(b.dueDate);
}

function daysBetween(from: string, to: string): number {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  if (!start || !end) return 0;
  return Math.round((end.getTime() - start.getTime()) / DAY_MS);
}

/** Do not widen the search when the operation already names a stage or contract. */
function candidateParts(
  receipt: CalendarReceipt,
  parts: readonly PlannedPart[],
) {
  return parts.filter(
    ({ stage }) =>
      (!receipt.stageId || stage.id === receipt.stageId) &&
      (!receipt.contractId || stage.contract?.id === receipt.contractId) &&
      (!receipt.dealId || stage.dealId === receipt.dealId) &&
      (!receipt.counterpartyId ||
        stage.counterparty?.id === receipt.counterpartyId) &&
      (!receipt.legalId || stage.legal?.id === receipt.legalId),
  );
}

export function lastReceiptDate(
  row: PaymentRow,
  receiptsById: ReadonlyMap<string, CalendarReceipt>,
): string | null {
  const dates = row.receipts
    .map((share) => receiptsById.get(share.receiptId)?.date)
    .filter((date): date is string => Boolean(date))
    .sort();
  return dates[dates.length - 1] ?? null;
}

function resolveStatus(
  part: PlannedPart,
  paid: number,
  today: string,
): PaymentStatus {
  if (paid === part.amount) return "paid";
  if (paid > part.amount) return "overpaid";
  if (part.dueDate != null && part.dueDate < today) return "overdue";
  return paid > 0 ? "partial" : "planned";
}

/** Manual allocations take precedence; ambiguous receipts stay unallocated. */
export function buildPaymentCalendar(input: {
  stages: readonly CalendarStage[];
  receipts: readonly CalendarReceipt[];
  requests?: readonly CalendarRequest[];
  allocations?: readonly PaymentAllocation[];
  manualReceiptIds?: ReadonlySet<string>;
  today: string;
  /**
   * When false, the server already filtered receipts by conducted status (`is_done`),
   * so date <= today is not re-enforced. Defaults to true for legacy / unset status.
   */
  requireDateUpToToday?: boolean;
}): PaymentCalendar {
  const parts = input.stages.flatMap(buildStageParts).sort(compareDue);
  const partByKey = new Map(parts.map((part) => [part.key, part]));
  const scopeParts = new Map<string, PlannedPart[]>();
  for (const part of parts) {
    const { stage } = part;
    const keys = [`stage:${stage.id}`];
    if (stage.contract) keys.push(`contract:${stage.contract.id}`);
    if (stage.dealId) keys.push(`deal:${stage.dealId}`);
    if (stage.legal && stage.counterparty)
      keys.push(`party:${stage.legal.id}:${stage.counterparty.id}`);
    for (const key of keys) {
      const bucket = scopeParts.get(key);
      if (bucket) bucket.push(part);
      else scopeParts.set(key, [part]);
    }
  }
  const open = new Map(parts.map((part) => [part.key, part.amount]));
  const shares = new Map<string, ReceiptShare[]>();
  const unallocated: UnallocatedReceipt[] = [];

  const assign = (
    part: PlannedPart,
    receipt: CalendarReceipt,
    amount: number,
    rest: number,
    manual = false,
  ) => {
    const list = shares.get(part.key) ?? [];
    list.push({
      receiptId: receipt.id,
      ...splitPaymentAmount(receipt, amount, roundMoney(receipt.amount - rest)),
      manual,
    });
    shares.set(part.key, list);
    open.set(part.key, roundMoney((open.get(part.key) ?? 0) - amount));
  };

  const receiptById = new Map(input.receipts.map((item) => [item.id, item]));
  const requireDateUpToToday = input.requireDateUpToToday ?? true;
  const isActual = (receipt: CalendarReceipt) =>
    receipt.amount > 0 &&
    (!requireDateUpToToday || receipt.date <= input.today);
  const manualRest = new Map<string, number>();
  for (const allocation of input.allocations ?? []) {
    const receipt = receiptById.get(allocation.ddsRecordId);
    if (!receipt || !isActual(receipt)) continue;
    const rest = manualRest.get(receipt.id) ?? receipt.amount;
    const part = partByKey.get(`${allocation.stageId}:${allocation.partKind}`);
    const amount = Math.min(rest, allocation.amount);
    if (part && amount > 0) assign(part, receipt, amount, rest, true);
    manualRest.set(
      receipt.id,
      part && amount > 0 ? roundMoney(rest - amount) : rest,
    );
  }

  const facts = input.receipts
    .filter(isActual)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const receipt of facts) {
    let rest = manualRest.get(receipt.id) ?? receipt.amount;
    if (
      !manualRest.has(receipt.id) &&
      !input.manualReceiptIds?.has(receipt.id)
    ) {
      const { stageId, contractId, dealId, legalId, counterpartyId } = receipt;
      const scope = stageId
        ? `stage:${stageId}`
        : contractId
          ? `contract:${contractId}`
          : dealId
            ? `deal:${dealId}`
            : null;
      const key =
        scope ??
        (legalId && counterpartyId
          ? `party:${legalId}:${counterpartyId}`
          : null);
      const candidates = key
        ? candidateParts(receipt, scopeParts.get(key) ?? []).filter(
            (part) => (open.get(part.key) ?? 0) > 0,
          )
        : [];
      const exact = candidates.filter((part) => open.get(part.key) === rest);
      const match =
        exact.length === 1
          ? exact[0]
          : scope && candidates.length === 1
            ? candidates[0]
            : undefined;
      if (match) {
        const amount = Math.min(rest, open.get(match.key) ?? 0);
        assign(match, receipt, amount, rest);
        rest = roundMoney(rest - amount);
      }
    }
    if (rest > 0) {
      unallocated.push({
        receipt,
        ...splitPaymentAmount(receipt, rest, roundMoney(receipt.amount - rest)),
      });
    }
  }

  const stageRows = parts.map((part): PaymentRow => {
    const receipts = shares.get(part.key) ?? [];
    const received = receipts.reduce(addPaymentAmounts, ZERO_PAYMENT_AMOUNT);
    const paid = roundMoney(received.amount);
    const status = resolveStatus(part, paid, input.today);
    return {
      ...part,
      direction: "income",
      paid,
      paidWithoutVat: received.amountWithoutVat,
      remaining: roundMoney(Math.max(0, part.amount - paid)),
      overdueDays:
        status === "overdue" && part.dueDate
          ? daysBetween(part.dueDate, input.today)
          : 0,
      status,
      receipts,
    };
  });

  const requestRows = (input.requests ?? []).map((req): PaymentRow => {
    const paid = req.paid ? req.amount : 0;
    const paidWithoutVat = req.paid
      ? req.amountWithoutVat
      : req.amountWithoutVat != null
        ? 0
        : null;
    const status: PaymentStatus = req.paid
      ? "paid"
      : req.dueDate < input.today
        ? "overdue"
        : "planned";
    return {
      key: `request:${req.id}`,
      kind: "request",
      direction: req.direction,
      sourceEntityId: req.entityId,
      sourceRecordId: req.id,
      dueDate: req.dueDate,
      amount: req.amount,
      amountWithoutVat: req.amountWithoutVat,
      paid,
      paidWithoutVat,
      remaining: req.paid ? 0 : req.amount,
      overdueDays:
        status === "overdue" ? daysBetween(req.dueDate, input.today) : 0,
      status,
      receipts: [],
      stage: {
        id: req.linkedStageId ?? "",
        name: req.name,
        articleId: req.articleId,
        activityId: req.activityId,
        contract: req.contract,
        dealId: req.dealId,
        legal: req.legal,
        counterparty: req.counterparty,
        startDate: null,
        endDate: null,
        condition: "postpay",
        cost: req.amount,
        costWithoutVat: req.amountWithoutVat,
        advanceAmount: null,
        advanceAmountWithoutVat: null,
        advancePercent: null,
        advanceDate: null,
        acceptanceDays: 0,
        acceptanceKind: "calendar",
        deferralDays: 0,
        deferralKind: "calendar",
      },
    };
  });

  const rows = [...stageRows, ...requestRows].sort(
    (a, b) => compareDue(a, b) || a.key.localeCompare(b.key),
  );

  return {
    rows,
    receiptsById: new Map(
      input.receipts.map((receipt) => [receipt.id, receipt]),
    ),
    unallocated,
  };
}
