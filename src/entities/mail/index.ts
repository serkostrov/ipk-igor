export type {
  MailAccount,
  MailAccountStatus,
  MailAddress,
  MailAttachment,
  MailCrmLink,
  MailFolder,
  MailMessage,
  MailPreset,
  MailPresetId,
  MailProvider,
  MailThread,
} from "./model/types";
export { MAIL_PRESETS, formatMailAddress, formatMailDate } from "./model/types";
export { sanitizeMailHtml } from "./lib/sanitize-mail-html";
export {
  connectImapAccount,
  deleteMailThread,
  deleteMailThreads,
  disconnectMailAccount,
  fetchMailAccounts,
  fetchMailThread,
  fetchMailThreads,
  linkMailRecord,
  mailAttachmentUrl,
  markMailRead,
  sendMail,
  syncMailAccount,
  unlinkMailRecord,
} from "./api/mail-api";
export type { ImapConnectInput, SendMailInput } from "./api/mail-api";
export {
  useMailAccounts,
  useMailThread,
  useMailThreads,
} from "./hooks/use-mail";
