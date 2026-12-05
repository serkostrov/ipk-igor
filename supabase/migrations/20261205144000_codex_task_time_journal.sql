-- Write the same time entries shown by the record's «Учёт времени» tab.
begin;

create function private.codex_time_journal_config(p_entity public.entities)
returns jsonb
language sql stable set search_path = ''
as $$
  select cfg
  from (select p_entity.definition -> 'timeTracking' as cfg) c
  join public.entities j on j.id = c.cfg ->> 'entryEntityId'
  where j.id <> p_entity.id
    and private.codex_field(j.definition, cfg ->> 'linkFieldId') ->> 'relationEntityId' = p_entity.id
    and private.codex_field(j.definition, cfg ->> 'employeeFieldId') ->> 'relationEntityId' = 'entity-system-users'
    and private.codex_field(j.definition, cfg ->> 'startFieldId') ->> 'type' = 'datetime'
    and private.codex_field(j.definition, cfg ->> 'endFieldId') ->> 'type' = 'datetime'
    and private.codex_field(j.definition, cfg ->> 'hoursFieldId') ->> 'type' = 'number';
$$;

create function private.codex_time_journal_hours(p_value text)
returns numeric
language sql immutable set search_path = ''
as $$
  select case when p_value ~ '^[0-9]{1,6}([.,][0-9]{1,6})?$' then replace(p_value, ',', '.')::numeric else 0 end;
$$;

create function private.codex_time_journal_row(p_row public.entity_records, p_config jsonb, p_profile text)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_row.id, 'startedAt', p_row.field_values ->> (p_config ->> 'startFieldId'),
    'endedAt', nullif(p_row.field_values ->> (p_config ->> 'endFieldId'), ''),
    'hours', private.codex_time_journal_hours(p_row.field_values ->> (p_config ->> 'hoursFieldId')),
    'employee', private.codex_record_title(employee.id),
    'yours', coalesce(employee.id = p_profile, false),
    'comment', nullif(p_row.field_values ->> (p_config ->> 'commentFieldId'), ''),
    'running', nullif(p_row.field_values ->> (p_config ->> 'endFieldId'), '') is null
      and nullif(p_row.field_values ->> (p_config ->> 'startFieldId'), '') is not null,
    'method', case p_row.field_values ->> (p_config ->> 'methodFieldId')
      when p_config ->> 'timerOptionId' then 'timer'
      when p_config ->> 'manualOptionId' then 'manual' end
  )
  from (select (public.automation_field_ids(p_row.field_values ->> (p_config ->> 'employeeFieldId')))[1] as id) employee;
$$;

