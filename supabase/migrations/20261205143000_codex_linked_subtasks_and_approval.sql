-- Use the database configuration for linked subtasks and the receiving employee.
begin;

create function private.codex_linked_subtasks(p_root public.entities)
returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object('entityId', e.id, 'fieldId', f ->> 'id', 'tabId', t ->> 'id')
  from jsonb_array_elements(p_root.definition -> 'tabs') with ordinality as tabs(t, ord)
  join public.entities e on e.id = t ->> 'linkedEntityId' and e.id <> p_root.id
  cross join lateral (select private.codex_field(e.definition, t ->> 'parentLinkFieldId') as f) field
  where t ->> 'kind' = 'entity' and t -> 'singleRecord' is distinct from 'true'::jsonb
    and (t ->> 'id' = 'tab-547a9441-5fb7-4fae-a10e-f93315b0f4bf' or t ->> 'name' ~ '[Пп]одзадач')
    and f ->> 'type' = 'relation' and f ->> 'relationEntityId' = p_root.id
    and f -> 'relationMultiple' is distinct from 'true'::jsonb
  order by case when t ->> 'id' = 'tab-547a9441-5fb7-4fae-a10e-f93315b0f4bf' then 0 else 1 end, ord
  limit 1;
$$;

create function private.codex_task_bindings(p_entity_id text, p_def jsonb)
returns jsonb
language sql stable set search_path = ''
as $$
  with settings as (
    select case when private.codex_config() #>> '{task,entityId}' = p_entity_id
      then (private.codex_config() -> 'task') || '{"acceptor":"field-1b7be50f-7eaf-453f-85c7-f312bbf4c4e0"}'
      else '{"acceptor":"field-a77be574-c9fb-4557-82a0-b0718c90cf24"}'::jsonb end as cfg
  ), slots(slot, label, kind, target, multiple) as (
    values ('title', 'Название', 'text', null, null::boolean),
      ('description', 'Описание', 'textarea', null, null),
      ('priority', 'Приоритет', 'list', null, false),
      ('status', 'Статус', 'list', null, false),
      ('assignee', 'Исполнитель', 'relation', 'entity-system-users', false),
      ('setter', 'Постановщик', 'relation', 'entity-system-users', false),
      ('acceptor', 'Принимающий', 'relation', 'entity-system-users', false),
      ('watchers', 'Наблюдатель', 'relation', 'entity-system-users', true),
      ('customers', 'Компания-заказчик', 'relation', private.codex_config() #>> '{legal,entityId}', true),
      ('deadline', 'Срок', 'datetime', null, null),
      ('startBefore', 'Начать до', 'datetime', null, null),
      ('result', 'Результат', 'textarea', null, null)
  )
  select coalesce((
    select jsonb_object_agg(s.slot, matched.id)
    from slots s cross join settings c
    cross join lateral (
      select f ->> 'id' as id
      from jsonb_array_elements(p_def -> 'fields') f
      where f ->> 'type' = s.kind
        and (s.target is null or f ->> 'relationEntityId' = s.target)
        and (s.multiple is null or coalesce((f ->> (case when s.kind = 'list' then 'listMultiple' else 'relationMultiple' end))::boolean, false) = s.multiple)
        and (f ->> 'id' = c.cfg ->> s.slot or lower(btrim(f ->> 'name')) = lower(s.label))
      order by case when f ->> 'id' = c.cfg ->> s.slot then 0 else 1 end, f ->> 'id'
      limit 1
    ) matched
  ), '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('commentsTab', (
    select t ->> 'id' from jsonb_array_elements(p_def -> 'tabs') as t cross join settings c
    where t ->> 'kind' = 'records'
      and (t ->> 'id' = c.cfg ->> 'commentsTab' or lower(btrim(t ->> 'name')) = lower('Комментарии'))
    order by case when t ->> 'id' = c.cfg ->> 'commentsTab' then 0 else 1 end, t ->> 'id'
    limit 1
  )));
$$;

create or replace function private.codex_task_record(p_task_id text)
returns public.entity_records
language plpgsql stable set search_path = ''
as $$
declare
  v_root public.entities := private.codex_task_entity();
  v_record public.entity_records;
begin
  select * into v_record from public.entity_records
  where id = p_task_id and entity_id in (v_root.id, private.codex_linked_subtasks(v_root) ->> 'entityId');
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  return v_record;
end;
$$;

create function private.codex_task_entity_for(p_task_id text, p_parent_task_id text)
returns public.entities
language plpgsql stable set search_path = ''
as $$
declare
  v_root public.entities := private.codex_task_entity();
  v_entity public.entities;
  v_link jsonb;
begin
  if p_task_id is not null then
    select * into v_entity from public.entities where id = (private.codex_task_record(p_task_id)).entity_id;
    return v_entity;
  end if;
  if p_parent_task_id is not null then
    v_link := private.codex_linked_subtasks(v_root);
    if v_link is not null then
      if (private.codex_task_record(p_parent_task_id)).entity_id is distinct from v_root.id then
        raise exception 'Родитель должен быть общей задачей' using errcode = '22023';
      end if;
      select * into v_entity from public.entities where id = v_link ->> 'entityId';
      return v_entity;
    end if;
  end if;
  return v_root;
end;
$$;

create function private.codex_task_link_field(p_entity_id text, p_def jsonb)
returns text
language sql stable set search_path = ''
as $$
  select coalesce((
    select link ->> 'fieldId'
    from (select private.codex_linked_subtasks(private.codex_task_entity()) as link) lookup
    where link ->> 'entityId' = p_entity_id
  ), private.codex_task_parent_field(p_entity_id, p_def));
$$;

