-- C-12, шаг 1: команда смены этапа `automation_change_record_stage`
-- (контракт 02-contracts §10.1).
--
-- Одна транзакция на серверную часть браузерного `applyRecordListChange`
-- (`apply-record-list-change.ts`), порядок тот же:
--   то же значение → ничего не делать
--   → подготовительные и блокирующие задачи текущего этапа
--     (`automation_ensure_before_enter_prep` создаёт недостающие) → blocked
--   → шлюз «Если / Иначе» (`automation_complete_stage_resolution`):
--     block → отказ (кроме записей с уже выполненной подготовкой без условий
--     на папки — тогда решает триггер шлюза), redirect → новый этап
--   → запись черновика и этапа через ядро (`er_record_patch_internal`):
--     триггеры блокирующих задач, шлюза и создания задач работают как сегодня
--   → ответ: этап после триггеров, созданные задачи, подготовка, блокирующие.
-- Повтор с тем же `p_request_id` после успешной смены возвращает сохранённый
-- ответ; отказ не сохраняется — повтор после завершения блокирующей задачи
-- выполняет смену заново (очередь `pending-list-change.ts`).
--
-- В браузере до команды остаются хуки жёсткого кода: старт пересчёта ТКП и
-- строки ГИП перед сменой этапа ТКП (для «Анализа ТКП» — прежний путь целиком,
-- до этапа 2 C-10 / C-05 п.2). После — тихие задачи и открытие диалога.

create table if not exists private.automation_stage_change_requests (
  request_id uuid primary key,
  record_id text not null,
  field_id text not null,
  option_id text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.automation_stage_change_requests enable row level security;
revoke all on table private.automation_stage_change_requests
  from public, anon, authenticated, service_role;

-- ---- задачи ---------------------------------------------------------------------

-- `isBeforeEnterTask`: фаза запуска из настроек задачи.
create or replace function public.automation_stage_change_before_enter(p_config jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    nullif(btrim(coalesce(p_config ->> 'launchPhase', p_config ->> 'launch_phase', '')), ''),
    'onEnter'
  ) = 'beforeEnter';
$$;

-- `findPrepTasksForMove`: подготовка ухода из `p_from` к `p_to`
-- (beforeEnter хранится на прежнем этапе, реже — на этапе назначения).
create or replace function public.automation_stage_change_is_prep(
  p_task public.automation_tasks,
  p_field_id text,
  p_from text,
  p_to text
)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_task.status in ('pending', 'returned')
    and (coalesce(p_task.trigger_field_id, '') = '' or p_task.trigger_field_id = p_field_id)
    and (p_task.is_blocking or public.automation_stage_change_before_enter(p_task.config))
    and (
      (p_from <> '' and public.automation_complete_stage_id(p_task.trigger_option_id) = p_from)
      or (
        p_to <> ''
        and public.automation_stage_change_before_enter(p_task.config)
        and public.automation_complete_stage_id(p_task.trigger_option_id) = p_to
      )
    );
$$;

-- `findBlockingTasks`: блокирующие задачи этапа `p_from`.
create or replace function public.automation_stage_change_is_blocking(
  p_task public.automation_tasks,
  p_field_id text,
  p_from text
)
returns boolean
language sql
stable
set search_path = public
as $$
  select p_task.status in ('pending', 'returned')
    and p_task.is_blocking
    and p_task.trigger_field_id = p_field_id
    and p_from <> ''
    and public.automation_complete_stage_id(p_task.trigger_option_id) = p_from;
$$;

-- `blockedBy` по контракту: задача, название, исполнители.
create or replace function public.automation_stage_change_blocked_by(p_task_ids text[])
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', t.id,
    'taskName', t.name,
    'assigneeUserIds', case
      when btrim(coalesce(t.assignee_user_id, '')) = '' then '[]'::jsonb
      else jsonb_build_array(t.assignee_user_id)
    end
  ) order by x.n), '[]'::jsonb)
  from unnest(p_task_ids) with ordinality as x(id, n)
  join public.automation_tasks t on t.id = x.id;
$$;

-- ---- шлюз -----------------------------------------------------------------------

