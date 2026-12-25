-- B-10 (поток B): история — скорость видимости.
--
-- 20261223010002 сделала видимость до OFFSET/LIMIT (правильно), но ценой
-- вызова er_entity_may / er_record_visible на **каждую** строку окна:
-- 30 дней локально = 3786 событий → 7,2 с, из них 6,8 с — er_entity_may
-- (1,8 мс × 3786), хотя сущностей в окне — десятки, а уникальных записей
-- в разы меньше строк.
--
-- Обе функции stable: результат зависит только от контекста зрителя и
-- аргументов. Поэтому считаем их один раз на уникальный ключ — в CTE
-- entity_gate / record_gate, — а предикат становится дешёвым соединением.
-- Логика видимости не меняется: read на сущность + запись видима (или
-- удалена). `labels` и форма ответа — без изменений.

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
  -- Окно фильтра (без видимости): только эти строки кандидаты.
  window_rows as (
    select e.id, e.entity_id, e.record_id, e.action, e.changes, e.actor_id, e.created_at
    from public.entity_record_events e
    cross join args a
    where (a.record_id is null or e.record_id = a.record_id)
      and (a.entity_id is null or e.entity_id = a.entity_id)
      and (a.actor_id is null or e.actor_id::text = a.actor_id)
      and (a.from_ts is null or e.created_at >= a.from_ts)
      and (a.to_ts is null or e.created_at < a.to_ts)
  ),
  -- read на сущность: один вызов на уникальную сущность окна.
  -- `materialized` обязателен: без него планировщик проталкивает stable-
  -- функцию под distinct и снова зовёт её на каждую строку (6,9 с → 74 мс).
  entity_keys as materialized (
    select distinct entity_id from window_rows
  ),
  entity_gate as materialized (
    select k.entity_id
    from entity_keys k
    cross join viewer v
    where public.er_entity_may(v.ctx, k.entity_id, 'read')
  ),
  -- Запись видима: один вызов на уникальную существующую запись окна.
  record_keys as materialized (
    select distinct w.record_id
    from window_rows w
    join public.entity_records r on r.id = w.record_id
  ),
  record_gate as materialized (
    select k.record_id
    from record_keys k
    join public.entity_records r on r.id = k.record_id
    cross join viewer v
    where public.er_record_visible(v.ctx, r)
  ),
  -- Видимость до OFFSET/LIMIT: невидимые строки не съедают лимит.
  visible as (
    select w.id, w.entity_id, w.record_id, w.action, w.changes, w.actor_id, w.created_at
    from window_rows w
    left join public.entity_records r on r.id = w.record_id
    where w.entity_id in (select entity_id from entity_gate)
      -- Существующая запись должна быть видима; удалённая (r.id is null)
      -- проходит по read на сущность.
      and (r.id is null or w.record_id in (select record_id from record_gate))
  ),
  -- limit + 1 строка: лишняя определяет hasMore (как в исходной версии).
  limited as (
    select * from visible
    order by created_at desc, id desc
    offset greatest(coalesce(p_offset, 0), 0)
    limit coalesce(p_limit, 50) + 1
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
       from (select * from limited limit coalesce(p_limit, 50)) l), '[]'::jsonb),
    'hasMore', (select count(*) from limited) > coalesce(p_limit, 50),
    'labels', coalesce((select jsonb_object_agg(key, label) from labels), '{}'::jsonb)
  );
$$;

revoke all on function public.entity_record_events_page(jsonb, int, int) from public, anon;
grant execute on function public.entity_record_events_page(jsonb, int, int) to authenticated, service_role;
