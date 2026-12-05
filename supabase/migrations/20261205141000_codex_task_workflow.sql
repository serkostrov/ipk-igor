-- Validate task materials and timers before calling the existing workflow RPC.
begin;

create function private.codex_task_upload_rule(p_def jsonb, p_task jsonb, p_outcome jsonb)
returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  v_material text;
  v_parts text[];
  v_tab jsonb;
begin
  select m into v_material from jsonb_array_elements_text(coalesce(p_task -> 'materials', '[]'))
    with ordinality as materials(m, ord)
  where m like 'uploadTarget:%' and btrim(split_part(m, ':', 2)) <> '' order by ord limit 1;
  if v_material is not null then
    v_parts := string_to_array(v_material, ':');
    return jsonb_build_object('tabId', btrim(v_parts[2]),
      'folderId', nullif(nullif(btrim(v_parts[3]), '*'), ''), 'required', 'required' = any(v_parts[4:]));
  end if;
  if p_task #>> '{fieldAccess,requireAttachment}' = 'true'
     or p_outcome #>> '{fieldAccess,requireAttachment}' = 'true' then
    v_tab := private.codex_task_files_tab(p_def, null);
    return jsonb_build_object('tabId', v_tab ->> 'id', 'folderId', v_tab #>> '{defaultFolders,0,id}', 'required', true);
  end if;
  return null;
end;
$$;

create function private.codex_task_upload_ready(p_def jsonb, p_values jsonb, p_rule jsonb)
returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  v_tab jsonb;
  v_entries jsonb;
  v_folder_id text := p_rule ->> 'folderId';
  v_parent text;
begin
  if p_rule ->> 'required' is distinct from 'true' then return true; end if;
  if p_rule ->> 'tabId' is null then return false; end if;
  v_tab := private.codex_task_files_tab(p_def, p_rule ->> 'tabId');
  if v_tab is null then return false; end if;
  v_entries := private.codex_comment_entries(p_values ->> ('__tab_files__:' || (v_tab ->> 'id')));
  if v_folder_id is null then
    return v_entries @> '[{"kind":"file"}]'::jsonb;
  end if;
  v_parent := private.codex_task_default_folder_entry(v_entries,
    private.codex_task_default_folder_name(v_tab, v_folder_id));
  if v_parent is null then return false; end if;
  return exists (
    with recursive folders(id) as (
      select v_parent
      union
      select f ->> 'id' from jsonb_array_elements(v_entries) f join folders d on d.id = f ->> 'parentId'
      where f ->> 'kind' = 'folder'
    )
    select 1 from jsonb_array_elements(v_entries) f join folders d on d.id = f ->> 'parentId'
    where f ->> 'kind' = 'file'
  );
end;
$$;

create function private.codex_task_time_total(p_step text)
returns bigint
language sql stable set search_path = ''
as $$
  select coalesce(sum(case when seconds > 0 then seconds
    else greatest(0, floor(extract(epoch from ended_at - started_at)))::integer end), 0)
  from public.automation_task_time_sessions where task_id = p_step and ended_at is not null;
$$;

-- This reports unsupported action types and unmet prerequisites without bypassing them.
create function private.codex_task_step_blocker(
  p_def jsonb, p_record public.entity_records, p_task public.automation_tasks, p_outcome jsonb, p_user uuid
)
returns text
language sql stable set search_path = ''
as $$
  select case
    when exists (
      select 1 from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]')) a
      where coalesce(a ->> 'kind', '') not in ('setField', 'noop', 'cancelTasks', 'requireFields', 'viewField', 'viewTabs')
    ) then 'у кнопки есть действия, которые выполняются только в CRM'
    when jsonb_array_length(coalesce(p_outcome #> '{fieldAccess,relatedRequiredIds}', '[]')) > 0
      then 'нужно заполнить поля связанных записей в CRM'
    when exists (
      select 1
      from jsonb_array_elements_text(
        coalesce(p_outcome #> '{fieldAccess,requiredFieldIds}', '[]') ||
        coalesce((select jsonb_agg(f) from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]')) a
          cross join lateral jsonb_array_elements(coalesce(a -> 'fieldIds', '[]')) f
          where a ->> 'kind' = 'requireFields'), '[]')
      ) required(field_id)
      cross join lateral (select private.codex_field(p_def, required.field_id) as f) field
      where field.f ->> 'type' not in ('text', 'textarea', 'boolean', 'formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours')
        and btrim(coalesce(p_record.field_values ->> required.field_id, '')) = ''
    ) then 'нужно заполнить дополнительные обязательные поля в CRM'
    when not private.codex_task_upload_ready(p_def, p_record.field_values,
      private.codex_task_upload_rule(p_def, p_task.config, p_outcome))
      then 'нужно приложить файл в указанную папку или вкладку'
    when p_user is not null and exists (
      select 1 from public.automation_task_time_sessions s where s.task_id = p_task.id and s.ended_at is null
        and s.user_id in (p_user::text, private.codex_profile_id(p_user))
    ) then 'остановите таймер задачи'
    when coalesce(p_task.config -> 'materials', '[]') ? 'requireTimeTracking'
      and private.codex_task_time_total(p_task.id) = 0 then 'нужно записать время работы по заданию'
  end;
$$;

create function private.codex_task_step_buttons(p_def jsonb, p_record public.entity_records, p_user uuid)
returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'automationTaskId', t.id, 'name', t.name, 'assignee', private.codex_record_title(t.assignee_user_id),
    'requiresTimeTracking', coalesce(t.config -> 'materials', '[]') ? 'requireTimeTracking',
    'trackedSeconds', private.codex_task_time_total(t.id),
    'buttons', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'outcomeId', o ->> 'id', 'label', o ->> 'label', 'fields', private.codex_outcome_fields(p_def, o),
      'uploadTarget', private.codex_task_upload_rule(p_def, t.config, o),
      'onlyInCrm', case when rule.reason like '% в CRM' then rule.reason end,
      'blockedReason', rule.reason
    )) order by ord), '[]'::jsonb)
    from jsonb_array_elements(coalesce(t.config -> 'outcomes', '[]')) with ordinality as options(o, ord)
    cross join lateral (select private.codex_task_step_blocker(p_def, p_record, t, o, p_user) as reason) rule)
  ) order by t.created_at), '[]'::jsonb)
  from public.automation_tasks t where t.record_id = p_record.id and t.status in ('pending', 'returned');
