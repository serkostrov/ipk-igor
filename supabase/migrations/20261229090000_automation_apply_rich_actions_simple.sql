-- C-09 п.3, шаг 1: «простые» богатые действия исхода задания на сервере.
--
-- Порт веток `executeAutomationActions` (`execute-actions.ts`) для
-- setFieldPrevious, updateRecords, copyFields, setRelation, addRelation,
-- notify, startProcess (+ spawnTasks / attachToFolder — только запись в лог,
-- как в браузере). createRecord пока исполняет браузер: клиент вызывает эту
-- команду, только если все богатые действия исхода — из этого набора.
--
-- Поведение как в браузере:
--   * значения = поля записи + значения формы (`p_values`); setFieldPrevious
--     обновляет их для следующих действий, остальные виды — нет;
--   * «предыдущие значения» = поля записи до действий;
--   * значения шаблонов — `automation_resolve_action_value` (C-09 п.2);
--   * запись — через ядро (`er_record_patch_internal`, запись из задания —
--     `taskFormWrite`, как `runAsTaskFormWrite`); вычисляемые поля без ручного
--     ввода из патча выбрасываются, пустой патч не пишется;
--   * ошибка действия не останавливает следующие; в конце все ошибки
--     возвращаются одним исключением через «; ».
-- Отличие: всё в одной транзакции — при ошибке откатываются и уже
-- выполненные действия (в браузере они оставались записанными).
--
-- Повтор с тем же `p_request_id` возвращает сохранённый результат и ничего
-- не исполняет второй раз.

