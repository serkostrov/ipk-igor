import type { SupabaseClient } from "npm:@supabase/supabase-js@2.117.2";
import {
  MailError,
  authFailUserMessage,
  imapErrorBlob,
  isAuthFailure,
  isYandexConsumerEmail,
  isYandexHost,
  mailAuthUser,
  normalizeAppPassword,
} from "./http.ts";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IMAP_PORTS = new Set([143, 993]);
const SMTP_PORTS = new Set([25, 465, 587, 2525]);
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal)$/i;
const PRIVATE_IP =
  /^(127\.|10\.|192\.168\.|0\.|169\.254\.|::1$|fc|fd|fe80:|172\.(1[6-9]|2\d|3[0-1])\.)/i;
const MAX_ATTACHMENT = 8 * 1024 * 1024;
const MAX_SEND = 10 * 1024 * 1024;

export type Addr = { email: string; name: string | null };
export type MailFolder = "inbox" | "sent";
export type SyncCursor = {
  imap?: Record<string, { uidValidity: number; lastUid: number }>;
};
export type AccountRow = {
  id: string;
  user_id: string;
  provider: "imap";
  email: string;
  display_name: string;
  status: string;
  sync_cursor: SyncCursor | null;
};
type MailSecret = {
  provider: "imap";
  email: string;
  password: string;
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
};
type NormalizedAttachment = {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
};
type NormalizedMessage = {
  providerMessageId: string;
  rfcMessageId: string | null;
  providerThreadId: string;
  folder: MailFolder;
  from: Addr;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  subject: string;
  text: string;
  html: string;
  sentAt: string;
  isRead: boolean;
  direction: "inbound" | "outbound";
  imapUid: number | null;
  imapMailbox: string | null;
  attachments: NormalizedAttachment[];
};
type SavedThread = { threadId: string; emails: string[] };

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function assertEmail(value: string): string {
  const email = normalizeEmail(value);
  if (!EMAIL_RE.test(email) || email.length > 320) {
    throw new MailError("Укажите корректный адрес почты");
  }
  return email;
}

function parseAddressList(value: string): Addr[] {
  if (!value.trim()) return [];
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of value) {
    if (char === '"') quoted = !quoted;
    if (char === "," && !quoted) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current);
  const result: Addr[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    const wrapped = /^(.*)<([^>]+)>$/.exec(trimmed);
    const email = normalizeEmail(wrapped ? wrapped[2] : trimmed);
    if (!email.includes("@")) continue;
    const name = wrapped ? wrapped[1].replaceAll('"', "").trim() || null : null;
    result.push({ email, name });
  }
  return result;
}

function formatAddress(addr: Addr): string {
  if (!addr.email) return "";
  if (!addr.name) return addr.email;
  return `"${addr.name.replaceAll('"', "")}" <${addr.email}>`;
}

function formatList(list: Addr[]): string {
  return list.map(formatAddress).filter(Boolean).join(", ");
}

async function assertPublicHost(host: string): Promise<void> {
  const normalized = host.trim().toLowerCase();
  if (
    !normalized ||
    PRIVATE_HOST.test(normalized) ||
    normalized.includes(" ")
  ) {
    throw new MailError("Недопустимый адрес сервера");
  }
  if (PRIVATE_IP.test(normalized)) {
    throw new MailError("Недопустимый адрес сервера");
  }
  let records: string[] = [];
  try {
    const a = await Deno.resolveDns(normalized, "A");
    const aaaa = await Deno.resolveDns(normalized, "AAAA").catch(() => []);
    records = [...a, ...aaaa];
  } catch {
    throw new MailError("Не удалось найти почтовый сервер");
  }
  if (
    records.length === 0 ||
    records.some((ip) => PRIVATE_IP.test(ip) || ip === "::1")
  ) {
    throw new MailError("Недопустимый адрес сервера");
  }
}

function assertImapAccount(account: AccountRow): void {
  if (account.provider !== "imap") {
    throw new MailError("Подключите ящик через IMAP");
  }
}

async function writeSecret(
  admin: SupabaseClient,
  accountId: string,
  secret: MailSecret,
) {
  const { error } = await admin.rpc("mail_internal_write_secret", {
    p_account_id: accountId,
    p_secret: JSON.stringify(secret),
  });
  if (error) throw new MailError("Не удалось сохранить доступ к почте");
}

async function readSecret(
  admin: SupabaseClient,
  accountId: string,
): Promise<MailSecret> {
  const { data, error } = await admin.rpc("mail_internal_read_secret", {
    p_account_id: accountId,
  });
  if (error || typeof data !== "string" || !data) {
    throw new MailError("Доступ к почте не найден. Подключите ящик заново");
  }
  const parsed = JSON.parse(data) as MailSecret;
  if (!parsed || parsed.provider !== "imap") {
    throw new MailError("Доступ к почте повреждён. Подключите ящик заново");
  }
  return parsed;
}

