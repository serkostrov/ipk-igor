/**
 * Notes (`kind: "records"`) live on the parent record as `__tab_records__:*`.
 * Persist them as a single-key patch: task UI may pass a form overlay whose
 * snapshot includes the process stage and would trip AUTOMATION_BLOCKED.
 */

import {
  getEntityTabRecordsValueKey,
  parseEntityTabRecordEntries,
  type Entity,
  type EntityTabRecordEntry,
} from "../model/types";
import { entityTabRecordsPatch } from "../model/tab-records-mutation";
import { getEntityRecordById } from "../model/record-queries";
import { updateEntityRecord } from "../store/entity-store";

export { entityTabRecordsPatch };

export async function persistEntityTabRecordEntries(options: {
  entity: Entity;
  recordId: string;
  tabId: string;
  fallbackValues?: Record<string, string>;
  mutate: (current: EntityTabRecordEntry[]) => EntityTabRecordEntry[];
}): Promise<EntityTabRecordEntry[]> {
  const valueKey = getEntityTabRecordsValueKey(options.tabId);
  const live = await getEntityRecordById(options.entity, options.recordId);
  const current = parseEntityTabRecordEntries(
    (live?.values ?? options.fallbackValues ?? {})[valueKey],
  );
  const next = options.mutate(current);
  await updateEntityRecord(
    options.entity.id,
    options.recordId,
    entityTabRecordsPatch(options.tabId, next),
  );
  return next;
}
