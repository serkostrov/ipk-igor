/**
 * Page-scoped record loading (path B). `unloaded` = this entity's records are
 * not in the store yet; a page referencing it calls `ensureEntityRecords`.
 * After eager init every entity is `loaded`.
 */
export type RecordLoadStatus = "unloaded" | "loading" | "loaded";

const recordLoadStatus = new Map<string, RecordLoadStatus>();

export function getEntityRecordsLoadStatus(
  entityId: string,
): RecordLoadStatus {
  return recordLoadStatus.get(entityId) ?? "unloaded";
}

export function setEntityRecordsLoadStatus(
  entityId: string,
  status: RecordLoadStatus,
): void {
  recordLoadStatus.set(entityId, status);
}

export function markEntityRecordsLoaded(entityId: string): void {
  recordLoadStatus.set(entityId, "loaded");
}
