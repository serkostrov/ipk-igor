/**
 * Sync cache of automation-task timer totals (hours) per host record.
 * Filled asynchronously by page hooks; read by computed field `automationTimeHours`.
 */

const listeners = new Set<() => void>();
let version = 0;

/** entityId → recordId → hours (closed sessions only). */
const hoursByEntity = new Map<string, Map<string, number>>();

/** Keys already claimed for a one-shot fetch this session (`entityId:recordId`). */
const claimedKeys = new Set<string>();

function cacheKey(entityId: string, recordId: string) {
  return `${entityId}\0${recordId}`;
}

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

/** Subscribe to cache fills / invalidation (`useSyncExternalStore`). */
export function subscribeAutomationTimeHours(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAutomationTimeHoursVersion(): number {
  return version;
}

/**
 * Hours for a host record, or `null` when not loaded yet.
 * Loaded zero means «нет сессий» (show 0), not «нет данных».
 */
export function getAutomationTimeHours(
  entityId: string,
  recordId: string,
): number | null {
  const map = hoursByEntity.get(entityId);
  if (!map || !map.has(recordId)) return null;
  return map.get(recordId) ?? 0;
}

/** Write fetched totals; returns how many keys changed. */
export function setAutomationTimeHours(
  entityId: string,
  hoursByRecordId: ReadonlyMap<string, number>,
): number {
  let map = hoursByEntity.get(entityId);
  if (!map) {
    map = new Map();
    hoursByEntity.set(entityId, map);
  }
  let changed = 0;
  for (const [recordId, hours] of hoursByRecordId) {
    const next = Math.round(hours * 100) / 100;
    if (map.get(recordId) === next) continue;
    map.set(recordId, next);
    changed += 1;
  }
  if (changed > 0) notify();
  return changed;
}

/**
 * Mark ids as claimed and return those not yet attempted.
 * Callers seed missing ids with 0 after a successful fetch.
 */
export function claimAutomationTimeHoursIds(
  entityId: string,
  recordIds: Iterable<string>,
): string[] {
  const out: string[] = [];
  for (const recordId of recordIds) {
    const id = recordId.trim();
    if (!id) continue;
    const key = cacheKey(entityId, id);
    if (claimedKeys.has(key)) continue;
    claimedKeys.add(key);
    out.push(id);
  }
  return out;
}

/** Drop cached hours so the next ensure re-fetches (e.g. after timer stop). */
export function invalidateAutomationTimeHours(options?: {
  entityId?: string;
  recordId?: string;
}): void {
  const entityId = options?.entityId?.trim();
  const recordId = options?.recordId?.trim();
  if (entityId && recordId) {
    claimedKeys.delete(cacheKey(entityId, recordId));
    hoursByEntity.get(entityId)?.delete(recordId);
    notify();
    return;
  }
  if (entityId) {
    for (const key of [...claimedKeys]) {
      if (key.startsWith(`${entityId}\0`)) claimedKeys.delete(key);
    }
    hoursByEntity.delete(entityId);
    notify();
    return;
  }
  claimedKeys.clear();
  hoursByEntity.clear();
  notify();
}
