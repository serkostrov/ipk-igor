/**
 * Ready-to-send vs already-sent stage gate.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/lib/assert-tkp-send-to-customer.test.ts
 */
import { isTkpReadyToSendStageName } from "./assert-tkp-send-to-customer";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  isTkpReadyToSendStageName("Готово к отправке заказчику"),
  "ready with customer",
);
assert(isTkpReadyToSendStageName("Готово к отправке"), "ready short");
assert(
  !isTkpReadyToSendStageName("Отправлено заказчику"),
  "already sent must not be ready-to-send",
);
assert(
  !isTkpReadyToSendStageName("Отправлено"),
  "past tense alone is not ready-to-send",
);
assert(
  !isTkpReadyToSendStageName("Решение заказчика"),
  "customer decision is not ready-to-send",
);
assert(
  !isTkpReadyToSendStageName("Согласовано заказчиком"),
  "approved by customer is not ready-to-send",
);

console.log("assert-tkp-send-to-customer.test.ts: ok");
