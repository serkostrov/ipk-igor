/**
 * Ready-to-send vs already-sent stage gate.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/lib/assert-tkp-send-to-customer.test.ts
 */
import {
  buildTkpSendClearedPatch,
  isTkpReadyToSendStageName,
  TKP_SEND_AT_KEY,
  TKP_SEND_CALL_AT_KEY,
  TKP_SEND_REVISION_KEY,
} from "./assert-tkp-send-to-customer";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const cleared = buildTkpSendClearedPatch();
assert(cleared[TKP_SEND_REVISION_KEY] === "", "clear revision soft key");
assert(cleared[TKP_SEND_AT_KEY] === "", "clear sent-at soft key");
assert(cleared[TKP_SEND_CALL_AT_KEY] === "", "clear next-call soft key");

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
