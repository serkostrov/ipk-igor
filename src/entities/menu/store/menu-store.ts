import { fetchMenuDocument, saveMenuConfig } from "../api/menu-config-api";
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
import {
  pruneManagedMenuEntries,
  syncManagedMenuEntries,
} from "../lib/sync-managed-menu-entries";

export type MenuStatus = "idle" | "loading" | "ready" | "error";

type Listener = () => void;

/** Authoritative menu document. Only user edits and explicit remote merges write here. */
let storedConfig: MenuConfig = { entries: [] };
/** Sidebar tree: stored document plus in-memory system/entity overlays. Never persisted as-is. */
let config: MenuConfig = { entries: [] };
let status: MenuStatus = "loading";
let errorMessage: string | null = null;
let initPromise: Promise<void> | null = null;

/**
 * Remote writes are allowed only after a successful load of an existing
 * document. A failed fetch or a missing row must never overwrite production
 * menu with local defaults / flattened entity sync.
 */
let allowRemotePersist = false;

/** `app_documents.updated_at` for the last document we know matches the DB. */
let confirmedUpdatedAt: string | null = null;

/** Latest entity sync requested before menu hydration finished. */
let pendingEntitySync: Array<{ id: string; label: string }> | null = null;

/** Last catalog passed to entity sync, reapplied after a remote menu reload. */
let lastEntitySync: Array<{ id: string; label: string }> | null = null;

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
/** Serialize remote writes so optimistic `updated_at` checks stay monotonic. */
let saveQueue: Promise<void> = Promise.resolve();
let menuSaveRunning = false;

function overlayDisplay(base: MenuConfig): MenuConfig {
  const stripped = stripLegacyReportMenuEntries(base);
  let next = ensureSystemMenuItems(stripped.config);
  if (lastEntitySync && lastEntitySync.length > 0) {
    const synced = syncManagedMenuEntries(
      next.entries,
      lastEntitySync,
      isEntityLinkedMenuItem,
      false,
    );
    next = { entries: synced.entries };
  }
  return next;
}

function publishDisplay(options?: { bumpPersistGeneration?: boolean }) {
  config = overlayDisplay(storedConfig);
  // Overlay refresh must not cancel an in-flight user save.
  if (options?.bumpPersistGeneration !== false) {
    persistGeneration += 1;
  }
  notify();
  return { config, generation: persistGeneration };
}

function applyStoredConfig(
  next: MenuConfig,
  options?: { bumpPersistGeneration?: boolean },
) {
  const stripped = stripLegacyReportMenuEntries(next);
  storedConfig = stripped.config;
  const published = publishDisplay(options);
  return { ...published, changed: stripped.changed };
}

/** Local-only tree for failed loads. Never becomes the persisted document. */
function applyLocalConfig(
  next: MenuConfig,
  options?: { bumpPersistGeneration?: boolean },
) {
  return applyStoredConfig(next, options);
}

function scheduleRemoteSave(_snapshot: MenuConfig, generation: number) {
  if (!isSupabaseConfigured || !allowRemotePersist) return;

  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    saveQueue = saveQueue
      .catch(() => undefined)
      .then(async () => {
        // A newer local apply landed while we waited — drop this write.
        if (generation !== persistGeneration) return;
        // Read expected stamp and payload only after prior saves finished.
        const expectedUpdatedAt = confirmedUpdatedAt;
        // Persist the stored document, never the in-memory entity/system overlay.
        const payload = storedConfig;
        menuSaveRunning = true;
        try {
          const updatedAt = await saveMenuConfig(payload, {
            expectedUpdatedAt,
          });
          if (generation !== persistGeneration) return;
          confirmedUpdatedAt = updatedAt;
        } catch (error: unknown) {
          if (generation !== persistGeneration) return;
          const message =
            error instanceof Error
              ? error.message
              : "Не удалось сохранить меню";
          console.error("[menu] save failed", error);
          setStatus("error", message);
          // Conflict / failed write — reload authoritative document so the next
          // edit does not keep pushing a rejected stale tree.
          menuSaveRunning = false;
          void reloadMenuFromRemote();
        } finally {
          menuSaveRunning = false;
        }
      });
  }, 400);
}

/** Apply config; write to DB only when remote persist is allowed. */
function persist(next: MenuConfig) {
  const applied = applyStoredConfig(next);
  scheduleRemoteSave(storedConfig, applied.generation);
}

/**
 * User-driven edit. Writes only after a successful load of the existing
 * document and a known `updated_at`. A failed load must not unlock upserts.
 */
function persistUserEdit(next: MenuConfig) {
  if (!confirmedUpdatedAt) {
    applyStoredConfig(next);
    return;
  }
  allowRemotePersist = true;
  persist(next);
}

