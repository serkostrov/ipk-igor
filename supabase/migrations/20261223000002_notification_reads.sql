-- B-11 (поток B): уведомления читаются из базы.
--
-- Сегодня клиент грузит 200 строк через постгрестовский `.in("user_id", …)`
-- и фильтрует видимость по записям на клиенте через стор
-- (use-visible-notifications.ts). В холодном режиме стор пуст —
-- список и счётчик непрочитанных переезжают в RPC.
--
-- `notification_inbox_page(p_offset, p_limit)` — строки + hasMore:
-- получатель — обе формы id (auth uuid + профиль); видимость —
-- `read` на сущность события + `er_record_visible` для существующей записи
-- (уведомления без записи — видны всегда).
-- `notification_unread_count()` — тот же предикат, только count.
--
-- `notification_render_template` дополняется резолвом голого auth uuid →
-- имя пользователя (для устаревших строк, где значение — auth uuid, а не
-- `record-*` id). Базовая логика ({{fieldId}} и record-*) не меняется.

-- ----------------------------------------------------------------------------
-- notification_viewer_ids(): обе формы id получателя
-- ----------------------------------------------------------------------------

create or replace function public.notification_viewer_ids()
returns table(auth_id text, profile_id text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_auth uuid := auth.uid();
  v_profile_id text;
begin
  if v_auth is null then
    return;
  end if;

  select r.id into v_profile_id
  from public.entity_records r
  where r.entity_id = 'entity-system-users'
    and r.auth_user_id = v_auth
  limit 1;

  auth_id := v_auth::text;
  profile_id := v_profile_id;
  return next;
end;
$$;

revoke all on function public.notification_viewer_ids() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- notification_inbox_page(): строки + hasMore
-- ----------------------------------------------------------------------------

create or replace function public.notification_inbox_page(
  p_offset int default 0,
  p_limit int default 50
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with viewer as (
    select * from public.notification_viewer_ids()
  ),
  matched as (
    select n.*
    from public.notifications n
    cross join viewer v
    where v.auth_id is not null
      and (n.user_id = v.auth_id or n.user_id = v.profile_id)
  ),
  visible as (
    select m.*
    from matched m
    left join public.entity_records r
      on m.record_id is not null
      and r.id = m.record_id
    where m.entity_id is null or m.record_id is null
       or r.id is null
       or public.er_record_visible(public.er_viewer_context(), r)
  ),
  ordered as (
    select v.*, row_number() over (order by v.created_at desc, v.id desc) as rn,
           count(*) over () as total
    from visible v
  )
  select jsonb_build_object(
    'rows', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', o.id,
          'userId', o.user_id,
          'title', o.title,
          'message', o.message,
          'source', o.source,
          'ruleId', o.rule_id,
          'entityId', o.entity_id,
          'recordId', o.record_id,
          'taskId', o.task_id,
          'showToast', o.show_toast,
          'readAt', o.read_at,
          'createdAt', o.created_at
        ) order by o.rn
      ) filter (where o.rn > p_offset and o.rn <= p_offset + p_limit),
      '[]'::jsonb
    ),
    'total', max(o.total),
    'hasMore', coalesce(max(o.total), 0) > p_offset + p_limit
  )
  from ordered o;
$$;

revoke all on function public.notification_inbox_page(int, int) from public, anon;
grant execute on function public.notification_inbox_page(int, int) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- notification_unread_count(): счётчик непрочитанных
-- ----------------------------------------------------------------------------

create or replace function public.notification_unread_count()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from public.notifications n
  cross join public.notification_viewer_ids() v
  where v.auth_id is not null
    and (n.user_id = v.auth_id or n.user_id = v.profile_id)
    and n.read_at is null
$$;

revoke all on function public.notification_unread_count() from public, anon;
grant execute on function public.notification_unread_count() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- notification_render_template: голый auth uuid → имя пользователя
-- ----------------------------------------------------------------------------

-- Same signature as 20261119130000 (3 params with default).
create or replace function public.notification_render_template(
  p_template text,
  p_values jsonb,
  p_entity_id text default null
) returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result text := coalesce(p_template, '');
  m text[];
  token text;
  field_id text;
  raw text;
  label text;
begin
  if result = '' then
    return result;
  end if;

  for m in
    select regexp_matches(result, '\{\{([^}]+)\}\}', 'g')
  loop
    field_id := nullif(btrim(coalesce(m[1], '')), '');
    if field_id is null then
      continue;
    end if;
    token := '{{' || field_id || '}}';
    raw := coalesce(p_values->>field_id, '');
    label := public.entity_format_field_value(p_entity_id, field_id, raw);
    result := replace(result, token, coalesce(label, ''));
  end loop;

  result := regexp_replace(result, '\{\{[^}]+\}\}', '', 'g');
  result := public.entity_replace_record_ids_in_text(result);

  -- Голый auth uuid в тексте → имя пользователя (устаревшие строки).
  result := public.notification_replace_auth_uuids(result);

  result := regexp_replace(result, '[ \t]{2,}', ' ', 'g');
  result := regexp_replace(result, ' ?([,;:])', '\1', 'g');
  return btrim(result);
end;
$$;

revoke all on function public.notification_render_template(text, jsonb, text) from public, anon;
grant execute on function public.notification_render_template(text, jsonb, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- notification_replace_auth_uuids(): голый auth uuid → имя пользователя
-- ----------------------------------------------------------------------------

create or replace function public.notification_replace_auth_uuids(
  p_text text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_result text := coalesce(p_text, '');
  m text[];
  uuid_val text;
  v_name text;
begin
  if v_result = '' then
    return v_result;
  end if;

  -- Find bare auth uuids (uuid format, no record- prefix) and replace
  -- each with the user profile's name.
  for m in
    select regexp_matches(v_result, '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'gi')
  loop
    uuid_val := m[1];
    -- Skip values that are already resolved record ids.
    if uuid_val ~ '^record-' then
      continue;
    end if;
    select nullif(btrim(r.field_values ->> 'field-system-users-name', ''), '')
      into v_name
    from public.entity_records r
    where r.entity_id = 'entity-system-users'
      and r.auth_user_id::text = uuid_val
    limit 1;
    if v_name is not null then
      v_result := replace(v_result, uuid_val, v_name);
    end if;
  end loop;

  return v_result;
end;
$$;