create table if not exists private.automation_rich_action_requests (
  request_id uuid primary key,
  task_id text not null,
  outcome_id text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.automation_rich_action_requests enable row level security;
revoke all on table private.automation_rich_action_requests
  from public, anon, authenticated, service_role;

-- renderAutomationNameTemplate: `{{fieldId}}` → значение поля; JSON-массив →
-- его строковые элементы через «, »; пусто → «». Один проход, без повторной
-- подстановки в подставленное.
create or replace function public.automation_action_render_message(
  p_template text,
  p_values jsonb,
  p_fallback text
)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_source text := coalesce(nullif(btrim(coalesce(p_template, '')), ''), coalesce(p_fallback, ''));
  v_pattern constant text := '\{\{([^}]+)\}\}';
  v_parts text[];
  v_ids text[];
  v_out text;
  v_value text;
  v_json jsonb;
  v_i integer;
begin
  v_parts := regexp_split_to_array(v_source, v_pattern);
  select coalesce(array_agg(m[1] order by n), array[]::text[])
  into v_ids
  from regexp_matches(v_source, v_pattern, 'g') with ordinality as x(m, n);

  v_out := v_parts[1];
  for v_i in 1 .. coalesce(array_length(v_ids, 1), 0) loop
    v_value := coalesce(p_values, '{}'::jsonb) ->> btrim(v_ids[v_i]);
    if v_value is null or btrim(v_value) = '' then
      v_value := '';
    else
      begin
        v_json := v_value::jsonb;
        if jsonb_typeof(v_json) = 'array' then
          select coalesce(string_agg(e #>> '{}', ', ' order by n), '')
          into v_value
          from jsonb_array_elements(v_json) with ordinality as y(e, n)
          where jsonb_typeof(e) = 'string';
        end if;
      exception when others then
        -- Не JSON — значение как есть.
        null;
      end;
    end if;
    v_out := v_out || v_value || coalesce(v_parts[v_i + 1], '');
  end loop;
  return v_out;
end;
$$;

-- serializeEntityRelationIds: уникальные непустые id через запятую.
create or replace function public.automation_action_serialize_ids(p_ids text[])
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(string_agg(id, ',' order by first_pos), '')
  from (
    select btrim(x) as id, min(n) as first_pos
    from unnest(coalesce(p_ids, array[]::text[])) with ordinality as u(x, n)
    where btrim(coalesce(x, '')) <> ''
    group by btrim(x)
  ) as ids;
$$;

-- Значение маппинга/действия для поля `p_field` (null — тип неизвестен).
create or replace function public.automation_action_resolve_for_field(
  p_value text,
  p_values jsonb,
  p_actor_user_id text,
  p_entity_id text,
  p_record_id text,
  p_field jsonb
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.automation_resolve_action_value(
    p_value,
    p_values,
    p_actor_user_id,
    p_entity_id,
    p_record_id,
    p_field ->> 'type',
    array[]::text[],
    case when p_field is null then null
         else coalesce(p_field ->> 'datetimeWithTime', '') <> 'false' end
  );
$$;

-- applyMappings: { targetFieldId: значение } по типам полей целевой сущности.
create or replace function public.automation_action_apply_mappings(
  p_mappings jsonb,
  p_target_def jsonb,
  p_values jsonb,
  p_actor_user_id text,
  p_entity_id text,
  p_record_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_patch jsonb := '{}'::jsonb;
  v_mapping jsonb;
  v_target text;
  v_field jsonb;
begin
  for v_mapping in
    select m from jsonb_array_elements(
      case when jsonb_typeof(p_mappings) = 'array' then p_mappings else '[]'::jsonb end
    ) as x(m)
  loop
    v_target := btrim(coalesce(v_mapping ->> 'targetFieldId', ''));
    if v_target = '' then
      continue;
    end if;
    v_field := case when p_target_def is null then null
                    else public.er_field_def(p_target_def, v_target) end;
    v_patch := v_patch || jsonb_build_object(
      v_mapping ->> 'targetFieldId',
      public.automation_action_resolve_for_field(
        coalesce(v_mapping ->> 'source', ''),
        p_values, p_actor_user_id, p_entity_id, p_record_id, v_field
      )
    );
  end loop;
  return v_patch;
end;
$$;

-- updateEntityRecord из задания: нет записи → «Запись не найдена»;
-- вычисляемые поля без ручного ввода выбрасываются; пустой патч не пишется;
-- отказ ядра в правах — тем же текстом, что в браузере.
create or replace function public.automation_action_patch_record(
  p_viewer jsonb,
  p_record_id text,
  p_patch jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity_id text;
  v_def jsonb;
  v_patch jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_field jsonb;
begin
  select r.entity_id into v_entity_id
  from public.entity_records r
  where r.id = p_record_id;
  if v_entity_id is null then
    raise exception 'Запись не найдена';
  end if;

  v_def := public.er_entity_def(v_entity_id);
  for v_key, v_value in select key, value from jsonb_each(coalesce(p_patch, '{}'::jsonb)) loop
    v_field := case when v_def is null then null else public.er_field_def(v_def, v_key) end;
    if v_field is not null
       and public.er_is_computed_field_type(coalesce(v_field ->> 'type', ''))
       and not public.er_is_manual_input_enabled(v_field) then
      continue;
    end if;
    v_patch := v_patch || jsonb_build_object(v_key, v_value);
  end loop;
  if v_patch = '{}'::jsonb then
    return;
  end if;

  begin
    perform public.er_record_patch_internal(
      p_viewer, p_record_id, v_patch, '{"taskFormWrite": true}'::jsonb
    );
  exception when sqlstate 'P0001' then
    declare
      v_detail text;
      v_message text;
    begin
      get stacked diagnostics v_detail = pg_exception_detail, v_message = message_text;
      if v_detail = 'er_forbidden' then
        raise exception 'Недостаточно прав для изменения записи';
      end if;
      raise exception '%', v_message;
    end;
  end;
end;
$$;

-- Цель copyFields / startProcess: «self» — запись задания, иначе первая
-- запись из поля-связи (её сущность — по самой записи). Пусто → null.
create or replace function public.automation_action_target_record(
  p_relation_field_id text,
  p_values jsonb,
  p_trigger_entity_id text,
  p_trigger_record_id text
)
returns table (entity_id text, record_id text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_first text;
  v_owner text;
begin
  if coalesce(p_relation_field_id, '') = 'self' then
    return query select p_trigger_entity_id, p_trigger_record_id;
    return;
  end if;
  v_first := (public.er_relation_ids(coalesce(p_values, '{}'::jsonb) ->> coalesce(p_relation_field_id, '')))[1];
  if v_first is null then
    return query select null::text, null::text;
    return;
  end if;
  select r.entity_id into v_owner from public.entity_records r where r.id = v_first;
  return query select coalesce(v_owner, p_trigger_entity_id), v_first;
end;
$$;

-- Ядро команды: зритель передаётся параметром (контракт P-2).
create or replace function public.automation_apply_rich_actions_for(
  p_viewer jsonb,
  p_task_id text,
  p_outcome_id text,
  p_values jsonb,
  p_actor_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_skipped constant text[] := array['setField', 'noop', 'requireFields', 'viewField', 'viewTabs', 'cancelTasks'];
  c_supported constant text[] := array[
    'setFieldPrevious', 'updateRecords', 'copyFields', 'setRelation', 'addRelation',
    'notify', 'startProcess', 'spawnTasks', 'attachToFolder'
  ];
  v_task public.automation_tasks;
  v_outcome jsonb;
  v_actions jsonb;
  v_unsupported text;
  v_trigger_entity text;
  v_trigger_record text;
  v_previous jsonb;
  v_values jsonb;
  v_logs jsonb := '[]'::jsonb;
  v_errors text[] := array[]::text[];
  v_action jsonb;
  v_kind text;
  v_field_id text;
  v_value text;
  v_target_def jsonb;
  v_link_field text;
  v_link_mode text;
  v_record_id text;
  v_target_entity text;
  v_target_record text;
  v_ids text[];
  v_extras text[];
  v_recipients text[];
  v_message text;
  v_user text;
  v_error text;
begin
  select * into v_task
  from public.automation_tasks t
  where t.id = p_task_id
  for update;
  if not found then
    raise exception 'Задача не найдена';
  end if;
  if v_task.status not in ('pending', 'returned') then
    raise exception 'Task is not pending';
  end if;

  -- Исход по id, иначе первый (как completeAutomationTask).
  select o into v_outcome
  from jsonb_array_elements(coalesce(v_task.config -> 'outcomes', '[]'::jsonb)) as x(o)
  where o ->> 'id' = p_outcome_id
  limit 1;
  if v_outcome is null then
    v_outcome := v_task.config -> 'outcomes' -> 0;
  end if;
  if v_outcome is null then
    raise exception 'Не выбран результат';
  end if;

  -- Богатые действия исхода, не больше 40 (MAX_ACTIONS).
  select coalesce(jsonb_agg(a order by n), '[]'::jsonb)
  into v_actions
  from (
    select a, n
    from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb)) with ordinality as x(a, n)
    where not (coalesce(a ->> 'kind', '') = any(c_skipped))
    order by n
    limit 40
  ) as rich;

  select string_agg(distinct a ->> 'kind', ', ')
  into v_unsupported
  from jsonb_array_elements(v_actions) as x(a)
  where not (coalesce(a ->> 'kind', '') = any(c_supported));
  if v_unsupported is not null then
    raise exception 'AUTOMATION_RICH_UNSUPPORTED: %', v_unsupported
      using errcode = 'P0001', detail = 'automation_rich_unsupported';
  end if;

  v_trigger_entity := v_task.entity_id;
  v_trigger_record := v_task.record_id;
  select coalesce(r.field_values, '{}'::jsonb) into v_previous
  from public.entity_records r
  where r.id = v_trigger_record;
  v_previous := coalesce(v_previous, '{}'::jsonb);
  v_values := v_previous || coalesce(p_values, '{}'::jsonb);

  for v_action in select a from jsonb_array_elements(v_actions) as x(a) loop
    v_kind := v_action ->> 'kind';
    begin
      case v_kind
        when 'setFieldPrevious' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := coalesce(v_previous ->> v_field_id, '');
          perform public.automation_action_patch_record(
            p_viewer, v_trigger_record, jsonb_build_object(v_field_id, v_value)
          );
          v_values := v_values || jsonb_build_object(v_field_id, v_value);
          v_logs := v_logs || jsonb_build_object('kind', 'setFieldPrevious', 'fieldId', v_field_id);

        when 'updateRecords' then
          v_target_def := public.er_entity_def(coalesce(v_action ->> 'entityId', ''));
          v_link_field := coalesce(v_action ->> 'linkFieldId', '');
          if v_target_def is not null and btrim(v_link_field) <> '' then
            v_link_mode := case when v_action ->> 'linkMode' = 'backRelation'
                                then 'backRelation' else 'relation' end;
            for v_record_id in
              select r.id
              from public.entity_records r
              where r.entity_id = v_action ->> 'entityId'
                and v_link_mode = 'backRelation'
                and v_trigger_record = any(public.er_relation_ids(r.field_values ->> v_link_field))
              union all
              select r.id
              from unnest(public.er_relation_ids(v_values ->> v_link_field)) with ordinality as u(id, n)
              join public.entity_records r on r.id = u.id
              where v_link_mode = 'relation'
                and r.entity_id = v_action ->> 'entityId'
            loop
              perform public.automation_action_patch_record(
                p_viewer,
                v_record_id,
                public.automation_action_apply_mappings(
                  v_action -> 'mappings', v_target_def, v_values,
                  p_actor_user_id, v_trigger_entity, v_trigger_record
                )
              );
              v_logs := v_logs || jsonb_build_object(
                'kind', 'updateRecords', 'recordId', v_record_id, 'linkMode', v_link_mode
              );
            end loop;
          end if;

        when 'copyFields' then
          select t.entity_id, t.record_id into v_target_entity, v_target_record
          from public.automation_action_target_record(
            v_action ->> 'targetRelationFieldId', v_values, v_trigger_entity, v_trigger_record
          ) as t;
          if v_target_record is not null then
            perform public.automation_action_patch_record(
              p_viewer,
              v_target_record,
              public.automation_action_apply_mappings(
                v_action -> 'mappings', public.er_entity_def(v_target_entity), v_values,
                p_actor_user_id, v_trigger_entity, v_trigger_record
              )
            );
            v_logs := v_logs || jsonb_build_object('kind', 'copyFields', 'recordId', v_target_record);
          end if;

        when 'setRelation' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := public.automation_action_resolve_for_field(
            coalesce(v_action ->> 'value', ''), v_values, p_actor_user_id,
            v_trigger_entity, v_trigger_record, null
          );
          perform public.automation_action_patch_record(
            p_viewer,
            v_trigger_record,
            jsonb_build_object(
              v_field_id,
              case when strpos(v_value, '[') > 0 then v_value
                   else public.automation_action_serialize_ids(array[v_value]) end
            )
          );
          v_logs := v_logs || jsonb_build_object('kind', 'setRelation', 'fieldId', v_field_id);

        when 'addRelation' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := public.automation_action_resolve_for_field(
            coalesce(v_action ->> 'value', ''), v_values, p_actor_user_id,
            v_trigger_entity, v_trigger_record, null
          );
          v_ids := public.er_relation_ids(v_value);
          v_extras := case
            when cardinality(v_ids) > 0 then v_ids
            when btrim(v_value) <> '' then array[btrim(v_value)]
            else array[]::text[]
          end;
          perform public.automation_action_patch_record(
            p_viewer,
            v_trigger_record,
            jsonb_build_object(
              v_field_id,
              public.automation_action_serialize_ids(
                public.er_relation_ids(v_values ->> v_field_id) || v_extras
              )
            )
          );
          v_logs := v_logs || jsonb_build_object('kind', 'addRelation', 'fieldId', v_field_id);

        when 'notify' then
          v_recipients := coalesce(
            public.automation_resolve_assignees(
              v_action -> 'recipient', v_values, p_actor_user_id, v_trigger_record
            ),
            array[]::text[]
          );
          v_message := public.automation_action_render_message(
            v_action ->> 'message',
            v_values,
            case when coalesce(v_action ->> 'message', '') = '' then 'Уведомление'
                 else v_action ->> 'message' end
          );
          foreach v_user in array v_recipients loop
            perform public.create_notification(
              v_user, 'Уведомление', v_message, 'action', null,
              v_trigger_entity, v_trigger_record, null, true
            );
          end loop;
          v_logs := v_logs || jsonb_build_object(
            'kind', 'notify', 'message', v_message, 'recipients', to_jsonb(v_recipients)
          );

        when 'startProcess', 'spawnTasks', 'attachToFolder' then
          v_logs := v_logs || jsonb_build_object('kind', v_kind, 'deferred', true);
          if v_kind = 'startProcess'
             and coalesce(v_action ->> 'enterFieldId', '') <> ''
             and coalesce(v_action ->> 'enterOptionId', '') <> '' then
            select t.entity_id, t.record_id into v_target_entity, v_target_record
            from public.automation_action_target_record(
              v_action ->> 'targetRelationFieldId', v_values, v_trigger_entity, v_trigger_record
            ) as t;
            -- Нет связанной записи — процесс запускается на самой записи.
            v_target_record := coalesce(v_target_record, v_trigger_record);
            perform public.automation_action_patch_record(
              p_viewer,
              v_target_record,
              jsonb_build_object(v_action ->> 'enterFieldId', v_action ->> 'enterOptionId')
            );
            v_logs := v_logs || jsonb_build_object(
              'kind', 'startProcess',
              'processId', v_action -> 'processId',
              'recordId', v_target_record
            );
          end if;
      end case;
    exception when others then
      v_error := coalesce(nullif(sqlerrm, ''), 'Ошибка действия автоматизации');
      v_errors := v_errors || v_error;
      v_logs := v_logs || jsonb_build_object('kind', v_kind, 'error', v_error);
    end;
  end loop;

  if cardinality(v_errors) > 0 then
    raise exception '%', array_to_string(v_errors, '; ');
  end if;

  return jsonb_build_object('logs', v_logs, 'values', v_values);
end;
$$;

-- RPC: зритель — текущая сессия; повтор `p_request_id` — сохранённый ответ.
create or replace function public.automation_apply_rich_actions(
  p_task_id text,
  p_outcome_id text,
  p_values jsonb,
  p_actor_user_id text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_saved private.automation_rich_action_requests;
  v_result jsonb;
begin
  if p_request_id is null then
    raise exception 'p_request_id is required';
  end if;
  -- Один запрос за раз: параллельный повтор ждёт первый.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select * into v_saved
  from private.automation_rich_action_requests
  where request_id = p_request_id;
  if found then
    if v_saved.task_id <> p_task_id or v_saved.outcome_id <> coalesce(p_outcome_id, '') then
      raise exception 'Request id is already used for another task';
    end if;
    return v_saved.result;
  end if;

  v_result := public.automation_apply_rich_actions_for(
    public.er_viewer_context(), p_task_id, p_outcome_id, p_values, p_actor_user_id
  );
  insert into private.automation_rich_action_requests (request_id, task_id, outcome_id, result)
  values (p_request_id, p_task_id, coalesce(p_outcome_id, ''), v_result);
  return v_result;
end;
$$;

revoke all on function public.automation_action_render_message(text, jsonb, text) from public, anon;
revoke all on function public.automation_action_serialize_ids(text[]) from public, anon;
revoke all on function public.automation_action_resolve_for_field(text, jsonb, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_action_apply_mappings(jsonb, jsonb, jsonb, text, text, text) from public, anon, authenticated;
revoke all on function public.automation_action_patch_record(jsonb, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_action_target_record(text, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.automation_apply_rich_actions_for(jsonb, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.automation_apply_rich_actions(text, text, jsonb, text, uuid) from public, anon;
grant execute on function public.automation_apply_rich_actions(text, text, jsonb, text, uuid) to authenticated;

notify pgrst, 'reload schema';