create function public.codex_task_journal_time(p_token text, p_task_id text, p_action text, p_request_id uuid, p_input jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_task public.entity_records := private.codex_task_record(p_task_id);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_config jsonb := private.codex_time_journal_config(v_entity);
  v_journal public.entities;
  v_row public.entity_records;
  v_entry_id text := nullif(p_input ->> 'entryId', '');
  v_comment text := btrim(p_input ->> 'comment');
  v_seconds integer := (p_input ->> 'seconds')::integer;
  v_start timestamp;
  v_end timestamp;
  v_now timestamp := clock_timestamp() at time zone 'Europe/Moscow';
  v_hours numeric;
  v_limit numeric;
  v_logged numeric;
  v_patch jsonb := '{}'::jsonb;
  v_kind text := 'task_journal_' || p_action;
  v_result jsonb;
begin
  if p_action not in ('list', 'start', 'stop', 'add', 'update', 'remove') or p_action is null then
    raise exception 'Неизвестное действие с журналом времени' using errcode = '22023';
  end if;
  if v_config is null then
    if p_action = 'list' then
      return jsonb_build_object('taskId', v_task.id, 'enabled', false, 'sessions', '[]'::jsonb);
    end if;
    raise exception 'Журнал времени не настроен для этой карточки' using errcode = '22023';
  end if;
  select * into v_journal from public.entities where id = v_config ->> 'entryEntityId';
  if p_action = 'list' then
    return (with matched as (
      select r.* from public.entity_records r where r.entity_id = v_journal.id
        and v_task.id = any(public.automation_field_ids(r.field_values ->> (v_config ->> 'linkFieldId')))
    ), recent as (
      select * from matched order by field_values ->> (v_config ->> 'startFieldId') desc nulls last, id desc limit 50
    )
    select jsonb_build_object('taskId', v_task.id, 'enabled', true,
      'totalHours', coalesce((select sum(private.codex_time_journal_hours(m.field_values ->> (v_config ->> 'hoursFieldId'))) from matched m), 0),
      'sessions', coalesce((select jsonb_agg(private.codex_time_journal_row(r, v_config, v_profile)
        order by r.field_values ->> (v_config ->> 'startFieldId') desc nulls last, r.id desc) from recent r), '[]'::jsonb)));
  end if;

  if p_request_id is null or v_profile is null then
    raise exception 'Для учёта времени нужен профиль сотрудника и идентификатор запроса' using errcode = '22023';
  end if;
  if length(v_comment) > 5000 or (v_seconds is not null and v_seconds not between 1 and 86400) then
    raise exception 'Проверьте длительность и длину комментария' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, v_kind);
  if v_result is not null then return v_result; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_profile, 31));
  v_now := clock_timestamp() at time zone 'Europe/Moscow';

  if p_action in ('stop', 'update', 'remove') then
    if p_action <> 'stop' and v_entry_id is null then
      raise exception 'Укажите ID записи из журнала времени задачи' using errcode = '22023';
    end if;
    select * into v_row from public.entity_records r
    where r.entity_id = v_journal.id
      and v_task.id = any(public.automation_field_ids(r.field_values ->> (v_config ->> 'linkFieldId')))
      and v_profile = any(public.automation_field_ids(r.field_values ->> (v_config ->> 'employeeFieldId')))
      and (v_entry_id is null or r.id = v_entry_id)
      and (p_action <> 'stop' or nullif(r.field_values ->> (v_config ->> 'endFieldId'), '') is null)
    order by r.field_values ->> (v_config ->> 'startFieldId') desc, r.id desc limit 1 for update;
    if not found then raise exception 'Подходящая запись своего времени в этой задаче не найдена' using errcode = '22023'; end if;
    if p_action <> 'stop' and nullif(v_row.field_values ->> (v_config ->> 'endFieldId'), '') is null then
      raise exception 'Сначала остановите таймер' using errcode = '22023';
    end if;
  end if;
  if p_action = 'remove' then
    perform public.delete_entity_record_cascade(v_row.id);
    return private.codex_remember(p_request_id, v_user, v_kind, jsonb_build_object(
      'taskId', v_task.id, 'entryId', v_row.id, 'deleted', true));
  end if;

  if p_action = 'start' then
    if exists (
      select 1 from public.entities e
      cross join lateral (select e.definition -> 'timeTracking' as cfg) journal
      join public.entity_records r on r.entity_id = cfg ->> 'entryEntityId'
      where v_profile = any(public.automation_field_ids(r.field_values ->> (cfg ->> 'employeeFieldId')))
        and nullif(r.field_values ->> (cfg ->> 'startFieldId'), '') is not null
        and nullif(r.field_values ->> (cfg ->> 'endFieldId'), '') is null
    ) then raise exception 'У вас уже работает таймер CRM. Сначала остановите его' using errcode = '22023'; end if;
    v_start := v_now;
  elsif p_action = 'stop' then
    v_start := nullif(v_row.field_values ->> (v_config ->> 'startFieldId'), '')::timestamp;
    v_end := v_now;
  else
    v_start := nullif(p_input ->> 'startedAt', '')::timestamptz at time zone 'Europe/Moscow';
    v_end := nullif(p_input ->> 'endedAt', '')::timestamptz at time zone 'Europe/Moscow';
    if v_row.id is not null then
      v_start := coalesce(v_start, nullif(v_row.field_values ->> (v_config ->> 'startFieldId'), '')::timestamp);
      if v_seconds is null then
        v_end := coalesce(v_end, nullif(v_row.field_values ->> (v_config ->> 'endFieldId'), '')::timestamp);
      end if;
    end if;
    if v_seconds is not null then
      if v_start is not null and v_end is not null then
        raise exception 'Передайте начало и окончание или длительность' using errcode = '22023';
      elsif v_start is not null then
        v_end := v_start + make_interval(secs => v_seconds);
      else
        v_end := coalesce(v_end, v_now);
        v_start := v_end - make_interval(secs => v_seconds);
      end if;
    end if;
  end if;
  if v_start is null or (p_action <> 'start' and (v_end is null or v_end < v_start
      or (p_action <> 'stop' and v_end = v_start))) then
    raise exception 'Укажите корректные начало и окончание или длительность' using errcode = '22023';
  end if;

  v_hours := coalesce(round(extract(epoch from v_end - v_start)::numeric / 3600, 2), 0);
  if p_action in ('add', 'update') then
    if v_start::date <> (v_end - interval '1 second')::date then
      raise exception 'Время за несколько дней запишите по отдельной записи на каждый день' using errcode = '22023';
    end if;
    v_limit := coalesce((v_config ->> 'dailyLimitHours')::numeric, 8);
    select coalesce(sum(private.codex_time_journal_hours(r.field_values ->> (v_config ->> 'hoursFieldId'))), 0) into v_logged
    from public.entity_records r where r.entity_id = v_journal.id and r.id is distinct from v_row.id
      and v_profile = any(public.automation_field_ids(r.field_values ->> (v_config ->> 'employeeFieldId')))
      and left(r.field_values ->> (v_config ->> 'startFieldId'), 10) = v_start::date::text;
    if v_limit > 0 and v_logged + v_hours > v_limit then
      raise exception 'Дневной лимит журнала % ч будет превышен', v_limit using errcode = '22023';
    end if;
  end if;

  v_patch := jsonb_build_object(
    v_config ->> 'startFieldId', to_char(v_start, 'YYYY-MM-DD"T"HH24:MI:SS'),
    v_config ->> 'endFieldId', coalesce(to_char(v_end, 'YYYY-MM-DD"T"HH24:MI:SS'), ''),
    v_config ->> 'hoursFieldId', v_hours::text
  );
  if v_config ->> 'commentFieldId' is not null and v_comment is not null then
    v_patch := v_patch || jsonb_build_object(v_config ->> 'commentFieldId', v_comment);
  end if;
  if v_row.id is null then
    v_patch := v_patch || coalesce((
      select jsonb_object_agg(f ->> 'targetFieldId', coalesce(v_task.field_values ->> (f ->> 'sourceFieldId'), ''))
      from jsonb_array_elements(coalesce(v_config -> 'context', '[]'::jsonb)) f
      where private.codex_field(v_journal.definition, f ->> 'targetFieldId') is not null
    ), '{}'::jsonb) || jsonb_build_object(
      v_config ->> 'linkFieldId', v_task.id,
      v_config ->> 'employeeFieldId', v_profile
    );
    if v_config ->> 'methodFieldId' is not null then
      v_patch := v_patch || jsonb_build_object(v_config ->> 'methodFieldId',
        coalesce(v_config ->> (case when p_action = 'start' then 'timerOptionId' else 'manualOptionId' end), ''));
    end if;
    v_patch := v_patch || coalesce((
      select jsonb_build_object(f ->> 'id', coalesce(v_task.field_values ->>
        (private.codex_task_bindings(v_entity.id, v_entity.definition) ->> 'title'), 'Сессия'))
      from jsonb_array_elements(v_journal.definition -> 'fields') f
      where f ->> 'type' = 'text' and lower(btrim(f ->> 'name')) = lower('Название') limit 1
    ), '{}'::jsonb);
    insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
    values ('record-codex-time-' || p_request_id, v_journal.id, v_patch, v_user::text, v_journal.published_version)
    returning * into v_row;
  else
    update public.entity_records set field_values = field_values || v_patch, updated_at = now()
    where id = v_row.id returning * into v_row;
  end if;
  return private.codex_remember(p_request_id, v_user, v_kind,
    private.codex_time_journal_row(v_row, v_config, v_profile) || jsonb_build_object('taskId', v_task.id));
end;
$$;

revoke all on function private.codex_time_journal_config(public.entities), private.codex_time_journal_hours(text),
  private.codex_time_journal_row(public.entity_records, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.codex_task_journal_time(text, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.codex_task_journal_time(text, text, text, uuid, jsonb) to service_role;

notify pgrst, 'reload schema';
commit;
