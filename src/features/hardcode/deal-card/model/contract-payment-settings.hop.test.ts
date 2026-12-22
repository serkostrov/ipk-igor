/**
 * Payment split slots survive settings normalize and save round-trip.
 * Run: npx --yes vite-node src/features/hardcode/deal-card/model/contract-payment-settings.hop.test.ts
 */
import {
  blankContractPaymentSettings,
  normalizeContractPaymentSettings,
} from "./contract-payment-settings";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const normalized = normalizeContractPaymentSettings({
  dealEntityId: "deal",
  requestEntityId: "request",
  paymentEntityId: "payment",
  request: {
    date: "req-date",
    stage: "req-stage",
    planStages: ["opt-plan"],
    paidStages: ["opt-paid"],
  },
  payment: {
    requestLink: "pay-link",
    date: "pay-date",
    stage: "pay-stage",
    net: "pay-net",
    gross: "pay-gross",
    vat: "pay-vat",
    planStages: ["opt-plan"],
    paidStages: ["opt-paid"],
  },
});

assert(normalized.paymentEntityId === "payment", "payment entity id is kept");
assert(normalized.payment?.requestLink === "pay-link", "payment link is kept");
assert(normalized.payment?.net === "pay-net", "payment net is kept");
assert(
  normalized.payment?.paidStages.includes("opt-paid"),
  "payment paid stages are kept",
);
assert(
  blankContractPaymentSettings().payment?.date === "",
  "blank settings include payment slots",
);

console.log("contract-payment-settings.hop.test.ts: ok");
