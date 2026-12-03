import { fetchMenuConfig, saveMenuConfig } from "../api/menu-config-api";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import { withTimeout } from "@/shared/lib/with-timeout";
import type {
  MenuConfig,
  MenuEntry,
  MenuEntryLocation,
  MenuGroup,
  MenuGroupEntry,
  MenuIconName,
  MenuItem,
  MenuItemEntry,
  MenuItemLocation,
} from "../model/types";
import {
  DEFAULT_MENU_GROUP_ICON,
  DEFAULT_MENU_ITEM_ICON,
  getMenuEntryChildren,
  groupHasProtectedItems,
  isEntityLinkedMenuItem,
  isMenuEntryDescendant,
  isProtectedMenuItem,
  itemHasProtectedChildren,
  toMenuEntryLocation,
} from "../model/types";
import {
  cloneDefaultMenuConfig,
  ensureSystemMenuItems,
  normalizeGroupEntry,
  normalizeItemEntry,
  stripLegacyReportMenuEntries,
} from "../lib/parse-menu-config";

export type MenuStatus = "idle" | "loading" | "ready" | "error";

type Listener = () => void;

let config: MenuConfig = { entries: [] };
let status: MenuStatus = "loading";
let errorMessage: string | null = null;
let initPromise: Promise<void> | null = null;

/**
 * Remote writes are allowed only after a successful load (document found,
 * missing, or intentionally reset). A failed fetch must never overwrite
 * the real menu in `app_documents` with local defaults.
 */
let allowRemotePersist = false;

/** Latest entity sync requested before menu hydration finished. */
let pendingEntitySync: Array<{ id: string; label: string }> | null = null;

/** Bumped on every local config apply so stale debounced saves are dropped. */
let persistGeneration = 0;

const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((listener) => listener());
}

function setStatus(next: MenuStatus, message: string | null = null) {
  status = next;
  errorMessage = message;
  notify();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function applyLocalConfig(next: MenuConfig) {
  const stripped = stripLegacyReportMenuEntries(next);
  config = ensureSystemMenuItems(stripped.config);
  persistGeneration += 1;
  notify();
  return { config, generation: persistGeneration, changed: stripped.changed };
}

function scheduleRemoteSave(snapshot: MenuConfig, generation: number) {
  if (!isSupabaseConfigured || !allowRemotePersist) return;

  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    // A newer local apply (load or edit) landed while we waited — drop stale.
    if (generation !== persistGeneration) return;
    void saveMenuConfig(snapshot).catch((error: unknown) => {
      if (generation !== persistGeneration) return;
      const message =
        error instanceof Error ? error.message : "Не удалось сохранить меню";
      console.error("[menu] save failed", error);
      setStatus("error", message);
    });
  }, 400);
}

/** Apply config; write to DB only when remote persist is allowed. */
function persist(next: MenuConfig) {
  const applied = applyLocalConfig(next);
  scheduleRemoteSave(applied.config, applied.generation);
}

/** User-driven edit — always allowed to write once the user changed the menu. */
function persistUserEdit(next: MenuConfig) {
  allowRemotePersist = true;
  persist(next);
}

function flushPendingEntitySync() {
  if (!pendingEntitySync) return;
  const pending = pendingEntitySync;
  pendingEntitySync = null;
  syncManagedMenuItems(pending, isEntityLinkedMenuItem);
}

function createId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function cloneEntries(entries: MenuEntry[]): MenuEntry[] {
  return entries.map((entry) =>
    entry.type === "group"
      ? { ...entry, entries: cloneEntries(entry.entries) }
      : entry.entries?.length
        ? { ...entry, entries: cloneEntries(entry.entries) }
        : { ...entry },
  );
}

function locationsEqual(a: MenuEntryLocation, b: MenuEntryLocation) {
  return a.parentGroupId === b.parentGroupId && a.index === b.index;
}

