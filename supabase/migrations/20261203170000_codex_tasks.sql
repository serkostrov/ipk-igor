-- Codex → CRM: personal tokens for allowed roles and server-side task creation.
-- Codex calls the codex-mcp Edge Function; it runs these RPC as service_role
-- and every call acts as the token owner (auth.uid()), so record events and
-- automations attribute the change to that user.
begin;

create schema if not exists private;

-- Bindings by id. Edited only in SQL: app_documents is client-writable.
create table if not exists private.codex_settings (
  singleton boolean primary key default true check (singleton),
  value jsonb not null
);

create table if not exists private.codex_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

alter table private.codex_settings enable row level security;
alter table private.codex_tokens enable row level security;
revoke all on table private.codex_settings from public, anon, authenticated, service_role;
revoke all on table private.codex_tokens from public, anon, authenticated, service_role;

do $settings$
declare
  cfg jsonb := $cfg${
    "roles": ["role-system-admin"],
    "task": {
      "entityId": "entity-40393e1d-46a4-4cdd-9cf7-d82f3cf38b1b",
      "title": "field-a1edf769-d0fa-4393-bb00-714f58373a7b",
      "description": "field-e632b56d-f5b1-4490-9c06-f8177585cac9",
      "priority": "field-d9b663c4-8288-4928-bcb7-22ad8188ce88",
      "assignee": "field-6cd82bce-f2f0-4b06-a29a-8777a1a0821b",
      "deadline": "field-374021ed-dcc2-4a73-97f4-6a9e77ece50b"
    }
  }$cfg$::jsonb;
  expected jsonb := '{"title": "text", "description": "textarea", "priority": "list", "assignee": "relation", "deadline": "datetime"}';
  fields jsonb;
  slot record;
begin
  if exists (select 1 from private.codex_settings) then
    return;
  end if;

  select definition -> 'fields' into fields
  from public.entities where id = cfg #>> '{task,entityId}';
  if fields is null then
    raise exception 'Codex: task entity % is missing. Adjust the ids in this migration for this database.',
      cfg #>> '{task,entityId}';
  end if;

  for slot in select key, value from jsonb_each_text(expected) loop
    if not exists (
      select 1 from jsonb_array_elements(fields) f
      where f ->> 'id' = cfg -> 'task' ->> slot.key and f ->> 'type' = slot.value
    ) then
      raise exception 'Codex: task field "%" (%, type %) is missing. Adjust the ids in this migration for this database.',
        slot.key, cfg -> 'task' ->> slot.key, slot.value;
    end if;
  end loop;

  insert into private.codex_settings (value) values (cfg);
end;
$settings$;

create or replace function private.codex_config()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select value from private.codex_settings where singleton;
$$;

create or replace function private.codex_is_allowed()
returns boolean
language sql
stable
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1 from auth.users u
      where u.id = auth.uid()
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= now())
    )
    and coalesce(private.codex_config() -> 'roles' ? public.app_current_user_role_id(), false);
$$;

-- Token owner for this request (null when the token is unknown or expired).
-- Sets auth.uid() for the rest of the transaction.
create or replace function private.codex_session(p_token text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if p_token is null or p_token !~ '^ipk_codex_[0-9a-f]{64}$' then
    return null;
  end if;

  select t.user_id into v_user
  from private.codex_tokens t
  where t.token_hash = extensions.digest(p_token, 'sha256')
    and t.expires_at > clock_timestamp();
  if v_user is null then
    return null;
  end if;

  perform set_config('request.jwt.claim.sub', v_user::text, true);
  if not private.codex_is_allowed() then
    return null;
  end if;

  update private.codex_tokens set last_used_at = now() where user_id = v_user;
  return v_user;
end;
$$;

create or replace function public.codex_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'allowed', private.codex_is_allowed(),
    'expiresAt', (
      select t.expires_at from private.codex_tokens t
      where t.user_id = auth.uid() and t.expires_at > now()
    ),
    'lastUsedAt', (
      select t.last_used_at from private.codex_tokens t
      where t.user_id = auth.uid() and t.expires_at > now()
    )
  );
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
  insert into private.codex_tokens (user_id, token_hash, expires_at)
  values (auth.uid(), extensions.digest(v_token, 'sha256'), v_expires_at)
  on conflict (user_id) do update
    set token_hash = excluded.token_hash,
        expires_at = excluded.expires_at,
        created_at = now(),
        last_used_at = null;

  return jsonb_build_object('token', v_token, 'expiresAt', v_expires_at);
