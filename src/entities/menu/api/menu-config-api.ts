import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { assertClientCurrent } from "@/shared/lib/app-build-version";
import type { MenuConfig } from "../model/types";
import { parseMenuConfig } from "../lib/parse-menu-config";

const MENU_DOCUMENT_KEY = "menu";

export type MenuDocument = {
  config: MenuConfig;
  updatedAt: string;
};

export async function fetchMenuDocument(): Promise<MenuDocument | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const { data, error } = await supabase
    .from("app_documents")
    .select("value, updated_at")
    .eq("key", MENU_DOCUMENT_KEY)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  const config = parseMenuConfig(data.value);
  if (!config) return null;

  return {
    config,
    updatedAt:
      typeof data.updated_at === "string"
        ? data.updated_at
        : new Date().toISOString(),
  };
}

export async function fetchMenuConfig(): Promise<MenuConfig | null> {
  const document = await fetchMenuDocument();
  return document?.config ?? null;
}

/**
 * Upsert menu document. When `expectedUpdatedAt` is set, the write is rejected
 * if another client already changed the row (optimistic concurrency).
 */
export async function saveMenuConfig(
  config: MenuConfig,
  options?: { expectedUpdatedAt?: string | null },
): Promise<string> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const now = new Date().toISOString();
  const expectedUpdatedAt = options?.expectedUpdatedAt;

  if (expectedUpdatedAt) {
    const { data, error } = await supabase
      .from("app_documents")
      .update({
        value: config,
        updated_at: now,
      })
      .eq("key", MENU_DOCUMENT_KEY)
      .eq("updated_at", expectedUpdatedAt)
      .select("updated_at")
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      throw new Error(
        "Меню уже изменено в другом месте. Обновите страницу и повторите.",
      );
    }
    return typeof data.updated_at === "string" ? data.updated_at : now;
  }

  const { error } = await supabase.from("app_documents").upsert(
    {
      key: MENU_DOCUMENT_KEY,
      value: config,
      updated_at: now,
    },
    { onConflict: "key" },
  );

  if (error) throw error;
  return now;
}