create function private.codex_task_link_parent(p_entity public.entities, p_record_id text, p_parent_id text)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_root public.entities := private.codex_task_entity();
  v_link jsonb := private.codex_linked_subtasks(v_root);
  v_field text := v_link ->> 'fieldId';
begin
  if p_entity.id is distinct from v_link ->> 'entityId' then
    if v_link is not null then
      raise exception 'В CRM подзадача является отдельным типом записи. Создайте её под нужной общей задачей' using errcode = '22023';
    end if;
    return private.codex_task_parent_patch(p_entity, p_record_id, p_parent_id);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_root.id, 29));
  if p_parent_id is not null then
    perform 1 from public.entity_records where entity_id = v_root.id and id = p_parent_id for key share;
    if not found then raise exception 'Родительская общая задача не найдена' using errcode = '22023'; end if;
  elsif private.codex_field(p_entity.definition, v_field) -> 'required' = 'true'::jsonb then
    raise exception 'Родительская задача обязательна' using errcode = '22023';
  end if;
  return jsonb_build_object(v_field, coalesce(p_parent_id, ''));
end;
$$;

create function private.codex_task_comments_key(p_entity public.entities)
returns text
language plpgsql stable set search_path = ''
as $$
declare
  v_tab text := private.codex_task_bindings(p_entity.id, p_entity.definition) ->> 'commentsTab';
begin
  if v_tab is null then raise exception 'Вкладка «Комментарии» не найдена' using errcode = '22023'; end if;
  return '__tab_records__:' || v_tab;
end;
$$;

create function private.codex_check_receiving_transition(
  p_entity public.entities, p_values jsonb, p_step public.automation_tasks, p_outcome jsonb
)
returns void
language plpgsql stable set search_path = ''
as $$
declare
  v_binding jsonb := private.codex_task_bindings(p_entity.id, p_entity.definition);
  v_acceptor text := v_binding ->> 'acceptor';
  v_status text := v_binding ->> 'status';
begin
  if v_acceptor is null or cardinality(public.automation_field_ids(p_values ->> v_acceptor)) > 0 then return; end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]')) a
    join public.automation_task_templates t on t.scenario_id = p_step.scenario_id
      and t.trigger_option_id = a ->> 'value'
    where a ->> 'kind' = 'setField' and a ->> 'fieldId' = v_status
      and coalesce(t.enabled, true) and t.assignee ->> 'type' = 'field'
      and t.assignee ->> 'fieldId' = v_acceptor
  ) then
    raise exception 'Укажите принимающего перед переходом к его проверке' using errcode = '22023';
  end if;
end;
$$;

create function private.codex_restore_receiving_step(p_entity public.entities, p_record public.entity_records, p_user uuid)
returns void
language plpgsql set search_path = ''
as $$
declare
  v_binding jsonb := private.codex_task_bindings(p_entity.id, p_entity.definition);
  v_acceptor text := v_binding ->> 'acceptor';
  v_status_field text := v_binding ->> 'status';
  v_status text := (public.automation_field_ids(p_record.field_values ->> v_status_field))[1];
  v_template public.automation_task_templates;
  v_process_id text;
begin
  if v_status is null or v_acceptor is null then return; end if;
  -- Replay only a receiver step that the CRM actually skipped for this record.
  select t.* into v_template
  from public.automation_runs r
  cross join lateral jsonb_array_elements(r.actions_log) log
  join public.automation_task_templates t on t.id = log ->> 'templateId'
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes a on a.id = s.process_id
  where r.entity_id = p_entity.id and r.record_id = p_record.id
    and log ->> 'reason' = 'optional_field_assignee_empty'
    and a.enabled and a.entity_id = p_entity.id and a.trigger_field_id = v_status_field
    and t.trigger_option_id = v_status and coalesce(t.enabled, true)
    and coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'onEnter'
    and t.assignee ->> 'type' = 'field' and t.assignee ->> 'fieldId' = v_acceptor
    and public.automation_conditions_match(t.launch_conditions, p_record.field_values, p_record.field_values)
    and not exists (
      select 1 from public.automation_tasks x where x.record_id = p_record.id and x.template_id = t.id
        and (x.status in ('pending', 'returned') or x.created_at >= r.created_at)
    )
  order by r.created_at desc limit 1;
  if v_template.id is null then return; end if;
  select process_id into v_process_id from public.automation_scenarios where id = v_template.scenario_id;
  perform public.automation_spawn_template_for_record(v_template, v_process_id, p_entity.id, p_record.id,
    v_status_field, v_status, p_record.field_values, p_record.field_values, p_user::text);
end;
$$;

create or replace function private.codex_prepend_comment(p_values jsonb, p_text text, p_author text, p_key text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  with k as (select p_key as key)
  select p_values || jsonb_build_object(
    k.key,
    (jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid()::text,
      'text', p_text,
      'createdAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'authorId', p_author,
      'editedAt', null
    )) || private.codex_comment_entries(p_values ->> k.key))::text
  )
  from k;
$$;