end;
$$;

create or replace function public.codex_revoke_token()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.codex_tokens where user_id = auth.uid();
$$;

create or replace function public.codex_authenticate(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select private.codex_session(p_token) is not null;
$$;

-- Priority names exactly as configured on the task entity.
create or replace function public.codex_task_form(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task jsonb := private.codex_config() -> 'task';
begin
  if private.codex_session(p_token) is null then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;

  return jsonb_build_object('priorities', coalesce((
    select jsonb_agg(o.option ->> 'name' order by o.ord)
    from public.entities e
    cross join jsonb_array_elements(e.definition -> 'fields') f
    cross join jsonb_array_elements(f -> 'listOptions') with ordinality as o(option, ord)
    where e.id = v_task ->> 'entityId' and f ->> 'id' = v_task ->> 'priority'
  ), '[]'::jsonb));
end;
$$;

create or replace function public.codex_find_users(p_token text, p_query text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
begin
  if private.codex_session(p_token) is null then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name, 'email', u.email) order by u.name)
    from (
      select r.id,
             r.field_values ->> 'field-system-users-name' as name,
             r.field_values ->> 'field-system-users-email' as email
      from public.entity_records r
      where r.entity_id = 'entity-system-users'
        and (
          v_query = ''
          or r.field_values ->> 'field-system-users-name' ilike '%' || v_query || '%'
          or r.field_values ->> 'field-system-users-email' ilike '%' || v_query || '%'
        )
      order by r.field_values ->> 'field-system-users-name'
      limit 20
    ) u
  ), '[]'::jsonb);
end;
$$;

