/**
 * Commercial price stage gate.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/model/commercial-stage.test.ts
 */
import {
  isTkpCommercialPriceStageName,
  isTkpGipCostReviewStageName,
  shouldShowTkpPriceHardcodeTab,
} from "./commercial-stage";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(isTkpCommercialPriceStageName("Цена ТКП"), "price stage");
assert(
  isTkpCommercialPriceStageName("На согласовании ГИПа"),
  "approve GIP doc",
);
assert(isTkpCommercialPriceStageName("На согласовании РКО"), "approve RKO");
assert(
  !isTkpCommercialPriceStageName("На заполнении ГИПа"),
  "gip fill excluded",
);
assert(
  !isTkpCommercialPriceStageName("На согласовании ГИ"),
  "chief cost excluded",
);
assert(isTkpGipCostReviewStageName("На согласовании ГИ"), "chief cost stage");
assert(isTkpGipCostReviewStageName("На заполнении ГИПа"), "gip fill stage");
assert(
  !isTkpGipCostReviewStageName("На согласовании ГИПа"),
  "doc approve is not cost review",
);

assert(
  !shouldShowTkpPriceHardcodeTab({
    showCommercialPricing: true,
    onCommercialStage: false,
  }),
  "hide off commercial stage",
);
assert(
  shouldShowTkpPriceHardcodeTab({
    showCommercialPricing: true,
    onCommercialStage: true,
  }),
  "show on commercial stage",
);
assert(
  shouldShowTkpPriceHardcodeTab({
    showCommercialPricing: true,
    onCommercialStage: false,
    hasPriceRevisions: true,
  }),
  "show when revisions exist",
);

console.log("commercial-stage.test.ts: ok");