function findGroupEntry(
  entries: MenuEntry[],
  groupId: string,
): MenuGroupEntry | null {
  for (const entry of entries) {
    if (entry.type === "group") {
      if (entry.id === groupId) return entry;
      const nested = findGroupEntry(entry.entries, groupId);
      if (nested) return nested;
      continue;
    }
    if (entry.entries?.length) {
      const nested = findGroupEntry(entry.entries, groupId);
      if (nested) return nested;
    }
  }
  return null;
}

/** Mutable child list of a container (group or item folder). */
function getListAt(
  entries: MenuEntry[],
  parentId: string | null,
): MenuEntry[] | null {
  if (parentId == null) return entries;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.id === parentId) {
      if (entry.type === "group") return entry.entries;
      if (!entry.entries) {
        const withEntries: MenuItemEntry = { ...entry, entries: [] };
        entries[index] = withEntries;
        return withEntries.entries!;
      }
      return entry.entries;
    }
    if (entry.type === "group") {
      const nested = getListAt(entry.entries, parentId);
      if (nested) return nested;
      continue;
    }
    if (entry.entries?.length) {
      const nested = getListAt(entry.entries, parentId);
      if (nested) return nested;
    }
  }
  return null;
}

function findItem(
  itemId: string,
  entries: MenuEntry[] = config.entries,
  parentGroupId: string | null = null,
): { item: MenuItemEntry; location: MenuEntryLocation } | null {
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.type === "item" && entry.id === itemId) {
      return {
        item: entry,
        location: { parentGroupId, index },
      };
    }
    const children = getMenuEntryChildren(entry);
    if (children.length === 0) continue;
    const nested = findItem(itemId, children, entry.id);
    if (nested) return nested;
  }
  return null;
}

function findEntryLocation(
  entryId: string,
  entries: MenuEntry[] = config.entries,
  parentGroupId: string | null = null,
): MenuEntryLocation | null {
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.id === entryId) {
      return { parentGroupId, index };
    }
    const children = getMenuEntryChildren(entry);
    if (children.length === 0) continue;
    const nested = findEntryLocation(entryId, children, entry.id);
    if (nested) return nested;
  }
  return null;
}

