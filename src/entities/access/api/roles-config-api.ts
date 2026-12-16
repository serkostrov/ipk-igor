import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { assertClientCurrent } from "@/shared/lib/app-build-version";
import type { Role, RolesConfig } from "../model/types";
import { parseRolesConfig, toRolesDocument } from "../lib/parse-roles-config";

export const ROLES_DOCUMENT_KEY = "roles";

export type ApplyRolesImportRpcPayload = {
  syncMode: "merge" | "replace";
  roles: Role[];
  removedRoleIds: string[];
};

export type ApplyRolesImportRpcResult = {
  appliedRoles: number;
  deletedRoles: number;
  totalRoles: number;
  config: RolesConfig;
};

/**
 * Apply a roles import plan atomically via SQL RPC (`apply_roles_import`).
 * Locks `app_documents(key='roles')` for update and protects system roles.
 */
export async function applyRolesImportRpc(
  payload: ApplyRolesImportRpcPayload,
): Promise<ApplyRolesImportRpcResult> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const { data, error } = await supabase.rpc("apply_roles_import", {
    p_payload: payload,
  });
  if (error) throw error;

  const raw = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const asCount = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const parsed = parseRolesConfig({ roles: raw.roles });

  return {
    appliedRoles: asCount(raw.appliedRoles, payload.roles.length),
    deletedRoles: asCount(raw.deletedRoles, 0),
    totalRoles: asCount(raw.totalRoles, parsed.roles.length),
    config: parsed,
  };
}

export async function fetchRolesConfig(): Promise<RolesConfig | null> {
  if (!isSupabaseConfigured || !supabase) return null;

  const { data, error } = await supabase
    .from("app_documents")
    .select("value")
    .eq("key", ROLES_DOCUMENT_KEY)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  return parseRolesConfig(data.value);
}

export async function saveRolesConfig(config: RolesConfig): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }

  await assertClientCurrent();

  const { error } = await supabase.from("app_documents").upsert(
    {
      key: ROLES_DOCUMENT_KEY,
      value: toRolesDocument(config),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" },
  );

  if (error) throw error;
}