create or replace function private.codex_task_bound_patch(p_entity public.entities, p_changes jsonb, p_create boolean default false)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  p_def jsonb := p_entity.definition;
  v_task jsonb := private.codex_task_bindings(p_entity.id, p_def);
  v_patch jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_ids text[];
  v_option text;
  v_date date;
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    return v_patch;
  end if;

  for v_key, v_value in select key, value from jsonb_each(p_changes) loop
    v_text := case when jsonb_typeof(v_value) = 'string' then btrim(v_value #>> '{}') end;
    if v_task ->> v_key is null then
      raise exception 'Поле % отсутствует в текущей конфигурации задачи', v_key using errcode = '22023';
    end if;
    case v_key
      when 'title' then
        if char_length(coalesce(v_text, '')) not between 1 and 300 then
          raise exception 'Название задачи: от 1 до 300 символов' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'title', v_text);
      when 'description', 'result' then
        if v_text is null then
          raise exception 'Поле % должно быть текстом', v_key using errcode = '22023';
        end if;
        if v_key = 'description' and v_text = '' then
          raise exception 'Нужно описание задачи' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, v_text);
      when 'priority' then
        v_option := private.codex_option_id(p_def, v_task ->> 'priority', v_text);
        if v_option is null then
          raise exception 'Неизвестный приоритет «%»', v_text using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'priority', v_option);
      when 'assignee', 'acceptor' then
        if v_key = 'acceptor' and v_value = 'null'::jsonb then
          if private.codex_field(p_def, v_task ->> v_key) -> 'required' = 'true'::jsonb then
            raise exception 'Укажите принимающего' using errcode = '22023';
          end if;
          v_patch := v_patch || jsonb_build_object(v_task ->> v_key, '');
          continue;
        end if;
        if not exists (
          select 1 from public.entity_records u
          where u.id = v_text and u.entity_id = 'entity-system-users'
        ) then
          raise exception 'Сотрудник для поля «%» не найден', private.codex_field(p_def, v_task ->> v_key) ->> 'name' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, v_text);
      when 'deadline', 'startBefore' then
        if v_text is null or v_text !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'Дата должна быть в формате ГГГГ-ММ-ДД' using errcode = '22023';
        end if;
        v_date := v_text::date;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, to_char(v_date, 'YYYY-MM-DD'));
      when 'watchers', 'customers' then
        if jsonb_typeof(v_value) <> 'array' then
          raise exception 'Поле % — список id', v_key using errcode = '22023';
        end if;
        select coalesce(array_agg(distinct btrim(x)), array[]::text[]) into v_ids
        from jsonb_array_elements_text(v_value) as t(x)
        where btrim(x) <> '';
        if exists (
          select 1 from unnest(v_ids) as i(id)
          where not exists (
            select 1 from public.entity_records r
            where r.id = i.id
              and r.entity_id = case v_key
                when 'watchers' then 'entity-system-users'
                else private.codex_config() #>> '{legal,entityId}'
              end
          )
        ) then
          raise exception '%: не найдены некоторые записи',
            case v_key when 'watchers' then 'Наблюдатели' else 'Компании-заказчики' end
            using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, array_to_string(v_ids, ','));
      when 'status' then
        if p_create or exists (
          select 1 from public.automation_processes a where a.entity_id = p_entity.id
            and a.enabled and a.trigger_field_id = v_task ->> 'status'
        ) then
          raise exception 'Статус меняется кнопками этапа CRM' using errcode = '22023';
        end if;
        v_option := private.codex_option_id(p_def, v_task ->> 'status', v_text);
        if v_option is null then raise exception 'Неизвестный статус «%»', v_text using errcode = '22023'; end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'status', v_option);
      else
        raise exception 'Поле % нельзя менять через Codex', v_key using errcode = '22023';
    end case;
  end loop;

  return v_patch;
end;
$$;

create or replace function public.codex_task_form(p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_entity public.entities := private.codex_task_entity();
  v_binding jsonb := private.codex_task_bindings(v_entity.id, v_entity.definition);
begin
  perform private.codex_require(p_token);
  return jsonb_build_object('priorities', private.codex_option_names(v_entity.definition, v_binding ->> 'priority'),
    'statuses', private.codex_option_names(v_entity.definition, v_binding ->> 'status'));
end;
$$;

create or replace function private.codex_task_summary(p_def jsonb, p_record public.entity_records)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with t as (select private.codex_task_bindings(p_record.entity_id, p_def) as b)
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_record.id,
    'parentTaskId', private.codex_task_parent_id(p_record.field_values,
      private.codex_task_link_field(p_record.entity_id, p_def)),
    'entityId', p_record.entity_id,
    'acceptor', private.codex_field_value(p_def, t.b ->> 'acceptor', p_record.field_values ->> (t.b ->> 'acceptor')) -> 0,
    'title', p_record.field_values ->> (t.b ->> 'title'),
    'status', private.codex_field_value(p_def, t.b ->> 'status', p_record.field_values ->> (t.b ->> 'status')),
    'priority', private.codex_field_value(p_def, t.b ->> 'priority', p_record.field_values ->> (t.b ->> 'priority')),
    'assignee', private.codex_field_value(p_def, t.b ->> 'assignee', p_record.field_values ->> (t.b ->> 'assignee')) -> 0,
    'setter', private.codex_field_value(p_def, t.b ->> 'setter', p_record.field_values ->> (t.b ->> 'setter')) -> 0,
    'deadline', nullif(p_record.field_values ->> (t.b ->> 'deadline'), ''),
    'createdAt', p_record.created_at
  ))
  from t;
$$;

