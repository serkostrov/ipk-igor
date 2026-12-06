import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  emptyUserEntityTablePrefs,
  normalizeHiddenColumnIds,
  type UserEntityTablePrefs,
} from "../model/types";

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  return supabase;
}

function mapRow(row: Record<string, unknown>): UserEntityTablePrefs {
  return {
    entityId: typeof row.entity_id === "string" ? row.entity_id : "",
    hiddenColumnIds: normalizeHiddenColumnIds(row.hidden_column_ids),
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

/** Load prefs for the signed-in user + entity. Missing row → empty prefs. */
export async function fetchUserEntityTablePrefs(
  entityId: string,
): Promise<UserEntityTablePrefs> {
  const id = entityId.trim();
  if (!id) return emptyUserEntityTablePrefs("");
  if (!isSupabaseConfigured || !supabase) {
    return emptyUserEntityTablePrefs(id);
  }

  const client = requireClient();
  const {
    data: { user },
    error: userError,
  } = await client.auth.getUser();
  if (userError) throw userError;
  if (!user?.id) return emptyUserEntityTablePrefs(id);

  const { data, error } = await client
    .from("user_entity_table_prefs")
    .select("entity_id, hidden_column_ids, updated_at")
    .eq("user_id", user.id)
    .eq("entity_id", id)
    .maybeSingle();

  if (error) {
    // Table may not be migrated yet — treat as no prefs.
    if (error.code === "42P01" || /does not exist/i.test(error.message)) {
      console.warn("[user-prefs] user_entity_table_prefs missing", error);
      return emptyUserEntityTablePrefs(id);
    }
    throw error;
  }

  if (!data) return emptyUserEntityTablePrefs(id);
  return mapRow(data as Record<string, unknown>);
}

/** Upsert hidden column ids for the signed-in user (DB-first). */
export async function saveUserEntityTablePrefs(input: {
  entityId: string;
  hiddenColumnIds: readonly string[];
}): Promise<UserEntityTablePrefs> {
  const entityId = input.entityId.trim();
  if (!entityId) {
    throw new Error("entityId is required");
  }
  const hiddenColumnIds = normalizeHiddenColumnIds([...input.hiddenColumnIds]);

  if (!isSupabaseConfigured || !supabase) {
    return {
      entityId,
      hiddenColumnIds,
      updatedAt: new Date().toISOString(),
    };
  }

  const client = requireClient();
  const {
    data: { user },
    error: userError,
  } = await client.auth.getUser();
  if (userError) throw userError;
  if (!user?.id) {
    throw new Error("Нужно войти, чтобы сохранить колонки");
  }

  const updatedAt = new Date().toISOString();
  const { data, error } = await client
    .from("user_entity_table_prefs")
    .upsert(
      {
        user_id: user.id,
        entity_id: entityId,
        hidden_column_ids: hiddenColumnIds,
        updated_at: updatedAt,
      },
      { onConflict: "user_id,entity_id" },
    )
    .select("entity_id, hidden_column_ids, updated_at")
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    return { entityId, hiddenColumnIds, updatedAt };
  }
  return mapRow(data as Record<string, unknown>);
}