$$;

create function public.codex_task_time(
  p_token text, p_task_id text, p_step_id text, p_action text, p_request_id uuid, p_seconds integer
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := coalesce(private.codex_profile_id(v_user), v_user::text);
  v_record public.entity_records;
  v_step public.automation_tasks;
  v_session public.automation_task_time_sessions;
  v_now timestamptz;
  v_result jsonb;
begin
  if p_action not in ('list', 'start', 'stop', 'add') then
    raise exception 'Неизвестное действие с таймером' using errcode = '22023';
  end if;
  if p_action <> 'list' then
    if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
    v_result := private.codex_replay(p_request_id, v_user, 'task_time_' || p_action);
    if v_result is not null then return v_result; end if;
  end if;
  v_record := private.codex_task_record(p_task_id);
  if p_action = 'list' then
    return jsonb_build_object('taskId', v_record.id, 'sessions', (
      select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'automationTaskId', s.task_id, 'step', s.step,
        'user', private.codex_record_title(s.user_id), 'startedAt', s.started_at, 'endedAt', s.ended_at,
        'seconds', s.seconds, 'yours', coalesce(s.user_id in (v_profile, v_user::text), false)
      ) order by s.started_at desc), '[]'::jsonb)
      from (select s.*, t.name as step from public.automation_task_time_sessions s
        join public.automation_tasks t on t.id = s.task_id
        where t.record_id = v_record.id and (p_step_id is null or t.id = p_step_id)
        order by s.started_at desc limit 50) s
    ));
  end if;
  select * into v_step from public.automation_tasks where id = p_step_id and record_id = v_record.id for update;
  if not found or (p_action <> 'stop' and v_step.status not in ('pending', 'returned')) then
    raise exception 'Этап задачи недоступен' using errcode = '22023';
  end if;
  select * into v_session from public.automation_task_time_sessions
  where task_id = v_step.id and ended_at is null and user_id in (v_user::text, v_profile)
  order by started_at desc, id limit 1 for update;
  v_now := clock_timestamp();
  if p_action = 'start' and v_session.id is null then
    insert into public.automation_task_time_sessions (id, task_id, user_id, started_at)
    values ('ats-' || gen_random_uuid(), v_step.id, v_profile, v_now) returning * into v_session;
  elsif p_action = 'stop' then
    if v_session.id is null then raise exception 'На этом этапе у вас нет запущенного таймера' using errcode = '22023'; end if;
    update public.automation_task_time_sessions set ended_at = v_now,
      seconds = greatest(0, floor(extract(epoch from v_now - started_at)))::integer
    where id = v_session.id returning * into v_session;
  elsif p_action = 'add' then
    if v_session.id is not null then raise exception 'Сначала остановите таймер' using errcode = '22023'; end if;
    if p_seconds is null or p_seconds not between 1 and 86400 then
      raise exception 'Укажите длительность от секунды до 24 часов' using errcode = '22023';
    end if;
    insert into public.automation_task_time_sessions (id, task_id, user_id, started_at, ended_at, seconds)
    values ('ats-' || gen_random_uuid(), v_step.id, v_profile, v_now - make_interval(secs => p_seconds), v_now, p_seconds)
    returning * into v_session;
  end if;
  return private.codex_remember(p_request_id, v_user, 'task_time_' || p_action, jsonb_build_object(
    'taskId', v_record.id, 'automationTaskId', v_step.id, 'sessionId', v_session.id,
    'startedAt', v_session.started_at, 'endedAt', v_session.ended_at, 'seconds', v_session.seconds));
