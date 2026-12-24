/**
 * Checklist and files live on the parent record as tab values.
 * A role with tab edit may change them even when card fields stay
 * restricted (for example «Постановщик» on «Задачи»).
 */

import {
  isEntityChecklistTab,
  isEntityFilesTab,
  type Entity,
  type EntityRecord,
} from "./types";

const CHECKLIST_PREFIX = "__tab_checklist__:";
const FILES_PREFIX = "__tab_files__:";

function tabIdForContentKey(
  entity: Pick<Entity, "tabs">,
  key: string,
): string | null {
  if (key.startsWith(CHECKLIST_PREFIX)) {
    const tabId = key.slice(CHECKLIST_PREFIX.length);
    const tab = entity.tabs.find((item) => item.id === tabId);
    return tab && isEntityChecklistTab(tab) ? tabId : null;
  }
  if (key.startsWith(FILES_PREFIX)) {
    const tabId = key.slice(FILES_PREFIX.length);
    const tab = entity.tabs.find((item) => item.id === tabId);
    return tab && isEntityFilesTab(tab) ? tabId : null;
  }
  return null;
}

/**
 * Tab ids changed by a checklist/files-only patch.
 * `null` when the patch also changes any other value, or changes nothing.
 */
export function tabContentEditTabIds(
  entity: Pick<Entity, "tabs">,
  record: Pick<EntityRecord, "values">,
  patch: Record<string, string>,
): string[] | null {
  const tabIds: string[] = [];
  for (const [key, nextValue] of Object.entries(patch)) {
    const previous = record.values[key] ?? "";
    if (previous === (nextValue ?? "")) continue;
    const tabId = tabIdForContentKey(entity, key);
    if (!tabId) return null;
    if (!tabIds.includes(tabId)) tabIds.push(tabId);
  }
  return tabIds.length > 0 ? tabIds : null;
}
