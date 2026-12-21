-- B-02 (поток B): таймеры и «Учёт времени» читаются из базы.
--
-- Сегодня клиент трижды обходит записи журналов из стора: поиск идущего
-- таймера, страницы «Учёта времени» и лимит суток ручного ввода
-- (time-tracking.ts:83–110, 193–255, 296–316). В холодном режиме стор пуст —
-- все три чтения переезжают в RPC:
--
--   timer_my_running()          — идущие таймеры зрителя: открытые записи
--                                 всех журналов timeTracking + открытые
--                                 сессии заданий;
--   timer_sessions_page(...)    — сессии одной записи (журнал + закрытые
--                                 сессии заданий этой записи), постранично;
--   timer_logged_hours_by_day() — часы зрителя по дням для лимита суток.
--
-- Конфигурации timeTracking читаются из `entities.definition -> 'timeTracking'`
-- и валидируются как getEntityTimeTracking: все пять полей должны существовать
-- в журнале. На PROD конфигураций шесть (дамп 15.12), все журналы называются
-- «Сессия» — привязка только по id полей, не по именам.
--
-- Формат startedAt журнальных записей — локальное время пользователя
-- (toLocalDatetime, «ГГГГ-ММ-ДДТЧЧ:ММ:СС»); сервер отдаёт строку как есть,
-- секунды считает клиент (parseLocalDatetime), как и сегодня. Для сортировки
-- смешанного списка журнальных и задачных сессий локальное время приводится
-- к моменту как Europe/Moscow (часовой пояс приложения; er_viewer_context
-- считает «сегодня» по нему же).
--
-- Видимость записей журнала не применяется — listRecordTimeEntries сегодня
-- тоже читает сырые записи стора (паритет; сверить на приёмке B-15).
--
-- Запись не меняется: старт/стоп таймера сущности остаются записями стора
-- (entity-store), таймера задания — прямыми insert/update
-- (automation-tasks-api). RPC записи не создаётся.
--
-- `er_labels` контракта ещё не реализован потоком A — имена сотрудников
-- резолвит клиент из каталога «Пользователи» (контракт §11.1, допустимо).

-- ----------------------------------------------------------------------------
-- Конфигурации timeTracking (внутренняя; публичного EXECUTE не имеет)
-- ----------------------------------------------------------------------------

