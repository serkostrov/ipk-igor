-- Drop leftover Google OAuth mail pieces if an earlier revision was applied.

delete from public.mail_accounts where provider = 'google';

alter table public.mail_accounts drop constraint if exists mail_accounts_provider_check;
alter table public.mail_accounts
  add constraint mail_accounts_provider_check check (provider = 'imap');

drop function if exists public.mail_internal_oauth_begin(uuid, text);
drop function if exists public.mail_internal_oauth_consume(text);
drop table if exists private.mail_oauth_states;
