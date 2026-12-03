import { supabase, supabaseUrl } from "@/shared/api/supabase";

export type CodexStatus = {
  allowed: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
};
type IssuedToken = { token: string; expiresAt: string };

export const codexMcpUrl = supabaseUrl
  ? `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/codex-mcp`
  : "";

function requireClient() {
  if (!supabase) throw new Error("Supabase не настроен");
  return supabase;
}

export async function fetchCodexStatus(): Promise<CodexStatus> {
  const { data, error } = await requireClient().rpc("codex_status");
  if (error) throw error;
  return data as CodexStatus;
}

export async function issueCodexToken(): Promise<IssuedToken> {
  const { data, error } = await requireClient().rpc("codex_issue_token");
  if (error) throw error;
  return data as IssuedToken;
}

export async function revokeCodexToken(): Promise<void> {
  const { error } = await requireClient().rpc("codex_revoke_token");
  if (error) throw error;
}
