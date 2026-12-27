import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  blankScheduleSettings,
  normalizeScheduleSettings,
  type ScheduleSettingsConfig,
} from "../model/settings";

const SETTINGS_ID = "default";

export type ScheduleSettingsIssue = {
  path: string;
  kind: string;
  ref?: string;
};

export async function fetchScheduleSettings(): Promise<ScheduleSettingsConfig> {
  if (!isSupabaseConfigured || !supabase) return blankScheduleSettings();
  const { data, error } = await supabase
    .from("schedule_settings")
    .select("config")
    .eq("id", SETTINGS_ID)
    .maybeSingle();
  if (error) throw error;
  return normalizeScheduleSettings(data?.config ?? null);
}

export async function saveScheduleSettings(
  config: ScheduleSettingsConfig,
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { error } = await supabase.from("schedule_settings").upsert(
    {
      id: SETTINGS_ID,
      config: config as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw error;
}

export async function validateScheduleSettings(): Promise<
  ScheduleSettingsIssue[]
> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc("schedule_settings_validate");
  if (error) throw error;
  return (data ?? []) as ScheduleSettingsIssue[];
}