-- Creates a task like the create form: field defaults from the entity
-- settings (status, date, author…) plus the values Codex passed.
create or replace function public.codex_create_task(
  p_token text,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_priority text,
  p_assignee_id text,
  p_deadline date
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_session(p_token);
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities;
  v_now timestamp := now() at time zone 'Europe/Moscow';
  v_profile text;
  v_priority text;
  v_field jsonb;
  v_default jsonb;
  v_values jsonb := '{}'::jsonb;
  v_missing text;
  v_record_id text := 'record-codex-' || p_request_id::text;
  v_record public.entity_records;
  v_computed text[] := array['formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours'];
begin
  if v_user is null then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'Нужен идентификатор запроса (UUID)' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 300 then
    raise exception 'Название задачи: от 1 до 300 символов' using errcode = '22023';
  end if;
  if btrim(coalesce(p_description, '')) = '' then
    raise exception 'Нужно описание задачи' using errcode = '22023';
  end if;
  if p_deadline is null then
    raise exception 'Нужен срок задачи' using errcode = '22023';
  end if;

  select * into v_entity from public.entities where id = v_task ->> 'entityId';
  if not found then
    raise exception 'Сущность задач не найдена' using errcode = '22023';
  end if;

  select o ->> 'id' into v_priority
  from jsonb_array_elements(v_entity.definition -> 'fields') f
  cross join jsonb_array_elements(f -> 'listOptions') o
  where f ->> 'id' = v_task ->> 'priority'
    and lower(btrim(o ->> 'name')) = lower(btrim(coalesce(p_priority, '')))
  limit 1;
  if v_priority is null then
    raise exception 'Неизвестный приоритет «%»', p_priority using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.entity_records u
    where u.id = p_assignee_id and u.entity_id = 'entity-system-users'
  ) then
    raise exception 'Исполнитель не найден' using errcode = '22023';
  end if;

  select r.id into v_profile
  from public.entity_records r
  where r.entity_id = 'entity-system-users' and r.auth_user_id = v_user
  order by r.created_at asc nulls last
  limit 1;

  for v_field in select f from jsonb_array_elements(v_entity.definition -> 'fields') f loop
    v_default := v_field -> 'defaultValue';
    continue when jsonb_typeof(v_default) is distinct from 'object'
      or (v_field ->> 'type' = any(v_computed) and v_field -> 'allowManualInput' is distinct from 'true'::jsonb);
    case v_default ->> 'kind'
      when 'value' then
        if jsonb_typeof(v_default -> 'value') = 'string' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_default ->> 'value');
        end if;
      when 'today' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD'));
        end if;
      when 'now' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD"T"HH24:MI'));
        end if;
      when 'currentUser' then
        if v_field ->> 'type' = 'relation' and v_profile is not null then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_profile);
        end if;
      else
        null;
    end case;
  end loop;

  v_values := v_values || jsonb_build_object(
    v_task ->> 'title', btrim(p_title),
    v_task ->> 'description', btrim(p_description),
    v_task ->> 'priority', v_priority,
    v_task ->> 'assignee', p_assignee_id,
    v_task ->> 'deadline', to_char(p_deadline, 'YYYY-MM-DD')
  );

  -- Required fields added later in the settings are reported, not skipped.
  select string_agg(f ->> 'name', ', ') into v_missing
  from jsonb_array_elements(v_entity.definition -> 'fields') f
  where f -> 'required' = 'true'::jsonb
    and not (f ->> 'type' = any(v_computed))
    and coalesce(jsonb_array_length(f -> 'visibilityConditions'), 0) = 0
    and btrim(coalesce(v_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля задачи: %', v_missing using errcode = '22023';
  end if;

  insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
  values (v_record_id, v_entity.id, v_values, v_user::text, v_entity.published_version)
  on conflict (id) do nothing
  returning * into v_record;

  if not found then
    select * into v_record from public.entity_records where id = v_record_id;
    if v_record.entity_id is distinct from v_entity.id
      or v_record.created_by is distinct from v_user::text then
      raise exception 'Этот идентификатор запроса уже использован' using errcode = '23505';
    end if;
  end if;

  return jsonb_build_object(
    'recordId', v_record.id,
    'entityId', v_record.entity_id,
    'title', v_record.field_values ->> (v_task ->> 'title')
  );
end;
$$;

revoke all on function private.codex_config() from public, anon, authenticated, service_role;
revoke all on function private.codex_is_allowed() from public, anon, authenticated, service_role;
revoke all on function private.codex_session(text) from public, anon, authenticated, service_role;
revoke all on function public.codex_status() from public, anon;
revoke all on function public.codex_issue_token() from public, anon;
revoke all on function public.codex_revoke_token() from public, anon;
revoke all on function public.codex_authenticate(text) from public, anon, authenticated;
revoke all on function public.codex_task_form(text) from public, anon, authenticated;
revoke all on function public.codex_find_users(text, text) from public, anon, authenticated;
revoke all on function public.codex_create_task(text, uuid, text, text, text, text, date) from public, anon, authenticated;

grant execute on function public.codex_status() to authenticated;
grant execute on function public.codex_issue_token() to authenticated;
grant execute on function public.codex_revoke_token() to authenticated;
grant execute on function public.codex_authenticate(text) to service_role;
grant execute on function public.codex_task_form(text) to service_role;
grant execute on function public.codex_find_users(text, text) to service_role;
grant execute on function public.codex_create_task(text, uuid, text, text, text, text, date) to service_role;

notify pgrst, 'reload schema';

commit;
