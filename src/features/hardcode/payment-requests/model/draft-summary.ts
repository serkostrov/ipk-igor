import {
  formatEntityDecimalTotal,
  type Entity,
  type ErPageQuery,
  type ErPageResult,
} from "@/entities/entity";
import {
  configuredField,
  type ContractPaymentSettings,
} from "../../deal-card/model/contract-payment-settings";

/** «Черновик» of the request stage: the only column with a money summary. */
const DRAFT_OPTION_ID = "list-65a27c0b-7e09-45ff-939f-70644732f336";

/** Request fields of the draft summary, from `contract_payment_settings`. */
export type PaymentRequestDraftBindings = {
  stage: string;
  net: string;
  gross: string;
  rate: string;
};

/** Bindings when this kanban column is the draft column of payment requests. */
export function resolvePaymentRequestDraftBindings(
  entity: Entity,
  settings: ContractPaymentSettings | null,
  groupFieldId: string,
  columnId: string,
): PaymentRequestDraftBindings | null {
  const request = settings?.request;
  if (!settings || !request || entity.id !== settings.requestEntityId) {
    return null;
  }
  if (!request.stage || groupFieldId !== request.stage) return null;
  if (columnId !== DRAFT_OPTION_ID) return null;
  const net = configuredField(entity, request.net);
  const gross = configuredField(entity, request.gross);
  const rate = configuredField(entity, request.rate);
  if (!net || !gross || !rate) return null;
  return { stage: request.stage, net: net.id, gross: gross.id, rate: rate.id };
}

/**
 * Two server reads over the column's records (the board's search and filters
 * plus the stage option): money totals with the rate range, and the number
 * of records without a rate. Sums run on computed cells in the kernel.
 */
export function paymentRequestDraftQueries(
  bindings: PaymentRequestDraftBindings,
  columnId: string,
  board: ErPageQuery,
): { totals: ErPageQuery; missingRate: ErPageQuery } {
  const base: ErPageQuery = {
    search: board.search,
    filters: [
      ...(board.filters ?? []),
      { field: bindings.stage, op: "in", values: [columnId] },
    ],
    excludeRecordIds: board.excludeRecordIds,
    showHidden: board.showHidden,
    hiddenOptionIds: board.hiddenOptionIds,
    limit: 0,
  };
  return {
    totals: {
      ...base,
      aggregates: [
        { key: "count", op: "count", field: "*" },
        { key: "net", op: "sum", field: bindings.net },
        { key: "gross", op: "sum", field: bindings.gross },
        { key: "minRate", op: "min", field: bindings.rate },
        { key: "maxRate", op: "max", field: bindings.rate },
      ],
    },
    missingRate: {
      ...base,
      filters: [...base.filters!, { field: bindings.rate, op: "isEmpty" }],
      aggregates: [{ key: "count", op: "count", field: "*" }],
    },
  };
}

/** `"{net} ₽ / {rate} / {gross} ₽"`; rate is «—» when any record has none. */
export function formatPaymentRequestDraftSummary(
  totals: ErPageResult,
  missingRate: ErPageResult,
): string {
  const { count, net, gross, minRate, maxRate } = totals.aggregates;
  let rateLabel = "—";
  if (
    (count ?? 0) > 0 &&
    (missingRate.aggregates.count ?? 0) === 0 &&
    minRate != null &&
    maxRate != null
  ) {
    rateLabel =
      minRate === maxRate
        ? `${formatEntityDecimalTotal(minRate)} %`
        : `${formatEntityDecimalTotal(minRate)} - ${formatEntityDecimalTotal(maxRate)}%`;
  }
  return [
    `${formatEntityDecimalTotal(net ?? 0)} ₽`,
    rateLabel,
    `${formatEntityDecimalTotal(gross ?? 0)} ₽`,
  ].join(" / ");
}
