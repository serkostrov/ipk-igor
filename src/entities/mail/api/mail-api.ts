import { FunctionsHttpError } from "@supabase/supabase-js";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type {
  MailAccount,
  MailAccountStatus,
  MailAddress,
  MailAttachment,
  MailCrmLink,
  MailFolder,
  MailMessage,
  MailProvider,
  MailThread,
} from "../model/types";

export type ImapConnectInput = {
  email: string;
  password: string;
  displayName?: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
};

export type SendMailInput = {
  accountId: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  replyToRfcMessageId?: string;
  attachments?: {
    filename: string;
    contentType: string;
    contentBase64: string;
  }[];
};

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase не настроен");
  }
  return supabase;
}

async function readFunctionsError(error: unknown): Promise<string | null> {
  if (!(error instanceof FunctionsHttpError)) return null;
  try {
    const payload = (await error.context.json()) as {
      error?: unknown;
      msg?: unknown;
      message?: unknown;
    };
    const raw = [payload.error, payload.msg, payload.message]
      .find(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
      ?.trim();
    if (!raw) return null;
    if (/entrypoint|InvalidWorkerCreation|worker boot/i.test(raw)) {
      return "Почтовая функция не выложена на сервер. Смонтируйте supabase/functions/mail в Dokploy.";
    }
    return raw;
  } catch {
    return null;
  }
}

async function invokeMail(body: Record<string, unknown>) {
  const client = requireClient();
  const { data, error } = await client.functions.invoke<{
    error?: string;
    ok?: boolean;
    accountId?: string;
    email?: string;
    service?: string;
    fetched?: number;
    saved?: number;
  }>("mail", { body });
  if (error) {
    const detailed = await readFunctionsError(error);
    const fallback = error.message || "Почтовая функция не ответила";
    if (
      /non-2xx|FunctionsHttpError|Failed to send/i.test(fallback) &&
      !detailed
    ) {
      throw new Error(
        "Почтовый сервер не ответил. Проверьте деплой функции mail в Dokploy.",
      );
    }
    throw new Error(detailed || fallback);
  }
  if (data?.error) throw new Error(data.error);
  return data ?? {};
}

function asAddr(value: unknown): MailAddress {
  if (!value || typeof value !== "object") return { email: "", name: null };
  const row = value as { email?: unknown; name?: unknown };
  return {
    email: typeof row.email === "string" ? row.email : "",
    name: typeof row.name === "string" && row.name ? row.name : null,
  };
}

function asAddrs(value: unknown): MailAddress[] {
  return Array.isArray(value) ? value.map(asAddr) : [];
}

function asStatus(value: unknown): MailAccountStatus {
  if (value === "error" || value === "disconnected") return value;
  return "connected";
}

function asFolder(value: unknown): MailFolder {
  if (value === "sent" || value === "spam") return value;
  return "inbox";
}

export async function fetchMailAccounts(): Promise<MailAccount[]> {
  const client = requireClient();
  const { data, error } = await client
    .from("mail_accounts")
    .select("id,provider,email,display_name,status,last_sync_at,last_error")
    .eq("provider", "imap")
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message || "Не удалось загрузить ящики");
  return (data ?? []).map((row) => ({
    id: row.id as string,
    provider: "imap" satisfies MailProvider,
    email: (row.email as string) ?? "",
    displayName: (row.display_name as string) || (row.email as string) || "",
    status: asStatus(row.status),
    lastSyncAt: (row.last_sync_at as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
  }));
}

export async function fetchMailThreads(
  accountId: string,
  folder: MailFolder,
): Promise<MailThread[]> {
  const client = requireClient();
  const { data, error } = await client
    .from("mail_threads")
    .select(
      "id,account_id,folder,subject,snippet,participants,last_message_at,is_read",
    )
    .eq("account_id", accountId)
    .eq("folder", folder)
    .order("last_message_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message || "Не удалось загрузить письма");
  return (data ?? []).map((row) => ({
    id: row.id as string,
    accountId: row.account_id as string,
    folder: asFolder(row.folder),
    subject: (row.subject as string) || "(без темы)",
    snippet: (row.snippet as string) ?? "",
    participants: asAddrs(row.participants),
    lastMessageAt: (row.last_message_at as string | null) ?? null,
    isRead: row.is_read === true,
  }));
}

export async function fetchMailThread(threadId: string): Promise<{
  messages: MailMessage[];
  attachments: MailAttachment[];
  links: MailCrmLink[];
}> {
  const client = requireClient();
  const [messagesResult, linksResult] = await Promise.all([
    client
      .from("mail_messages")
      .select(
        "id,thread_id,from_addr,to_addrs,cc_addrs,subject,body_text,body_html,sent_at,direction,is_read,rfc_message_id",
      )
      .eq("thread_id", threadId)
      .order("sent_at", { ascending: true }),
    client
      .from("mail_crm_links")
      .select("id,thread_id,entity_id,record_id,label,matched_email,source")
      .eq("thread_id", threadId),
  ]);
  if (messagesResult.error) {
    throw new Error(
      messagesResult.error.message || "Не удалось открыть письмо",
    );
  }
  const messages = (messagesResult.data ?? []).map((row) => ({
    id: row.id as string,
    threadId: row.thread_id as string,
    from: asAddr(row.from_addr),
    to: asAddrs(row.to_addrs),
    cc: asAddrs(row.cc_addrs),
    subject: (row.subject as string) || "(без темы)",
    bodyText: (row.body_text as string) ?? "",
    bodyHtml: (row.body_html as string) ?? "",
    sentAt: (row.sent_at as string | null) ?? null,
    direction:
      row.direction === "outbound"
        ? ("outbound" as const)
        : ("inbound" as const),
    isRead: row.is_read === true,
    rfcMessageId: (row.rfc_message_id as string | null) ?? null,
  }));
  const ids = messages.map((message) => message.id);
  let attachments: MailAttachment[] = [];
  if (ids.length > 0) {
    const { data, error } = await client
      .from("mail_attachments")
      .select("id,message_id,filename,content_type,size_bytes,storage_path")
      .in("message_id", ids);
    if (error)
      throw new Error(error.message || "Не удалось загрузить вложения");
    attachments = (data ?? []).map((row) => ({
      id: row.id as string,
      messageId: row.message_id as string,
      filename: (row.filename as string) || "file",
      contentType: (row.content_type as string) || "application/octet-stream",
      sizeBytes: Number(row.size_bytes) || 0,
      storagePath: (row.storage_path as string | null) ?? null,
    }));
  }
  const links = linksResult.error
    ? []
    : (linksResult.data ?? []).map((row) => ({
        id: row.id as string,
        threadId: row.thread_id as string,
        entityId: row.entity_id as string,
        recordId: row.record_id as string,
        label: (row.label as string) || (row.record_id as string),
        matchedEmail: (row.matched_email as string) ?? "",
        source: row.source === "auto" ? ("auto" as const) : ("manual" as const),
      }));
  return { messages, attachments, links };
}

export async function mailAttachmentUrl(path: string): Promise<string> {
  const client = requireClient();
  const { data, error } = await client.storage
    .from("mail-attachments")
    .createSignedUrl(path, 60 * 10);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || "Не удалось открыть вложение");
  }
  return data.signedUrl;
}

