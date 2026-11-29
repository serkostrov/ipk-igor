import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type { DdsSettings } from "../model/dds-settings";

/** Singleton row id for the DDS dashboard config. */
const SETTINGS_ID = "default";

/**
 * One broken config reference reported by `dds_settings_validate`: a mapped
 * entity that no longer exists (`entity`), or a mapped article RECORD that was
 * deleted (`record`, from the `articles.kinds` mapping).
 */
export type DdsSettingsIssue = {
  path: string;
  ref: string;
  kind: "entity" | "record";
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
    .from("dds_settings")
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

/** Persist the DDS config (admin). */
export async function saveDdsSettings(config: DdsSettings): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { error } = await supabase.from("dds_settings").upsert(
    {
      id: SETTINGS_ID,
      config: config as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw error;
}
