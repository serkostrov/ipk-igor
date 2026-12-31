/**
 * Draft column summary of the payment-request kanban (C-03).
 * Run: npx --yes vite-node src/features/hardcode/payment-requests/model/draft-summary.test.ts
 */
import {
  formatEntityDecimalTotal,
  type Entity,
  type ErPageResult,
} from "@/entities/entity";
import { blankContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";
import {
  formatPaymentRequestDraftSummary,
  paymentRequestDraftQueries,
  resolvePaymentRequestDraftBindings,
} from "./draft-summary";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const DRAFT = "list-65a27c0b-7e09-45ff-939f-70644732f336";
const entity = {
  id: "entity-request",
  name: "Заявка на оплату",
  namePlural: "Заявки на оплату",
  fields: [
    { id: "f-stage", name: "Стадия", type: "list" },
    { id: "f-net", name: "Сумма без НДС", type: "formula" },
    { id: "f-gross", name: "Сумма с НДС", type: "formula" },
    { id: "f-rate", name: "Ставка НДС", type: "number" },
  ],
} as unknown as Entity;

const settings = blankContractPaymentSettings();
settings.requestEntityId = "entity-request";
settings.request = {
  ...settings.request!,
  stage: "f-stage",
  net: "f-net",
  gross: "f-gross",
  rate: "f-rate",
};

const bindings = resolvePaymentRequestDraftBindings(
  entity,
  settings,
  "f-stage",
  DRAFT,
);
assert(
  bindings?.stage === "f-stage" &&
    bindings.net === "f-net" &&
    bindings.gross === "f-gross" &&
    bindings.rate === "f-rate",
  "the draft column of the configured entity resolves its fields",
);
assert(
  resolvePaymentRequestDraftBindings(entity, settings, "f-stage", "opt-x") ===
    null,
  "another column has no summary",
);
assert(
  resolvePaymentRequestDraftBindings(entity, settings, "f-other", DRAFT) ===
    null,
  "grouping by another field has no summary",
);
assert(
  resolvePaymentRequestDraftBindings(
    { ...entity, id: "entity-other" },
    settings,
    "f-stage",
    DRAFT,
  ) === null,
  "another entity has no summary",
);
assert(
  resolvePaymentRequestDraftBindings(entity, null, "f-stage", DRAFT) === null,
  "no settings — no summary",
);
assert(
  resolvePaymentRequestDraftBindings(
    entity,
    { ...settings, request: { ...settings.request!, rate: "f-missing" } },
    "f-stage",
    DRAFT,
  ) === null,
  "a binding to a field the entity lacks disables the summary",
);

const queries = paymentRequestDraftQueries(bindings!, DRAFT, {
  search: "abc",
  filters: [{ field: "f-x", op: "eq", value: "1" }],
  limit: 1000,
  facets: ["f-x"],
  showHidden: true,
  hiddenOptionIds: { "f-stage": ["opt-hidden"] },
  excludeRecordIds: ["rec-hidden"],
});
const columnFilter = { field: "f-stage", op: "in", values: [DRAFT] };
assert(
  JSON.stringify(queries.totals.filters) ===
    JSON.stringify([{ field: "f-x", op: "eq", value: "1" }, columnFilter]),
  "totals keep the board filters and add the column",
);
assert(
  JSON.stringify(queries.missingRate.filters) ===
    JSON.stringify([
      { field: "f-x", op: "eq", value: "1" },
      columnFilter,
      { field: "f-rate", op: "isEmpty" },
    ]),
  "the missing-rate read adds an isEmpty filter on the rate",
);
for (const query of [queries.totals, queries.missingRate]) {
  assert(query.search === "abc", "search is the board's");
  assert(query.limit === 0, "only aggregates are read");
  assert(query.facets === undefined, "no facets");
  assert(query.showHidden === true, "show-hidden is the board's");
  assert(
    query.hiddenOptionIds?.["f-stage"]?.[0] === "opt-hidden",
    "hidden options are the board's",
  );
  assert(
    query.excludeRecordIds?.[0] === "rec-hidden",
    "excluded records are the board's",
  );
}
assert(
  JSON.stringify(queries.totals.aggregates) ===
    JSON.stringify([
      { key: "count", op: "count", field: "*" },
      { key: "net", op: "sum", field: "f-net" },
      { key: "gross", op: "sum", field: "f-gross" },
      { key: "minRate", op: "min", field: "f-rate" },
      { key: "maxRate", op: "max", field: "f-rate" },
    ]),
  "totals read count, sums and the rate range",
);

function page(aggregates: Record<string, number | null>): ErPageResult {
  return { aggregates } as unknown as ErPageResult;
}
const money = (value: number) => `${formatEntityDecimalTotal(value)} ₽`;
const pct = (value: number) => formatEntityDecimalTotal(value);

assert(
  formatPaymentRequestDraftSummary(
    page({ count: 2, net: 100, gross: 120, minRate: 20, maxRate: 20 }),
    page({ count: 0 }),
  ) === `${money(100)} / ${pct(20)} % / ${money(120)}`,
  "one rate: «{v} %» with a space",
);
assert(
  formatPaymentRequestDraftSummary(
    page({ count: 3, net: 50.5, gross: 60.25, minRate: 0, maxRate: 22 }),
    page({ count: 0 }),
  ) === `${money(50.5)} / ${pct(0)} - ${pct(22)}% / ${money(60.25)}`,
  "a range: «{min} - {max}%» without a space",
);
assert(
  formatPaymentRequestDraftSummary(
    page({ count: 3, net: 10, gross: 12, minRate: 20, maxRate: 20 }),
    page({ count: 1 }),
  ) === `${money(10)} / — / ${money(12)}`,
  "a record without a rate: «—»",
);
assert(
  formatPaymentRequestDraftSummary(
    page({ count: 0, net: null, gross: null, minRate: null, maxRate: null }),
    page({ count: 0 }),
  ) === `${money(0)} / — / ${money(0)}`,
  "an empty column: zero sums and «—»",
);

console.log("draft-summary.test.ts: ok");
