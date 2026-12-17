-- Разовый бэкфейл: перенос существующих закрытых сессий задач автоматизаций
-- в журналы «Учёта времени» табеля.
--
-- Запускается администратором БД на тесте и проде ДО влития ветки
-- feat/automation-sessions-to-timesheet.
--
-- Supabase SQL Editor (Dashboard → SQL Editor): вставить файл целиком и
-- выполнить. Результат последней команды — сводка (перенесено / пропущено /
-- всего журнальных записей); детализацию пропусков видно, если выполнить
-- последний блок отдельно (выделить и запустить только его).
--
-- Либо через psql:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/backfill-automation-task-sessions.sql
--
-- Скрипт самодостаточный: определяет те же функции-зеркало и триггер, что и
-- миграция 20261217100000_automation_sessions_to_timesheet.sql (после мержа
-- миграция пересоздаёт их без изменений), затем зеркалит все закрытые сессии.
-- Повторы безопасны: журнальная запись каждой сессии детерминирована
-- (`record-atj-<id сессии>`), зеркало обновляет значения, дублей нет.
--
-- В конце — отчёт: сколько сессий перенесено, сколько пропущено и почему.

-- 1. Функции-зеркало (идентичны миграции).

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

-- 2. Перенос существующих закрытых сессий.

-- 2. Перенос существующих закрытых сессий (SQL Editor показывает результат
-- последней команды, поэтому перенос, детали и сводка — три команды).

-- 2a. Зеркалирование всех закрытых сессий. Идемпотентно: upsert по
-- детерминированному id, повторы освежают значения без дублей.

with backfilled as (
  select s.id,
         public.automation_task_session_mirror(s.id) as entry_id
  from public.automation_task_time_sessions s
  where s.ended_at is not null
)
select
  count(*) filter (where entry_id is not null) as mirrored_now,
  count(*) filter (where entry_id is null)     as skipped_now
from backfilled;

-- 2b. Детали пропусков: сессии без журнальной записи и причина. Этот блок
-- можно выполнить отдельно (выделить и запустить).

with skipped as (
  select s.id,
    case
      when t.id is null then 'задача не найдена'
      when nullif(btrim(coalesce(t.entity_id, '')), '') is null
        or nullif(btrim(coalesce(t.record_id, '')), '') is null
        then 'у задачи нет записи-хоста'
      when not exists (
        select 1 from public.entity_records er
        where er.entity_id = t.entity_id and er.id = t.record_id)
        then 'запись-хост не найдена'
      when not exists (
        select 1 from public.timesheet_settings ts,
          jsonb_array_elements(coalesce(ts.config -> 'sources', '[]'::jsonb)) src
        where ts.id = 'default'
          and coalesce(src ->> 'hostEntityId', src ->> 'source') = t.entity_id)
        and not exists (
          select 1 from public.entities e
          where e.id = t.entity_id
            and nullif(btrim(coalesce(e.definition -> 'timeTracking' ->> 'entryEntityId', '')), '') is not null)
        then 'у хоста нет ни источника табеля, ни «Учёта времени»'
      when s.user_id is null then 'сессия без сотрудника'
      when not exists (
        select 1 from public.entity_records r
        where r.entity_id = coalesce(
            (select ts.config #>> '{shared,usersEntityId}'
              from public.timesheet_settings ts where ts.id = 'default'),
            'entity-system-users')
          and (r.auth_user_id::text = lower(s.user_id) or r.id = s.user_id))
        then 'сотрудник не найден в «Пользователях»'
      else 'нулевые часы'
    end as reason
  from public.automation_task_time_sessions s
  left join public.automation_tasks t on t.id = s.task_id
  where s.ended_at is not null
    and not exists (
      select 1 from public.entity_records er
      where er.id = public.automation_task_session_journal_id(s.id))
)
select reason, count(*) from skipped group by reason order by 2 desc;

-- 2c. Сводка (её и показывает SQL Editor после полного прогона).

select
  count(*) filter (where mirrored)      as mirrored,
  count(*) filter (where not mirrored)  as skipped,
  (select count(*) from public.entity_records er
    where er.id like 'record-atj-%')     as journal_rows_total
from (
  select exists (
    select 1 from public.entity_records er
    where er.id = public.automation_task_session_journal_id(s.id)
  ) as mirrored
  from public.automation_task_time_sessions s
  where s.ended_at is not null
) closed;
