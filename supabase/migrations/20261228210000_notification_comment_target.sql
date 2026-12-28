-- Уведомления: цель-комментарий, получатель видит только свои строки.
--
-- Дефекты:
--   * RLS notifications_* using (true) — любой клиент получал чужие INSERT
--     по realtime. Стор инбокса больше не грузится, inboxUserIds пуст, и
--     сайдбар считал эти чужие строки: у автора комментария рос счётчик,
--     а «Непрочитанные» (серверный RPC) оставались пустыми.
--   * Упоминание в комментарии вело только на карточку записи.
--
-- Решение: tab_id / comment_id у уведомления; create_notification и
-- notification_inbox_page отдают их; SELECT/UPDATE/DELETE — только строки
-- текущего зрителя (auth id или id профиля).

alter table public.notifications
  add column if not exists tab_id text,
  add column if not exists comment_id text;

grant execute on function public.notification_viewer_ids() to authenticated;

drop policy if exists notifications_select on public.notifications;
drop policy if exists notifications_insert on public.notifications;
drop policy if exists notifications_update on public.notifications;
drop policy if exists notifications_delete on public.notifications;

create policy notifications_select
  on public.notifications
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.notification_viewer_ids() v
      where notifications.user_id = v.auth_id
         or notifications.user_id = v.profile_id
    )
  );

-- Вставка чужого уведомления остаётся через security definer
-- create_notification; прямой insert нужен клиентскому fallback.
create policy notifications_insert
  on public.notifications
  for insert
  to authenticated
  with check (true);

create policy notifications_update
  on public.notifications
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.notification_viewer_ids() v
      where notifications.user_id = v.auth_id
         or notifications.user_id = v.profile_id
    )
  )
  with check (
    exists (
      select 1
      from public.notification_viewer_ids() v
      where notifications.user_id = v.auth_id
         or notifications.user_id = v.profile_id
    )
  );

create policy notifications_delete
  on public.notifications
  for delete
  to authenticated
  using (
    exists (
      select 1
      from public.notification_viewer_ids() v
      where notifications.user_id = v.auth_id
         or notifications.user_id = v.profile_id
    )
  );

drop function if exists public.create_notification(
  text, text, text, text, text, text, text, text, boolean
);

create or replace function public.create_notification(
  p_user_id text,
  p_title text,
  p_message text,
  p_source text default 'rule',
  p_rule_id text default null,
  p_entity_id text default null,
  p_record_id text default null,
  p_task_id text default null,
  p_show_toast boolean default true,
  p_tab_id text default null,
  p_comment_id text default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  nid text;
  uid text := nullif(btrim(coalesce(p_user_id, '')), '');
  v_title text;
  existing_id text;
begin
  if uid is null then
    return null;
  end if;

  v_title := coalesce(
    nullif(btrim(p_title), ''),
    left(coalesce(p_message, 'Уведомление'), 120)
  );

  -- Collapse duplicate stage / rule toasts from a double field write.
  select n.id
    into existing_id
  from public.notifications n
  where n.user_id = uid
    and n.title = v_title
    and coalesce(n.entity_id, '') = coalesce(p_entity_id, '')
    and coalesce(n.record_id, '') = coalesce(p_record_id, '')
    and coalesce(n.comment_id, '') = coalesce(nullif(btrim(p_comment_id), ''), '')
    and n.created_at > now() - interval '20 seconds'
  order by n.created_at desc
  limit 1;

  if existing_id is not null then
    return existing_id;
  end if;

  nid := 'ntf-' || gen_random_uuid()::text;
  insert into public.notifications (
    id, user_id, title, message, source, rule_id,
    entity_id, record_id, task_id, show_toast, tab_id, comment_id
  ) values (
    nid,
    uid,
    v_title,
    coalesce(p_message, ''),
    coalesce(nullif(p_source, ''), 'rule'),
    p_rule_id,
    p_entity_id,
    p_record_id,
    p_task_id,
    coalesce(p_show_toast, true),
    nullif(btrim(coalesce(p_tab_id, '')), ''),
    nullif(btrim(coalesce(p_comment_id, '')), '')
  );
  return nid;
end;
$$;

revoke all on function public.create_notification(
  text, text, text, text, text, text, text, text, boolean, text, text
) from public, anon;
grant execute on function public.create_notification(
  text, text, text, text, text, text, text, text, boolean, text, text
) to authenticated, service_role;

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
          'tabId', o.tab_id,
          'commentId', o.comment_id,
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

notify pgrst, 'reload schema';
