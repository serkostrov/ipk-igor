-- B-10 (поток B): история — видимость событий на сервере.
--
-- Сегодня клиент фильтрует события истории по видимости через стор
-- (RecordHistoryTable.tsx:65–91): для каждого события — canEntity +
-- getEntityRecordById + filterVisibleEntityRecords. В холодном режиме стор
-- пуст — история пуста или неполна.
--
-- Пересобираем `entity_record_events_page`: фильтр видимости **до**
-- OFFSET/LIMIT — `read` на сущность события; для существующей записи —
-- `er_record_visible`; для удалённой — только `read` (запись не видна, но
-- событие о её удалении — часть истории).
--
-- `labels` не меняются (авторы и связи уже резолвятся на сервере).

drop function if exists public.entity_record_events_page(jsonb, int, int);

create or replace function public.entity_record_events_page(
  p_filter jsonb default '{}'::jsonb,
  p_offset int default 0,
  p_limit int default 50
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with args as (
    select
      nullif(p_filter ->> 'recordId', '') as record_id,
      nullif(p_filter ->> 'entityId', '') as entity_id,
      nullif(p_filter ->> 'actorId', '')  as actor_id,
      case when nullif(p_filter ->> 'from', '') is not null
        then ((p_filter ->> 'from') || 'T00:00:00+03:00')::timestamptz end as from_ts,
      case when nullif(p_filter ->> 'to', '') is not null
        then (((p_filter ->> 'to')::date + 1)::text || 'T00:00:00+03:00')::timestamptz end as to_ts
  ),
  viewer as (
    select public.er_viewer_context() as ctx
  ),
  -- Видимость до OFFSET/LIMIT: невидимые строки не съедают лимит.
  visible as (
    select e.id, e.entity_id, e.record_id, e.action, e.changes, e.actor_id, e.created_at
    from public.entity_record_events e
    cross join args a
    cross join viewer v
    left join public.entity_records r on r.id = e.record_id
    where (a.record_id is null or e.record_id = a.record_id)
      and (a.entity_id is null or e.entity_id = a.entity_id)
      and (a.actor_id is null or e.actor_id::text = a.actor_id)
      and (a.from_ts is null or e.created_at >= a.from_ts)
      and (a.to_ts is null or e.created_at < a.to_ts)
      -- Видимость: read на сущность + запись видима (или удалена).
      and public.er_entity_may(v.ctx, e.entity_id, 'read')
      and (r.id is null or public.er_record_visible(v.ctx, r))
    order by e.created_at desc, e.id desc
    offset greatest(coalesce(p_offset, 0), 0)
    limit coalesce(p_limit, 50) + 1
  ),
  limited as (
    select * from visible order by created_at desc, id desc limit coalesce(p_limit, 50)
  ),
  rel_ids as (
    select distinct rid
    from limited l
    cross join lateral jsonb_each(
      case when jsonb_typeof(l.changes) = 'object' then l.changes else '{}'::jsonb end
    ) as ch(key, value)
    cross join lateral (select public.pts_field_def(l.entity_id, ch.key) as f) fd
    cross join lateral unnest(
      public.pts_ids(ch.value ->> 'old') || public.pts_ids(ch.value ->> 'new')
    ) as rid
    where rid <> '' and rid is not null
  ),
  record_ids as (
    select record_id as rid from limited
    union
    select rid from rel_ids
  ),
  record_labels as (
    select er.id as key,
           coalesce(nullif(btrim(er.field_values ->> public.pts_name_field(er.entity_id)), ''),
                    'Без названия') as label
    from public.entity_records er
    where er.id in (select rid from record_ids)
  ),
  actor_labels as (
    select er.auth_user_id::text as key,
           nullif(btrim(er.field_values ->> 'field-system-users-name'), '') as label
    from public.entity_records er
    where er.entity_id = 'entity-system-users'
      and er.auth_user_id is not null
      and er.auth_user_id::text in (select actor_id::text from limited where actor_id is not null)
  ),
  labels as (
    select key, label from record_labels
    union all
    select key, label from actor_labels where label is not null
  )
  select jsonb_build_object(
    'events', coalesce(
      (select jsonb_agg(
         jsonb_build_object(
           'id', id,
           'entity_id', entity_id,
           'record_id', record_id,
           'action', action,
           'changes', changes,
           'actor_id', actor_id,
           'created_at', created_at
         ) order by created_at desc, id desc)
       from limited), '[]'::jsonb),
    'hasMore', (select count(*) from visible) > coalesce(p_limit, 50),
    'labels', coalesce((select jsonb_object_agg(key, label) from labels), '{}'::jsonb)
  );
$$;

revoke all on function public.entity_record_events_page(jsonb, int, int) from public, anon;
grant execute on function public.entity_record_events_page(jsonb, int, int) to authenticated, service_role;
