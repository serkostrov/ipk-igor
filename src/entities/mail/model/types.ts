export type MailProvider = "imap";
export type MailAccountStatus = "connected" | "error" | "disconnected";
export type MailFolder = "inbox" | "sent" | "spam";

export type MailAddress = {
  email: string;
  name: string | null;
};

export type MailAccount = {
  id: string;
  provider: MailProvider;
  email: string;
  displayName: string;
  status: MailAccountStatus;
  lastSyncAt: string | null;
  lastError: string | null;
};

export type MailThread = {
  id: string;
  accountId: string;
  folder: MailFolder;
  subject: string;
  snippet: string;
  participants: MailAddress[];
  lastMessageAt: string | null;
  isRead: boolean;
};

export type MailMessage = {
  id: string;
  threadId: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  sentAt: string | null;
  direction: "inbound" | "outbound";
  isRead: boolean;
  rfcMessageId: string | null;
};

export type MailAttachment = {
  id: string;
  messageId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string | null;
};

export type MailCrmLink = {
  id: string;
  threadId: string;
  entityId: string;
  recordId: string;
  label: string;
  matchedEmail: string;
  source: "auto" | "manual";
};

export type MailPresetId = "yandex" | "mailru" | "gmail" | "other";

export type MailPreset = {
  id: MailPresetId;
  label: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
};

export const MAIL_PRESETS: MailPreset[] = [
  {
    id: "yandex",
    label: "Яндекс",
    imapHost: "imap.yandex.ru",
    imapPort: 993,
    smtpHost: "smtp.yandex.ru",
    smtpPort: 465,
  },
  {
    id: "mailru",
    label: "Mail.ru",
    imapHost: "imap.mail.ru",
    imapPort: 993,
    smtpHost: "smtp.mail.ru",
    smtpPort: 465,
  },
  {
    id: "gmail",
    label: "Gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
  },
  {
    id: "other",
    label: "Другой сервер",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
  },
];

export function formatMailAddress(addr: MailAddress): string {
  if (!addr.email) return "";
  return addr.name ? `${addr.name} <${addr.email}>` : addr.email;
}

export function formatMailDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
