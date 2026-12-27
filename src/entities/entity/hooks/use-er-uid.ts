import { useSessionUser } from "@/entities/session";
import { isSupabaseConfigured } from "@/shared/api/supabase";

/** Constant key root in offline mode (02-contracts.md §6). */
export const ER_OFFLINE_UID = "offline";
export const ER_DISABLED_KEY = ["er", "none"] as const;

export function useErUid(): string | null {
  const user = useSessionUser();
  if (!isSupabaseConfigured) return ER_OFFLINE_UID;
  return user?.id ?? null;
}