create or replace function public.codex_list_tasks(p_token text, p_filter jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_root public.entities := private.codex_task_entity();
  v_task jsonb;
  v_entity public.entities;
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_person text := coalesce(nullif(btrim(v_filter ->> 'userId'), ''), private.codex_profile_id(v_user));
  v_parent_id text := nullif(btrim(v_filter ->> 'parentTaskId'), '');
  v_parent_field text;
  v_subtasks_only boolean := coalesce((v_filter ->> 'subtasksOnly')::boolean, false);
  v_link jsonb := private.codex_linked_subtasks(v_root);
  v_role text := coalesce(nullif(v_filter ->> 'role', ''), case when v_parent_id is not null then 'all' else 'any' end);
  v_statuses text[];
  v_query text := nullif(btrim(v_filter ->> 'query'), '');
  v_deadline_to date := nullif(v_filter ->> 'deadlineTo', '')::date;
  v_limit int := least(greatest(coalesce((v_filter ->> 'limit')::int, 20), 1), 50);
  v_offset int := greatest(coalesce((v_filter ->> 'offset')::int, 0), 0);
  v_items jsonb;
  v_total int;
begin
  v_entity := private.codex_task_entity_for(null, v_parent_id);
  if v_parent_id is null and v_subtasks_only and v_link is not null then
    select * into v_entity from public.entities where id = v_link ->> 'entityId';
  end if;
  v_task := private.codex_task_bindings(v_entity.id, v_entity.definition);
  v_parent_field := private.codex_task_link_field(v_entity.id, v_entity.definition);
  if (v_parent_id is not null or v_subtasks_only) and v_parent_field is null then
    raise exception 'Связь с подзадачами не настроена в CRM' using errcode = '22023';
  end if;
  if v_parent_id is not null then perform private.codex_task_record(v_parent_id); end if;
  if v_role not in ('any', 'assignee', 'setter', 'watcher', 'all') then
    raise exception 'role: any | assignee | setter | watcher | all' using errcode = '22023';
  end if;
  select array_agg(private.codex_option_id(v_entity.definition, v_task ->> 'status', s))
  into v_statuses
  from jsonb_array_elements_text(coalesce(v_filter -> 'statuses', '[]'::jsonb)) as t(s);
  if v_statuses is not null and array_position(v_statuses, null) is not null then
    raise exception 'Неизвестный статус. Возможные: %',
      private.codex_option_names(v_entity.definition, v_task ->> 'status') using errcode = '22023';
  end if;

  with matched as (
    select r.id, r.created_at,
      nullif(left(r.field_values ->> (v_task ->> 'deadline'), 10), '') as deadline
    from public.entity_records r
    where r.entity_id = v_entity.id
      and (v_parent_id is null or private.codex_task_parent_id(r.field_values, v_parent_field) = v_parent_id)
      and (not v_subtasks_only or v_entity.id <> v_root.id
        or private.codex_task_parent_id(r.field_values, v_parent_field) is not null)
      and (
        v_role = 'all'
        or (v_role in ('any', 'assignee') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'assignee'))))
        or (v_role in ('any', 'setter') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'setter'))))
        or (v_role in ('any', 'watcher') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'watchers'))))
      )
      and (v_statuses is null
        or (public.pts_ids(r.field_values ->> (v_task ->> 'status')))[1] = any(v_statuses))
      and (v_query is null
        or r.field_values ->> (v_task ->> 'title') ilike '%' || v_query || '%'
        or r.field_values ->> (v_task ->> 'description') ilike '%' || v_query || '%')
      and (v_deadline_to is null
        or nullif(left(r.field_values ->> (v_task ->> 'deadline'), 10), '')::date <= v_deadline_to)
  ),
  page as (
    select id, deadline, created_at from matched
    order by deadline asc nulls last, created_at desc, id
    limit v_limit offset v_offset
  )
  select
    (select count(*) from matched),
    coalesce((
      select jsonb_agg(private.codex_task_summary(v_entity.definition, r)
        order by p.deadline asc nulls last, p.created_at desc, p.id)
      from page p
      join public.entity_records r on r.id = p.id
    ), '[]'::jsonb)
  into v_total, v_items;

  return jsonb_build_object(
    'entityId', v_entity.id,
    'total', v_total,
    'hasMore', v_offset + v_limit < v_total,
    'items', v_items
  );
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
  v_task jsonb;
  v_root public.entities := private.codex_task_entity();
  v_link jsonb := private.codex_linked_subtasks(v_root);
  v_child_field text;
  v_child_entity_id text;
  v_entity public.entities;
  v_record public.entity_records;
  v_fields jsonb;
  v_comments jsonb;
  v_parent_field text;
  v_parent jsonb;
  v_child_count integer := 0;
begin
  v_entity := private.codex_task_entity_for(p_task_id, null);
  v_record := private.codex_task_record(p_task_id);
  v_task := private.codex_task_bindings(v_entity.id, v_entity.definition);
  v_parent_field := private.codex_task_link_field(v_entity.id, v_entity.definition);
  if v_parent_field is not null then
    select private.codex_task_summary(v_root.definition, r) into v_parent
    from public.entity_records r where r.entity_id = v_root.id
      and r.id = private.codex_task_parent_id(v_record.field_values, v_parent_field);
  end if;
  if v_entity.id = v_root.id then
    v_child_entity_id := coalesce(v_link ->> 'entityId', v_root.id);
    v_child_field := coalesce(v_link ->> 'fieldId', v_parent_field);
    if v_child_field is not null then
      select count(*) into v_child_count from public.entity_records r
      where r.entity_id = v_child_entity_id and private.codex_task_parent_id(r.field_values, v_child_field) = v_record.id;
    end if;
  end if;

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
    'parentTask', v_parent,
    'subtasksAvailable', v_child_field is not null,
    'priorityOptions', private.codex_option_names(v_entity.definition, v_task ->> 'priority'),
    'statusOptions', private.codex_option_names(v_entity.definition, v_task ->> 'status'),
    'workflow', exists (select 1 from public.automation_processes a where a.entity_id = v_entity.id
      and a.enabled and a.trigger_field_id = v_task ->> 'status'),
    'acceptor', private.codex_field_value(v_entity.definition, v_task ->> 'acceptor',
      v_record.field_values ->> (v_task ->> 'acceptor')) -> 0,
    'subtaskCount', v_child_count,
    'comments', v_comments,
    'fileTabs', private.codex_task_file_tabs(v_entity.definition, v_record.field_values),
    'actions', private.codex_task_step_buttons(v_entity.definition, v_record, v_user)
  );
end;
$$;