end;
$$;

create function public.codex_task_history(p_token text, p_task_id text, p_limit integer, p_offset integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_record public.entity_records;
  v_def jsonb := (private.codex_task_entity()).definition;
begin
  perform private.codex_require(p_token);
  v_record := private.codex_task_record(p_task_id);
  return (select jsonb_build_object('taskId', v_record.id, 'items', coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'action', e.action, 'createdAt', e.created_at,
    'actor', private.codex_record_title(private.codex_profile_id(e.actor_id)),
    'changes', (select coalesce(jsonb_object_agg(f ->> 'name', jsonb_build_object(
      'old', private.codex_field_value(v_def, f ->> 'id', c.value ->> 'old'),
      'new', private.codex_field_value(v_def, f ->> 'id', c.value ->> 'new')
    )), '{}'::jsonb) from jsonb_each(e.changes) c
    join lateral (select private.codex_field(v_def, c.key) as f) s on s.f is not null
    where f ->> 'type' <> 'file')
  ) order by e.created_at desc, e.id desc), '[]'::jsonb)) from (
    select * from public.entity_record_events where entity_id = v_record.entity_id and record_id = v_record.id
    order by created_at desc, id desc limit greatest(1, least(coalesce(p_limit, 20), 50)) offset greatest(p_offset, 0)
  ) e);
end;
$$;

create function public.codex_task_delete(p_token text, p_task_id text, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_record public.entity_records;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'delete_task');
  if v_result is not null then return v_result; end if;
  v_record := private.codex_task_record(p_task_id);
  v_result := public.delete_entity_record_cascade(v_record.id);
  return private.codex_remember(p_request_id, v_user, 'delete_task', jsonb_build_object(
    'taskId', v_record.id, 'deleted', jsonb_array_length(v_result) > 0));
end;
$$;

create or replace function public.codex_get_task(p_token text, p_task_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities;
  v_record public.entity_records;
  v_fields jsonb;
  v_comments jsonb;
begin
  v_entity := private.codex_task_entity();
  v_record := private.codex_task_record(p_task_id);

  select coalesce(jsonb_object_agg(f ->> 'name', v), '{}'::jsonb) into v_fields
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as s(f, ord)
  cross join lateral (
    select private.codex_field_value(v_entity.definition, f ->> 'id', v_record.field_values ->> (f ->> 'id')) as v
  ) val
  where f ->> 'type' not in ('formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file')
    and val.v is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c ->> 'id',
    'author', private.codex_record_title(c ->> 'authorId'),
    'canEdit', coalesce(c ->> 'authorId' = private.codex_profile_id(v_user), false),
    'createdAt', c ->> 'createdAt',
    'text', c ->> 'text', 'editedAt', c ->> 'editedAt',
    'links', coalesce(nullif(c -> 'links', 'null'), '[]'),
    'attachments', (select coalesce(jsonb_agg(a - 'storagePath' - 'dataUrl' order by ord), '[]'::jsonb)
      from jsonb_array_elements(coalesce(nullif(c -> 'attachments', 'null'), '[]')) with ordinality as files(a, ord))
  )), '[]'::jsonb) into v_comments
  from (
    select c from jsonb_array_elements(private.codex_comment_entries(
      v_record.field_values ->> ('__tab_records__:' || (v_task ->> 'commentsTab'))
    )) c
    limit 30
  ) s;

  return jsonb_build_object(
    'id', v_record.id,
    'entityId', v_entity.id,
    'createdAt', v_record.created_at,
    'updatedAt', v_record.updated_at,
    'fields', v_fields,
    'comments', v_comments,
    'fileTabs', private.codex_task_file_tabs(v_entity.definition, v_record.field_values),
    'actions', private.codex_task_step_buttons(v_entity.definition, v_record, v_user)
  );
