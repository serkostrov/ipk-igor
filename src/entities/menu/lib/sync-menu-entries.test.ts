/**
 * Guard: entity menu sync must not prune placement on partial catalogs.
 * Callers must also keep sync local-only (no app_documents upsert) — a stale
 * in-memory tree written back to production wiped folders/icons.
 * Run: npx --yes vite-node src/entities/menu/lib/sync-menu-entries.test.ts
 */

import type { MenuEntry } from "../model/types";
import {
  pruneManagedMenuEntries,
  syncManagedMenuEntries,
} from "./sync-managed-menu-entries";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const isEntity = (id: string) => id.startsWith("entity-");

{
  const tree: MenuEntry[] = [
    {
      type: "group",
      id: "group-pbk",
      title: "ПБК",
      icon: "folder",
      entries: [
        {
          type: "item",
          id: "entity-deals",
          label: "Сделки",
          icon: "handshake",
        },
        {
          type: "item",
          id: "entity-contracts",
          label: "Договоры",
          icon: "clipboard",
        },
      ],
    },
  ];

  // Partial catalog (only deals loaded) must NOT strip contracts from the group.
  const synced = syncManagedMenuEntries(
    tree,
    [{ id: "entity-deals", label: "Сделки" }],
    isEntity,
    false,
  );
  assert(!synced.changed, "partial add-only sync should not change tree");
  assert(
    synced.entries[0]?.type === "group" &&
      synced.entries[0].entries.length === 2,
    "group children must stay",
  );
  assert(
    synced.entries[0]?.type === "group" &&
      synced.entries[0].entries[1]?.type === "item" &&
      synced.entries[0].entries[1].icon === "clipboard",
    "icons must stay",
  );
}

{
  const tree: MenuEntry[] = [
    {
      type: "group",
      id: "group-pbk",
      title: "ПБК",
      icon: "folder",
      entries: [
        {
          type: "item",
          id: "entity-deals",
          label: "Сделки",
          icon: "handshake",
        },
      ],
    },
  ];
  const pruned = pruneManagedMenuEntries(tree, (id) => id === "entity-deals");
  assert(pruned.changed, "explicit prune removes the entity item");
  assert(
    pruned.entries[0]?.type === "group" &&
      pruned.entries[0].entries.length === 0,
    "group remains empty after targeted prune",
  );
}

{
  const synced = syncManagedMenuEntries(
    [],
    [{ id: "entity-new", label: "Новая" }],
    isEntity,
    false,
  );
  assert(synced.changed && synced.entries.length === 1, "new root item");
  assert(
    synced.entries[0]?.type === "item" &&
      synced.entries[0].icon === "circle-help",
    "new item uses default icon",
  );
}

console.log("sync-menu-entries.test.ts: ok");
