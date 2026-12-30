import { isPaymentRequestDistributionToPayMove } from "./match";
import type { Entity } from "@/entities/entity";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const entity = {
  id: "entity-request",
  name: "Заявка на оплату",
  fields: [
    {
      id: "stage",
      name: "Стадия",
      type: "list",
      listOptions: [
        { id: "opt-dist", name: "Распределение платежей" },
        { id: "opt-pay", name: "В оплате" },
        { id: "opt-paid", name: "Оплачено" },
      ],
    },
  ],
} as unknown as Entity;

assert(
  isPaymentRequestDistributionToPayMove(entity, "opt-dist", "opt-pay"),
  "distribution to payment is the date-only move",
);
assert(
  !isPaymentRequestDistributionToPayMove(entity, "opt-dist", "opt-paid"),
  "distribution to paid is not the date-only move",
);
assert(
  !isPaymentRequestDistributionToPayMove(entity, "opt-pay", "opt-paid"),
  "leaving payment is not the date-only move",
);

console.log("payment-send-to-pay.test.ts: ok");
