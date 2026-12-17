-- Personal mailboxes via IMAP/SMTP.
-- Secrets live in Vault. Clients can read their own mail rows, never credentials.

create schema if not exists private;
create schema if not exists vault;
create extension if not exists supabase_vault with schema vault;

-- ─── Accounts and mail ─────────────────────────────────────────────────────

create table if not exists public.mail_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider = 'imap'),
  email text not null,
  display_name text not null default '',
  status text not null default 'connected'
    check (status in ('connected', 'error', 'disconnected')),
  last_sync_at timestamptz,
  last_error text,
  sync_cursor jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists mail_accounts_user_email_uidx
  on public.mail_accounts (user_id, lower(email));

create index if not exists mail_accounts_status_sync_idx
  on public.mail_accounts (status, last_sync_at);

create table if not exists public.mail_threads (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.mail_accounts (id) on delete cascade,
  provider_thread_id text not null,
  folder text not null check (folder in ('inbox', 'sent')),
  subject text not null default '',
  snippet text not null default '',
  participants jsonb not null default '[]'::jsonb,
  last_message_at timestamptz,
  is_read boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.mail_threads
  drop constraint if exists mail_threads_provider_key;
alter table public.mail_threads
  add constraint mail_threads_provider_key
  unique (account_id, folder, provider_thread_id);

create index if not exists mail_threads_list_idx
  on public.mail_threads (account_id, folder, last_message_at desc);

create table if not exists public.mail_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.mail_threads (id) on delete cascade,
  account_id uuid not null references public.mail_accounts (id) on delete cascade,
  provider_message_id text not null,
  rfc_message_id text,
  from_addr jsonb not null default '{}'::jsonb,
  to_addrs jsonb not null default '[]'::jsonb,
  cc_addrs jsonb not null default '[]'::jsonb,
  bcc_addrs jsonb not null default '[]'::jsonb,
  subject text not null default '',
  body_text text not null default '',
  body_html text not null default '',
  sent_at timestamptz,
  direction text not null check (direction in ('inbound', 'outbound')),
  is_read boolean not null default false,
  imap_uid bigint,
  imap_mailbox text,
  created_at timestamptz not null default now()
);

alter table public.mail_messages
  drop constraint if exists mail_messages_provider_key;
alter table public.mail_messages
  add constraint mail_messages_provider_key
  unique (account_id, provider_message_id);

create index if not exists mail_messages_thread_idx
  on public.mail_messages (thread_id, sent_at);

create index if not exists mail_messages_outbound_idx
  on public.mail_messages (account_id, direction, created_at desc);

create table if not exists public.mail_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.mail_messages (id) on delete cascade,
  account_id uuid not null references public.mail_accounts (id) on delete cascade,
  filename text not null,
  content_type text not null default 'application/octet-stream',
  size_bytes integer not null default 0,
  storage_path text
);

create index if not exists mail_attachments_message_idx
  on public.mail_attachments (message_id);

create table if not exists public.mail_crm_links (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.mail_threads (id) on delete cascade,
  message_id uuid references public.mail_messages (id) on delete set null,
  entity_id text not null,
  record_id text not null,
  label text not null default '',
  matched_email text not null default '',
  source text not null default 'manual' check (source in ('auto', 'manual')),
  created_at timestamptz not null default now()
);

alter table public.mail_crm_links
  drop constraint if exists mail_crm_links_thread_record_key;
alter table public.mail_crm_links
  add constraint mail_crm_links_thread_record_key
  unique (thread_id, entity_id, record_id);

create index if not exists mail_crm_links_thread_idx
  on public.mail_crm_links (thread_id);

-- ─── Secrets ───────────────────────────────────────────────────────────────

create table if not exists private.mail_credentials (
  account_id uuid primary key references public.mail_accounts (id) on delete cascade,
  vault_secret_id uuid not null,
  updated_at timestamptz not null default now()
);

create or replace function private.mail_delete_replaced_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.vault_secret_id is not null
    and (
      tg_op = 'DELETE'
      or old.vault_secret_id is distinct from new.vault_secret_id
    )
  then
    delete from vault.secrets where id = old.vault_secret_id;
  end if;
  return null;
end;
$$;

revoke all on function private.mail_delete_replaced_secret()
  from public, anon, authenticated, service_role;

drop trigger if exists mail_delete_replaced_secret on private.mail_credentials;
create trigger mail_delete_replaced_secret
  after update of vault_secret_id or delete on private.mail_credentials
  for each row execute function private.mail_delete_replaced_secret();