create or replace function public.timer_configs()
returns table(
  entity_id text,
  entry_entity_id text,
  link_field_id text,
  employee_field_id text,
  start_field_id text,
  end_field_id text,
  hours_field_id text,
  comment_field_id text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    e.id,
    tt ->> 'entryEntityId',
    tt ->> 'linkFieldId',
    tt ->> 'employeeFieldId',
    tt ->> 'startFieldId',
    tt ->> 'endFieldId',
    tt ->> 'hoursFieldId',
    nullif(tt ->> 'commentFieldId', '')
  from public.entities e
  cross join lateral (select e.definition -> 'timeTracking' as tt) t
  join lateral (
    select coalesce(array_agg(f ->> 'id'), array[]::text[]) as ids
    from jsonb_array_elements(
      public.er_entity_fields(public.er_entity_def(tt ->> 'entryEntityId'))
    ) f
  ) ef on true
  where jsonb_typeof(e.definition -> 'timeTracking') = 'object'
    and (tt ->> 'linkFieldId') = any(ef.ids)
    and (tt ->> 'employeeFieldId') = any(ef.ids)
    and (tt ->> 'startFieldId') = any(ef.ids)
    and (tt ->> 'endFieldId') = any(ef.ids)
    and (tt ->> 'hoursFieldId') = any(ef.ids)
$$;

revoke all on function public.timer_configs() from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- timer_my_running(): идущие таймеры зрителя
-- ----------------------------------------------------------------------------

create or replace function public.timer_my_running()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.er_viewer_context();
  v_profile text := v_ctx -> 'profile' ->> 'id';
  v_auth text := v_ctx ->> 'authUserId';
begin
  if coalesce(v_profile, '') = '' and coalesce(v_auth, '') = '' then
    return jsonb_build_object('running', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'running', coalesce(
      jsonb_agg(row order by ord, row ->> 'startedAt'),
      '[]'::jsonb
    )
  )
  from (
    -- Журналы сущностей: сотрудник содержит профиль зрителя, начало
    -- заполнено, конец пуст, запись-источник существует (как
    -- findRunningTimer — запись с пустой связью пропускается).
    select 0 as ord, jsonb_build_object(
      'kind', 'journal',
      'entityId', cfg.entity_id,
      'recordId', l.link_id,
      'taskId', null,
      'journalEntryId', e.id,
      'sessionId', null,
      'startedAt', s.started_at,
      'seconds', null,
      'recordLabel', coalesce(
        (
          select nullif(btrim(src.field_values ->> (f ->> 'id'), ''), '')
          from jsonb_array_elements(
            public.er_entity_fields(public.er_entity_def(cfg.entity_id))
          ) f
          where f ->> 'locked' = 'true'
          limit 1
        ),
        'Без названия'
      )
    ) as row
    from public.timer_configs() cfg
    join public.entity_records e on e.entity_id = cfg.entry_entity_id
    cross join lateral (
      select (public.er_relation_ids(e.field_values ->> cfg.link_field_id))[1] as link_id
    ) l
    cross join lateral (
      select case
        when (e.field_values ->> cfg.start_field_id) ~ '^\d{4}-\d{2}-\d{2}'
        then e.field_values ->> cfg.start_field_id
      end as started_at
    ) s
    left join public.entity_records src on src.id = l.link_id
    where v_profile = any(
      public.er_relation_ids(e.field_values ->> cfg.employee_field_id)
    )
      and coalesce(l.link_id, '') <> ''
      and s.started_at is not null
      and nullif(btrim(coalesce(e.field_values ->> cfg.end_field_id, ''), ''), '') is null

    union all

    -- Таймеры заданий: открытые сессии зрителя, с именем задания.
    select 1 as ord, jsonb_build_object(
      'kind', 'task',
      'entityId', null,
      'recordId', null,
      'taskId', t.id,
      'journalEntryId', null,
      'sessionId', s.id,
      'startedAt', to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'seconds', null,
      'taskName', coalesce(t.name, 'Задание')
    ) as row
    from public.automation_task_time_sessions s
    join public.automation_tasks t on t.id = s.task_id
    where v_auth is not null
      and s.user_id = v_auth
      and s.ended_at is null
  ) x;
end;
$$;

-- ----------------------------------------------------------------------------
-- timer_sessions_page(): сессии одной записи, постранично
-- ----------------------------------------------------------------------------

create or replace function public.timer_sessions_page(
  p_entity_id text,
  p_record_id text,
  p_offset bigint default 0,
  p_limit bigint default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return (
    with cfg as (
      select * from public.timer_configs() where entity_id = p_entity_id limit 1
    ),
    journal as (
      select
        'journal'::text as kind,
        e.id as row_id,
        null::text as task_id,
        null::text as session_id,
        null::text as task_name,
        (public.er_relation_ids(e.field_values ->> cfg.employee_field_id))[1] as employee_id,
        e.field_values ->> cfg.start_field_id as started_at,
        nullif(btrim(coalesce(e.field_values ->> cfg.end_field_id, ''), ''), '') as ended_at,
        case
          when (e.field_values ->> cfg.hours_field_id) ~ '^-?\d+([.,]\d+)?$'
          then (replace(e.field_values ->> cfg.hours_field_id, ',', '.'))::numeric
        end as hours,
        null::integer as seconds,
        case
          when cfg.comment_field_id is not null
          then nullif(btrim(coalesce(e.field_values ->> cfg.comment_field_id, ''), ''), '')
        end as comment,
        (
          nullif(btrim(coalesce(e.field_values ->> cfg.start_field_id, ''), ''), '') is not null
          and nullif(btrim(coalesce(e.field_values ->> cfg.end_field_id, ''), ''), '') is null
        ) as running,
        case
          when (e.field_values ->> cfg.start_field_id) ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?'
          then (
            to_timestamp(
              substring(e.field_values ->> cfg.start_field_id from 1 for 19),
              'YYYY-MM-DD"T"HH24:MI:SS'
            ) at time zone 'Europe/Moscow'
          )
        end as sort_at
      from cfg
      join public.entity_records e on e.entity_id = cfg.entry_entity_id
      where p_record_id = any(
        public.er_relation_ids(e.field_values ->> cfg.link_field_id)
      )
    ),
    tasks as (
      select
        'task'::text as kind,
        s.id as row_id,
        t.id as task_id,
        s.id as session_id,
        coalesce(nullif(t.name, ''), 'Задание') as task_name,
        p.id as employee_id,
        to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as started_at,
        case
          when s.ended_at is null then null
          else to_char(s.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        end as ended_at,
        null::numeric as hours,
        s.seconds,
        null::text as comment,
        false as running,
        s.started_at as sort_at
      from public.automation_task_time_sessions s
      join public.automation_tasks t on t.id = s.task_id
      left join public.entity_records p on p.auth_user_id::text = s.user_id
      where t.record_id = p_record_id
        and s.ended_at is not null
    ),
    merged as (
      select * from journal
      union all
      select * from tasks
    ),
    ordered as (
      select
        m.*,
        row_number() over (order by m.sort_at desc nulls last, m.row_id desc) as rn,
        count(*) over () as total
      from merged m
    )
    select jsonb_build_object(
      'rows', coalesce(
        jsonb_agg(
          jsonb_build_object(
            'kind', o.kind,
            'id', o.row_id,
            'taskId', o.task_id,
            'sessionId', o.session_id,
            'taskName', o.task_name,
            'employeeId', o.employee_id,
            'startedAt', o.started_at,
            'endedAt', o.ended_at,
            'hours', o.hours,
            'seconds', o.seconds,
            'comment', o.comment,
            'running', o.running
          ) order by o.rn
        ) filter (where o.rn > p_offset and o.rn <= p_offset + p_limit),
        '[]'::jsonb
      ),
      'total', max(o.total),
      'hasMore', coalesce(max(o.total), 0) > p_offset + p_limit
    )
    from ordered o
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- timer_logged_hours_by_day(): часы зрителя по дням одного журнала
-- ----------------------------------------------------------------------------

create or replace function public.timer_logged_hours_by_day(
  p_entry_entity_id text,
  p_from date,
  p_to date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_profile text := public.er_viewer_context() -> 'profile' ->> 'id';
begin
  if coalesce(v_profile, '') = '' then
    return '{}'::jsonb;
  end if;

  return coalesce(
    jsonb_object_agg(day, hours order by day),
    '{}'::jsonb
  )
  from (
    select
      substring(e.field_values ->> cfg.start_field_id, 1, 10) as day,
      sum(
        (replace(e.field_values ->> cfg.hours_field_id, ',', '.'))::numeric
      ) as hours
    from public.timer_configs() cfg
    join public.entity_records e on e.entity_id = cfg.entry_entity_id
    where cfg.entry_entity_id = p_entry_entity_id
      and v_profile = any(
        public.er_relation_ids(e.field_values ->> cfg.employee_field_id)
      )
      and (e.field_values ->> cfg.start_field_id) ~ '^\d{4}-\d{2}-\d{2}'
      and substring(e.field_values ->> cfg.start_field_id, 1, 10)
        between p_from::text and p_to::text
      and (e.field_values ->> cfg.hours_field_id) ~ '^-?\d+([.,]\d+)?$'
    group by 1
  ) d;
end;
$$;

-- ----------------------------------------------------------------------------
-- Права: RPC — только аутентифицированным
-- ----------------------------------------------------------------------------

revoke all on function public.timer_my_running() from public, anon, authenticated;
revoke all on function public.timer_sessions_page(text, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.timer_logged_hours_by_day(text, date, date) from public, anon, authenticated;
grant execute on function public.timer_my_running() to authenticated, service_role;
grant execute on function public.timer_sessions_page(text, text, bigint, bigint) to authenticated, service_role;
grant execute on function public.timer_logged_hours_by_day(text, date, date) to authenticated, service_role;
