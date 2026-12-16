import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { assertClientCurrent } from "@/shared/lib/app-build-version";
import { parseWorkCalendarConfig } from "../lib/parse-work-calendar-config";
import type { WorkCalendarConfig } from "../model/types";

const WORK_CALENDAR_DOCUMENT_KEY = "work-calendar";

export async function fetchWorkCalendarConfig(): Promise<WorkCalendarConfig | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const { data, error } = await supabase
    .from("app_documents")
    .select("value")
    .eq("key", WORK_CALENDAR_DOCUMENT_KEY)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  return parseWorkCalendarConfig(data.value);
}

export async function saveWorkCalendarConfig(
  config: WorkCalendarConfig,
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const { error } = await supabase.from("app_documents").upsert(
    {
      key: WORK_CALENDAR_DOCUMENT_KEY,
      value: config,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );

  if (error) throw error;
}
