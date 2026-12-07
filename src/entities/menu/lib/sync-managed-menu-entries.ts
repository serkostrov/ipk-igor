/**
 * Pure sync of managed menu items against a source catalog.
 * Placement and icons are preserved; pruning orphans is opt-in.
 */

import type { MenuEntry } from "../model/types";
import { DEFAULT_MENU_ITEM_ICON } from "../model/types";
import { normalizeGroupEntry, normalizeItemEntry } from "./parse-menu-config";

export function syncManagedMenuEntries(
  entries: MenuEntry[],
  sources: Array<{ id: string; label: string }>,
  isManaged: (itemId: string) => boolean,
  pruneMissing = false,
): { entries: MenuEntry[]; changed: boolean } {
  if (sources.length === 0) {
    return { entries, changed: false };
  }

  const pending = new Map(
    sources.map((source) => [source.id, source.label.trim() || "Без названия"]),
  );

  const synced = syncEntries(entries, pending, isManaged, pruneMissing);
  let changed = synced.changed;
  const nextEntries = [...synced.entries];

  for (const [id, label] of pending) {
    changed = true;
    nextEntries.push(
      normalizeItemEntry({
        id,
        label,
        icon: DEFAULT_MENU_ITEM_ICON,
      }),
    );
  }

  return { entries: nextEntries, changed };
}

/**
 * Remove managed ids that match `shouldRemove`, promoting nested children.
 */
export function pruneManagedMenuEntries(
  entries: MenuEntry[],
  shouldRemove: (itemId: string) => boolean,
): { entries: MenuEntry[]; changed: boolean } {
  return syncEntries(entries, new Map(), shouldRemove, true);
}

function syncEntries(
  entries: MenuEntry[],
  pending: Map<string, string>,
  isManaged: (itemId: string) => boolean,
  pruneMissing: boolean,
): { entries: MenuEntry[]; changed: boolean } {
  let changed = false;
  const nextEntries: MenuEntry[] = [];

  for (const entry of entries) {
    if (entry.type === "item") {
      const nested = entry.entries?.length
        ? syncEntries(entry.entries, pending, isManaged, pruneMissing)
        : { entries: [] as MenuEntry[], changed: false };
      if (nested.changed) changed = true;

      if (isManaged(entry.id) && !pending.has(entry.id)) {
        if (!pruneMissing) {
          nextEntries.push(
            nested.changed
              ? normalizeItemEntry({ ...entry, entries: nested.entries })
              : entry,
          );
          continue;
        }
        // Confirmed removal — promote nested entries instead of dropping them.
        changed = true;
        nextEntries.push(...nested.entries);
        continue;
      }

      const nextLabel = pending.get(entry.id);
      if (nextLabel !== undefined) {
        pending.delete(entry.id);
        const labelChanged = entry.label !== nextLabel;
        if (labelChanged) changed = true;
        nextEntries.push(
          labelChanged || nested.changed || nested.entries.length > 0
            ? normalizeItemEntry({
                ...entry,
                label: nextLabel,
                entries: nested.entries,
              })
            : entry,
        );
        continue;
      }

      nextEntries.push(
        nested.changed
          ? normalizeItemEntry({ ...entry, entries: nested.entries })
          : entry,
      );
      continue;
    }

    const nested = syncEntries(entry.entries, pending, isManaged, pruneMissing);
    if (nested.changed) {
      changed = true;
      nextEntries.push(
        normalizeGroupEntry({ ...entry, entries: nested.entries }),
      );
    } else {
      nextEntries.push(entry);
    }
  }

  return { entries: nextEntries, changed };
}
