import { registerErInvalidationRule } from "@/entities/entity";
import type { DdsSettings } from "../model/dds-settings";

/** The DDS config table: a change re-reads every DDS read. */
export const DDS_SETTINGS_TABLE = "dds_settings";

/**
 * react-query keys of the DDS reads (refactoring plan, stream C, module keys).
 * Everything under `all(uid)` is re-read when a bound record or the config
 * changes; only what goes to the server is in a key.
 */
export const ddsKeys = {
  all: (uid: string | null) => ["dds", uid] as const,
  registry: (uid: string | null, hash: string) =>
    ["dds", uid, "registry", hash] as const,
  group: (uid: string | null, recordId: string) =>
    ["dds", uid, "group", recordId] as const,
  balances: (uid: string | null, hash: string) =>
    ["dds", uid, "balances", hash] as const,
  timeline: (uid: string | null, hash: string) =>
    ["dds", uid, "timeline", hash] as const,
  hidden: (uid: string | null) => ["dds", uid, "hidden"] as const,
  report: (uid: string | null, hash: string) =>
    ["dds", uid, "report", hash] as const,
  dashboard: (uid: string | null) => ["dds", uid, "dashboard"] as const,
};

/**
 * react-query keys of the OPIU reads. The OPIU is built from the DDS config
 * (operations, articles, acts), so its rules live here.
 */
export const opiuKeys = {
  all: (uid: string | null) => ["opiu", uid] as const,
  slices: (uid: string | null) => ["opiu", uid, "slices"] as const,
};

/**
 * What a screen reads: the register (and the report, balances, hidden
 * operations), the dashboard, or the OPIU.
 */
export type DdsSourceScope = "register" | "dashboard" | "opiu";

/**
 * Entities whose records the reads of a scope are built from. A config saved
 * before a slot existed lacks it, hence the optional reads.
 */
export function ddsSourceEntityIds(
  settings: DdsSettings | null,
  scope: DdsSourceScope = "register",
): string[] {
  if (!settings) return [];
  const ids =
    scope === "opiu"
      ? [
          settings.operations.entityId,
          settings.articles.entityId,
          settings.legalEntities.entityId,
          settings.acts?.entityId ?? null,
        ]
      : [
          settings.operations.entityId,
          settings.articles.entityId,
          settings.wallets.entityId,
          settings.legalEntities.entityId,
          settings.projects.entityId,
          settings.safes?.entityId ?? null,
          ...(scope === "dashboard"
            ? [
                settings.plannedReceipts?.entityId ?? null,
                settings.plannedOutflows?.entityId ?? null,
              ]
            : []),
        ];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
}

type DdsKeyRoot = (uid: string | null) => readonly unknown[];

/**
 * The keys a change of each bound entity re-reads: the register's entities
 * re-read every DDS read (the dashboard included), the planned payments only
 * the dashboard, and the OPIU's entities the OPIU.
 */
function ddsRuleRoots(settings: DdsSettings | null): Map<string, DdsKeyRoot[]> {
  const roots = new Map<string, DdsKeyRoot[]>();
  const add = (ids: readonly string[], root: DdsKeyRoot) => {
    for (const id of ids) roots.set(id, [...(roots.get(id) ?? []), root]);
  };
  const register = ddsSourceEntityIds(settings, "register");
  add(register, ddsKeys.all);
  add(
    ddsSourceEntityIds(settings, "dashboard").filter(
      (id) => !register.includes(id),
    ),
    ddsKeys.dashboard,
  );
  add(ddsSourceEntityIds(settings, "opiu"), opiuKeys.all);
  return roots;
}

registerErInvalidationRule({
  table: DDS_SETTINGS_TABLE,
  keys: ({ authUserId }) => [
    [...ddsKeys.all(authUserId)],
    [...opiuKeys.all(authUserId)],
  ],
});

/** Entity ids known only once the settings are read. */
let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/**
 * Bind the DDS and OPIU reads to the records of the bound entities. Called
 * whenever the settings are read or saved; the same binding is registered
 * once.
 */
export function registerDdsInvalidationRules(
  settings: DdsSettings | null,
): void {
  const roots = [...ddsRuleRoots(settings)].sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const signature = JSON.stringify(
    roots.map(([id, list]) => [id, list.map((root) => root(null))]),
  );
  if (signature === registered.signature) return;
  for (const unregister of registered.unregister) unregister();
  registered = {
    signature,
    unregister: roots.map(([entityId, list]) =>
      registerErInvalidationRule({
        entityId,
        keys: ({ authUserId }) => list.map((root) => [...root(authUserId)]),
      }),
    ),
  };
}
