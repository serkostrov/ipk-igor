/**
 * TS evaluation of the shared condition parity fixtures
 * (`condition-parity-cases.ts`; SQL side — condition-parity.sql.test.ts).
 */

import { matchAutomationConditions } from "./evaluate-conditions";
import { AUTOMATION_CONDITION_PARITY_CASES } from "./condition-parity-cases";

export {
  AUTOMATION_CONDITION_PARITY_CASES,
  type ConditionParityCase,
} from "./condition-parity-cases";

/** Evaluate all fixtures with the TS matcher (smoke / CI helper). */
export function runAutomationConditionParityTs(): Array<{
  id: string;
  ok: boolean;
  expected: boolean;
  actual: boolean;
}> {
  return AUTOMATION_CONDITION_PARITY_CASES.map((item) => {
    const actual = matchAutomationConditions(item.conditions, {
      values: item.values,
      previousValues: item.previousValues,
    });
    return {
      id: item.id,
      ok: actual === item.expected,
      expected: item.expected,
      actual,
    };
  });
}
