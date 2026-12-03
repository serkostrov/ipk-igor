import { supabase, supabaseUrl } from "@/shared/api/supabase";

type PilotStatus = { enabled: boolean; expiresAt: string | null };
type IssuedToken = { token: string; expiresAt: string };

export const codexMcpUrl = supabaseUrl
  ? `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/codex-mcp`
  : "";

function requireClient() {
  if (!supabase) throw new Error("Supabase не настроен");
  return supabase;
}

export async function fetchCodexPilotStatus(): Promise<PilotStatus> {
  const { data, error } = await requireClient().rpc("codex_pilot_status");
  if (error) throw error;
  return data as PilotStatus;
}

export async function issueCodexPilotToken(): Promise<IssuedToken> {
  const { data, error } = await requireClient().rpc("codex_pilot_issue_token");
  if (error) throw error;
  return data as IssuedToken;
}

export async function revokeCodexPilotToken(): Promise<void> {
  const { error } = await requireClient().rpc("codex_pilot_revoke_token");
  if (error) throw error;
}
