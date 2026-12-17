-- Табель: время задач автоматизаций попадает в факт.
--
-- Факт табеля (`project_timesheet_slices`) читает журналы «Учёта времени» —
-- записи сущностей `timesheet_settings.sources[].entryEntityId` со слотами
-- `fields.link/employee/start/end/hours/method/comment`. Время на задачах
-- автоматизаций (таймер и ручное добавление на карточке задачи, RPC
-- `codex_task_time`) хранится в отдельной таблице
-- `automation_task_time_sessions` и раньше попадало в журналы только через
-- клиентский мост при остановке таймера в приложении — сессии, закрытые
-- внешними клиентами, в табель не попадали вовсе.
--
-- Триггер зеркалит каждую закрытую сессию в журнал «Учёта времени»:
--   * поля и журнал — из источника табеля (`timesheet_settings`) для сущности
--     записи-хоста: ровно то, что читает RPC табеля; никакие сущности не
--     хардкодятся;
--   * если сущность в табель не входит, но у неё настроен «Учёт времени»
--     (`timeTracking` в определении) — берутся её поля: записи видны во
--     вкладке «Учёт времени» записи-хоста, как раньше делал клиентский мост
--     (табель такие сущности не считает — это его настройки);
--   * запись детерминированная: id = `record-atj-<id сессии>` (префикс `ats-`
--     срезается) — те же id, что использовал клиентский мост, поэтому дублей
--     нет, а повторное зеркалирование освежает значения;
--   * сотрудник — запись справочника «Пользователи» (`shared.usersEntityId`):
--     сессии из приложения пишут auth-uuid, codex — id записи; нет записи —
--     сессия пропускается;
--   * часы — `seconds/3600`, иначе отрезок старт→стоп; сотые, десятичная
--     запятая (формат decimal-полей);
--   * старт/стоп — локальное время Europe/Moscow в формате datetime-полей;
--   * «Способ» — опция «Таймер»;
--   * название журнальной записи — из названия записи-хоста (locked-поле).
--
-- Зеркало не ломает запись сессии: ошибка зеркала пишется warning'ом в логи
-- Postgres, сама сессия сохраняется; хвост можно догнать повтором
-- бэкфейл-скрипта.
--
-- Существующие закрытые сессии переносит разовый скрипт
-- `scripts/backfill-automation-task-sessions.sql` (функции здесь те же).
--
-- Функции внутренние: их вызывают триггер и разовый бэкфейл от имени
-- администратора БД, клиентам они не нужны.

create or replace function public.automation_task_session_journal_id(p_session_id text)
returns text
language sql
immutable
as $$
  select 'record-atj-' ||
    case when p_session_id like 'ats-%' then substr(p_session_id, 5) else p_session_id end;
$$;