create or replace function public.codex_create_task(
  p_token text,
  p_request_id uuid,
  p_fields jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(null, p_fields ->> 'parentTaskId');
  v_now timestamp := now() at time zone 'Europe/Moscow';
  v_profile text := private.codex_profile_id(v_user);
  v_field jsonb;
  v_default jsonb;
  v_values jsonb := '{}'::jsonb;
  v_missing text;
  v_record_id text := 'record-codex-' || p_request_id::text;
  v_record public.entity_records;
  v_computed text[] := array['formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours'];
begin
  if p_request_id is null then
    raise exception 'Нужен идентификатор запроса (UUID)' using errcode = '22023';
  end if;
  if v_entity.id is null then
    raise exception 'Сущность задач не найдена' using errcode = '22023';
  end if;

  select * into v_record from public.entity_records where id = v_record_id;
  if found then
    if v_record.entity_id is distinct from v_entity.id or v_record.created_by is distinct from v_user::text then
      raise exception 'Этот идентификатор запроса уже использован' using errcode = '23505';
    end if;
    return private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id);
  end if;

  for v_field in select f from jsonb_array_elements(v_entity.definition -> 'fields') f loop
    v_default := v_field -> 'defaultValue';
    continue when jsonb_typeof(v_default) is distinct from 'object'
      or (v_field ->> 'type' = any(v_computed) and v_field -> 'allowManualInput' is distinct from 'true'::jsonb);
    case v_default ->> 'kind'
      when 'value' then
        if jsonb_typeof(v_default -> 'value') = 'string' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_default ->> 'value');
        end if;
      when 'today' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD'));
        end if;
      when 'now' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD"T"HH24:MI:SS'));
        end if;
      when 'currentUser' then
        if v_field ->> 'type' = 'relation' and v_profile is not null then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_profile);
        end if;
      else
        null;
    end case;
  end loop;

  v_values := v_values || private.codex_task_bound_patch(v_entity, p_fields - 'parentTaskId', true);
  if p_fields ? 'parentTaskId' then
    v_values := v_values || private.codex_task_link_parent(v_entity, v_record_id, p_fields ->> 'parentTaskId');
  end if;

  -- Required fields added later in the settings are reported, not skipped.
  select string_agg(f ->> 'name', ', ') into v_missing
  from jsonb_array_elements(v_entity.definition -> 'fields') f
  where f -> 'required' = 'true'::jsonb
    and not (f ->> 'type' = any(v_computed))
    and coalesce(jsonb_array_length(f -> 'visibilityConditions'), 0) = 0
    and btrim(coalesce(v_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля задачи: %', v_missing using errcode = '22023';
  end if;

  insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
  values (v_record_id, v_entity.id, v_values, v_user::text, v_entity.published_version)
  returning * into v_record;

  return private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id);
end;
$$;

create or replace function public.codex_update_task(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_record public.entity_records;
  v_patch jsonb;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'update_task');
  if v_result is not null then
    return v_result;
  end if;
  v_record := private.codex_task_record(p_task_id);
  v_patch := private.codex_task_bound_patch(v_entity, p_changes - 'parentTaskId');
  if p_changes ? 'parentTaskId' then
    v_patch := v_patch || private.codex_task_link_parent(v_entity, v_record.id, p_changes ->> 'parentTaskId');
  end if;
  if v_patch = '{}'::jsonb then
    raise exception 'Нечего менять' using errcode = '22023';
  end if;

  update public.entity_records
  set field_values = field_values || v_patch, updated_at = now()
  where id = v_record.id
  returning * into v_record;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;

  if p_changes ? 'acceptor' and p_changes ->> 'acceptor' is not null then
    perform private.codex_restore_receiving_step(v_entity, v_record, v_user);
  end if;
  return private.codex_remember(p_request_id, v_user, 'update_task',
    private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id));
end;
$$;

create or replace function public.codex_task_file_target(p_token text, p_task_id text, p_request_id uuid, p_parent_task_id text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, p_parent_task_id);
  v_task_id text := coalesce(p_task_id, 'record-codex-' || p_request_id);
begin
  if p_request_id is null or v_entity.id is null then
    raise exception 'Не указан идентификатор запроса или не найдена сущность задач' using errcode = '22023';
  end if;
  if p_task_id is not null then
    perform private.codex_task_record(p_task_id);
  end if;
  if exists (select 1 from private.codex_requests where request_id = p_request_id) then
    raise exception 'Запрос уже сохранён. Для новой загрузки укажите другой requestId' using errcode = '22023';
  end if;
  return jsonb_build_object('prefix', private.codex_task_file_prefix(v_entity.id, v_task_id, v_user, p_request_id));
end;
$$;

create or replace function public.codex_task_attach_files(
  p_token text, p_task_id text, p_request_id uuid, p_tab_id text, p_folder_id text,
  p_files jsonb, p_create_fields jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, p_create_fields ->> 'parentTaskId');
  v_task_id text := coalesce(p_task_id, 'record-codex-' || p_request_id);
  v_record public.entity_records;
  v_tab_id text := p_tab_id;
  v_folder_id text := p_folder_id;
  v_create_tab jsonb;
  v_tab jsonb;
  v_key text;
  v_entries jsonb;
  v_files jsonb;
  v_file jsonb;
  v_folder_name text;
  v_parent text;
  v_file_name text;
  v_stem text;
  v_extension text;
  v_suffix integer;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_result jsonb;
