/** Personal prefs for one entity table (per auth user). */
export type UserEntityTablePrefs = {
  entityId: string;
  /** Display-column ids the user chose to hide (`EntityTableDisplayColumn.id`). */
  hiddenColumnIds: string[];
  updatedAt: string | null;
};

export function emptyUserEntityTablePrefs(
  entityId: string,
): UserEntityTablePrefs {
  return {
    entityId,
    hiddenColumnIds: [],
    updatedAt: null,
  };
}

export function normalizeHiddenColumnIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
