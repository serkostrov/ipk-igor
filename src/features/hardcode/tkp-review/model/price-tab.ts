import type { Entity, EntityTab } from "@/entities/entity";
import { isTkpAnalysisEntity } from "@/entities/entity";
import {
  isTkpHostOnCommercialPriceStage,
  shouldShowTkpPriceHardcodeTab,
} from "./commercial-stage";

/** Virtual record tab — not stored in entity schema. */
export const TKP_PRICE_HARDCODE_TAB_ID = "hardcode-tkp-price";
export const TKP_PRICE_HARDCODE_TAB_NAME = "Цена ТКП";

export function isTkpPriceHardcodeTab(tab: Pick<EntityTab, "id">) {
  return tab.id === TKP_PRICE_HARDCODE_TAB_ID;
}

export function createTkpPriceHardcodeTab(): EntityTab {
  return {
    id: TKP_PRICE_HARDCODE_TAB_ID,
    name: TKP_PRICE_HARDCODE_TAB_NAME,
    locked: true,
    kind: "fields",
    linkedEntityId: null,
    parentLinkFieldId: null,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
  };
}

export type WithTkpPriceHardcodeTabOptions = {
  showCommercialPricing: boolean;
  /** Host field values — used to detect «Цена ТКП» / approval stages. */
  recordValues?: Record<string, string | undefined>;
  /** When revisions already exist, keep the tab even if stage naming drifts. */
  hasPriceRevisions?: boolean;
};

/**
 * Inserts the hardcode «Цена ТКП» tab first (ТЗ: цена менеджера и
 * согласование документа — не расчёт ГИПа на шагах 8–9). Idempotent.
 */
export function withTkpPriceHardcodeTab(
  tabs: readonly EntityTab[],
  entity: Entity,
  entities: readonly Entity[],
  showCommercialPricingOrOptions: boolean | WithTkpPriceHardcodeTabOptions,
): EntityTab[] {
  const options: WithTkpPriceHardcodeTabOptions =
    typeof showCommercialPricingOrOptions === "boolean"
      ? { showCommercialPricing: showCommercialPricingOrOptions }
      : showCommercialPricingOrOptions;

  const onCommercialStage = isTkpHostOnCommercialPriceStage(
    entity,
    options.recordValues ?? {},
    entities,
  );
  const show = shouldShowTkpPriceHardcodeTab({
    showCommercialPricing: options.showCommercialPricing,
    onCommercialStage,
    hasPriceRevisions: options.hasPriceRevisions,
  });

  if (!isTkpAnalysisEntity(entity) || !show) {
    return tabs.filter((tab) => !isTkpPriceHardcodeTab(tab));
  }
  if (tabs.some((tab) => isTkpPriceHardcodeTab(tab))) {
    return [...tabs];
  }

  const priceTab = createTkpPriceHardcodeTab();
  return [priceTab, ...tabs];
}
