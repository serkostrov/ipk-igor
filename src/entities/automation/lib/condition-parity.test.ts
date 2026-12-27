/**
 * TS side of automation condition parity: the shared fixtures
 * (`condition-parity-cases.ts`) through `matchAutomationConditions`.
 * SQL side — condition-parity.sql.test.ts.
 * Run: npx --yes vite-node src/entities/automation/lib/condition-parity.test.ts
 */
import { runAutomationConditionParityTs } from "./condition-parity-fixtures";

const failures = runAutomationConditionParityTs().filter((item) => !item.ok);
if (failures.length > 0) {
  throw new Error(
    `condition parity (ts): ${failures.length} case(s) differ\n${failures
      .map((item) => `${item.id}: expected ${item.expected}, ts ${item.actual}`)
      .join("\n")}`,
  );
}
console.log("condition-parity.test: ok");