export async function connectImapAccount(input: ImapConnectInput) {
  return invokeMail({ action: "connectImap", ...input });
}

export async function syncMailAccount(
  accountId: string,
): Promise<{ fetched: number; saved: number }> {
  const result = await invokeMail({ action: "sync", accountId });
  const fetched =
    result && typeof result === "object" && "fetched" in result
      ? Number((result as { fetched?: unknown }).fetched)
      : 0;
  const saved =
    result && typeof result === "object" && "saved" in result
      ? Number((result as { saved?: unknown }).saved)
      : 0;
  return {
    fetched: Number.isFinite(fetched) ? fetched : 0,
    saved: Number.isFinite(saved) ? saved : 0,
  };
}

export async function markMailRead(accountId: string, messageId: string) {
  await invokeMail({ action: "markRead", accountId, messageId });
}

export async function deleteMailThread(accountId: string, threadId: string) {
  await invokeMail({ action: "deleteThread", accountId, threadId });
}

export async function deleteMailThreads(
  accountId: string,
  threadIds: string[],
) {
  await invokeMail({ action: "deleteThreads", accountId, threadIds });
}

export async function sendMail(input: SendMailInput) {
  await invokeMail({ action: "send", ...input });
}

export async function disconnectMailAccount(accountId: string, purge: boolean) {
  await invokeMail({ action: "disconnect", accountId, purge });
}

export async function linkMailRecord(input: {
  threadId: string;
  entityId: string;
  recordId: string;
  label: string;
  matchedEmail?: string;
}) {
  const client = requireClient();
  const { error } = await client.from("mail_crm_links").insert({
    thread_id: input.threadId,
    entity_id: input.entityId,
    record_id: input.recordId,
    label: input.label,
    matched_email: input.matchedEmail ?? "",
    source: "manual",
  });
  if (error) throw new Error(error.message || "Не удалось привязать запись");
}

export async function unlinkMailRecord(linkId: string) {
  const client = requireClient();
  const { error } = await client
    .from("mail_crm_links")
    .delete()
    .eq("id", linkId);
  if (error) throw new Error(error.message || "Не удалось убрать привязку");
}
