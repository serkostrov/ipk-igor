/**
 * Planned finance indicators of a TKP on its Deal and Lead.
 * The sync itself runs on the server (`tkp_sync_finance_to_hosts`, C-06): on a saved
 * price revision and on TKP ↔ Deal/Lead link changes. What is left here is the
 * extraction rule — the reference the SQL port is checked against.
 */

import type { TkpCommercialCalculation } from "../../tkp-commercial/model/commercial";
import type { ReviewGipCostCalculation } from "../../tkp-gip-cost/model/gip-cost";

export type TkpFinanceIndicators = {
  plannedCost: number | null;
  plannedHours: number | null;
  /** Sale price without VAT from the commercial revision (optional). */
  amountWithoutVat: number | null;
};

export function extractTkpFinanceIndicators(input: {
  gipCalculation?: ReviewGipCostCalculation | null;
  commercial?: TkpCommercialCalculation | null;
}): TkpFinanceIndicators {
  const gip = input.gipCalculation ?? null;
  const commercial = input.commercial ?? null;

  const plannedHours =
    gip && "totalHours" in gip && typeof gip.totalHours === "number"
      ? gip.totalHours
      : null;

  const plannedCost =
    gip && typeof gip.costWithFixed === "number"
      ? gip.costWithFixed
      : typeof commercial?.costWithFixed === "number"
        ? commercial.costWithFixed
        : null;

  const amountWithoutVat =
    typeof commercial?.totalBeforeVat === "number"
      ? commercial.totalBeforeVat
      : null;

  return { plannedHours, plannedCost, amountWithoutVat };
}
