/**
 * Payment registry columns follow the desired payment date.
 * Run: npx --yes vite-node src/features/hardcode/payment-requests/model/registry-board.test.ts
 */
import type { Entity, EntityRecord } from "@/entities/entity";
import {
  excludePaymentRegistryPaidStatusOptions,
  isPaymentRegistryPaidRecord,
  paymentRegistryColumnId,
} from "./registry-board";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const today = "2026-12-23";

assert(
  paymentRegistryColumnId("2026-12-10", today) === "due-current-15",
  "a date before the 15th of the current month stays in the first column",
);
assert(
  paymentRegistryColumnId("2026-12-15", today) === "due-current-15",
  "the 15th of the current month stays in the first column",
);
assert(
  paymentRegistryColumnId("2026-11-30", today) === "due-current-15",
  "an overdue date stays in the first column",
);
assert(
  paymentRegistryColumnId("2026-12-16", today) === "due-current-30",
  "the 16th starts the current-month remainder column",
);
assert(
  paymentRegistryColumnId("2026-12-30", today) === "due-current-30",
  "the 30th stays in the current-month remainder column",
);
assert(
  paymentRegistryColumnId("2026-12-31", today) === "due-current-30",
  "the last day of a 31-day month stays in the current-month remainder column",
);
assert(
  paymentRegistryColumnId("2027-01-01", today) === "due-next-15",
  "the first day of the next month starts the next-month column",
);
assert(
  paymentRegistryColumnId("2027-01-15", today) === "due-next-15",
  "the 15th of the next month stays in the next-month column",
);
assert(
  paymentRegistryColumnId("2027-01-16", today) === "waiting",
  "a date after the 15th of the next month waits",
);
assert(
  paymentRegistryColumnId("2027-02-02", today) === "waiting",
  "a later desired date waits",
);
assert(
  paymentRegistryColumnId(null, today) === "waiting",
  "a row without a desired date waits",
);
assert(
  paymentRegistryColumnId("2027-02-28", "2027-02-10") === "due-current-30",
  "the last day of February stays in the current-month remainder column",
);

const registry = {
  id: "entity-registry",
  name: "Реестр платежа",
  namePlural: "Реестр платежей",
  fields: [
    {
      id: "field-status",
      name: "Статус",
      type: "list",
      listOptions: [
        { id: "opt-distribution", name: "На распределении" },
        { id: "opt-waiting", name: "Ожидает оплаты" },
        { id: "opt-paid", name: "Оплачено" },
      ],
    },
  ],
} as Entity;

const statusField = registry.fields[0]!;
assert(
  excludePaymentRegistryPaidStatusOptions(
    registry,
    statusField,
    statusField.listOptions ?? [],
  )
    .map((option) => option.name)
    .join("|") === "На распределении|Ожидает оплаты",
  "the paid status is removed from registry status choices",
);

const paidRecord = {
  id: "record-paid",
  values: { "field-status": "opt-paid" },
} as unknown as EntityRecord;
assert(
  isPaymentRegistryPaidRecord(registry, paidRecord),
  "a paid registry row is recognized by status name",
);

console.log("registry-board: ok");
