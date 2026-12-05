import { supabase, supabaseUrl } from "@/shared/api/supabase";

export type CodexStatus = {
  allowed: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  canCopyToken: boolean;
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

export async function fetchCodexToken(): Promise<string> {
  const { data, error } = await requireClient().rpc("codex_get_token");
  if (error) throw error;
  if (typeof data !== "string" || !data) {
    throw new Error("Не удалось получить токен");
  }
  return data;
}

export async function saveCodexToken(input: string): Promise<void> {
  const value = input.trim().replace(/^Bearer\s+/i, "");
  const token = URL.canParse(value)
    ? new URL(value).searchParams.get("token")
    : value;
  if (!token || !/^ipk_codex_[0-9a-f]{64}$/.test(token)) {
    throw new Error("Проверьте токен или адрес для ChatGPT");
  }
  const { error } = await requireClient().rpc("codex_save_token", {
    p_token: token,
  });
  if (error) throw error;
}

export async function revokeCodexToken(): Promise<void> {
  const { error } = await requireClient().rpc("codex_revoke_token");
  if (error) throw error;
}
