-- Папка «Спам» в почте CRM: письма из IMAP Junk/Spam хранятся отдельно от входящих.

alter table public.mail_threads
  drop constraint if exists mail_threads_folder_check;

alter table public.mail_threads
  add constraint mail_threads_folder_check
  check (folder in ('inbox', 'sent', 'spam'));