begin
  if p_request_id is null or v_entity.id is null then
    raise exception 'Не указан идентификатор запроса или не найдена сущность задач' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_attach_files');
  if v_result is not null then return v_result; end if;
  v_files := private.codex_task_uploaded_files(v_entity.id, v_task_id, v_user, p_request_id, p_files);
  if p_task_id is null then
    -- Match resolveEntityCreateUpload in the CRM create form.
    v_tab_id := nullif(btrim(v_entity.definition #>> '{createUpload,filesTabId}'), '');
    v_folder_id := null;
    if v_tab_id is not null then
      v_create_tab := private.codex_task_files_tab(v_entity.definition, v_tab_id);
      if v_create_tab is null then v_tab_id := null; end if;
    end if;
    if v_create_tab is not null then
      v_folder_id := nullif(btrim(v_entity.definition #>> '{createUpload,folderId}'), '');
      if v_folder_id is not null and private.codex_task_default_folder_name(v_create_tab, v_folder_id) is null then
        v_folder_id := v_create_tab #>> '{defaultFolders,0,id}';
      end if;
      if v_files = '[]'::jsonb and v_entity.definition #> '{createUpload,required}' = 'true'::jsonb
        and not exists (select 1 from public.entity_records where id = v_task_id and entity_id = v_entity.id) then
        raise exception 'Прикрепите хотя бы один файл, чтобы создать задачу' using errcode = '22023';
      end if;
    end if;
    if v_files = '[]'::jsonb then
      return public.codex_create_task(p_token, p_request_id, p_create_fields);
    end if;
  end if;
  if v_files = '[]'::jsonb then
    raise exception 'Прикрепите хотя бы один файл' using errcode = '22023';
  end if;
  v_tab := private.codex_task_files_tab(v_entity.definition, v_tab_id);
  if v_tab is null then
    raise exception 'Вкладка файлов не найдена' using errcode = '22023';
  end if;
  if p_task_id is null then
    perform public.codex_create_task(p_token, p_request_id, p_create_fields);
  end if;
  select * into v_record from public.entity_records where id = v_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_key := '__tab_files__:' || (v_tab ->> 'id');
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  if v_folder_id is not null then
    select f ->> 'id' into v_parent from jsonb_array_elements(v_entries) f
    where f ->> 'kind' = 'folder' and f ->> 'id' = v_folder_id;
    if v_parent is null then
      v_folder_name := private.codex_task_default_folder_name(v_tab, v_folder_id);
      if v_folder_name is null then raise exception 'Папка не найдена' using errcode = '22023'; end if;
      v_parent := private.codex_task_default_folder_entry(v_entries, v_folder_name);
      if v_parent is null then
        v_parent := gen_random_uuid()::text;
        v_entries := v_entries || jsonb_build_array(jsonb_build_object(
          'id', v_parent, 'name', v_folder_name, 'kind', 'folder', 'parentId', null, 'createdAt', v_now
        ));
      end if;
    end if;
  end if;
  for v_file in select * from jsonb_array_elements(v_files) loop
    v_file_name := v_file ->> 'name';
    v_extension := coalesce(substring(v_file_name from '(\.[^.]{1,16})$'), '');
    v_stem := left(v_file_name, length(v_file_name) - length(v_extension));
    if v_stem = '' then v_stem := v_file_name; v_extension := ''; end if;
    v_suffix := 2;
    while exists (select 1 from jsonb_array_elements(v_entries) f
      where nullif(f ->> 'parentId', '') is not distinct from v_parent and lower(f ->> 'name') = lower(v_file_name))
    loop
      v_file_name := left(v_stem, 254 - length(v_suffix::text) - length(v_extension))
        || ' ' || v_suffix || v_extension;
      v_suffix := v_suffix + 1;
    end loop;
    v_entries := v_entries || jsonb_build_array(v_file || jsonb_build_object(
      'name', v_file_name, 'kind', 'file', 'parentId', v_parent, 'createdAt', v_now
    ));
  end loop;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_key, v_entries::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  return private.codex_remember(p_request_id, v_user, 'task_attach_files',
    private.codex_task_summary(v_entity.definition, v_record)
    || jsonb_build_object('entityId', v_entity.id, 'tabId', v_tab ->> 'id', 'folderId', v_parent,
      'attachments', (
        select jsonb_agg(f - 'storagePath' - 'kind' - 'parentId' - 'createdAt' order by ord)
        from jsonb_array_elements(v_entries) with ordinality as entries(f, ord)
        where v_files @> jsonb_build_array(jsonb_build_object('id', f ->> 'id', 'storagePath', f ->> 'storagePath'))
      )));
end;
$$;

create or replace function public.codex_task_file_change(
  p_token text, p_task_id text, p_request_id uuid, p_action text, p_tab_id text,
  p_entry_id text, p_name text, p_parent_id text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_record public.entity_records;
  v_tab jsonb := private.codex_task_files_tab(v_entity.definition, p_tab_id);
  v_key text := '__tab_files__:' || (v_tab ->> 'id');
  v_entries jsonb;
  v_entry jsonb;
  v_id text := p_entry_id;
  v_name text := btrim(p_name);
  v_path text;
  v_result jsonb;
begin
  if p_request_id is null or v_tab is null or p_action not in ('create_folder', 'rename', 'remove') then
    raise exception 'Укажите действие и вкладку файлов' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_file_' || p_action);
  if v_result is not null then return v_result; end if;
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  if p_action = 'create_folder' then
    if p_parent_id is not null and not exists (
      select 1 from jsonb_array_elements(v_entries) f where f ->> 'id' = p_parent_id and f ->> 'kind' = 'folder'
    ) then raise exception 'Родительская папка не найдена' using errcode = '22023'; end if;
    v_id := gen_random_uuid()::text;
    v_entry := jsonb_build_object('id', v_id, 'kind', 'folder', 'parentId', p_parent_id,
      'createdAt', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  else
    select f into v_entry from jsonb_array_elements(v_entries) f where f ->> 'id' = v_id;
    if not found then raise exception 'Файл или папка не найдены' using errcode = '22023'; end if;
  end if;
  if p_action = 'remove' then
    if exists (select 1 from jsonb_array_elements(v_entries) f where f ->> 'parentId' = v_id) then
      raise exception 'Сначала освободите папку' using errcode = '22023';
    end if;
    v_path := v_entry ->> 'storagePath';
    if not private.codex_task_owns_file_path(v_entity.id, v_record.id, v_path) then v_path := null; end if;
    select coalesce(jsonb_agg(f order by ord), '[]'::jsonb) into v_entries
    from jsonb_array_elements(v_entries) with ordinality as entries(f, ord) where f ->> 'id' <> v_id;
  else
    if coalesce(length(v_name), 0) not between 1 and 255 or strpos(v_name, '/') > 0
      or strpos(v_name, chr(92)) > 0 or v_name ~ '[[:cntrl:]]' then
      raise exception 'Укажите допустимое имя файла или папки' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_entries) f
      where f ->> 'id' <> v_id and f ->> 'parentId' is not distinct from v_entry ->> 'parentId'
        and lower(f ->> 'name') = lower(v_name)) then
      raise exception 'Это имя уже занято в папке' using errcode = '22023';
    end if;
    v_entry := v_entry || jsonb_build_object('name', v_name);
    if p_action = 'create_folder' then v_entries := v_entries || jsonb_build_array(v_entry);
    else
      select jsonb_agg(case when f ->> 'id' = v_id then v_entry else f end order by ord) into v_entries
      from jsonb_array_elements(v_entries) with ordinality as entries(f, ord);
    end if;
  end if;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_key, v_entries::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  -- A mirrored file may still be referenced by a file field or another tab.
  if v_path is not null and exists (
    select 1 from jsonb_each_text(v_record.field_values) f where strpos(f.value, v_path) > 0
  ) then v_path := null; end if;
  return private.codex_remember(p_request_id, v_user, 'task_file_' || p_action, jsonb_build_object(
    'taskId', v_record.id, 'entityId', v_entity.id, 'tabId', v_tab ->> 'id', 'entryId', v_id,
    'name', v_entry ->> 'name', 'removed', p_action = 'remove', 'path', v_path
  ));
end;
$$;

create or replace function public.codex_task_file_path(p_token text, p_task_id text, p_entry_id text, p_comment_id text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_record public.entity_records;
  v_entity public.entities;
  v_entry jsonb;
  v_path text;
begin
  perform private.codex_require(p_token);
  v_entity := private.codex_task_entity_for(p_task_id, null);
  v_record := private.codex_task_record(p_task_id);
  if p_comment_id is not null then
    select a into v_entry
    from jsonb_array_elements(private.codex_comment_entries(v_record.field_values ->>
      private.codex_task_comments_key(v_entity))) c
    cross join lateral jsonb_array_elements(coalesce(nullif(c -> 'attachments', 'null'), '[]')) a
    where c ->> 'id' = p_comment_id and a ->> 'id' = p_entry_id limit 1;
  else
    select f into v_entry
    from jsonb_array_elements(v_entity.definition -> 'tabs') t
    cross join lateral jsonb_array_elements(private.codex_comment_entries(
      v_record.field_values ->> ('__tab_files__:' || (t ->> 'id')))) f
    where t ->> 'kind' = 'files' and f ->> 'kind' = 'file' and f ->> 'id' = p_entry_id limit 1;
  end if;
  v_path := v_entry ->> 'storagePath';
  if not private.codex_task_owns_file_path(v_entity.id, v_record.id, v_path) then
    raise exception 'Файл задачи недоступен для скачивания' using errcode = '22023';
  end if;
  return jsonb_build_object('path', v_path, 'fileName', v_entry ->> 'name');
end;
$$;

create or replace function public.codex_task_comment_write(
  p_token text, p_task_id text, p_request_id uuid, p_comment_id text, p_action text,
  p_text text, p_links jsonb, p_files jsonb, p_remove_attachment_ids text[]
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_record public.entity_records;
  v_key text := private.codex_task_comments_key(v_entity);
  v_comments jsonb;
  v_comment jsonb;
  v_attachments jsonb;
  v_links jsonb;
  v_body text;
  v_remove text[] := coalesce(p_remove_attachment_ids, '{}'::text[]);
  v_paths jsonb := '[]'::jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_kind text := case when p_action = 'add' then 'add_comment' else 'task_comment_' || p_action end;
  v_result jsonb;
begin
  if p_request_id is null or p_action not in ('add', 'edit', 'remove') or length(coalesce(p_text, '')) > 5000 then
    raise exception 'Неверные параметры комментария' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, v_kind);
  if v_result is not null then return v_result; end if;
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_comments := private.codex_comment_entries(v_record.field_values ->> v_key);
  if p_action = 'add' then
    p_comment_id := gen_random_uuid()::text;
    v_comment := jsonb_build_object('id', p_comment_id, 'authorId', v_profile, 'createdAt', v_now, 'editedAt', null);
  else
    select c into v_comment from jsonb_array_elements(v_comments) c where c ->> 'id' = p_comment_id;
    if not found then raise exception 'Комментарий не найден' using errcode = '22023'; end if;
    if v_profile is null or v_comment ->> 'authorId' is distinct from v_profile then
      raise exception 'Изменять можно только свои комментарии' using errcode = '42501';
    end if;
  end if;
  v_attachments := coalesce(nullif(v_comment -> 'attachments', 'null'), '[]');
  select coalesce(jsonb_agg(a ->> 'storagePath'), '[]'::jsonb) into v_paths
  from jsonb_array_elements(v_attachments) a
  where (p_action = 'remove' or a ->> 'id' = any(v_remove))
    and private.codex_task_owns_file_path(v_entity.id, v_record.id, a ->> 'storagePath');
  if p_action = 'remove' then
    select coalesce(jsonb_agg(c order by ord), '[]'::jsonb) into v_comments
    from jsonb_array_elements(v_comments) with ordinality as entries(c, ord) where c ->> 'id' <> p_comment_id;
  else
    select coalesce(jsonb_agg(a order by ord), '[]'::jsonb) into v_attachments
    from jsonb_array_elements(v_attachments) with ordinality as entries(a, ord) where not (a ->> 'id' = any(v_remove));
    v_attachments := v_attachments || private.codex_task_uploaded_files(v_entity.id, v_record.id, v_user, p_request_id, p_files);
    v_links := coalesce(nullif(v_comment -> 'links', 'null'), '[]');
    if p_links is not null then
      if jsonb_typeof(p_links) <> 'array' or jsonb_array_length(p_links) > 10 or exists (
        select 1 from jsonb_array_elements(p_links) l
        where coalesce(l ->> 'url', '') !~* '^https?://[^[:space:]]+$'
          or length(l ->> 'url') > 2048 or length(l ->> 'title') > 200
      ) then raise exception 'Укажите до 10 ссылок HTTP или HTTPS' using errcode = '22023'; end if;
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', gen_random_uuid(), 'url', l ->> 'url', 'title', nullif(l ->> 'title', '')
      ) order by ord), '[]'::jsonb) into v_links
      from jsonb_array_elements(p_links) with ordinality as links(l, ord);
    end if;
    v_body := coalesce(btrim(p_text), v_comment ->> 'text', '');
    if v_body = '' and v_attachments = '[]'::jsonb and v_links = '[]'::jsonb then
      raise exception 'Введите текст, добавьте файл или ссылку' using errcode = '22023';
    end if;
    v_comment := v_comment || jsonb_build_object('text', v_body, 'attachments', v_attachments, 'links', v_links);
    if p_action = 'add' then v_comments := jsonb_build_array(v_comment) || v_comments;
    else
      v_comment := v_comment || jsonb_build_object('editedAt', v_now);
      select jsonb_agg(case when c ->> 'id' = p_comment_id then v_comment else c end order by ord) into v_comments
      from jsonb_array_elements(v_comments) with ordinality as entries(c, ord);
    end if;
  end if;
  update public.entity_records set field_values = field_values || jsonb_build_object(v_key, v_comments::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  select coalesce(jsonb_agg(distinct p), '[]'::jsonb) into v_paths from jsonb_array_elements_text(v_paths) p
  where not exists (select 1 from jsonb_each_text(v_record.field_values) f where strpos(f.value, p) > 0);
  return private.codex_remember(p_request_id, v_user, v_kind, jsonb_build_object(
    'taskId', v_record.id, 'entityId', v_entity.id, 'commentId', p_comment_id, 'deleted', p_action = 'remove', 'paths', v_paths
  ));
end;
$$;

create or replace function public.codex_task_history(p_token text, p_task_id text, p_limit integer, p_offset integer)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_record public.entity_records;
  v_def jsonb;
begin
  perform private.codex_require(p_token);
  v_def := (private.codex_task_entity_for(p_task_id, null)).definition;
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

create or replace function public.codex_task_delete(p_token text, p_task_id text, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
  v_root public.entities := private.codex_task_entity();
  v_link jsonb := private.codex_linked_subtasks(v_root);
  v_children public.entities;
  v_parent_field text;
  v_record public.entity_records;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'delete_task');
  if v_result is not null then return v_result; end if;
  if v_entity.id = v_root.id then
    if v_link is not null then
      select * into v_children from public.entities where id = v_link ->> 'entityId';
      v_parent_field := v_link ->> 'fieldId';
    else
      v_children := v_root;
      v_parent_field := private.codex_task_parent_field(v_root.id, v_root.definition);
    end if;
  end if;
  if v_parent_field is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_entity.id, 29));
    if coalesce(
      private.codex_field(v_children.definition, v_parent_field) ->> 'relationCascadeDelete',
      private.codex_field(v_children.definition, v_parent_field) ->> 'relation_cascade_delete'
    ) is distinct from 'true' and exists (
      select 1 from public.entity_records r where r.entity_id = v_children.id
        and private.codex_task_parent_id(r.field_values, v_parent_field) = p_task_id
    ) then
      raise exception 'У задачи есть подзадачи. Сначала перенесите или удалите их' using errcode = '22023';
    end if;
  end if;
  v_record := private.codex_task_record(p_task_id);
  v_result := public.delete_entity_record_cascade(v_record.id);
  return private.codex_remember(p_request_id, v_user, 'delete_task', jsonb_build_object(
    'taskId', v_record.id, 'deleted', jsonb_array_length(v_result) > 0));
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
  v_entity public.entities := private.codex_task_entity_for(p_task_id, null);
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

  perform private.codex_check_receiving_transition(v_entity, v_record.field_values || v_patch, v_auto, v_outcome);
  if v_patch <> '{}'::jsonb or v_comment is not null then
    update public.entity_records
    set field_values = case
          when v_comment is null then field_values || v_patch
          else private.codex_prepend_comment(field_values || v_patch, v_comment, v_profile, private.codex_task_comments_key(v_entity))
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

revoke all on function private.codex_linked_subtasks(public.entities), private.codex_task_bindings(text, jsonb),
  private.codex_task_entity_for(text, text), private.codex_task_link_field(text, jsonb),
  private.codex_task_link_parent(public.entities, text, text), private.codex_task_comments_key(public.entities)
from public, anon, authenticated, service_role;

revoke all on function private.codex_task_bound_patch(public.entities, jsonb, boolean),
  private.codex_prepend_comment(jsonb, text, text, text),
  private.codex_check_receiving_transition(public.entities, jsonb, public.automation_tasks, jsonb),
  private.codex_restore_receiving_step(public.entities, public.entity_records, uuid)
from public, anon, authenticated, service_role;
revoke all on function public.codex_task_file_target(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.codex_task_file_target(text, text, uuid, text) to service_role;

notify pgrst, 'reload schema';
commit;
