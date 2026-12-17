import {
  createClient,
  type SupabaseClient,
} from "https://esm.sh/@supabase/supabase-js@2.49.1";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-mail-cron-secret",
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export function handleOptions(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  return null;
}

export class MailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailError";
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Ошибка почты";
}

export function adminClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key =
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
    Deno.env.get("SUPABASE_SECRET_KEY") ??
    "";
  if (!url || !key) throw new MailError("Сервер почты не настроен");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function requireUser(
  req: Request,
): Promise<{ id: string } | Response> {
  const header = req.headers.get("Authorization");
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!header || !url || !anon)
    return json({ error: "Нужна авторизация" }, 401);
  const client = createClient(url, anon, {
    global: { headers: { Authorization: header } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return json({ error: "Нужна авторизация" }, 401);
  return { id: data.user.id };
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    return body as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** App passwords are often pasted with spaces/dashes from provider UIs. */
export function normalizeAppPassword(value: string): string {
  return value.replace(/[\s-]+/g, "");
}

export function isYandexHost(host: string): boolean {
  return (
    /(^|\.)yandex\.(ru|com|by|kz|uz)$/i.test(host.trim()) ||
    /(^|\.)ya\.ru$/i.test(host.trim())
  );
}

/** Consumer Yandex mailboxes authenticate with the local-part, not full email. */
export function isYandexConsumerEmail(email: string): boolean {
  return /@(yandex\.(ru|com|by|kz|uz)|ya\.ru)$/i.test(email.trim());
}

/**
 * Auth username for IMAP/SMTP.
 * Official Yandex rule: for login@yandex.ru use "login" (part before @).
 * Custom / org domains keep the full address.
 */
export function mailAuthUser(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!isYandexConsumerEmail(normalized)) return normalized;
  const at = normalized.indexOf("@");
  return at > 0 ? normalized.slice(0, at) : normalized;
}

/**
 * ImapFlow sets message to bare "Command failed" and puts the real reason on
 * responseText / serverResponseCode / authenticationFailed.
 */
export function imapErrorBlob(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (typeof error !== "object") return String(error);
  const err = error as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof err.responseText === "string" && err.responseText.trim()) {
    parts.push(err.responseText.trim());
  }
  if (typeof err.response === "string" && err.response.trim()) {
    parts.push(err.response.trim());
  }
  if (typeof err.serverResponseCode === "string" && err.serverResponseCode) {
    parts.push(err.serverResponseCode);
  }
  if (error instanceof Error && error.message.trim()) {
    parts.push(error.message.trim());
  }
  if (parts.length === 0) parts.push(String(error));
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function isAuthFailure(errorOrMessage: unknown): boolean {
  if (errorOrMessage && typeof errorOrMessage === "object") {
    const err = errorOrMessage as Record<string, unknown>;
    if (err.authenticationFailed === true) return true;
    if (
      typeof err.serverResponseCode === "string" &&
      /AUTHENTICATIONFAILED/i.test(err.serverResponseCode)
    ) {
      return true;
    }
  }
  const message =
    typeof errorOrMessage === "string"
      ? errorOrMessage
      : imapErrorBlob(errorOrMessage);
  return /invalid_grant|invalid credentials|authenticationfailed|unauthorized|invalid login|неверн|парол|login failed|imap is disabled|authentication failed/i.test(
    message,
  );
}

export function authFailUserMessage(kind: "imap" | "smtp", host = ""): string {
  if (kind === "smtp") return "Неверный логин или пароль SMTP";
  if (isYandexHost(host)) {
    return "Неверный логин или пароль. В Яндекс Почте включите IMAP и «Пароли приложений», создайте пароль типа «Почта» и введите его сюда. Новый пароль может начать действовать через несколько часов";
  }
  return "Неверный логин или пароль почты";
}