-- ─── Service-role RPCs (not callable by the browser) ───────────────────────

create or replace function public.mail_internal_write_secret(
  p_account_id uuid,
  p_secret text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_secret is null or length(p_secret) = 0 or length(p_secret) > 20000 then
    raise exception 'bad secret';
  end if;
  if not exists (select 1 from public.mail_accounts where id = p_account_id) then
    raise exception 'account missing';
  end if;

  v_id := vault.create_secret(p_secret, 'mail:' || p_account_id::text);
  insert into private.mail_credentials (account_id, vault_secret_id)
  values (p_account_id, v_id)
  on conflict (account_id) do update
    set vault_secret_id = excluded.vault_secret_id,
        updated_at = now();
end;
$$;

create or replace function public.mail_internal_read_secret(p_account_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select s.decrypted_secret into v_secret
  from private.mail_credentials c
  join vault.decrypted_secrets s on s.id = c.vault_secret_id
  where c.account_id = p_account_id;

  return v_secret;
end;
$$;

create or replace function public.mail_internal_match_emails(p_emails text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emails text[];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(array_agg(distinct lower(btrim(item))), '{}')
  into v_emails
  from unnest(coalesce(p_emails, '{}')) as item
  where position('@' in btrim(item)) > 1;

  if v_emails is not null and cardinality(v_emails) > 50 then
    v_emails := v_emails[1:50];
  end if;

  return coalesce((
    with fields as (
      select
        e.id as entity_id,
        f ->> 'id' as field_id,
        case
          when f ->> 'name' in ('Название', 'Имя', 'ФИО') then 0
          else 1
        end as name_rank,
        (
          f ->> 'type' = 'email'
          or lower(coalesce(f ->> 'systemKey', '')) = 'email'
          or lower(coalesce(f ->> 'name', '')) in (
            'e-mail', 'email', 'e mail', 'почта'
          )
        ) as is_email
      from public.entities e
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(e.definition -> 'fields') = 'array'
            then e.definition -> 'fields'
          else '[]'::jsonb
        end
      ) f
      where coalesce(f ->> 'id', '') <> ''
    ),
    email_fields as (
      select entity_id, field_id from fields where is_email
    ),
    name_fields as (
      select distinct on (entity_id) entity_id, field_id
      from fields
      where name_rank = 0
      order by entity_id, field_id
    )
    select jsonb_agg(jsonb_build_object(
      'entityId', hit.entity_id,
      'recordId', hit.record_id,
      'email', hit.email,
      'label', hit.label
    ))
    from (
      select distinct on (r.entity_id, r.id)
        r.entity_id,
        r.id as record_id,
        lower(btrim(r.field_values ->> ef.field_id)) as email,
        coalesce(left(btrim(r.field_values ->> nf.field_id), 180), '') as label
      from email_fields ef
      join public.entity_records r on r.entity_id = ef.entity_id
      left join name_fields nf on nf.entity_id = r.entity_id
      where lower(btrim(r.field_values ->> ef.field_id)) = any (v_emails)
      order by r.entity_id, r.id
      limit 100
    ) hit
  ), '[]'::jsonb);
end;
$$;

create or replace function public.mail_internal_prune(p_account_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keep uuid[];
  v_paths text[];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(array_agg(id), '{}') into v_keep
  from (
    select id
    from public.mail_messages
    where account_id = p_account_id
      and coalesce(sent_at, created_at) >= now() - interval '90 days'
    order by sent_at desc nulls last, created_at desc
    limit 500
  ) kept;

  select coalesce(array_agg(a.storage_path), '{}') into v_paths
  from public.mail_attachments a
  join public.mail_messages m on m.id = a.message_id
  where m.account_id = p_account_id
    and a.storage_path is not null
    and m.id <> all (v_keep);

  delete from public.mail_messages
  where account_id = p_account_id
    and id <> all (v_keep);

  delete from public.mail_threads t
  where t.account_id = p_account_id
    and not exists (
      select 1 from public.mail_messages m where m.thread_id = t.id
    );

  return to_jsonb(v_paths);
end;
$$;

create or replace function public.mail_internal_delete_secret(p_account_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from private.mail_credentials where account_id = p_account_id;
end;
$$;

revoke all on function public.mail_internal_write_secret(uuid, text),
  public.mail_internal_read_secret(uuid),
  public.mail_internal_delete_secret(uuid),
  public.mail_internal_match_emails(text[]),
  public.mail_internal_prune(uuid)
  from public, anon, authenticated;

grant execute on function public.mail_internal_write_secret(uuid, text),
  public.mail_internal_read_secret(uuid),
  public.mail_internal_delete_secret(uuid),
  public.mail_internal_match_emails(text[]),
  public.mail_internal_prune(uuid)
  to service_role;

-- ─── RLS ───────────────────────────────────────────────────────────────────

create or replace function public.mail_account_owner(p_account_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select user_id from public.mail_accounts where id = p_account_id
$$;

revoke all on function public.mail_account_owner(uuid)
  from public, anon, authenticated;
grant execute on function public.mail_account_owner(uuid)
  to authenticated, service_role;

alter table public.mail_accounts enable row level security;
alter table public.mail_threads enable row level security;
alter table public.mail_messages enable row level security;
alter table public.mail_attachments enable row level security;
alter table public.mail_crm_links enable row level security;

drop policy if exists mail_accounts_select on public.mail_accounts;
create policy mail_accounts_select on public.mail_accounts
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists mail_threads_select on public.mail_threads;
create policy mail_threads_select on public.mail_threads
  for select to authenticated
  using (public.mail_account_owner(account_id) = auth.uid());

drop policy if exists mail_messages_select on public.mail_messages;
create policy mail_messages_select on public.mail_messages
  for select to authenticated
  using (public.mail_account_owner(account_id) = auth.uid());

drop policy if exists mail_attachments_select on public.mail_attachments;
create policy mail_attachments_select on public.mail_attachments
  for select to authenticated
  using (public.mail_account_owner(account_id) = auth.uid());

drop policy if exists mail_crm_links_select on public.mail_crm_links;
create policy mail_crm_links_select on public.mail_crm_links
  for select to authenticated
  using (
    exists (
      select 1 from public.mail_threads t
      where t.id = thread_id
        and public.mail_account_owner(t.account_id) = auth.uid()
    )
  );

drop policy if exists mail_crm_links_insert on public.mail_crm_links;
create policy mail_crm_links_insert on public.mail_crm_links
  for insert to authenticated
  with check (
    source = 'manual'
    and exists (
      select 1 from public.mail_threads t
      where t.id = thread_id
        and public.mail_account_owner(t.account_id) = auth.uid()
    )
  );

drop policy if exists mail_crm_links_delete on public.mail_crm_links;
create policy mail_crm_links_delete on public.mail_crm_links
  for delete to authenticated
  using (
    exists (
      select 1 from public.mail_threads t
      where t.id = thread_id
        and public.mail_account_owner(t.account_id) = auth.uid()
    )
  );

grant select on public.mail_accounts,
  public.mail_threads,
  public.mail_messages,
  public.mail_attachments,
  public.mail_crm_links
  to authenticated;

grant insert, delete on public.mail_crm_links to authenticated;

grant all on public.mail_accounts,
  public.mail_threads,
  public.mail_messages,
  public.mail_attachments,
  public.mail_crm_links
  to service_role;

-- ─── Storage ───────────────────────────────────────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit)
values ('mail-attachments', 'mail-attachments', false, 10485760)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

drop policy if exists mail_attachments_storage_select on storage.objects;
create policy mail_attachments_storage_select
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'mail-attachments'
    and split_part(name, '/', 1) = auth.uid()::text
  );

-- ─── Cron tick ─────────────────────────────────────────────────────────────
-- Fires only after both vault secrets exist:
--   mail_cron_url    = https://<ref>.supabase.co/functions/v1/mail-sync
--   mail_cron_secret = same value as the MAIL_CRON_SECRET function env.
-- Opening the inbox still syncs without this schedule.

create or replace function private.mail_cron_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    return;
  end if;

  select s.decrypted_secret into v_url
  from vault.decrypted_secrets s
  where s.name = 'mail_cron_url'
  limit 1;

  select s.decrypted_secret into v_secret
  from vault.decrypted_secrets s
  where s.name = 'mail_cron_secret'
  limit 1;

  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return;
  end if;

  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('scope', 'due'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-mail-cron-secret', v_secret
    ),
    timeout_milliseconds := 5000
  );
end;
$$;

revoke all on function private.mail_cron_tick()
  from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'mail-sync') then
      perform cron.unschedule('mail-sync');
    end if;
    perform cron.schedule('mail-sync', '*/10 * * * *', 'select private.mail_cron_tick()');
  end if;
exception
  when others then
    raise notice 'mail cron was not scheduled: %', sqlerrm;
end;
$$;
