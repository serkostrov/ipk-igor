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
};

/**
 * Entities whose records the register and the report are built from: the
 * operations and the catalogs they show by name.
 */
export function ddsSourceEntityIds(settings: DdsSettings | null): string[] {
  if (!settings) return [];
  const ids = [
    settings.operations.entityId,
    settings.articles.entityId,
    settings.wallets.entityId,
    settings.legalEntities.entityId,
    settings.projects.entityId,
    settings.safes?.entityId ?? null,
  ];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))].sort();
}

registerErInvalidationRule({
  table: DDS_SETTINGS_TABLE,
  keys: ({ authUserId }) => [[...ddsKeys.all(authUserId)]],
});

/** Entity ids known only once the settings are read. */
let registered: { signature: string; unregister: (() => void)[] } = {
  signature: "",
  unregister: [],
};

/**
 * Bind the DDS reads to the records of the bound entities. Called whenever
 * the settings are read or saved; the same binding is registered once.
 */
export function registerDdsInvalidationRules(
  settings: DdsSettings | null,
): void {
  const ids = ddsSourceEntityIds(settings);
  const signature = ids.join("\n");
  if (signature === registered.signature) return;
  for (const unregister of registered.unregister) unregister();
  registered = {
    signature,
    unregister: ids.map((entityId) =>
      registerErInvalidationRule({
        entityId,
        keys: ({ authUserId }) => [[...ddsKeys.all(authUserId)]],
      }),
    ),
  };
}
