/**
 * Abort helper: cancelled uploads must be distinguishable from real failures.
 * Run: npx --yes vite-node src/shared/lib/abort.test.ts
 */
import { createAbortError, isAbortError, throwIfAborted } from "./abort";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const abortError = createAbortError();
assert(isAbortError(abortError), "createAbortError is abort");
assert(abortError.message === "Загрузка отменена", "default abort message");
assert(!isAbortError(new Error("network")), "plain error is not abort");
assert(!isAbortError(null), "null is not abort");

const idle = new AbortController();
throwIfAborted(idle.signal);

const cancelled = new AbortController();
cancelled.abort();
let threw = false;
try {
  throwIfAborted(cancelled.signal);
} catch (error) {
  threw = isAbortError(error);
}
assert(threw, "throwIfAborted raises AbortError");

console.log("abort helpers ok");
