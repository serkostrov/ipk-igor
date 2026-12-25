-- BF-01 (поток B): единый предикат видимости уведомлений.
--
-- Дефекты версии 20261223000002 (файл смержен, не редактируется):
--   * notification_unread_count считал все непрочитанные без предиката
--     видимости — цифра на колокольчике больше списка;
--   * er_viewer_context() вызывался в предикате на каждую строку;
--   * уведомления об удалённых записях показывались без проверок
--     (r.id is null → visible), хотя до рефакторинга клиент их скрывал;
--   * notification_replace_auth_uuids без revoke (исполнялась всеми) и с
--     мёртвой веткой `uuid_val ~ '^record-'` (регулярка ловит только uuid).
--
-- Решение (решение человека № 1 из 09-stream-B-fixes.md — «скрывать»,
-- как было до рефакторинга): notification_visible_rows() — одна функция,
-- контекст зрителя считается один раз; её читают и страница, и счётчик.

-- ----------------------------------------------------------------------------
-- notification_visible_rows(): строки получателя, прошедшие видимость
-- ----------------------------------------------------------------------------

create or replace function public.notification_visible_rows()
returns setof public.notifications
language sql
stable
security definer
set search_path = public
as $$
  with viewer as (
    select v.auth_id, v.profile_id, public.er_viewer_context() as er
    from public.notification_viewer_ids() v
    where v.auth_id is not null
  )
  select n.*
  from public.notifications n
  cross join viewer c
  where (n.user_id = c.auth_id or n.user_id = c.profile_id)
    and (n.entity_id is null or public.er_entity_may(c.er, n.entity_id, 'read'))
    and (
      n.record_id is null
      or exists (
        select 1
        from public.entity_records r
        where r.id = n.record_id
          and public.er_record_visible(c.er, r)
      )
    )
$$;

revoke all on function public.notification_visible_rows() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- notification_inbox_page(): строки + hasMore (форма ответа не меняется)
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
  with visible as (
    select * from public.notification_visible_rows()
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
-- notification_unread_count(): тот же предикат, что у страницы
-- ----------------------------------------------------------------------------

create or replace function public.notification_unread_count()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::int
  from public.notification_visible_rows() n
  where n.read_at is null
$$;

revoke all on function public.notification_unread_count() from public, anon;
grant execute on function public.notification_unread_count() to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- notification_replace_auth_uuids(): без мёртвой ветки, исполнение — только
-- из notification_render_template (внутренняя функция)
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

  -- Find bare auth uuids and replace each with the user profile's name.
  for m in
    select regexp_matches(v_result, '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', 'gi')
  loop
    uuid_val := m[1];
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

revoke all on function public.notification_replace_auth_uuids(text) from public, anon, authenticated;
