import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";

/**
 * Broken config reference reported by `payment_calendar_settings_validate`:
 * - `entity`: a bound entity id no longer exists in `entities`
 * - `field`: a bound field id no longer exists on its entity
 * - `record`: a bound `planArticles` record id no longer exists in `entity_records`
 */
export type PaymentCalendarSettingsServerIssue = {
  path: string;
  ref: string;
  kind: "entity" | "field" | "record";
};

/** Server-side validation of `contract_payment_settings`. Empty means clean. */
export async function validatePaymentCalendarSettingsServer(): Promise<
  PaymentCalendarSettingsServerIssue[]
> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc(
    "payment_calendar_settings_validate",
  );
  if (error) throw error;
  return (data ?? []) as PaymentCalendarSettingsServerIssue[];
}
