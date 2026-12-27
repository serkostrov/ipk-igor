/**
 * Notes (`kind: "records"`) live on the parent record as `__tab_records__:*`.
 * Card-level update ACL (e.g. «Постановщик» on «Задачи») must not block
 * authors from adding / editing / removing their own comments.
 */

import {
  getEntityTabRecordsValueKey,
  parseEntityTabRecordEntries,
  serializeEntityTabRecordEntries,
  type EntityRecord,
  type EntityTabRecordEntry,
} from "./types";

function isTabRecordsValueKey(key: string): boolean {
  return key.startsWith("__tab_records__:");
}

/** Single-key patch for notes — never spread a full record / task-form snapshot. */
export function entityTabRecordsPatch(
  tabId: string,
  entries: readonly EntityTabRecordEntry[],
): Record<string, string> {
  return {
    [getEntityTabRecordsValueKey(tabId)]:
      serializeEntityTabRecordEntries(entries),
  };
}

function entryPayload(entry: EntityTabRecordEntry): string {
  return serializeEntityTabRecordEntries([entry]);
}

/**
 * True when the patch only changes `__tab_records__:*` values and every
 * added / edited / removed entry belongs to `currentUserRecordId`.
 */
export function isOwnTabRecordsOnlyPatch(
  record: EntityRecord,
  patch: Record<string, string>,
  currentUserRecordId: string | null | undefined,
): boolean {
  const authorId = currentUserRecordId?.trim() ?? "";
  if (!authorId) return false;

  const changedKeys: string[] = [];
  for (const [key, nextValue] of Object.entries(patch)) {
    const previous = record.values[key] ?? "";
    if (previous === (nextValue ?? "")) continue;
    if (!isTabRecordsValueKey(key)) return false;
    changedKeys.push(key);
  }
  if (changedKeys.length === 0) return false;

  for (const key of changedKeys) {
    const before = parseEntityTabRecordEntries(record.values[key]);
    const after = parseEntityTabRecordEntries(patch[key]);
    const beforeById = new Map(before.map((entry) => [entry.id, entry]));
    const afterById = new Map(after.map((entry) => [entry.id, entry]));

    for (const entry of before) {
      if (afterById.has(entry.id)) continue;
      if (entry.authorId !== authorId) return false;
    }

    for (const entry of after) {
      const previous = beforeById.get(entry.id);
      if (!previous) {
        if (entry.authorId !== authorId) return false;
        continue;
      }
      if (entryPayload(previous) === entryPayload(entry)) continue;
      if (previous.authorId !== authorId) return false;
      if (entry.authorId !== authorId) return false;
    }
  }

  return true;
}