function flushPendingEntitySync() {
  if (!pendingEntitySync) return;
  const pending = pendingEntitySync;
  pendingEntitySync = null;
  syncEntityMenuItems(pending);
}

function menuSaveInFlight() {
  return persistTimer != null || menuSaveRunning;
}

async function reloadMenuFromRemote() {
  if (!isSupabaseConfigured) return;
  if (menuSaveInFlight()) return;
  try {
    const document = await fetchMenuDocument();
    if (!document) return;
    if (menuSaveInFlight()) return;
    if (document.updatedAt === confirmedUpdatedAt) return;
    confirmedUpdatedAt = document.updatedAt;
    allowRemotePersist = true;
    applyStoredConfig(document.config);
    if (lastEntitySync) syncEntityMenuItems(lastEntitySync);
    if (status === "error") setStatus("ready");
  } catch (error: unknown) {
    console.error("[menu] reload failed", error);
  }
}

/**
 * Pull the stored menu after another client saved it.
 * Read-only: never writes `app_documents`.
 */
export function refreshMenuConfig() {
  return reloadMenuFromRemote();
}

/**
 * Remove an entity-linked item on the latest remote document, then save.
 * Never prune against a stale in-memory tree (that used to flatten folders).
 */
function pruneEntityMenuOnRemote(entityId: string) {
  if (!isSupabaseConfigured || !allowRemotePersist) return;
  const generationAtStart = persistGeneration;

  saveQueue = saveQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        const document = await fetchMenuDocument();
        if (!document) return;

        const pruned = pruneManagedMenuEntries(
          document.config.entries,
          (itemId) => itemId === entityId,
        );
        if (!pruned.changed) {
          confirmedUpdatedAt = document.updatedAt;
          return;
        }

        // A newer local user edit landed while we fetched — do not clobber it.
        // Local UI already dropped the entity item; the next user save will
        // persist that. Avoid writing an older remote snapshot over the edit.
        if (generationAtStart !== persistGeneration) return;

        const next = { entries: pruned.entries };
        const applied = applyStoredConfig(next);
        const updatedAt = await saveMenuConfig(storedConfig, {
          expectedUpdatedAt: document.updatedAt,
        });
        if (applied.generation === persistGeneration) {
          confirmedUpdatedAt = updatedAt;
        }
      } catch (error: unknown) {
        console.error("[menu] remote entity prune failed", error);
      }
    });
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
    confirmedUpdatedAt = null;

    try {
      const document = await withTimeout(
        fetchMenuDocument(),
        12_000,
        "menu config",
      );
      if (document) {
        // Existing document — safe to write back (legacy strip / user edits).
        allowRemotePersist = true;
        confirmedUpdatedAt = document.updatedAt;
        const stripped = stripLegacyReportMenuEntries(document.config);
        if (stripped.changed) {
          persist(stripped.config);
        } else {
          applyStoredConfig(stripped.config);
        }
      } else {
        // Missing / unparsable document: show defaults in UI only. Never seed
        // app_documents from entity sync on a failed or empty read — that is
        // how production folders/icons got wiped.
        allowRemotePersist = false;
        confirmedUpdatedAt = null;
        applyLocalConfig(cloneDefaultMenuConfig());
      }
      setStatus("ready");
      flushPendingEntitySync();
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Не удалось загрузить меню";
      console.error("[menu] load failed", error);
      // Local fallback for UI only — never push defaults over a failed load.
      allowRemotePersist = false;
      confirmedUpdatedAt = null;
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
 * Sync entity-linked menu items in memory only.
 *
 * Must never upsert the whole menu to `app_documents`: every client holds a
 * potentially stale tree, and a label rename / structure refresh would
 * overwrite another user's folders, order, and icons (production regression).
 *
 * Adds missing items only. Existing labels, icons, and placement stay.
 * Does not remove items. Use `removeEntityLinkedMenuItem` when an entity
 * is deleted. Partial catalogs must never prune.
 */
export function syncEntityMenuItems(
  entities: Array<{ id: string; label: string }>,
) {
  lastEntitySync = entities;
  if (status !== "ready" && status !== "error") {
    pendingEntitySync = entities;
    return;
  }
  publishDisplay({ bumpPersistGeneration: false });
}

/**
 * Remove one entity-linked menu item after the entity is deleted.
 * Nested children are promoted so folders stay intact.
 * Remote write is merged onto the latest document, not a stale local copy.
 */
export function removeEntityLinkedMenuItem(entityId: string) {
  const id = entityId.trim();
  if (!id || !isEntityLinkedMenuItem(id)) return;

  const synced = pruneManagedMenuEntries(
    storedConfig.entries,
    (itemId) => itemId === id,
  );
  if (synced.changed) {
    applyStoredConfig(
      { entries: synced.entries },
      { bumpPersistGeneration: false },
    );
  }
  void pruneEntityMenuOnRemote(id);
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
