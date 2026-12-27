-- Согласование расчёта отдела ГИПом: шаблон задания, spawn RPC,
-- запрет тихого «Переход к расчёту ГИПа», пока не утверждены все отделы.

-- Несколько открытых заданий одного шаблона одному ГИПу различаются маркером расчёта.
drop index if exists public.automation_tasks_spawn_uidx;
create unique index if not exists automation_tasks_spawn_uidx
  on public.automation_tasks (
    record_id,
    template_id,
    trigger_option_id,
    coalesce(assignee_user_id, ''::text),
    coalesce(description, ''::text)
  )
  where status = 'pending';

create or replace function public.deptcalc_status_option_id(p_label text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity text := public.deptcalc_resolve_bindings() ->> 'entityId';
  v_field jsonb;
  v_id text;
begin
  v_field := public.deptcalc_field_by_name(v_entity, 'Статус', 'list');
  if v_field is null then
    return null;
  end if;
  select o ->> 'id' into v_id
  from jsonb_array_elements(coalesce(v_field -> 'listOptions', '[]'::jsonb)) o
  where public.deptcalc_norm(o ->> 'name') = public.deptcalc_norm(p_label)
  limit 1;
  return v_id;
end;
$$;

create or replace function public.deptcalc_calc_is_gip(p_calc public.entity_records)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_dept_field jsonb;
  v_name_field jsonb;
  v_dept_id text;
begin
  v_dept_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Отдел', 'relation');
  v_name_field := public.deptcalc_field_by_name(v_bind ->> 'departmentsEntityId', 'Название', 'text');
  if v_dept_field is null or v_name_field is null then
    return false;
  end if;
  v_dept_id := (public.er_relation_ids(p_calc.field_values ->> (v_dept_field ->> 'id')))[1];
  if v_dept_id is null then
    return false;
  end if;
  return exists (
    select 1
    from public.entity_records d
    where d.id = v_dept_id
      and d.entity_id = v_bind ->> 'departmentsEntityId'
      and public.deptcalc_norm(d.field_values ->> (v_name_field ->> 'id')) = 'гип'
  );
end;
$$;

create or replace function public.deptcalc_tkp_departments_approved(p_tkp_record_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_status_field jsonb;
  v_approved text;
  v_link text;
  v_row public.entity_records%rowtype;
  v_seen boolean := false;
begin
  if p_tkp_record_id is null or v_bind ->> 'entityId' is null then
    return true;
  end if;
  v_status_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Статус', 'list');
  v_approved := public.deptcalc_status_option_id('утвержден');
  if v_status_field is null or v_approved is null then
    return false;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    for v_row in
      select *
      from public.entity_records r
      where r.entity_id = v_bind ->> 'entityId'
        and p_tkp_record_id = any (public.er_relation_ids(r.field_values ->> v_link))
    loop
      if public.deptcalc_calc_is_gip(v_row) then
        continue;
      end if;
      v_seen := true;
      if coalesce(v_row.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_approved then
        return false;
      end if;
    end loop;
  end loop;

  -- Нет строк отделов (только «ГИП» или пусто) — согласование отделов не держит этап.
  return true;
end;
$$;

create or replace function public.deptcalc_approval_template()
returns public.automation_task_templates
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tmpl public.automation_task_templates%rowtype;
  v_tkp text := public.tkp_resolve_bindings() ->> 'entityId';
begin
  select t.* into v_tmpl
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp
    and public.deptcalc_norm(t.name) like '%согласовать расчет отдела%'
  order by t.created_at
  limit 1;
  return v_tmpl;
end;
$$;

create or replace function public.deptcalc_silent_gip_template()
returns public.automation_task_templates
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tmpl public.automation_task_templates%rowtype;
  v_tkp text := public.tkp_resolve_bindings() ->> 'entityId';
begin
  select t.* into v_tmpl
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp
    and public.deptcalc_norm(t.name) like '%переход к расчету гипа%'
  order by t.created_at
  limit 1;
  return v_tmpl;
end;
$$;

create or replace function public.deptcalc_spawn_gip_approval(
  p_tkp_record_id text,
  p_calc_record_id text,
  p_gip_user_id text,
  p_title text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_calc public.entity_records%rowtype;
  v_rec public.entity_records%rowtype;
  v_tmpl public.automation_task_templates%rowtype;
  v_process public.automation_processes%rowtype;
  v_marker text;
  v_existing text;
  v_task_id text;
  v_name text;
  v_snapshot jsonb;
  v_link text;
  v_linked boolean := false;
begin
  if nullif(btrim(coalesce(p_tkp_record_id, '')), '') is null
     or nullif(btrim(coalesce(p_calc_record_id, '')), '') is null
     or nullif(btrim(coalesce(p_gip_user_id, '')), '') is null then
    raise exception 'Не заданы запись разбора, расчёт отдела или ГИП';
  end if;

  select * into v_calc
  from public.entity_records
  where id = p_calc_record_id
    and entity_id = v_bind ->> 'entityId';
  if v_calc.id is null then
    raise exception 'Расчёт отдела не найден';
  end if;
  if public.deptcalc_calc_is_gip(v_calc) then
    return null;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    if p_tkp_record_id = any (public.er_relation_ids(v_calc.field_values ->> v_link)) then
      v_linked := true;
    end if;
  end loop;
  if not v_linked then
    raise exception 'Расчёт отдела не относится к этому разбору ТКП';
  end if;

  v_tmpl := public.deptcalc_approval_template();
  if v_tmpl.id is null then
    raise exception 'Не найден шаблон «Согласовать расчет отдела»';
  end if;

  v_marker := '[dept-calc:' || p_calc_record_id || ']';
  select t.id into v_existing
  from public.automation_tasks t
  where t.record_id = p_tkp_record_id
    and t.template_id = v_tmpl.id
    and t.status in ('pending', 'returned')
    and position(v_marker in coalesce(t.description, '')) > 0
  limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  select * into v_rec from public.entity_records where id = p_tkp_record_id;
  if v_rec.id is null then
    raise exception 'Разбор ТКП не найден';
  end if;

  select p.* into v_process
  from public.automation_processes p
  join public.automation_scenarios s on s.process_id = p.id
  where s.id = v_tmpl.scenario_id
  limit 1;

  v_name := v_tmpl.name;
  if nullif(btrim(coalesce(p_title, '')), '') is not null then
    v_name := v_tmpl.name || ': ' || btrim(p_title);
  end if;

  v_snapshot := jsonb_build_object(
    'id', v_tmpl.id,
    'scenarioId', v_tmpl.scenario_id,
    'name', v_tmpl.name,
    'nameTemplate', v_tmpl.name_template,
    'description', v_marker,
    'triggerOptionId', v_tmpl.trigger_option_id,
    'stepOrder', v_tmpl.step_order,
    'isBlocking', v_tmpl.is_blocking,
    'enabled', coalesce(v_tmpl.enabled, true),
    'kind', v_tmpl.kind,
    'launchPhase', coalesce(nullif(v_tmpl.launch_phase, ''), 'onEnter'),
    'launchConditions', v_tmpl.launch_conditions,
    'assignee', v_tmpl.assignee,
    'watchers', v_tmpl.watchers,
    'outcomes', v_tmpl.outcomes,
    'sla', v_tmpl.sla,
    'materials', v_tmpl.materials,
    'fieldAccess', coalesce(v_tmpl.field_access, '{}'::jsonb),
    'actions', coalesce(v_tmpl.actions, '[]'::jsonb),
    'viewFieldsPlacement', coalesce(nullif(v_tmpl.view_fields_placement, ''), 'afterSelect')
  );

  v_task_id := 'atask-' || gen_random_uuid()::text;
  insert into public.automation_tasks (
    id, process_id, scenario_id, template_id,
    entity_id, record_id, trigger_field_id, trigger_option_id,
    assignee_user_id, status, is_blocking, step_order,
    name, description, config, due_at, outcome_id
  ) values (
    v_task_id,
    v_process.id,
    v_tmpl.scenario_id,
    v_tmpl.id,
    v_tkp ->> 'entityId',
    p_tkp_record_id,
    v_process.trigger_field_id,
    v_tmpl.trigger_option_id,
    p_gip_user_id,
    'pending',
    false,
    v_tmpl.step_order,
    v_name,
    v_marker,
    v_snapshot,
    null,
    null
  );

  begin
    perform public.automation_notify_from_rules(
      v_tmpl.id,
      'assigned',
      coalesce(v_rec.field_values, '{}'::jsonb),
      coalesce(v_rec.field_values, '{}'::jsonb),
      p_gip_user_id,
      'Назначена задача',
      'Назначена задача: ' || v_name,
      v_tkp ->> 'entityId',
      p_tkp_record_id,
      v_task_id,
      p_gip_user_id
    );
  exception when others then
    raise warning 'deptcalc approval notify failed: %', sqlerrm;
  end;

  return v_task_id;
end;
$$;

create or replace function public.deptcalc_try_advance_after_approvals(
  p_tkp_record_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_rec public.entity_records%rowtype;
  v_stage_field text := v_tkp ->> 'stageFieldId';
  v_stage text;
  v_stage_name text;
  v_fill public.automation_task_templates%rowtype;
  v_approval public.automation_task_templates%rowtype;
  v_silent public.automation_task_templates%rowtype;
  v_process public.automation_processes%rowtype;
  v_pending boolean;
begin
  if not public.deptcalc_tkp_departments_approved(p_tkp_record_id) then
    return null;
  end if;

  select * into v_rec from public.entity_records where id = p_tkp_record_id;
  if v_rec.id is null then
    return null;
  end if;

  v_stage := coalesce(
    (public.automation_field_ids(v_rec.field_values ->> v_stage_field))[1],
    nullif(v_rec.field_values ->> v_stage_field, ''),
    ''
  );
  select o ->> 'name' into v_stage_name
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f,
    jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = v_tkp ->> 'entityId'
    and f ->> 'id' = v_stage_field
    and o ->> 'id' = v_stage
  limit 1;
  if public.deptcalc_norm(coalesce(v_stage_name, '')) not like '%заполнении отделами%' then
    return null;
  end if;

  v_approval := public.deptcalc_approval_template();
  v_silent := public.deptcalc_silent_gip_template();
  if v_silent.id is null then
    return null;
  end if;

  select t.* into v_fill
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp ->> 'entityId'
    and public.deptcalc_norm(t.name) like '%заполнить разбор ткп%'
  order by t.created_at
  limit 1;

  select exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.status in ('pending', 'returned')
      and (
        (v_fill.id is not null and t.template_id = v_fill.id)
        or (v_approval.id is not null and t.template_id = v_approval.id)
      )
  ) into v_pending;
  if v_pending then
    return null;
  end if;

  select exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.template_id = v_silent.id
      and t.status in ('pending', 'returned', 'completed')
  ) into v_pending;
  if v_pending then
    return null;
  end if;

  select p.* into v_process
  from public.automation_processes p
  where p.id = (
    select s.process_id from public.automation_scenarios s where s.id = v_silent.scenario_id
  );

  return public.automation_spawn_template_for_record(
    v_silent,
    v_process.id,
    v_tkp ->> 'entityId',
    p_tkp_record_id,
    v_process.trigger_field_id,
    v_silent.trigger_option_id,
    coalesce(v_rec.field_values, '{}'::jsonb),
    coalesce(v_rec.field_values, '{}'::jsonb),
    null
  );
end;
$$;

-- Sequential next: шаблон согласования не встаёт в цепочку вместо тихого перехода.
create or replace function public.automation_spawn_next_sequential_task(
  p_task automation_tasks,
  p_actor text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  scenario public.automation_scenarios%rowtype;
  rec public.entity_records%rowtype;
  release_mode text;
  stage_option_id text;
  v_launch_phase text;
  next_tmpl public.automation_task_templates%rowtype;
  values jsonb;
  stored_option_id text;
  already_spawned boolean;
  siblings_pending boolean;
  complete_when text;
  current_stage text;
  tmpl_created_at timestamptz;
  tmpl_id text;
begin
  select * into scenario
  from public.automation_scenarios
  where id = p_task.scenario_id;
  if scenario.id is null then
    return null;
  end if;

  stage_option_id := coalesce(
    nullif(p_task.config->>'triggerOptionId', ''),
    nullif(p_task.trigger_option_id, '')
  );
  if stage_option_id is null or stage_option_id = '' then
    return null;
  end if;

  release_mode := coalesce(
    nullif(scenario.stage_task_release->>stage_option_id, ''),
    'parallel'
  );
  if release_mode <> 'sequential' then
    return null;
  end if;

  complete_when := lower(coalesce(
    nullif(btrim(coalesce(p_task.config->'assignee'->>'completeWhen', '')), ''),
    nullif(btrim(coalesce(p_task.config->'assignee'->>'complete_when', '')), ''),
    'all'
  ));

  if nullif(trim(coalesce(p_task.template_id, '')), '') is not null
     and complete_when <> 'any'
  then
    select exists (
      select 1
      from public.automation_tasks sibling
      where sibling.record_id = p_task.record_id
        and sibling.template_id = p_task.template_id
        and sibling.process_id is not distinct from p_task.process_id
        and sibling.id <> p_task.id
        and sibling.status in ('pending', 'returned')
    ) into siblings_pending;
    if siblings_pending then
      return null;
    end if;
  end if;

  v_launch_phase := coalesce(
    nullif(p_task.config->>'launchPhase', ''),
    'onEnter'
  );

  select * into rec from public.entity_records where id = p_task.record_id;
  if rec.id is null then
    return null;
  end if;
  values := coalesce(rec.field_values, '{}'::jsonb);

  tmpl_id := coalesce(nullif(p_task.template_id, ''), '');
  select t.created_at into tmpl_created_at
  from public.automation_task_templates t
  where t.id = tmpl_id;
  tmpl_created_at := coalesce(tmpl_created_at, p_task.created_at, '-infinity'::timestamptz);

  select * into next_tmpl
  from public.automation_task_templates t
  where t.scenario_id = p_task.scenario_id
    and coalesce(t.enabled, true) = true
    and t.trigger_option_id = stage_option_id
    and coalesce(nullif(t.launch_phase, ''), 'onEnter') = v_launch_phase
    and public.deptcalc_norm(t.name) not like '%согласовать расчет отдела%'
    and (
      t.step_order > p_task.step_order
      or (
        t.step_order = p_task.step_order
        and (
          t.created_at > tmpl_created_at
          or (t.created_at = tmpl_created_at and t.id > tmpl_id)
        )
      )
    )
    and public.automation_conditions_match(
      t.launch_conditions,
      values,
      values
    )
  order by t.step_order asc, t.created_at asc, t.id asc
  limit 1;

  if next_tmpl.id is null and v_launch_phase = 'beforeEnter' then
    current_stage := coalesce(
      (public.automation_field_ids(values->>p_task.trigger_field_id))[1],
      nullif(values->>p_task.trigger_field_id, ''),
      ''
    );
    if current_stage = stage_option_id then
      select * into next_tmpl
      from public.automation_task_templates t
      where t.scenario_id = p_task.scenario_id
        and coalesce(t.enabled, true) = true
        and t.trigger_option_id = stage_option_id
        and coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'onEnter'
        and public.deptcalc_norm(t.name) not like '%согласовать расчет отдела%'
        and public.automation_conditions_match(
          t.launch_conditions,
          values,
          values
        )
      order by t.step_order asc, t.created_at asc, t.id asc
      limit 1;
    end if;
  end if;

  if next_tmpl.id is null then
    return null;
  end if;

  if public.deptcalc_norm(next_tmpl.name) like '%переход к расчету гипа%'
     and not public.deptcalc_tkp_departments_approved(p_task.record_id) then
    return null;
  end if;

  select exists (
    select 1
    from public.automation_tasks existing
    where existing.record_id = p_task.record_id
      and existing.template_id = next_tmpl.id
      and existing.status in ('pending', 'returned')
  ) into already_spawned;

  if already_spawned then
    return null;
  end if;

  stored_option_id := coalesce(
    nullif(btrim(next_tmpl.trigger_option_id), ''),
    stage_option_id,
    p_task.trigger_option_id
  );

  return public.automation_spawn_template_for_record(
    next_tmpl,
    p_task.process_id,
    p_task.entity_id,
    p_task.record_id,
    p_task.trigger_field_id,
    stored_option_id,
    values,
    values,
    p_actor
  );
end;
$$;

do $$
declare
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_scenario text;
  v_stage text;
  v_reason text;
  v_gip_field text;
  v_lead_field text;
  v_outcomes jsonb;
  v_assignee jsonb;
begin
  if v_tkp ->> 'entityId' is null then
    return;
  end if;

  select s.id into v_scenario
  from public.automation_scenarios s
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp ->> 'entityId'
  order by s.is_default desc, s.created_at
  limit 1;
  if v_scenario is null then
    return;
  end if;

  select o ->> 'id' into v_stage
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f,
    jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = v_tkp ->> 'entityId'
    and f ->> 'id' = v_tkp ->> 'stageFieldId'
    and public.deptcalc_norm(o ->> 'name') like '%заполнении отделами%'
  limit 1;

  select f ->> 'id' into v_reason
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f
  where e.id = v_tkp ->> 'entityId'
    and public.deptcalc_norm(public.er_field_display_name(f)) like '%причин%'
    and public.deptcalc_norm(public.er_field_display_name(f)) like '%доработ%'
  limit 1;

  v_gip_field := v_tkp ->> 'gipUserFieldId';
  v_lead_field := v_tkp ->> 'leadFieldId';
  if v_gip_field is not null and v_lead_field is not null then
    v_assignee := jsonb_build_object(
      'type', 'relatedField',
      'fieldId', v_gip_field,
      'relationFieldId', v_lead_field,
      'fanOut', false,
      'completeWhen', 'any'
    );
  else
    v_assignee := jsonb_build_object(
      'type', 'relatedField',
      'fieldId', coalesce(v_gip_field, ''),
      'relationFieldId', coalesce(v_lead_field, ''),
      'fanOut', false,
      'completeWhen', 'any'
    );
  end if;

  v_outcomes := jsonb_build_array(
    jsonb_build_object(
      'id', 'aout-deptcalc-gip-accept',
      'label', 'Принять',
      'color', '#22c55e',
      'actions', '[]'::jsonb,
      'isReturn', false,
      'buttonMode', 'auto',
      'keepFilledData', true,
      'conditions', jsonb_build_object('version', 1, 'match', 'all', 'rules', '[]'::jsonb),
      'fieldAccess', jsonb_build_object(
        'reasonFieldId', null,
        'visibleFieldIds', '[]'::jsonb,
        'requiredFieldIds', '[]'::jsonb,
        'readonlyFieldIds', '[]'::jsonb,
        'requireAttachment', false,
        'relatedRequiredIds', '[]'::jsonb,
        'relatedVisibleFields', '[]'::jsonb
      )
    ),
    jsonb_build_object(
      'id', 'aout-deptcalc-gip-rework',
      'label', 'На доработку',
      'color', '#f97316',
      'actions', '[]'::jsonb,
      'isReturn', false,
      'buttonMode', 'auto',
      'keepFilledData', true,
      'conditions', jsonb_build_object('version', 1, 'match', 'all', 'rules', '[]'::jsonb),
      'fieldAccess', jsonb_build_object(
        'reasonFieldId', v_reason,
        'visibleFieldIds', case when v_reason is null then '[]'::jsonb else jsonb_build_array(v_reason) end,
        'requiredFieldIds', case when v_reason is null then '[]'::jsonb else jsonb_build_array(v_reason) end,
        'readonlyFieldIds', '[]'::jsonb,
        'requireAttachment', false,
        'relatedRequiredIds', '[]'::jsonb,
        'relatedVisibleFields', '[]'::jsonb
      )
    )
  );

  insert into public.automation_task_templates (
    id, scenario_id, name, name_template, description,
    trigger_option_id, step_order, is_blocking, kind,
    launch_phase, enabled, launch_conditions, assignee, watchers,
    outcomes, sla, materials, field_access, actions, view_fields_placement
  ) values (
    'atpl-tkp-dept-calc-approval',
    v_scenario,
    'Согласовать расчет отдела',
    '',
    '',
    coalesce(v_stage, ''),
    0,
    false,
    'decision',
    'onEnter',
    true,
    '{"version":1,"match":"all","rules":[]}'::jsonb,
    v_assignee,
    '{"type":"currentUser"}'::jsonb,
    v_outcomes,
    null,
    '[]'::jsonb,
    '{"visibleFieldIds":[],"requiredFieldIds":[],"requireAttachment":false}'::jsonb,
    '[]'::jsonb,
    'afterSelect'
  )
  on conflict (id) do update set
    scenario_id = excluded.scenario_id,
    name = excluded.name,
    trigger_option_id = excluded.trigger_option_id,
    step_order = excluded.step_order,
    is_blocking = excluded.is_blocking,
    kind = excluded.kind,
    enabled = true,
    assignee = excluded.assignee,
    outcomes = excluded.outcomes,
    updated_at = now();
end $$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.deptcalc_norm(text)',
    'public.deptcalc_field_by_name(text, text, text)',
    'public.deptcalc_line_entity_id()',
    'public.deptcalc_status_option_id(text)',
    'public.deptcalc_calc_is_gip(entity_records)',
    'public.deptcalc_tkp_departments_approved(text)',
    'public.deptcalc_approval_template()',
    'public.deptcalc_silent_gip_template()',
    'public.deptcalc_spawn_gip_approval(text, text, text, text)',
    'public.deptcalc_try_advance_after_approvals(text)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
