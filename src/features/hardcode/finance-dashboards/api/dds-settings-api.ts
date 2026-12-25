import { invalidateErTable } from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type { DdsSettings } from "../model/dds-settings";
import { DDS_SETTINGS_TABLE, registerDdsInvalidationRules } from "./dds-query";

/** Singleton row id for the DDS dashboard config. */
const SETTINGS_ID = "default";

/**
 * One broken config reference reported by `dds_settings_validate`: a mapped
 * entity that no longer exists (`entity`), a mapped article RECORD that was
 * deleted (`record`, from the `articles.kinds` mapping), a field a slot
 * points at that is gone (`field`), a flag slot pointing at a field that is
 * not boolean (`type`, `ref` is the field's real type), or an option of a
 * list field that is gone (`option`).
 */
export type DdsSettingsIssue = {
  path: string;
  ref: string;
  kind: "entity" | "record" | "field" | "type" | "option";
};

/** Config references (entities) that no longer exist. Empty — clean. */
export async function validateDdsSettings(): Promise<DdsSettingsIssue[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc("dds_settings_validate");
  if (error) throw error;
  return (data ?? []) as DdsSettingsIssue[];
}

/** Read the stored DDS config (null when unset / Supabase off). */
export async function fetchDdsSettings(): Promise<DdsSettings | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase
    .from(DDS_SETTINGS_TABLE)
    .select("config")
    .eq("id", SETTINGS_ID)
    .maybeSingle();
  if (error) throw error;
  const config = (data?.config ?? null) as Partial<DdsSettings> | null;
  // The seeded row holds `{}` until an admin saves — treat an empty/malformed
  // config as "not set" so the editor starts from a blank form.
  if (!config || typeof config !== "object" || !config.operations) {
    return null;
  }
  return config as DdsSettings;
}

let settingsRequest: Promise<DdsSettings | null> | null = null;
/** What the request settled to; `undefined` — it has not settled yet. */
let settingsLoaded: DdsSettings | null | undefined;

/**
 * The DDS mapping, loaded once per app run — pages only need it to know
 * whether they are bound to DDS. A save replaces the cached copy.
 */
export function loadDdsSettings(): Promise<DdsSettings | null> {
  settingsRequest ??= fetchDdsSettings()
    .then((settings) => {
      settingsLoaded = settings;
      registerDdsInvalidationRules(settings);
      return settings;
    })
    .catch((error: unknown) => {
      settingsRequest = null;
      throw error;
    });
  return settingsRequest;
}

/**
 * The settings a read has already settled to in this app run, without
 * waiting for it; `undefined` — no read has settled yet (see `loadDdsSettings`).
 * Lets a page decide synchronously what it shows instead of guessing first.
 */
export function readLoadedDdsSettings(): DdsSettings | null | undefined {
  return settingsLoaded;
}

/** Persist the DDS config (admin). */
export async function saveDdsSettings(config: DdsSettings): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { error } = await supabase.from(DDS_SETTINGS_TABLE).upsert(
    {
      id: SETTINGS_ID,
      config: config as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw error;
  settingsLoaded = config;
  settingsRequest = Promise.resolve(config);
  registerDdsInvalidationRules(config);
  invalidateErTable(DDS_SETTINGS_TABLE);
}
