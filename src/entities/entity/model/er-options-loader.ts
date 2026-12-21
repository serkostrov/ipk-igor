import { erRecordOptions } from "../api/er-api";
import type { ErOptionsQuery, ErRelationFilter } from "../model/er-types";
import type { RelationRecordOption } from "./types";

/** Adapter matching `RelationSelect.loadOptions` signature. */
export type ErOptionsLoader = (
  query: string,
  ids: readonly string[],
) => Promise<RelationRecordOption[]>;

export function erOptionsLoader(
  entityId: string | null,
  extra?: {
    relationFilter?: ErRelationFilter | null;
    /** Form values and current record id for `relationFilter.matches`, `equalsRecordField`, nested parent, and belonging cycles. */
    getForm?: () => ErOptionsQuery["form"];
    excludeIds?: string[];
  },
): ErOptionsLoader {
  return async (query, ids) => {
    if (!entityId) return [];
    const selectedIds = [...new Set(ids.filter((id) => id.trim().length > 0))];
    const res = await erRecordOptions(entityId, {
      search: query.trim() || null,
      selectedIds: selectedIds.length > 0 ? selectedIds : undefined,
      excludeIds: extra?.excludeIds,
      relationFilter: extra?.relationFilter ?? null,
      form: extra?.getForm?.() ?? null,
    });

    const out: RelationRecordOption[] = [];
    const seen = new Set<string>();
    for (const item of res.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ id: item.id, label: item.label });
    }
    for (const item of res.selected) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({ id: item.id, label: item.label });
    }
    return out;
  };
}