create or replace function public.automation_task_session_mirror(p_session_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session public.automation_task_time_sessions;
  v_task record;
  v_host record;
  v_cfg jsonb;
  v_src jsonb;
  v_tt jsonb;
  v_entry_id text;
  v_entry public.entities;
  v_users_entity text;
  v_f_link text;
  v_f_emp text;
  v_f_start text;
  v_f_end text;
  v_f_hours text;
  v_f_method text;
  v_f_timer text;
  v_entry_name text;
  v_host_name text;
  v_employee text;
  v_hours numeric;
  v_values jsonb;
begin
  select * into v_session
    from public.automation_task_time_sessions where id = p_session_id;
  if not found or v_session.ended_at is null then return null; end if;

  -- Задача → запись-хост.
  select entity_id, record_id into v_task
    from public.automation_tasks where id = v_session.task_id;
  if not found
    or nullif(btrim(coalesce(v_task.entity_id, '')), '') is null
    or nullif(btrim(coalesce(v_task.record_id, '')), '') is null then
    return null;
  end if;

  select * into v_host from public.entity_records
    where entity_id = v_task.entity_id and id = v_task.record_id;
  if not found then return null; end if;

  -- Поля журнала: из источника табеля этой сущности; если сущность в табель
  -- не входит, но у неё настроен «Учёт времени» — из её timeTracking.
  select config into v_cfg from public.timesheet_settings where id = 'default';
  select s into v_src
    from jsonb_array_elements(coalesce(v_cfg -> 'sources', '[]'::jsonb)) s
    where coalesce(s ->> 'hostEntityId', s ->> 'source') = v_task.entity_id
    limit 1;

  if v_src is not null then
    v_entry_id := v_src ->> 'entryEntityId';
    v_f_link   := v_src #>> '{fields,link,path,0}';
    v_f_emp    := v_src #>> '{fields,employee,path,0}';
    v_f_start  := v_src #>> '{fields,start,path,0}';
    v_f_end    := v_src #>> '{fields,end,path,0}';
    v_f_hours  := v_src #>> '{fields,hours,path,0}';
    v_f_method := v_src #>> '{fields,method,path,0}';
    v_f_timer  := v_src #>> '{fields,timerOption}';
  else
    select definition -> 'timeTracking' into v_tt
      from public.entities where id = v_task.entity_id;
    v_entry_id := v_tt ->> 'entryEntityId';
    v_f_link   := v_tt ->> 'linkFieldId';
    v_f_emp    := v_tt ->> 'employeeFieldId';
    v_f_start  := v_tt ->> 'startFieldId';
    v_f_end    := v_tt ->> 'endFieldId';
    v_f_hours  := v_tt ->> 'hoursFieldId';
    v_f_method := v_tt ->> 'methodFieldId';
    v_f_timer  := v_tt ->> 'timerOptionId';
  end if;

  select * into v_entry from public.entities
    where id = nullif(btrim(coalesce(v_entry_id, '')), '');
  if not found then return null; end if;

  if coalesce(v_f_link, '') = '' or coalesce(v_f_emp, '') = ''
    or coalesce(v_f_start, '') = '' or coalesce(v_f_end, '') = ''
    or coalesce(v_f_hours, '') = '' then
    return null;
  end if;

  -- Сотрудник: запись «Пользователей». Сессии из приложения пишут auth-uuid,
  -- codex — id записи «Пользователей»; резолвим оба варианта.
  v_users_entity := coalesce(v_cfg #>> '{shared,usersEntityId}', 'entity-system-users');
  if v_session.user_id is not null then
    select r.id into v_employee
      from public.entity_records r
      where r.entity_id = v_users_entity
        and (r.auth_user_id::text = lower(v_session.user_id) or r.id = v_session.user_id)
      limit 1;
  end if;
  if v_employee is null then return null; end if;

  -- Часы: секунды сессии, иначе отрезок старт→стоп; сотые, как в UI.
  v_hours := case
    when v_session.seconds > 0 then round(v_session.seconds::numeric / 3600, 2)
    else round(
      extract(epoch from (v_session.ended_at - v_session.started_at)) / 3600.0, 2)
  end;
  if v_hours is null or v_hours <= 0 then return null; end if;

  -- Значения (как в клиентской записи «Учёта времени»): связь на запись-хост,
  -- сотрудник, старт/стоп в локальном времени проекта, часы с запятой.
  v_values := jsonb_build_object(
    v_f_link, v_task.record_id,
    v_f_emp, v_employee,
    v_f_start, to_char(v_session.started_at at time zone 'Europe/Moscow',
      'YYYY-MM-DD"T"HH24:MI:SS'),
    v_f_end, to_char(v_session.ended_at at time zone 'Europe/Moscow',
      'YYYY-MM-DD"T"HH24:MI:SS'),
    v_f_hours, replace(round(v_hours, 2)::text, '.', ',')
  );
  if coalesce(v_f_method, '') <> '' and coalesce(v_f_timer, '') <> '' then
    v_values := jsonb_set(v_values, array[v_f_method], to_jsonb(v_f_timer));
  end if;

  -- Название журнальной записи — из названия записи-хоста (locked-поле).
  select f ->> 'id' into v_entry_name
    from jsonb_array_elements(coalesce(v_entry.definition -> 'fields', '[]'::jsonb)) f
    where coalesce((f ->> 'locked')::boolean, false)
    limit 1;
  select f ->> 'id' into v_host_name
    from jsonb_array_elements(
      coalesce((select definition from public.entities where id = v_task.entity_id) -> 'fields', '[]'::jsonb)) f
    where coalesce((f ->> 'locked')::boolean, false)
    limit 1;
  if v_entry_name is not null and v_host_name is not null then
    v_values := jsonb_set(v_values, array[v_entry_name],
      to_jsonb(btrim(coalesce(v_host.field_values ->> v_host_name, ''))));
  end if;

  insert into public.entity_records as er
    (id, entity_id, field_values, schema_version, created_by)
  values
    (public.automation_task_session_journal_id(p_session_id),
     v_entry.id, v_values, v_entry.published_version, v_session.user_id)
  on conflict (id) do update
    set field_values = excluded.field_values,
        updated_at = now(),
        schema_version = excluded.schema_version;
  return public.automation_task_session_journal_id(p_session_id);
end;
$$;

create or replace function public.automation_task_session_mirror_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.automation_task_session_mirror(new.id);
  return new;
exception
  when others then
    -- Зеркало — best effort: сессия должна сохраниться даже при сбое
    -- зеркала; пропущенный факт догоняется повтором бэкфейл-скрипта.
    raise warning 'automation_task_session_mirror failed for %: % (%)',
      new.id, sqlerrm, sqlstate;
    return new;
end;
$$;

revoke all on function
  public.automation_task_session_journal_id(text),
  public.automation_task_session_mirror(text),
  public.automation_task_session_mirror_trigger()
from public, anon, authenticated;

drop trigger if exists automation_task_sessions_mirror
  on public.automation_task_time_sessions;
create trigger automation_task_sessions_mirror
after insert or update of ended_at, seconds
on public.automation_task_time_sessions
for each row
when (new.ended_at is not null)
execute function public.automation_task_session_mirror_trigger();
