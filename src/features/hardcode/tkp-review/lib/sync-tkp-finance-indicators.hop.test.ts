/**
 * TKP → Deal/Lead planned indicators extraction.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/lib/sync-tkp-finance-indicators.hop.test.ts
 */
import { extractTkpFinanceIndicators } from "./sync-tkp-finance-indicators";
import type { ReviewGipCostCalculation } from "../../tkp-gip-cost/model/gip-cost";
import type { TkpCommercialCalculation } from "../../tkp-commercial/model/commercial";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const gip = {
  calculationVersion: 3,
  totalHours: 60,
  costWithFixed: 195_000,
  laborCost: 150_000,
} as ReviewGipCostCalculation;

const commercial = {
  costWithFixed: 195_000,
  totalBeforeVat: 521_017.02,
  netProfit: 293_700,
} as TkpCommercialCalculation;

const both = extractTkpFinanceIndicators({
  gipCalculation: gip,
  commercial,
});
assert(both.plannedHours === 60, "hours from GIP");
assert(both.plannedCost === 195_000, "cost from GIP");
assert(both.amountWithoutVat === 521_017.02, "amount from commercial");

const commercialOnly = extractTkpFinanceIndicators({ commercial });
assert(commercialOnly.plannedHours == null, "no hours without GIP");
assert(commercialOnly.plannedCost === 195_000, "cost from commercial");
assert(
  commercialOnly.amountWithoutVat === 521_017.02,
  "amount from commercial",
);

const empty = extractTkpFinanceIndicators({});
assert(empty.plannedHours == null && empty.plannedCost == null, "empty input");

console.log("sync-tkp-finance-indicators.hop.test.ts: ok");