async function deleteSecret(admin: SupabaseClient, accountId: string) {
  const { error } = await admin.rpc("mail_internal_delete_secret", {
    p_account_id: accountId,
  });
  if (error) throw new MailError("Не удалось удалить доступ к почте");
}

export async function loadOwnedAccount(
  admin: SupabaseClient,
  userId: string,
  accountId: string,
): Promise<AccountRow> {
  const { data, error } = await admin
    .from("mail_accounts")
    .select("id,user_id,provider,email,display_name,status,sync_cursor")
    .eq("id", accountId)
    .maybeSingle();
  if (error || !data || data.user_id !== userId) {
    throw new MailError("Ящик не найден");
  }
  return data as AccountRow;
}

async function upsertAccount(
  admin: SupabaseClient,
  input: {
    userId: string;
    email: string;
    displayName: string;
  },
): Promise<string> {
  const { data: existing, error } = await admin
    .from("mail_accounts")
    .select("id,provider")
    .eq("user_id", input.userId)
    .ilike("email", input.email)
    .maybeSingle();
  if (error) throw new MailError("Не удалось сохранить ящик");
  if (existing && existing.provider !== "imap") {
    throw new MailError("Этот адрес уже подключён другим способом");
  }
  const now = new Date().toISOString();
  if (existing?.id) {
    const { error: updateError } = await admin
      .from("mail_accounts")
      .update({
        display_name: input.displayName,
        status: "connected",
        last_error: null,
        updated_at: now,
      })
      .eq("id", existing.id);
    if (updateError) throw new MailError("Не удалось обновить ящик");
    return existing.id as string;
  }
  const { data: created, error: insertError } = await admin
    .from("mail_accounts")
    .insert({
      user_id: input.userId,
      provider: "imap",
      email: input.email,
      display_name: input.displayName,
      status: "connected",
    })
    .select("id")
    .single();
  if (insertError || !created?.id) {
    throw new MailError("Не удалось сохранить ящик");
  }
  return created.id as string;
}

type Transport = {
  verify: () => Promise<void>;
  sendMail: (opts: Record<string, unknown>) => Promise<{ messageId?: string }>;
};

