import type { Entity, EntityTab } from "@/entities/entity";
import { isLeadsEntity } from "../../tkp-review/model/lead-match";

export const RELATED_LEADS_TAB_ID = "hardcode-related-leads";
export const RELATED_LEADS_TAB_NAME = "Связанные лиды";

export function isRelatedLeadsHardcodeTab(tab: Pick<EntityTab, "id">) {
  return tab.id === RELATED_LEADS_TAB_ID;
}

export function createRelatedLeadsHardcodeTab(): EntityTab {
  return {
    id: RELATED_LEADS_TAB_ID,
    name: RELATED_LEADS_TAB_NAME,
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

/** Вкладка только на основном лиде: у связанного уже есть поле «Основной лид». */
export function withRelatedLeadsHardcodeTab(
  tabs: readonly EntityTab[],
  entity: Entity,
  recordValues: Record<string, string | undefined>,
  parentFieldId: string | null,
): EntityTab[] {
  if (!isLeadsEntity(entity)) return [...tabs];
  if (parentFieldId && (recordValues[parentFieldId] ?? "").trim()) {
    return [...tabs];
  }
  if (tabs.some((tab) => isRelatedLeadsHardcodeTab(tab))) return [...tabs];

  const extra = createRelatedLeadsHardcodeTab();
  const overviewIndex = tabs.findIndex(
    (tab) => tab.id === "overview" && tab.showOnRecord !== false,
  );
  const firstVisibleIndex = tabs.findIndex((tab) => tab.showOnRecord !== false);
  const anchorIndex = overviewIndex >= 0 ? overviewIndex : firstVisibleIndex;
  const insertAt = anchorIndex < 0 ? tabs.length : anchorIndex + 1;
  return [...tabs.slice(0, insertAt), extra, ...tabs.slice(insertAt)];
}