function syncEntries(
  entries: MenuEntry[],
  pending: Map<string, string>,
  isManaged: (itemId: string) => boolean,
): { entries: MenuEntry[]; changed: boolean } {
  let changed = false;
  const nextEntries: MenuEntry[] = [];

  for (const entry of entries) {
    if (entry.type === "item") {
      const nested = entry.entries?.length
        ? syncEntries(entry.entries, pending, isManaged)
        : { entries: [] as MenuEntry[], changed: false };
      if (nested.changed) changed = true;

      if (isManaged(entry.id) && !pending.has(entry.id)) {
        // Entity removed — promote nested entries instead of dropping them.
        changed = true;
        nextEntries.push(...nested.entries);
        continue;
      }

      const nextLabel = pending.get(entry.id);
      if (nextLabel !== undefined) {
        pending.delete(entry.id);
        nextEntries.push(
          nested.changed || nested.entries.length > 0
            ? normalizeItemEntry({
                ...entry,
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

    const nested = syncEntries(entry.entries, pending, isManaged);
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

export function getMenuConfig() {
  return config;
}

export function getMenuStatus() {
  return status;
}

export function getMenuError() {
  return errorMessage;
}

export function subscribeMenuConfig(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function initMenuConfig() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    setStatus("loading");
    allowRemotePersist = false;

    try {
      const remote = await withTimeout(
        fetchMenuConfig(),
        12_000,
        "menu config",
      );
      // Successful fetch (including "no document") — safe to write back.
      allowRemotePersist = true;
      const loaded = ensureSystemMenuItems(remote ?? cloneDefaultMenuConfig());
      const stripped = stripLegacyReportMenuEntries(loaded);
      if (stripped.changed) {
        persist(stripped.config);
      } else {
        applyLocalConfig(stripped.config);
      }
      setStatus("ready");
      flushPendingEntitySync();
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Не удалось загрузить меню";
      console.error("[menu] load failed", error);
      // Local fallback for UI only — never push defaults over a failed load.
      allowRemotePersist = false;
      applyLocalConfig(cloneDefaultMenuConfig());
      setStatus("error", message);
      // Still align entity items in memory so navigation is usable offline.
      flushPendingEntitySync();
    }
  })();

  return initPromise;
}

export function resetMenuConfig() {
  persistUserEdit(cloneDefaultMenuConfig());
}

export function setMenuConfig(next: MenuConfig) {
  persistUserEdit({
    entries: next.entries.map((entry) =>
      entry.type === "group"
        ? normalizeGroupEntry(entry)
        : normalizeItemEntry(entry),
    ),
  });
}

/**
 * Keeps managed menu items in sync with their sources:
 * - creates missing root items
 * - removes orphaned managed items (nested children are promoted)
 * Existing labels and placement stay as configured in the menu.
 *
 * An empty `sources` list must not run: it would delete every managed item
 * from groups, and the next full sync would re-append them at the root.
 */
function syncManagedMenuItems(
  sources: Array<{ id: string; label: string }>,
  isManaged: (itemId: string) => boolean,
) {
  if (sources.length === 0) return;

  const pending = new Map(
    sources.map((source) => [source.id, source.label.trim() || "Без названия"]),
  );

  const synced = syncEntries(config.entries, pending, isManaged);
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

  if (changed) {
    persist({ entries: nextEntries });
  }
}

/**
 * Sync entity-linked menu items. Queued until menu init finishes so an
 * empty pre-load config cannot wipe folders/icons in the database.
 */
export function syncEntityMenuItems(
  entities: Array<{ id: string; label: string }>,
) {
  if (status !== "ready" && status !== "error") {
    pendingEntitySync = entities;
    return;
  }
  syncManagedMenuItems(entities, isEntityLinkedMenuItem);
}

export function addMenuGroup(
  title = "Новая группа",
  icon: MenuIconName = DEFAULT_MENU_GROUP_ICON,
  internal = false,
) {
  const group: MenuGroupEntry = {
    type: "group",
    id: createId("group"),
    title,
    icon,
    ...(internal ? { internal: true } : {}),
    entries: [],
  };
  persistUserEdit({ entries: [...config.entries, group] });
  return group.id;
}

export function updateMenuGroup(
  groupId: string,
  patch: Partial<Pick<MenuGroup, "title" | "icon" | "internal">>,
) {
  function mapEntries(entries: MenuEntry[]): MenuEntry[] {
    return entries.map((entry) => {
      if (entry.type === "group") {
        if (entry.id === groupId) {
          return normalizeGroupEntry({ ...entry, ...patch });
        }
        return {
          ...entry,
          entries: mapEntries(entry.entries),
        };
      }
      if (entry.entries?.length) {
        return {
          ...entry,
          entries: mapEntries(entry.entries),
        };
      }
      return entry;
    });
  }

  persistUserEdit({ entries: mapEntries(config.entries) });
}

export function removeMenuGroup(groupId: string) {
  const group = findGroupEntry(config.entries, groupId);
  if (!group) return;
  if (groupHasProtectedItems(group)) return;

  function filterEntries(entries: MenuEntry[]): MenuEntry[] {
    return entries
      .filter((entry) => !(entry.type === "group" && entry.id === groupId))
      .map((entry) => {
        if (entry.type === "group") {
          return { ...entry, entries: filterEntries(entry.entries) };
        }
        if (entry.entries?.length) {
          return normalizeItemEntry({
            ...entry,
            entries: filterEntries(entry.entries),
          });
        }
        return entry;
      });
  }

  persistUserEdit({ entries: filterEntries(config.entries) });
}

export function moveMenuEntry(from: MenuEntryLocation, to: MenuEntryLocation) {
  if (locationsEqual(from, to)) return;

  const entries = cloneEntries(config.entries);
  const fromList = getListAt(entries, from.parentGroupId);
  if (!fromList) return;
  if (from.index < 0 || from.index >= fromList.length) return;

  const [moving] = fromList.splice(from.index, 1);
  if (!moving) return;

  const targetParentId = to.parentGroupId;
  if (
    targetParentId != null &&
    isMenuEntryDescendant(config.entries, moving.id, targetParentId)
  ) {
    return;
  }

  const toList = getListAt(entries, to.parentGroupId);
  if (!toList) return;

  let insertAt = to.index;
  if (from.parentGroupId === to.parentGroupId && from.index < to.index) {
    insertAt -= 1;
  }
  insertAt = Math.max(0, Math.min(insertAt, toList.length));
  toList.splice(insertAt, 0, moving);

  persistUserEdit({ entries });
}

export function reorderMenuEntry(fromIndex: number, toIndex: number) {
  moveMenuEntry(
    { parentGroupId: null, index: fromIndex },
    { parentGroupId: null, index: toIndex },
  );
}

export function updateMenuItem(
  itemId: string,
  patch: Partial<Pick<MenuItem, "label" | "icon">> & {
    groupId?: string | null;
  },
) {
  const found = findItem(itemId);
  if (!found) return;

  const { groupId: nextGroupId, ...itemPatch } = patch;
  const updatedItem: MenuItem = {
    id: found.item.id,
    label: itemPatch.label ?? found.item.label,
    icon: itemPatch.icon ?? found.item.icon,
    ...(found.item.entries?.length ? { entries: found.item.entries } : {}),
  };
  const currentParent = found.location.parentGroupId;

  if (nextGroupId === undefined || nextGroupId === currentParent) {
    function mapEntries(entries: MenuEntry[]): MenuEntry[] {
      return entries.map((entry) => {
        if (entry.type === "item" && entry.id === itemId) {
          return normalizeItemEntry({
            ...updatedItem,
            entries: entry.entries,
          });
        }
        if (entry.type === "group") {
          return { ...entry, entries: mapEntries(entry.entries) };
        }
        if (entry.entries?.length) {
          return { ...entry, entries: mapEntries(entry.entries) };
        }
        return entry;
      });
    }
    persistUserEdit({ entries: mapEntries(config.entries) });
    return;
  }

  if (nextGroupId != null) {
    if (isMenuEntryDescendant(config.entries, itemId, nextGroupId)) return;
    const targetExists =
      findGroupEntry(config.entries, nextGroupId) != null ||
      findItem(nextGroupId) != null;
    if (!targetExists) return;
  }

  const entries = cloneEntries(config.entries);
  const fromList = getListAt(entries, found.location.parentGroupId);
  if (!fromList) return;
  const [removed] = fromList.splice(found.location.index, 1);
  if (!removed || removed.type !== "item") return;

  const toList = getListAt(entries, nextGroupId);
  if (!toList) return;
  toList.push(
    normalizeItemEntry({
      ...updatedItem,
      entries: removed.entries,
    }),
  );

  persistUserEdit({ entries });
}

export function removeMenuItem(itemId: string) {
  if (isProtectedMenuItem(itemId)) return;
  const found = findItem(itemId);
  if (!found) return;
  if (itemHasProtectedChildren(found.item)) return;

  function filterEntries(entries: MenuEntry[]): MenuEntry[] {
    return entries
      .filter((entry) => !(entry.type === "item" && entry.id === itemId))
      .map((entry) => {
        if (entry.type === "group") {
          return { ...entry, entries: filterEntries(entry.entries) };
        }
        if (entry.entries?.length) {
          return normalizeItemEntry({
            ...entry,
            entries: filterEntries(entry.entries),
          });
        }
        return entry;
      });
  }

  persistUserEdit({ entries: filterEntries(config.entries) });
}

export function moveMenuItem(from: MenuItemLocation, to: MenuItemLocation) {
  moveMenuEntry(toMenuEntryLocation(from), toMenuEntryLocation(to));
}

export function reorderMenuItem(
  fromGroupId: string | null,
  fromIndex: number,
  toGroupId: string | null,
  toIndex: number,
) {
  moveMenuEntry(
    { parentGroupId: fromGroupId, index: fromIndex },
    { parentGroupId: toGroupId, index: toIndex },
  );
}

/** Resolve current location of a menu entry by id (for DnD payloads). */
export function getMenuEntryLocation(
  entryId: string,
): MenuEntryLocation | null {
  return findEntryLocation(entryId);
}
