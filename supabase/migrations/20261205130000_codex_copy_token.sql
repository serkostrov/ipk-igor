begin;

create schema if not exists vault;
create extension if not exists supabase_vault with schema vault;

alter table private.codex_tokens add column if not exists vault_secret_id uuid;

-- This also removes the encrypted copy on account deletion.
create or replace function private.codex_delete_replaced_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.vault_secret_id is not null
    and (tg_op = 'DELETE' or old.vault_secret_id is distinct from new.vault_secret_id)
  then
    delete from vault.secrets where id = old.vault_secret_id;
  end if;
  return null;
end;
$$;

revoke all on function private.codex_delete_replaced_secret()
  from public, anon, authenticated, service_role;

drop trigger if exists codex_delete_replaced_secret on private.codex_tokens;
create trigger codex_delete_replaced_secret
  after update of vault_secret_id or delete on private.codex_tokens
  for each row execute function private.codex_delete_replaced_secret();

create or replace function public.codex_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowed', access.allowed,
    'expiresAt', t.expires_at,
    'lastUsedAt', t.last_used_at,
    'canCopyToken', exists (select 1 from vault.secrets s where s.id = t.vault_secret_id)
  )
  from (select private.codex_is_allowed() as allowed) access
  left join private.codex_tokens t
    on access.allowed and t.user_id = auth.uid() and t.expires_at > now();
$$;

create or replace function public.codex_issue_token()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_expires_at timestamptz := now() + interval '30 days';
begin
  if not private.codex_is_allowed() then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;

  v_token := 'ipk_codex_' || encode(extensions.gen_random_bytes(32), 'hex');
  insert into private.codex_tokens (user_id, token_hash, expires_at, vault_secret_id)
  values (
    auth.uid(), extensions.digest(v_token, 'sha256'), v_expires_at,
    vault.create_secret(v_token)
  )
  on conflict (user_id) do update
    set token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        vault_secret_id = excluded.vault_secret_id,
        created_at = now(),
        last_used_at = null;

  return jsonb_build_object('token', v_token, 'expiresAt', v_expires_at);
end;
$$;

create or replace function public.codex_get_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if not private.codex_is_allowed() then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;

  select s.decrypted_secret into v_token
  from private.codex_tokens t
  join vault.decrypted_secrets s on s.id = t.vault_secret_id
  where t.user_id = auth.uid()
    and t.expires_at > now()
    and extensions.digest(s.decrypted_secret, 'sha256') = t.token_hash;

  if v_token is null then
    raise exception 'Действующий токен не сохранён для копирования';
  end if;
  return v_token;
end;
$$;

-- Preserve the token and its expiry for connections that already use it.
create or replace function public.codex_save_token(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_token private.codex_tokens;
begin
  if not private.codex_is_allowed() then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;

  select * into v_token
  from private.codex_tokens
  where user_id = v_user_id and expires_at > now()
  for update;

  if not found or p_token is null or p_token !~ '^ipk_codex_[0-9a-f]{64}$'
    or extensions.digest(p_token, 'sha256') is distinct from v_token.token_hash
  then
    raise exception 'Токен не совпадает с вашим действующим токеном' using errcode = '22023';
  end if;

  if not exists (select 1 from vault.secrets where id = v_token.vault_secret_id) then
    update private.codex_tokens
    set vault_secret_id = vault.create_secret(p_token)
    where user_id = v_user_id;
  end if;
end;
$$;

revoke all on function public.codex_get_token(), public.codex_save_token(text)
  from public, anon, authenticated, service_role;
grant execute on function public.codex_get_token(), public.codex_save_token(text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
