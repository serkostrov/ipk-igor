import type { ReviewGipCostCalculation } from "../../tkp-gip-cost/model/gip-cost";
import type { TkpCommercialCalculation, TkpSalePriceMode } from "./commercial";

/** Lightweight revision summary for pricing history UI (persistence wired separately). */
export type TkpPriceRevisionSummary = {
  id: string;
  revisionNumber: number | null;
  createdAt: string;
  createdByName: string | null;
  priceMode: TkpSalePriceMode;
  /** Seed values for the editor when this is the latest revision. */
  saleCoefficient?: number | null;
  manualTotalBeforeVat?: number | null;
  retroAmount?: number | null;
  calculation: TkpCommercialCalculation | null;
  /** GIP snapshot — used to push planned cost/hours onto Deal/Lead. */
  gipCalculation?: ReviewGipCostCalculation | null;
};