async function createTransport(secret: MailSecret): Promise<Transport> {
  const mod = (await import("npm:nodemailer@6.10.1")) as {
    createTransport?: (opts: Record<string, unknown>) => Transport;
    default?: { createTransport: (opts: Record<string, unknown>) => Transport };
  };
  const factory = mod.createTransport ?? mod.default?.createTransport;
  if (!factory) throw new MailError("SMTP-клиент недоступен");
  return factory({
    host: secret.smtp.host,
    port: secret.smtp.port,
    secure: secret.smtp.secure,
    auth: {
      user: mailAuthUser(secret.email),
      pass: normalizeAppPassword(secret.password),
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

type ImapFetched = {
  uid: number;
  source?: Uint8Array;
  flags?: Set<string> | string[];
};
type ImapBox = { path: string; specialUse?: string };
type ImapLock = { release: () => void };
type ImapClient = {
  connect: () => Promise<void>;
  logout: () => Promise<void>;
  close: () => void;
  list: () => Promise<ImapBox[]>;
  mailbox?: { uidValidity?: number; exists?: number };
  getMailboxLock: (path: string) => Promise<ImapLock>;
  search: (
    query: Record<string, unknown>,
    options: { uid: boolean },
  ) => Promise<number[]>;
  fetch: (
    range: string,
    query: Record<string, boolean>,
    options?: { uid: boolean },
  ) => AsyncIterable<ImapFetched>;
  messageFlagsAdd: (
    range: string,
    flags: string[],
    options: { uid: boolean },
  ) => Promise<void>;
};

function mailFailDetail(prefix: string, error: unknown, host = ""): MailError {
  const kind = prefix.includes("SMTP") ? "smtp" : "imap";
  if (isAuthFailure(error)) {
    return new MailError(authFailUserMessage(kind, host));
  }
  const clipped = clip(imapErrorBlob(error), 240);
  // ImapFlow often uses bare "Command failed" for auth NO responses.
  if (/^command failed$/i.test(clipped) && kind === "imap") {
    return new MailError(authFailUserMessage("imap", host));
  }
  return new MailError(clipped ? `${prefix}: ${clipped}` : prefix);
}

function imapClientOptions(secret: MailSecret): Record<string, unknown> {
  const auth: Record<string, unknown> = {
    // Yandex @yandex.ru expects local-part; keep full email for other domains.
    user: mailAuthUser(secret.email),
    pass: normalizeAppPassword(secret.password),
  };
  // Yandex advertises AUTH=PLAIN; force it for stable app-password login.
  if (isYandexHost(secret.imap.host) || isYandexConsumerEmail(secret.email)) {
    auth.loginMethod = "AUTH=PLAIN";
  }
  return {
    host: secret.imap.host,
    port: secret.imap.port,
    secure: secret.imap.secure,
    auth,
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 25000,
  };
}

async function openImap(secret: MailSecret): Promise<ImapClient> {
  const mod = (await import("npm:imapflow@1.0.184")) as {
    ImapFlow?: new (opts: Record<string, unknown>) => ImapClient;
    default?: {
      ImapFlow?: new (opts: Record<string, unknown>) => ImapClient;
    };
  };
  const ImapFlow = mod.ImapFlow ?? mod.default?.ImapFlow;
  if (!ImapFlow) throw new MailError("IMAP-клиент недоступен в runtime");
  const client = new ImapFlow(imapClientOptions(secret));
  await client.connect();
  return client;
}

function imapSecretFromBody(body: Record<string, unknown>): MailSecret {
  const email = assertEmail(text(body.email));
  const password = normalizeAppPassword(text(body.password));
  if (password.length < 1 || password.length > 200) {
    throw new MailError("Укажите пароль приложения");
  }
  const imapHost = text(body.imapHost);
  const smtpHost = text(body.smtpHost);
  const imapPort = asNumber(body.imapPort, 993);
  const smtpPort = asNumber(body.smtpPort, 465);
  if (!imapHost || !smtpHost)
    throw new MailError("Укажите серверы IMAP и SMTP");
  if (!IMAP_PORTS.has(imapPort) || !SMTP_PORTS.has(smtpPort)) {
    throw new MailError("Разрешены порты IMAP 143/993 и SMTP 25/465/587/2525");
  }
  return {
    provider: "imap",
    email,
    password,
    imap: {
      host: imapHost,
      port: imapPort,
      secure: body.imapSecure !== false && imapPort !== 143,
    },
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: body.smtpSecure !== false && smtpPort === 465,
    },
  };
}

export async function connectImap(
  admin: SupabaseClient,
  userId: string,
  body: Record<string, unknown>,
): Promise<{ accountId: string; email: string }> {
  const secret = imapSecretFromBody(body);
  await assertPublicHost(secret.imap.host);
  await assertPublicHost(secret.smtp.host);
  let imap: ImapClient;
  try {
    imap = await openImap(secret);
  } catch (error) {
    throw mailFailDetail(
      "Не удалось подключиться к IMAP",
      error,
      secret.imap.host,
    );
  }
  try {
    await imap.list();
  } catch (error) {
    throw mailFailDetail(
      "Не удалось подключиться к IMAP",
      error,
      secret.imap.host,
    );
  } finally {
    try {
      imap.close();
    } catch {
      /* ignore */
    }
  }
  try {
    const transport = await createTransport(secret);
    await transport.verify();
  } catch (error) {
    throw mailFailDetail(
      "Не удалось подключиться к SMTP",
      error,
      secret.smtp.host,
    );
  }
  const displayName = text(body.displayName) || secret.email;
  const accountId = await upsertAccount(admin, {
    userId,
    email: secret.email,
    displayName,
  });
  await writeSecret(admin, accountId, secret);
  return { accountId, email: secret.email };
}

function decodeB64Url(data: string): Uint8Array {
  const pad = data.length % 4 === 0 ? "" : "=".repeat(4 - (data.length % 4));
  const binary = atob(data.replaceAll("-", "+").replaceAll("_", "/") + pad);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

type ParsedMail = {
  messageId?: string;
  inReplyTo?: string;
  references?: string | string[];
  subject?: string;
  text?: string;
  html?: string | false;
  date?: Date;
  from?: { value?: { address?: string; name?: string }[] };
  to?: { value?: { address?: string; name?: string }[] };
  cc?: { value?: { address?: string; name?: string }[] };
  bcc?: { value?: { address?: string; name?: string }[] };
  attachments?: {
    filename?: string;
    contentType?: string;
    content?: Uint8Array;
    size?: number;
  }[];
};

function parsedAddrs(
  list: { value?: { address?: string; name?: string }[] } | undefined,
): Addr[] {
  return (list?.value ?? [])
    .map((item) => ({
      email: normalizeEmail(item.address ?? ""),
      name: item.name?.trim() || null,
    }))
    .filter((item) => item.email.includes("@"));
}

function threadKey(parsed: ParsedMail, fallback: string): string {
  const references = Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
      ? [parsed.references]
      : [];
  return (
    references[0] ||
    parsed.inReplyTo ||
    parsed.messageId ||
    fallback
  ).slice(0, 500);
}

function isNoConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: string }).code;
  return (
    code === "NoConnection" ||
    /connection not available|connection closed|closed after connect|socket.*closed|read ECONNRESET|write ECONNRESET/i.test(
      error.message,
    )
  );
}

function syncErrorText(error: unknown): string {
  if (isAuthFailure(error)) return "Неверный логин или пароль почты";
  if (isNoConnection(error)) {
    return "Почтовый сервер оборвал соединение. Нажмите «Обновить» ещё раз";
  }
  const clipped = clip(imapErrorBlob(error), 240);
  if (/^command failed$/i.test(clipped)) {
    return "Неверный логин или пароль почты";
  }
  return clipped || "Синхронизация не удалась";
}

function releaseImap(client: ImapClient | null, lock: ImapLock | null) {
  try {
    lock?.release();
  } catch {
    /* Mail.ru / ImapFlow часто бросают NoConnection на release */
  }
  try {
    client?.close();
  } catch {
    /* ignore */
  }
}

async function parseFetchedMail(
  account: AccountRow,
  box: { path: string; folder: MailFolder },
  item: ImapFetched,
  simpleParser: (source: Uint8Array) => Promise<ParsedMail>,
): Promise<NormalizedMessage | null> {
  if (!item.source) return null;
  const source =
    item.source instanceof Uint8Array
      ? item.source
      : new Uint8Array(item.source as ArrayBuffer);
  const parsed = await simpleParser(source);
  const flags =
    item.flags instanceof Set ? item.flags : new Set(item.flags ?? []);
  const from = parsedAddrs(parsed.from)[0] ?? { email: "", name: null };
  const attachments: NormalizedAttachment[] = [];
  for (const file of parsed.attachments ?? []) {
    if (!file.content || file.content.byteLength > MAX_ATTACHMENT) continue;
    if (attachments.length >= 10) break;
    const bytes =
      file.content instanceof Uint8Array
        ? file.content
        : new Uint8Array(file.content as ArrayBuffer);
    attachments.push({
      filename: (file.filename || "file").slice(0, 180),
      contentType: file.contentType || "application/octet-stream",
      bytes,
    });
  }
  const sentByAccount = from.email === account.email || box.folder === "sent";
  return {
    providerMessageId: `imap:${box.path}:${item.uid}`,
    rfcMessageId: parsed.messageId ?? null,
    providerThreadId: threadKey(parsed, `imap:${box.path}:${item.uid}`),
    folder: box.folder,
    from,
    to: parsedAddrs(parsed.to),
    cc: parsedAddrs(parsed.cc),
    bcc: parsedAddrs(parsed.bcc),
    subject: parsed.subject ?? "",
    text: clip(parsed.text ?? "", 200_000),
    html: clip(typeof parsed.html === "string" ? parsed.html : "", 500_000),
    sentAt: (parsed.date ?? new Date()).toISOString(),
    isRead: flags.has("\\Seen"),
    direction: sentByAccount ? "outbound" : "inbound",
    imapUid: item.uid,
    imapMailbox: box.path,
    attachments,
  };
}

function asUidValidity(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asUid(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function pullMailbox(
  account: AccountRow,
  secret: MailSecret,
  box: { path: string; folder: MailFolder },
  cursor: SyncCursor,
  perBox: number,
  simpleParser: (source: Uint8Array) => Promise<ParsedMail>,
  catchUp: boolean,
): Promise<NormalizedMessage[]> {
  let client: ImapClient | null = null;
  let lock: ImapLock | null = null;
  const messages: NormalizedMessage[] = [];
  try {
    client = await openImap(secret);
    lock = await client.getMailboxLock(box.path);
    const validity = asUidValidity(client.mailbox?.uidValidity);
    const exists = Number(client.mailbox?.exists ?? 0);
    const previous = cursor.imap?.[box.path];
    const previousValidity = asUidValidity(previous?.uidValidity);
    const lastUid =
      previous && previousValidity === validity && previousValidity > 0
        ? asUid(previous.lastUid)
        : 0;

    // Первый заход / смена uidValidity / пустой локальный ящик:
    // берём только хвост (не всю историю). Дальше — строго UID > lastUid.
    const needRecent = lastUid <= 0 || catchUp;
    let maxUid = lastUid;
    let fetched = 0;

    if (needRecent) {
      if (exists <= 0) {
        cursor.imap![box.path] = { uidValidity: validity, lastUid: 0 };
        return messages;
      }
      const startSeq = Math.max(1, exists - perBox + 1);
      try {
        for await (const item of client.fetch(`${startSeq}:${exists}`, {
          source: true,
          uid: true,
          flags: true,
        })) {
          const uid = asUid(item.uid);
          maxUid = Math.max(maxUid, uid);
          const normalized = await parseFetchedMail(
            account,
            box,
            item,
            simpleParser,
          );
          if (!normalized) continue;
          messages.push(normalized);
          fetched += 1;
        }
      } catch (error) {
        if (!isNoConnection(error)) throw error;
      }
      // Если FETCH оборвался до UID — хотя бы зафиксируем хвост по sequence.
      if (maxUid <= 0) {
        try {
          for await (const item of client.fetch(String(exists), {
            uid: true,
          })) {
            maxUid = Math.max(maxUid, asUid(item.uid));
          }
        } catch (error) {
          if (!isNoConnection(error)) throw error;
        }
      }
      cursor.imap![box.path] = {
        uidValidity: validity,
        lastUid: Math.max(maxUid, lastUid),
      };
      return messages;
    }

    try {
      for await (const item of client.fetch(
        `${lastUid + 1}:*`,
        { source: true, uid: true, flags: true },
        { uid: true },
      )) {
        const uid = asUid(item.uid);
        // ImapFlow иногда отдаёт overlapping UID на границе.
        if (uid <= lastUid) continue;
        maxUid = Math.max(maxUid, uid);
        const normalized = await parseFetchedMail(
          account,
          box,
          item,
          simpleParser,
        );
        if (!normalized) continue;
        messages.push(normalized);
        fetched += 1;
        if (fetched >= perBox) break;
      }
    } catch (error) {
      // Пустой диапазон или обрыв mid-fetch — не роняем весь sync.
      if (!isNoConnection(error)) throw error;
    }

    cursor.imap![box.path] = {
      uidValidity: validity,
      lastUid: Math.max(maxUid, lastUid),
    };
    return messages;
  } finally {
    releaseImap(client, lock);
  }
}

async function pullImap(
  account: AccountRow,
  secret: MailSecret,
  limit: number,
  catchUp = false,
): Promise<{ messages: NormalizedMessage[]; cursor: SyncCursor }> {
  const { simpleParser } = (await import("npm:mailparser@3.7.4")) as {
    simpleParser: (source: Uint8Array) => Promise<ParsedMail>;
  };
  const cursor: SyncCursor = {
    ...(account.sync_cursor ?? {}),
    imap: { ...(account.sync_cursor?.imap ?? {}) },
  };
  // Нормализуем старые курсоры, где uidValidity мог сохраниться строкой.
  for (const [path, entry] of Object.entries(cursor.imap ?? {})) {
    cursor.imap![path] = {
      uidValidity: asUidValidity(entry.uidValidity),
      lastUid: asUid(entry.lastUid),
    };
  }
  const messages: NormalizedMessage[] = [];
  const selected: { path: string; folder: MailFolder }[] = [
    { path: "INBOX", folder: "inbox" },
  ];

  let listClient: ImapClient | null = null;
  try {
    listClient = await openImap(secret);
    const boxes = await listClient.list();
    const sent = boxes.find(
      (box) => box.specialUse === "\Sent" || /sent|отправлен/i.test(box.path),
    );
    if (sent) selected.push({ path: sent.path, folder: "sent" });
  } catch (error) {
    if (!isNoConnection(error)) throw error;
    // LIST оборвался — всё равно пробуем INBOX отдельной сессией.
  } finally {
    releaseImap(listClient, null);
  }

  const perBox = Math.max(10, Math.floor(limit / selected.length));
  let opened = 0;
  let softError: unknown = null;
  for (const box of selected) {
    try {
      const batch = await pullMailbox(
        account,
        secret,
        box,
        cursor,
        perBox,
        simpleParser,
        catchUp,
      );
      opened += 1;
      messages.push(...batch);
    } catch (error) {
      if (isNoConnection(error)) {
        softError = error;
        continue;
      }
      throw error;
    }
  }

  // Ни одну папку не удалось открыть — это реальная ошибка для UI.
  if (opened === 0 && softError) throw softError;

  return { messages, cursor };
}

function snippetOf(message: NormalizedMessage): string {
  const source = message.text || message.html.replace(/<[^>]+>/g, " ");
  return clip(source.replace(/\s+/g, " ").trim(), 180);
}

function safeFileName(name: string): string {
  const cleaned = name.replace(/[^\w.\-]+/g, "_").replace(/_+/g, "_");
  return (cleaned || "file").slice(0, 80);
}

async function saveMessages(
  admin: SupabaseClient,
  account: AccountRow,
  messages: NormalizedMessage[],
): Promise<SavedThread[]> {
  const groups = new Map<string, NormalizedMessage[]>();
  for (const message of messages) {
    const key = `${message.folder}\u0000${message.providerThreadId}`;
    const list = groups.get(key) ?? [];
    list.push(message);
    groups.set(key, list);
  }
  const saved: SavedThread[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    const latest = group[group.length - 1];
    const participants = new Map<string, Addr>();
    for (const message of group) {
      for (const addr of [message.from, ...message.to, ...message.cc]) {
        if (addr.email) participants.set(addr.email, addr);
      }
    }
    const { data: thread, error } = await admin
      .from("mail_threads")
      .upsert(
        {
          account_id: account.id,
          provider_thread_id: latest.providerThreadId,
          folder: latest.folder,
          subject: clip(latest.subject || "(без темы)", 500),
          snippet: snippetOf(latest),
          participants: [...participants.values()],
          last_message_at: latest.sentAt,
          is_read: group.every((item) => item.isRead),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "account_id,folder,provider_thread_id" },
      )
      .select("id")
      .single();
    if (error || !thread?.id) continue;
    const threadId = thread.id as string;
    for (const message of group) {
      const { data: row, error: messageError } = await admin
        .from("mail_messages")
        .upsert(
          {
            thread_id: threadId,
            account_id: account.id,
            provider_message_id: message.providerMessageId,
            rfc_message_id: message.rfcMessageId,
            from_addr: message.from,
            to_addrs: message.to,
            cc_addrs: message.cc,
            bcc_addrs: message.bcc,
            subject: clip(message.subject, 500),
            body_text: message.text,
            body_html: message.html,
            sent_at: message.sentAt,
            direction: message.direction,
            is_read: message.isRead,
            imap_uid: message.imapUid,
            imap_mailbox: message.imapMailbox,
          },
          { onConflict: "account_id,provider_message_id" },
        )
        .select("id")
        .single();
      if (messageError || !row?.id) continue;
      if (message.attachments.length === 0) continue;
      const messageId = row.id as string;
      await admin.from("mail_attachments").delete().eq("message_id", messageId);
      for (const [index, file] of message.attachments.entries()) {
        const path = `${account.user_id}/${account.id}/${messageId}/${index}-${safeFileName(file.filename)}`;
        const uploaded = await admin.storage
          .from("mail-attachments")
          .upload(path, file.bytes, {
            contentType: file.contentType,
            upsert: true,
          });
        await admin.from("mail_attachments").insert({
          message_id: messageId,
          account_id: account.id,
          filename: file.filename,
          content_type: file.contentType,
          size_bytes: file.bytes.byteLength,
          storage_path: uploaded.error ? null : path,
        });
      }
    }
    const { count } = await admin
      .from("mail_messages")
      .select("id", { count: "exact", head: true })
      .eq("thread_id", threadId)
      .eq("is_read", false);
    await admin
      .from("mail_threads")
      .update({ is_read: (count ?? 0) === 0 })
      .eq("id", threadId);
    const emails = [...participants.keys()].filter(
      (item) => item !== account.email,
    );
    saved.push({ threadId, emails });
  }
  return saved;
}

async function linkSaved(admin: SupabaseClient, saved: SavedThread[]) {
  const emails = [...new Set(saved.flatMap((item) => item.emails))].slice(
    0,
    50,
  );
  const threadIds = saved.map((item) => item.threadId);
  if (emails.length === 0 || threadIds.length === 0) return;
  const { data, error } = await admin.rpc("mail_internal_match_emails", {
    p_emails: emails,
  });
  if (error || !Array.isArray(data)) return;
  await admin
    .from("mail_crm_links")
    .delete()
    .in("thread_id", threadIds)
    .eq("source", "auto");
  const rows = [];
  for (const thread of saved) {
    const set = new Set(thread.emails);
    for (const match of data) {
      if (!match || typeof match !== "object") continue;
      const row = match as {
        entityId?: string;
        recordId?: string;
        email?: string;
        label?: string;
      };
      if (!row.entityId || !row.recordId || !row.email || !set.has(row.email)) {
        continue;
      }
      rows.push({
        thread_id: thread.threadId,
        entity_id: row.entityId,
        record_id: row.recordId,
        label: row.label ?? "",
        matched_email: row.email,
        source: "auto",
      });
    }
  }
  if (rows.length > 0) {
    await admin.from("mail_crm_links").upsert(rows, {
      onConflict: "thread_id,entity_id,record_id",
      ignoreDuplicates: true,
    });
  }
}

async function pruneAccount(admin: SupabaseClient, accountId: string) {
  const { data } = await admin.rpc("mail_internal_prune", {
    p_account_id: accountId,
  });
  const paths = Array.isArray(data)
    ? data.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      )
    : [];
  if (paths.length > 0) {
    await admin.storage.from("mail-attachments").remove(paths);
  }
}

async function noteSync(
  admin: SupabaseClient,
  accountId: string,
  message: string | null,
) {
  await admin
    .from("mail_accounts")
    .update({
      status: message && isAuthFailure(message) ? "error" : "connected",
      last_error: message ? clip(message, 500) : null,
      last_sync_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", accountId);
}

export async function syncAccount(
  admin: SupabaseClient,
  account: AccountRow,
  limit: number,
) {
  if (account.status === "disconnected") {
    throw new MailError("Ящик отключён");
  }
  assertImapAccount(account);
  try {
    const secret = await readSecret(admin, account.id);
    const { count } = await admin
      .from("mail_messages")
      .select("id", { count: "exact", head: true })
      .eq("account_id", account.id);
    // Если локально пусто (например всё удалили) — один раз добираем хвост.
    const catchUp = (count ?? 0) === 0;
    const pulled = await pullImap(account, secret, limit, catchUp);
    const saved = await saveMessages(admin, account, pulled.messages);
    await linkSaved(admin, saved);
    await pruneAccount(admin, account.id);
    await admin
      .from("mail_accounts")
      .update({
        sync_cursor: pulled.cursor,
        status: "connected",
        last_error: null,
        last_sync_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", account.id);
  } catch (error) {
    const message = syncErrorText(error);
    await noteSync(admin, account.id, message);
    throw new MailError(message);
  }
}

export async function syncDue(admin: SupabaseClient) {
  const cutoff = new Date(Date.now() - 8 * 60 * 1000).toISOString();
  const { data: stale } = await admin
    .from("mail_accounts")
    .select("id,user_id,provider,email,display_name,status,sync_cursor")
    .eq("status", "connected")
    .eq("provider", "imap")
    .lt("last_sync_at", cutoff)
    .limit(8);
  const { data: fresh } = await admin
    .from("mail_accounts")
    .select("id,user_id,provider,email,display_name,status,sync_cursor")
    .eq("status", "connected")
    .eq("provider", "imap")
    .is("last_sync_at", null)
    .limit(8);
  const seen = new Set<string>();
  const accounts = [...(fresh ?? []), ...(stale ?? [])]
    .filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    })
    .slice(0, 8) as AccountRow[];
  for (const account of accounts) {
    try {
      await syncAccount(admin, account, 40);
    } catch {
      // The account row already stores last_error.
    }
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

type OutboundFile = {
  filename: string;
  contentType: string;
  contentBase64: string;
};

function parseFiles(value: unknown): OutboundFile[] {
  if (!Array.isArray(value)) return [];
  const files: OutboundFile[] = [];
  let total = 0;
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const contentBase64 = text(row.contentBase64).replace(/\s/g, "");
    if (!contentBase64) continue;
    const size = Math.ceil((contentBase64.length * 3) / 4);
    total += size;
    if (total > MAX_SEND) throw new MailError("Вложения больше 10 МБ");
    files.push({
      filename: text(row.filename).slice(0, 180) || "file",
      contentType: text(row.contentType) || "application/octet-stream",
      contentBase64,
    });
    if (files.length >= 10) break;
  }
  return files;
}

async function assertSendRate(admin: SupabaseClient, accountId: string) {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await admin
    .from("mail_messages")
    .select("id", { count: "exact", head: true })
    .eq("account_id", accountId)
    .eq("direction", "outbound")
    .gte("created_at", since);
  if ((count ?? 0) >= 30) {
    throw new MailError("Слишком много писем за час. Попробуйте позже");
  }
  const { data } = await admin
    .from("mail_messages")
    .select("created_at")
    .eq("account_id", accountId)
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const created = data?.created_at ? Date.parse(data.created_at as string) : 0;
  if (created && Date.now() - created < 2000) {
    throw new MailError("Подождите пару секунд перед следующей отправкой");
  }
}

export async function sendAccountMail(
  admin: SupabaseClient,
  account: AccountRow,
  body: Record<string, unknown>,
) {
  if (account.status !== "connected") {
    throw new MailError("Ящик не подключён. Переподключите его");
  }
  assertImapAccount(account);
  const to = parseAddressList(text(body.to));
  const cc = parseAddressList(text(body.cc));
  const bcc = parseAddressList(text(body.bcc));
  if (to.length === 0) throw new MailError("Укажите получателя");
  const subject = clip(text(body.subject), 500);
  const plain = clip(text(body.text), 200_000);
  if (!plain && !subject) throw new MailError("Напишите текст или тему письма");
  const files = parseFiles(body.attachments);
  const replyTo = text(body.replyToRfcMessageId);
  await assertSendRate(admin, account.id);
  const secret = await readSecret(admin, account.id);
  const from: Addr = {
    email: account.email,
    name: account.display_name || null,
  };
  const transport = await createTransport(secret);
  const sent = await transport.sendMail({
    from: formatAddress(from),
    to: formatList(to),
    cc: formatList(cc) || undefined,
    bcc: formatList(bcc) || undefined,
    subject,
    text: plain,
    html: `<div>${escapeHtml(plain).replaceAll("\n", "<br>")}</div>`,
    inReplyTo: replyTo || undefined,
    references: replyTo || undefined,
    attachments: files.map((file) => ({
      filename: file.filename,
      content: file.contentBase64,
      encoding: "base64",
      contentType: file.contentType,
    })),
  });
  const rfcMessageId = sent.messageId || `<${crypto.randomUUID()}@mail.local>`;
  const providerMessageId = `smtp:${rfcMessageId}`;
  const providerThreadId = replyTo || rfcMessageId;

  const message: NormalizedMessage = {
    providerMessageId,
    rfcMessageId,
    providerThreadId,
    folder: "sent",
    from,
    to,
    cc,
    bcc,
    subject,
    text: plain,
    html: `<div>${escapeHtml(plain).replaceAll("\n", "<br>")}</div>`,
    sentAt: new Date().toISOString(),
    isRead: true,
    direction: "outbound",
    imapUid: null,
    imapMailbox: null,
    attachments: files.map((file) => ({
      filename: file.filename,
      contentType: file.contentType,
      bytes: decodeB64Url(
        file.contentBase64.replaceAll("+", "-").replaceAll("/", "_"),
      ),
    })),
  };
  await saveMessages(admin, account, [message]);
  const saved = [
    { threadId: "", emails: [...to, ...cc, ...bcc].map((item) => item.email) },
  ];
  const threads = await admin
    .from("mail_threads")
    .select("id")
    .eq("account_id", account.id)
    .eq("folder", "sent")
    .eq("provider_thread_id", providerThreadId)
    .maybeSingle();
  if (threads.data?.id) {
    saved[0].threadId = threads.data.id as string;
    await linkSaved(admin, saved);
  }
}

export async function markMessageRead(
  admin: SupabaseClient,
  account: AccountRow,
  messageId: string,
) {
  assertImapAccount(account);
  const { data, error } = await admin
    .from("mail_messages")
    .select("id,thread_id,provider_message_id,imap_uid,imap_mailbox")
    .eq("id", messageId)
    .eq("account_id", account.id)
    .maybeSingle();
  if (error || !data) throw new MailError("Письмо не найдено");
  const secret = await readSecret(admin, account.id);
  if (data.imap_uid && data.imap_mailbox) {
    const client = await openImap(secret);
    let lock: ImapLock | null = null;
    try {
      lock = await client.getMailboxLock(data.imap_mailbox as string);
      await client.messageFlagsAdd(String(data.imap_uid), ["\\Seen"], {
        uid: true,
      });
    } finally {
      try {
        lock?.release();
      } catch {
        /* ignore */
      }
      try {
        client.close();
      } catch {
        /* ignore */
      }
    }
  }
  await admin
    .from("mail_messages")
    .update({ is_read: true })
    .eq("id", messageId);
  const { count } = await admin
    .from("mail_messages")
    .select("id", { count: "exact", head: true })
    .eq("thread_id", data.thread_id)
    .eq("is_read", false);
  await admin
    .from("mail_threads")
    .update({ is_read: (count ?? 0) === 0 })
    .eq("id", data.thread_id);
}

export async function deleteThreads(
  admin: SupabaseClient,
  account: AccountRow,
  threadIds: string[],
) {
  const ids = [
    ...new Set(
      threadIds.filter((id) => typeof id === "string" && id.length > 0),
    ),
  ].slice(0, 100);
  if (ids.length === 0) throw new MailError("Не указаны письма");

  const { data: threads, error } = await admin
    .from("mail_threads")
    .select("id")
    .eq("account_id", account.id)
    .in("id", ids);
  if (error) throw new MailError("Не удалось удалить письма");
  const ownedIds = (threads ?? []).map((row) => row.id as string);
  if (ownedIds.length === 0) throw new MailError("Письма не найдены");

  const { data: messages } = await admin
    .from("mail_messages")
    .select("id")
    .eq("account_id", account.id)
    .in("thread_id", ownedIds);
  const messageIds = (messages ?? [])
    .map((row) => row.id as string)
    .filter(Boolean);

  if (messageIds.length > 0) {
    const { data: files } = await admin
      .from("mail_attachments")
      .select("storage_path")
      .eq("account_id", account.id)
      .in("message_id", messageIds);
    const paths = (files ?? [])
      .map((row) => row.storage_path as string | null)
      .filter((path): path is string => Boolean(path));
    if (paths.length > 0) {
      await admin.storage.from("mail-attachments").remove(paths);
    }
  }

  const { error: deleteError } = await admin
    .from("mail_threads")
    .delete()
    .eq("account_id", account.id)
    .in("id", ownedIds);
  if (deleteError) throw new MailError("Не удалось удалить письма");
}

export async function deleteThread(
  admin: SupabaseClient,
  account: AccountRow,
  threadId: string,
) {
  await deleteThreads(admin, account, [threadId]);
}

export async function disconnectAccount(
  admin: SupabaseClient,
  account: AccountRow,
  purge: boolean,
) {
  await deleteSecret(admin, account.id);
  if (purge) {
    const { data: files } = await admin
      .from("mail_attachments")
      .select("storage_path")
      .eq("account_id", account.id);
    const paths = (files ?? [])
      .map((row) => row.storage_path as string | null)
      .filter((path): path is string => Boolean(path));
    if (paths.length > 0) {
      await admin.storage.from("mail-attachments").remove(paths);
    }
    const { error } = await admin
      .from("mail_accounts")
      .delete()
      .eq("id", account.id);
    if (error) throw new MailError("Не удалось удалить ящик");
    return;
  }
  const { error } = await admin
    .from("mail_accounts")
    .update({
      status: "disconnected",
      last_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", account.id);
  if (error) throw new MailError("Не удалось отключить ящик");
}
