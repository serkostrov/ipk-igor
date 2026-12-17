type Uid = string;

export const erKeys = {
  all: (uid: Uid) => ["er", uid] as const,
  viewer: (uid: Uid) => ["er", uid, "viewer"] as const,
  page: (uid: Uid, entityId: string) => ["er", uid, "page", entityId] as const,
  record: (uid: Uid, recordId: string) =>
    ["er", uid, "record", recordId] as const,
  byIds: (uid: Uid) => ["er", uid, "by-ids"] as const,
  linked: (uid: Uid, entityId: string) =>
    ["er", uid, "linked", entityId] as const,
  options: (uid: Uid, entityId: string) =>
    ["er", uid, "options", entityId] as const,
};

/** Stable key hash: sorted keys, undefined dropped, arrays kept as is. */
export function erQueryHash(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = sortKeys(item);
    }
    return out;
  }
  return value;
}
