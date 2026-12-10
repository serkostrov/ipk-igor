import type { Entity, EntityTab } from "@/entities/entity";
import { isContractStagesEntity } from "../match";

/** Virtual record tab — not stored in entity schema. */
export const STAGE_PAYMENTS_HARDCODE_TAB_ID = "hardcode-stage-payments";
export const STAGE_PAYMENTS_HARDCODE_TAB_NAME = "Платежи";

export function isStagePaymentsHardcodeTab(tab: Pick<EntityTab, "id">) {
  return tab.id === STAGE_PAYMENTS_HARDCODE_TAB_ID;
}

export function createStagePaymentsHardcodeTab(): EntityTab {
  return {
    id: STAGE_PAYMENTS_HARDCODE_TAB_ID,
    name: STAGE_PAYMENTS_HARDCODE_TAB_NAME,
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

/**
 * Inserts the hardcode «Платежи» tab for contract stages. Idempotent.
 * Placed right after the single-record payment details tab when present,
 * otherwise second among tabs visible on the record.
 */
export function withStagePaymentsHardcodeTab(
  tabs: readonly EntityTab[],
  entity: Entity,
): EntityTab[] {
  if (!isContractStagesEntity(entity)) return [...tabs];
  if (tabs.some((tab) => isStagePaymentsHardcodeTab(tab))) return [...tabs];

  const extra = createStagePaymentsHardcodeTab();
  const detailsTabIndex = tabs.findIndex(
    (tab) =>
      tab.showOnRecord !== false && tab.kind === "entity" && tab.singleRecord,
  );
  const firstVisibleIndex = tabs.findIndex((tab) => tab.showOnRecord !== false);
  const anchorIndex =
    detailsTabIndex >= 0 ? detailsTabIndex : firstVisibleIndex;
  const insertAt = anchorIndex < 0 ? tabs.length : anchorIndex + 1;
  return [...tabs.slice(0, insertAt), extra, ...tabs.slice(insertAt)];
}