end;
$$;

create or replace function public.codex_task_action(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_automation_task_id text,
  p_outcome_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_entity public.entities := private.codex_task_entity();
  v_record public.entity_records;
  v_auto public.automation_tasks;
  v_outcome jsonb;
  v_blocker text;
  v_allowed jsonb;
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_key text;
  v_missing text;
  v_comment text;
  v_patch jsonb := '{}'::jsonb;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_action');
  if v_result is not null then
    return v_result;
  end if;
  if jsonb_typeof(v_values) <> 'object' then
    raise exception 'values — объект {id поля: текст}' using errcode = '22023';
  end if;

  v_record := private.codex_task_record(p_task_id);
  select * into v_auto from public.automation_tasks
  where id = p_automation_task_id and record_id = v_record.id
  for update;
  if not found or v_auto.status not in ('pending', 'returned') then
    raise exception 'Это действие задачи уже недоступно. Обновите карточку задачи.' using errcode = '22023';
  end if;

  select o into v_outcome
  from jsonb_array_elements(coalesce(v_auto.config -> 'outcomes', '[]'::jsonb)) o
  where o ->> 'id' = p_outcome_id;
  if v_outcome is null then
    raise exception 'Кнопка не найдена' using errcode = '22023';
  end if;
  -- Lock the record after the step, then read the current files and fields.
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_blocker := private.codex_task_step_blocker(v_entity.definition, v_record, v_auto, v_outcome, v_user);
  if v_blocker is not null then
    raise exception 'Действие пока недоступно: %', v_blocker using errcode = '22023';
  end if;

  v_allowed := private.codex_outcome_fields(v_entity.definition, v_outcome);
  for v_key in select jsonb_object_keys(v_values) loop
    if not exists (select 1 from jsonb_array_elements(v_allowed) f where f ->> 'id' = v_key) then
      raise exception 'Поле % не запрашивается этой кнопкой', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_values -> v_key) <> 'string' then
      raise exception 'Значение поля % — текст', v_key using errcode = '22023';
    end if;
    v_patch := v_patch || jsonb_build_object(v_key, btrim(v_values ->> v_key));
  end loop;

  select string_agg(f ->> 'name', ', ') into v_missing
  from jsonb_array_elements(v_allowed) f
  where coalesce((f ->> 'required')::boolean, false)
    and btrim(coalesce(v_patch ->> (f ->> 'id'), v_record.field_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля: %', v_missing using errcode = '22023';
  end if;

  select string_agg((private.codex_field(v_entity.definition, c) ->> 'name') || ': ' || btrim(v), E'\n')
  into v_comment
  from jsonb_array_elements_text(coalesce(v_outcome #> '{fieldAccess,commentFieldIds}', '[]'::jsonb)) as t(c)
  cross join lateral (
    select coalesce(v_patch ->> c, v_record.field_values ->> c) as v
  ) val
  where btrim(coalesce(val.v, '')) <> '';

  if v_patch <> '{}'::jsonb or v_comment is not null then
    update public.entity_records
    set field_values = case
          when v_comment is null then field_values || v_patch
          else private.codex_prepend_comment(field_values || v_patch, v_comment, v_profile)
        end,
        updated_at = now()
    where id = v_record.id;
  end if;

  perform public.complete_automation_task(v_auto.id, p_outcome_id, v_user::text);

  select * into v_record from public.entity_records where id = v_record.id;
  return private.codex_remember(p_request_id, v_user, 'task_action',
    private.codex_task_summary(v_entity.definition, v_record)
      || jsonb_build_object('entityId', v_entity.id, 'pressed', v_outcome ->> 'label'));
end;
$$;

revoke all on function private.codex_task_upload_rule(jsonb, jsonb, jsonb),
  private.codex_task_upload_ready(jsonb, jsonb, jsonb), private.codex_task_time_total(text),
  private.codex_task_step_blocker(jsonb, public.entity_records, public.automation_tasks, jsonb, uuid),
  private.codex_task_step_buttons(jsonb, public.entity_records, uuid)
from public, anon, authenticated, service_role;

revoke all on function public.codex_task_time(text, text, text, text, uuid, integer),
  public.codex_task_history(text, text, integer, integer), public.codex_task_delete(text, text, uuid)
from public, anon, authenticated, service_role;

grant execute on function public.codex_task_time(text, text, text, text, uuid, integer),
  public.codex_task_history(text, text, integer, integer), public.codex_task_delete(text, text, uuid)
to service_role;

notify pgrst, 'reload schema';

commit;
