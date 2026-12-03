-- Opt-in pilot. An operator configures one admin and one test entity on the stand.
create schema if not exists private;

create table private.codex_pilot (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null references auth.users(id) on delete cascade,
  task_entity_id text not null references public.entities(id) on delete cascade
    check (task_entity_id like 'entity-%' and task_entity_id not like 'entity-system-%'),
  task_title_field_id text not null check (length(trim(task_title_field_id)) > 0),
  token_hash bytea,
  expires_at timestamptz,
  check ((token_hash is null) = (expires_at is null))
);

alter table private.codex_pilot enable row level security;
revoke all on table private.codex_pilot from public, anon, authenticated, service_role;

create function private.codex_pilot_is_admin()
returns boolean
language sql
stable
set search_path = ''
as $$
  select public.app_current_user_role_id() = 'role-system-admin'
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid()
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= now())
    );
$$;

create function public.codex_pilot_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select jsonb_build_object(
        'enabled', true,
        'expiresAt', case when p.expires_at > now() then p.expires_at end
      )
      from private.codex_pilot p
      where p.user_id = auth.uid() and private.codex_pilot_is_admin()
    ),
    '{"enabled":false,"expiresAt":null}'::jsonb
  );
$$;

create function public.codex_pilot_issue_token()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_expires_at timestamptz;
begin
  if not private.codex_pilot_is_admin() then
    raise exception 'Codex pilot access denied' using errcode = '42501';
  end if;

  v_token := 'ipk_pilot_' || encode(extensions.gen_random_bytes(32), 'hex');
  update private.codex_pilot
  set token_hash = extensions.digest(v_token, 'sha256'),
      expires_at = now() + interval '1 day'
  where user_id = auth.uid()
  returning expires_at into v_expires_at;

  if not found then
    raise exception 'Codex pilot access denied' using errcode = '42501';
  end if;

  return jsonb_build_object('token', v_token, 'expiresAt', v_expires_at);
end;
$$;

create function public.codex_pilot_revoke_token()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update private.codex_pilot
  set token_hash = null, expires_at = null
  where user_id = auth.uid();
end;
$$;

create function private.codex_pilot_validate_token(p_token text)
returns private.codex_pilot
language plpgsql
set search_path = ''
set "request.jwt.claim.sub" = ''
as $$
declare
  v_config private.codex_pilot;
begin
  if p_token is null or p_token !~ '^ipk_pilot_[0-9a-f]{64}$' then
    return null;
  end if;

  select * into v_config
  from private.codex_pilot p
  where p.token_hash = extensions.digest(p_token, 'sha256')
    and p.expires_at > clock_timestamp()
  for share;

  if not found then
    return null;
  end if;

  perform set_config('request.jwt.claim.sub', v_config.user_id::text, true);
  if not private.codex_pilot_is_admin() then
    return null;
  end if;

  return v_config;
end;
$$;

create function public.codex_pilot_authenticate(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select (private.codex_pilot_validate_token(p_token)).user_id is not null;
$$;

create function public.codex_pilot_create_task(
  p_token text,
  p_request_id uuid,
  p_title text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set "request.jwt.claim.sub" = ''
as $$
declare
  v_config private.codex_pilot;
  v_entity public.entities;
  v_title text := btrim(p_title);
  v_field jsonb;
  v_record_id text := 'record-codex-' || p_request_id::text;
  v_record public.entity_records;
begin
  v_config := private.codex_pilot_validate_token(p_token);
  if v_config.user_id is null then
    raise exception 'Codex pilot access denied' using errcode = '42501';
  end if;

  if p_request_id is null or v_title is null or char_length(v_title) not between 1 and 200 then
    raise exception 'A request UUID and a title of up to 200 characters are required'
      using errcode = '22023';
  end if;

  select * into v_entity
  from public.entities e
  where e.id = v_config.task_entity_id
  for share;

  v_field := v_entity.definition -> 'fields' -> 0;
  if not found
    or jsonb_typeof(v_entity.definition -> 'fields') is distinct from 'array'
    or v_entity.definition -> 'fields' -> 1 is not null
    or (v_field ->> 'id') is distinct from v_config.task_title_field_id
    or (v_field ->> 'type') is distinct from 'text'
    or (v_field -> 'locked') is distinct from 'true'::jsonb
    or nullif(btrim(v_entity.definition ->> 'nameTemplate'), '') is not null then
    raise exception 'The pilot requires a test entity with only its built-in title field'
      using errcode = '22023';
  end if;

  -- The existing record event and automation triggers resolve the actor via auth.uid().
  perform set_config('request.jwt.claim.sub', v_config.user_id::text, true);
  insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
  values (
    v_record_id,
    v_config.task_entity_id,
    jsonb_build_object(v_config.task_title_field_id, v_title),
    v_config.user_id::text,
    v_entity.published_version
  )
  on conflict (id) do nothing
  returning * into v_record;

  if not found then
    select * into v_record from public.entity_records where id = v_record_id;
    if not found
      or v_record.entity_id is distinct from v_config.task_entity_id
      or v_record.created_by is distinct from v_config.user_id::text
      or (v_record.field_values ->> v_config.task_title_field_id) is distinct from v_title then
      raise exception 'Request UUID already used with different task data' using errcode = '23505';
    end if;
  end if;

  return jsonb_build_object('recordId', v_record.id, 'entityId', v_record.entity_id);
end;
$$;

revoke all on function private.codex_pilot_is_admin() from public, anon, authenticated, service_role;
revoke all on function private.codex_pilot_validate_token(text) from public, anon, authenticated, service_role;
revoke all on function public.codex_pilot_status() from public, anon, authenticated, service_role;
revoke all on function public.codex_pilot_issue_token() from public, anon, authenticated, service_role;
revoke all on function public.codex_pilot_revoke_token() from public, anon, authenticated, service_role;
revoke all on function public.codex_pilot_authenticate(text) from public, anon, authenticated, service_role;
revoke all on function public.codex_pilot_create_task(text, uuid, text) from public, anon, authenticated, service_role;

grant execute on function public.codex_pilot_status() to authenticated;
grant execute on function public.codex_pilot_issue_token() to authenticated;
grant execute on function public.codex_pilot_revoke_token() to authenticated;
grant execute on function public.codex_pilot_authenticate(text) to service_role;
grant execute on function public.codex_pilot_create_task(text, uuid, text) to service_role;

notify pgrst, 'reload schema';
