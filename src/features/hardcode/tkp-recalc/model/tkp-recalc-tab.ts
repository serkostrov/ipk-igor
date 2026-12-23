import type { Entity, EntityTab } from "@/entities/entity";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

export const TKP_RECALC_TAB_ID = "hardcode-tkp-recalc-history";
export const TKP_RECALC_TAB_NAME = "История расчетов ТКП";

export function isTkpRecalcHistoryHardcodeTab(tab: Pick<EntityTab, "id">) {
  return tab.id === TKP_RECALC_TAB_ID;
}

export function createTkpRecalcHistoryHardcodeTab(): EntityTab {
  return {
    id: TKP_RECALC_TAB_ID,
    name: TKP_RECALC_TAB_NAME,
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

export function withTkpRecalcHistoryHardcodeTab(
  tabs: readonly EntityTab[],
  entity: Entity,
): EntityTab[] {
  if (!isLeadsEntity(entity)) return [...tabs];
  if (tabs.some((tab) => isTkpRecalcHistoryHardcodeTab(tab))) return [...tabs];
  const extra = createTkpRecalcHistoryHardcodeTab();
  const historyIndex = tabs.findIndex((tab) => tab.kind === "history");
  const insertAt = historyIndex >= 0 ? historyIndex : tabs.length;
  return [...tabs.slice(0, insertAt), extra, ...tabs.slice(insertAt)];
}