-- `conditionsIncludeFolderGate`: в условиях есть проверка папки.
create or replace function public.automation_stage_change_has_folder_rule(p_conditions jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_rule jsonb;
begin
  for v_rule in
    select r from jsonb_array_elements(
      case when jsonb_typeof(p_conditions -> 'rules') = 'array' then p_conditions -> 'rules' else '[]'::jsonb end
    ) as x(r)
  loop
    if jsonb_typeof(v_rule) <> 'object' then
      continue;
    end if;
    if v_rule ->> 'kind' = 'group' and jsonb_typeof(v_rule -> 'rules') = 'array' then
      if public.automation_stage_change_has_folder_rule(v_rule) then
        return true;
      end if;
      continue;
    end if;
    if v_rule ->> 'operator' in ('folderHasFiles', 'folderEmpty') then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

-- Сценарий шлюза и ребро `p_from` → `p_to` (как `resolveProcessScenarioForStageGate`
-- + `findStageGatewayForMove`): { scenarioId, folderGate }.
create or replace function public.automation_stage_change_gateway(
  p_entity_id text,
  p_field_id text,
  p_from text,
  p_to text,
  p_values jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_process record;
  v_scenario public.automation_scenarios;
  v_chosen public.automation_scenarios;
  v_st jsonb;
  v_branches jsonb;
begin
  for v_process in
    select p.id
    from public.automation_processes p
    where p.enabled = true
      and p.entity_id = p_entity_id
      and p.trigger_field_id = p_field_id
    order by p.created_at, p.id
  loop
    v_scenario := public.automation_pick_scenario_for_stage_gate(v_process.id, p_values, p_values);
    if v_scenario.id is null then
      continue;
    end if;
    if v_chosen.id is null then
      v_chosen := v_scenario;
    end if;
    if jsonb_array_length(coalesce(v_scenario.stage_transitions, '[]'::jsonb)) > 0 then
      v_chosen := v_scenario;
      exit;
    end if;
  end loop;
  if v_chosen.id is null then
    return null;
  end if;

  for v_st in
    select t from jsonb_array_elements(coalesce(v_chosen.stage_transitions, '[]'::jsonb)) as x(t)
  loop
    if btrim(coalesce(v_st ->> 'fromOptionId', v_st ->> 'from_option_id', '')) <> p_from then
      continue;
    end if;
    v_branches := case
      when jsonb_typeof(v_st -> 'branches') = 'array' and jsonb_array_length(v_st -> 'branches') > 0
        then v_st -> 'branches'
      else jsonb_build_array(jsonb_build_object(
        'toOptionId', coalesce(v_st ->> 'toOptionId', v_st ->> 'to_option_id', ''),
        'conditions', coalesce(v_st -> 'conditions', '{}'::jsonb)
      ))
    end;
    if btrim(coalesce(v_st ->> 'elseOptionId', v_st ->> 'else_option_id', '')) = p_to or exists (
      select 1 from jsonb_array_elements(v_branches) as y(b)
      where btrim(coalesce(b ->> 'toOptionId', b ->> 'to_option_id', '')) = p_to
    ) then
      return jsonb_build_object(
        'scenarioId', v_chosen.id,
        'folderGate', exists (
          select 1 from jsonb_array_elements(v_branches) as y(b)
          where public.automation_stage_change_has_folder_rule(b -> 'conditions')
        )
      );
    end if;
  end loop;
  return jsonb_build_object('scenarioId', v_chosen.id, 'folderGate', false);
end;
$$;

-- `isBeforeEnterPrepCompletedForDestination`: все блокирующие beforeEnter
-- шаблоны этапа `p_to` выполнены при этой попытке ухода из `p_from`.
create or replace function public.automation_stage_change_prep_done(
  p_record_id text,
  p_scenario_id text,
  p_from text,
  p_to text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
      select 1 from public.automation_task_templates tpl
      where tpl.scenario_id = p_scenario_id
        and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
        and tpl.is_blocking
        and public.automation_complete_stage_id(tpl.trigger_option_id) = p_to
    )
    and not exists (
      select 1 from public.automation_task_templates tpl
      where tpl.scenario_id = p_scenario_id
        and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
        and tpl.is_blocking
        and public.automation_complete_stage_id(tpl.trigger_option_id) = p_to
        and not exists (
          select 1 from public.automation_tasks t
          where t.record_id = p_record_id
            and t.template_id = tpl.id
            and t.status = 'completed'
            and (p_from = '' or public.automation_complete_stage_id(t.trigger_option_id) = p_from)
        )
    );
$$;

-- ---- команда --------------------------------------------------------------------

create or replace function public.automation_change_record_stage_for(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_stage_field_id text,
  p_next_option_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_record public.entity_records;
  v_field text := btrim(coalesce(p_stage_field_id, ''));
  v_value text := coalesce(p_next_option_id, '');
  v_draft jsonb := case when jsonb_typeof(p_values) = 'object' then p_values else '{}'::jsonb end;
  v_values jsonb;
  v_from text;
  v_to text;
  v_pool text[];
  v_prep text[] := array[]::text[];
  v_blocked text[] := array[]::text[];
  v_known text[];
  v_resolution jsonb;
  v_gateway jsonb;
  v_error jsonb;
  v_detail text;
  v_stage text;
begin
  select * into v_record
  from public.entity_records r
  where r.id = p_record_id and r.entity_id = p_entity_id
  for update;
  if not found then
    raise exception 'Record not found: %', p_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;
  if not exists (
    select 1 from public.automation_processes p
    where p.enabled = true and p.entity_id = p_entity_id and p.trigger_field_id = v_field
  ) then
    raise exception 'Поле % не является этапом процесса', v_field
      using errcode = 'P0001', detail = 'er_validation';
  end if;

  v_draft := v_draft - v_field;
  v_values := coalesce(v_record.field_values, '{}'::jsonb) || v_draft;
  v_from := public.automation_complete_stage_id(v_record.field_values ->> v_field);
  v_to := public.automation_complete_stage_id(v_value);

  -- То же значение — ничего не пишем.
  if coalesce(v_record.field_values ->> v_field, '') = v_value or (v_to <> '' and v_to = v_from) then
    return jsonb_build_object(
      'status', 'ok',
      'record', public.er_record_get_internal(p_viewer, p_record_id, '{}'::jsonb) -> 'record',
      'stageFieldId', v_field,
      'stageOptionId', v_from,
      'spawnedTaskIds', '[]'::jsonb,
      'prepTaskIds', '[]'::jsonb,
      'blockedBy', '[]'::jsonb,
      'error', null
    );
  end if;

  -- ---- подготовка и блокирующие задачи текущего этапа ----------------------
  if v_from <> '' then
    v_pool := array(
      select t.id from public.automation_tasks t
      where t.record_id = p_record_id and t.status in ('pending', 'returned')
    );
    v_prep := array(
      select t.id from public.automation_tasks t
      where t.id = any(v_pool)
        and public.automation_stage_change_is_prep(t, v_field, v_from, v_to)
      order by t.step_order, t.created_at, t.id
    );
    if cardinality(v_prep) = 0 and v_to <> '' then
      -- Запись могла войти на этап до появления шаблонов подготовки.
      v_pool := array(
        select e.id from public.automation_ensure_before_enter_prep(p_record_id, v_to) as e
      );
      v_prep := array(
        select t.id from public.automation_tasks t
        where t.id = any(v_pool)
          and public.automation_stage_change_is_prep(t, v_field, v_from, v_to)
        order by t.step_order, t.created_at, t.id
      );
      if cardinality(v_prep) = 0 then
        v_prep := array(
          select t.id from public.automation_tasks t
          where t.id = any(v_pool)
            and t.status in ('pending', 'returned')
            and (t.is_blocking or public.automation_stage_change_before_enter(t.config))
          order by t.step_order, t.created_at, t.id
        );
      end if;
    end if;
    v_blocked := case
      when cardinality(v_prep) > 0 then v_prep
      else array(
        select t.id from public.automation_tasks t
        where t.id = any(v_pool)
          and public.automation_stage_change_is_blocking(t, v_field, v_from)
        order by t.step_order, t.created_at, t.id
      )
    end;
    if cardinality(v_blocked) > 0 then
      v_error := jsonb_build_object('code', 'automation_blocked', 'message', 'Сначала выполните задачи');
    end if;
  end if;

  -- ---- шлюз «Если / Иначе» --------------------------------------------------
  if v_error is null and v_from <> '' and v_to <> '' then
    v_resolution := public.automation_complete_stage_resolution(
      p_entity_id, v_field, v_from, v_to, v_values, v_values
    );
    if v_resolution ->> 'kind' = 'block' then
      v_gateway := public.automation_stage_change_gateway(p_entity_id, v_field, v_from, v_to, v_values);
      -- Подготовка к этапу уже выполнена — пишем, решает триггер шлюза.
      -- Условия на папки не обходятся никогда.
      if coalesce((v_gateway ->> 'folderGate')::boolean, false)
         or not public.automation_stage_change_prep_done(p_record_id, v_gateway ->> 'scenarioId', v_from, v_to) then
        v_error := jsonb_build_object(
          'code', 'automation_order',
          'message', case
            when coalesce((v_gateway ->> 'folderGate')::boolean, false)
              then 'В папке нет файлов — переход по этой ветке недоступен'
            else v_resolution ->> 'message'
          end
        );
      end if;
    elsif v_resolution ->> 'kind' = 'redirect' then
      v_to := v_resolution ->> 'optionId';
      v_value := v_to;
    end if;
  end if;

  -- ---- запись черновика и этапа ---------------------------------------------
  if v_error is null then
    v_known := array(
      select t.id from public.automation_tasks t
      where t.record_id = p_record_id and t.status in ('pending', 'returned')
    );
    begin
      perform public.er_record_patch_internal(
        p_viewer, p_record_id, v_draft || jsonb_build_object(v_field, v_value), '{}'::jsonb
      );
    exception when raise_exception then
      get stacked diagnostics v_detail = pg_exception_detail;
      if sqlerrm like 'AUTOMATION_BLOCKED:%' then
        v_blocked := array(
          select t.id from public.automation_tasks t
          where t.record_id = p_record_id
            and public.automation_stage_change_is_blocking(t, v_field, v_from)
          order by t.step_order, t.created_at, t.id
        );
        v_error := jsonb_build_object(
          'code', 'automation_blocked',
          'message', btrim(substr(sqlerrm, length('AUTOMATION_BLOCKED:') + 1))
        );
      elsif sqlerrm like '%AUTOMATION_ASSIGNEE_MISSING%' or sqlerrm like '%Не найдены исполнители%' then
        v_error := jsonb_build_object('code', 'validation', 'message', sqlerrm);
      elsif v_detail in ('er_forbidden', 'er_conflict', 'er_validation') then
        v_error := jsonb_build_object('code', substr(v_detail, 4), 'message', sqlerrm);
      else
        raise;
      end if;
    end;
  end if;

  select * into v_record from public.entity_records r where r.id = p_record_id;
  v_stage := public.automation_complete_stage_id(v_record.field_values ->> v_field);
  return jsonb_build_object(
    'status', case when v_error is null then 'ok' else 'blocked' end,
    'record', public.er_record_get_internal(p_viewer, p_record_id, '{}'::jsonb) -> 'record',
    'stageFieldId', v_field,
    'stageOptionId', v_stage,
    'spawnedTaskIds', case when v_error is null then to_jsonb(array(
      select t.id from public.automation_tasks t
      where t.record_id = p_record_id
        and t.status in ('pending', 'returned')
        and not (t.id = any(v_known))
      order by t.step_order, t.created_at, t.id
    )) else '[]'::jsonb end,
    'prepTaskIds', to_jsonb(array(
      select t.id
      from unnest(v_prep) with ordinality as x(id, n)
      join public.automation_tasks t on t.id = x.id
      where public.automation_stage_change_before_enter(t.config)
      order by x.n
    )),
    'blockedBy', public.automation_stage_change_blocked_by(v_blocked),
    'error', v_error
  );
end;
$$;

-- RPC: идемпотентность по `p_request_id` (сохраняется только успешная смена).
create or replace function public.automation_change_record_stage(
  p_entity_id text,
  p_record_id text,
  p_stage_field_id text,
  p_next_option_id text,
  p_values jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_saved private.automation_stage_change_requests;
  v_result jsonb;
begin
  if p_request_id is null then
    raise exception 'p_request_id is required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select * into v_saved
  from private.automation_stage_change_requests
  where request_id = p_request_id;
  if found then
    if v_saved.record_id <> p_record_id
       or v_saved.field_id <> coalesce(p_stage_field_id, '')
       or v_saved.option_id <> coalesce(p_next_option_id, '') then
      raise exception 'Request id is already used for another stage change';
    end if;
    return v_saved.result;
  end if;

  v_result := public.automation_change_record_stage_for(
    public.er_viewer_context(), p_entity_id, p_record_id, p_stage_field_id, p_next_option_id, p_values
  );
  if v_result ->> 'status' = 'ok' then
    insert into private.automation_stage_change_requests (request_id, record_id, field_id, option_id, result)
    values (p_request_id, p_record_id, coalesce(p_stage_field_id, ''), coalesce(p_next_option_id, ''), v_result);
  end if;
  return v_result;
end;
$$;

revoke all on function public.automation_stage_change_before_enter(jsonb) from public, anon;
revoke all on function public.automation_stage_change_is_prep(public.automation_tasks, text, text, text) from public, anon;
revoke all on function public.automation_stage_change_is_blocking(public.automation_tasks, text, text) from public, anon;
revoke all on function public.automation_stage_change_blocked_by(text[]) from public, anon, authenticated;
revoke all on function public.automation_stage_change_has_folder_rule(jsonb) from public, anon;
revoke all on function public.automation_stage_change_gateway(text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_stage_change_prep_done(text, text, text, text) from public, anon, authenticated;
revoke all on function public.automation_change_record_stage_for(jsonb, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_change_record_stage(text, text, text, text, jsonb, uuid) from public, anon;
grant execute on function public.automation_change_record_stage(text, text, text, text, jsonb, uuid) to authenticated;

notify pgrst, 'reload schema';
