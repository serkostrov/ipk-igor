import type { Entity, EntityTab } from "@/entities/entity";
import { isPaymentRegistryEntity } from "./match";

/** Virtual record tab — not stored in entity schema. */
export const PAYMENT_REGISTRY_ACTIONS_TAB_ID =
  "hardcode-payment-registry-actions";
export const PAYMENT_REGISTRY_ACTIONS_TAB_NAME = "Действия";

export function isPaymentRegistryActionsHardcodeTab(
  tab: Pick<EntityTab, "id">,
) {
  return tab.id === PAYMENT_REGISTRY_ACTIONS_TAB_ID;
}

export function createPaymentRegistryActionsHardcodeTab(): EntityTab {
  return {
    id: PAYMENT_REGISTRY_ACTIONS_TAB_ID,
    name: PAYMENT_REGISTRY_ACTIONS_TAB_NAME,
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
 * Inserts «Действия» on the payment registry card, right after «Обзор».
 * Idempotent.
 */
export function withPaymentRegistryActionsHardcodeTab(
  tabs: readonly EntityTab[],
  entity: Entity,
): EntityTab[] {
  if (!isPaymentRegistryEntity(entity)) return [...tabs];
  if (tabs.some((tab) => isPaymentRegistryActionsHardcodeTab(tab))) {
    return [...tabs];
  }

  const extra = createPaymentRegistryActionsHardcodeTab();
  const overviewIndex = tabs.findIndex(
    (tab) => tab.id === "overview" && tab.showOnRecord !== false,
  );
  const firstVisibleIndex = tabs.findIndex((tab) => tab.showOnRecord !== false);
  const anchorIndex = overviewIndex >= 0 ? overviewIndex : firstVisibleIndex;
  const insertAt = anchorIndex < 0 ? tabs.length : anchorIndex + 1;
  return [...tabs.slice(0, insertAt), extra, ...tabs.slice(insertAt)];
}
