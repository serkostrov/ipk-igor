import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  emptyUserEntityBrowseFilterPrefs,
  normalizeHiddenFilterFieldIds,
  type UserEntityBrowseFilterPrefs,
} from "../model/types";

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  return supabase;
}

function mapRow(row: Record<string, unknown>): UserEntityBrowseFilterPrefs {
  return {
    entityId: typeof row.entity_id === "string" ? row.entity_id : "",
    hiddenFilterFieldIds: normalizeHiddenFilterFieldIds(
      row.hidden_filter_field_ids,
    ),
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

/** Load browse-filter prefs for the signed-in user + entity. */
export async function fetchUserEntityBrowseFilterPrefs(
  entityId: string,
): Promise<UserEntityBrowseFilterPrefs> {
  const id = entityId.trim();
  if (!id) return emptyUserEntityBrowseFilterPrefs("");
  if (!isSupabaseConfigured || !supabase) {
    return emptyUserEntityBrowseFilterPrefs(id);
  }

  const client = requireClient();
  const {
    data: { user },
    error: userError,
  } = await client.auth.getUser();
  if (userError) throw userError;
  if (!user?.id) return emptyUserEntityBrowseFilterPrefs(id);

  const { data, error } = await client
    .from("user_entity_browse_filter_prefs")
    .select("entity_id, hidden_filter_field_ids, updated_at")
    .eq("user_id", user.id)
    .eq("entity_id", id)
    .maybeSingle();

  if (error) {
    if (error.code === "42P01" || /does not exist/i.test(error.message)) {
      console.warn(
        "[user-prefs] user_entity_browse_filter_prefs missing",
        error,
      );
      return emptyUserEntityBrowseFilterPrefs(id);
    }
    throw error;
  }

  if (!data) return emptyUserEntityBrowseFilterPrefs(id);
  return mapRow(data as Record<string, unknown>);
}

/** Upsert hidden browse-filter field ids for the signed-in user. */
export async function saveUserEntityBrowseFilterPrefs(input: {
  entityId: string;
  hiddenFilterFieldIds: readonly string[];
}): Promise<UserEntityBrowseFilterPrefs> {
  const entityId = input.entityId.trim();
  if (!entityId) {
    throw new Error("entityId is required");
  }
  const hiddenFilterFieldIds = normalizeHiddenFilterFieldIds([
    ...input.hiddenFilterFieldIds,
  ]);

  if (!isSupabaseConfigured || !supabase) {
    return {
      entityId,
      hiddenFilterFieldIds,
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
    throw new Error("Нужно войти, чтобы сохранить фильтры");
  }

  const updatedAt = new Date().toISOString();
  const { data, error } = await client
    .from("user_entity_browse_filter_prefs")
    .upsert(
      {
        user_id: user.id,
        entity_id: entityId,
        hidden_filter_field_ids: hiddenFilterFieldIds,
        updated_at: updatedAt,
      },
      { onConflict: "user_id,entity_id" },
    )
    .select("entity_id, hidden_filter_field_ids, updated_at")
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    return { entityId, hiddenFilterFieldIds, updatedAt };
  }
  return mapRow(data as Record<string, unknown>);
}
