-- 1) Stage gate understands scenario.stage_transitions.branches (client model).
-- 2) Optional field-based assignees: skip spawn instead of aborting complete
--    (sequential «принимающий» must not block «Принято» → «Принята» when empty).

create or replace function public.automation_gate_stage_transitions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := coalesce(OLD.field_values, '{}'::jsonb);
  new_values jsonb := coalesce(NEW.field_values, '{}'::jsonb);
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  st jsonb;
  branch jsonb;
  trigger_field text;
  from_id text;
  primary_to text;
  else_id text;
  branch_to text;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  matched_edge boolean;
  branch_matched boolean;
  conditions_ok boolean;
  best_transitions jsonb := null;
  best_trigger text := null;
  best_len int := -1;
  edge_len int;
  branches jsonb;
  legacy_conditions jsonb;
begin
  if TG_OP <> 'UPDATE' then
    return NEW;
  end if;

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = NEW.entity_id
      and p.enabled = true
      and nullif(btrim(p.trigger_field_id), '') is not null
  loop
    old_opt := coalesce(old_values->>proc.trigger_field_id, '');
    new_opt := coalesce(new_values->>proc.trigger_field_id, '');
    old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
    new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');

    if old_opt_id = '' or new_opt_id = '' or old_opt_id = new_opt_id then
      continue;
    end if;

    scenario := public.automation_pick_scenario_for_stage_gate(
      proc.id,
      new_values,
      old_values
    );
    if scenario.id is null then
      continue;
    end if;

    edge_len := jsonb_array_length(coalesce(scenario.stage_transitions, '[]'::jsonb));
    if edge_len > best_len then
      best_len := edge_len;
      best_transitions := coalesce(scenario.stage_transitions, '[]'::jsonb);
      best_trigger := proc.trigger_field_id;
    end if;
  end loop;

  if best_len is null or best_len <= 0 or best_trigger is null then
    return NEW;
  end if;

  trigger_field := best_trigger;
  old_opt := coalesce(old_values->>trigger_field, '');
  new_opt := coalesce(new_values->>trigger_field, '');
  old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
  new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');
  if old_opt_id = '' or new_opt_id = '' or old_opt_id = new_opt_id then
    return NEW;
  end if;

  matched_edge := false;

  for st in
    select value
    from jsonb_array_elements(best_transitions) as t(value)
  loop
    from_id := coalesce(st->>'fromOptionId', st->>'from_option_id', '');
    else_id := coalesce(st->>'elseOptionId', st->>'else_option_id', '');
    branches := coalesce(st->'branches', '[]'::jsonb);

    -- Legacy flat edge: { toOptionId, conditions, elseOptionId }.
    if jsonb_typeof(branches) <> 'array' or jsonb_array_length(branches) = 0 then
      primary_to := coalesce(st->>'toOptionId', st->>'to_option_id', '');
      if primary_to = '' then
        continue;
      end if;
      branches := jsonb_build_array(
        jsonb_build_object(
          'toOptionId', primary_to,
          'conditions', coalesce(
            st->'conditions',
            '{"match":"all","rules":[],"version":1}'::jsonb
          )
        )
      );
    end if;

    primary_to := coalesce(branches->0->>'toOptionId', branches->0->>'to_option_id', '');
    if from_id <> old_opt_id or primary_to = '' then
      continue;
    end if;

    -- Gateway is keyed by from → primary then (same as TS resolveStageTransition).
    if new_opt_id <> primary_to then
      continue;
    end if;

    matched_edge := true;

    -- Unconditional single branch → allow.
    legacy_conditions := coalesce(
      branches->0->'conditions',
      '{"match":"all","rules":[],"version":1}'::jsonb
    );
    if jsonb_array_length(branches) = 1
       and jsonb_array_length(coalesce(legacy_conditions->'rules', '[]'::jsonb)) = 0
    then
      return NEW;
    end if;

    branch_matched := false;
    for branch in
      select value from jsonb_array_elements(branches) as t(value)
    loop
      branch_to := coalesce(branch->>'toOptionId', branch->>'to_option_id', '');
      if branch_to = '' or branch_to = from_id then
        continue;
      end if;
      conditions_ok :=
        jsonb_array_length(coalesce(branch->'conditions'->'rules', '[]'::jsonb)) = 0
        or public.automation_conditions_match(
          coalesce(
            branch->'conditions',
            '{"match":"all","rules":[],"version":1}'::jsonb
          ),
          new_values,
          old_values
        );
      if not conditions_ok then
        continue;
      end if;
      branch_matched := true;
      if branch_to = new_opt_id then
        return NEW;
      end if;
      NEW.field_values := jsonb_set(
        new_values,
        array[trigger_field],
        to_jsonb(branch_to),
        true
      );
      return NEW;
    end loop;

    if not branch_matched then
      if else_id <> '' and else_id <> old_opt_id then
        NEW.field_values := jsonb_set(
          new_values,
          array[trigger_field],
          to_jsonb(else_id),
          true
        );
        return NEW;
      end if;
      raise exception
        'AUTOMATION_BLOCKED: Условия перехода на эту стадию не выполнены'
        using errcode = 'P0001';
    end if;
  end loop;

  -- No matching from→primary-then edge: allow free manual stage moves.
  return NEW;
end;
$$;

comment on function public.automation_gate_stage_transitions() is
  'BEFORE UPDATE: enforce stage_transitions branches (if/else-if/else); free moves to other stages are allowed.';


create or replace function public.automation_spawn_template_for_record(
  p_tmpl public.automation_task_templates,
  p_process_id text,
  p_entity_id text,
  p_record_id text,
  p_trigger_field_id text,
  p_stored_option_id text,
  p_values jsonb,
  p_old_values jsonb,
  p_actor text
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  assignee_ids text[];
  assignee_id text;
  rtype text;
  task_id text;
  task_name text;
  task_description text;
  due timestamptz;
  template_snapshot jsonb;
  launch_phase text;
  autofill_outcome_id text;
  outcome_elem jsonb;
  first_task_id text := null;
  is_silent boolean;
  already boolean;
begin
  if coalesce(p_tmpl.enabled, true) = false then
    return null;
  end if;

  launch_phase := coalesce(nullif(p_tmpl.launch_phase, ''), 'onEnter');
  is_silent := p_tmpl.kind in ('autofill', 'actions');

  if is_silent then
    assignee_ids := array[null::text];
  else
    assignee_ids := public.automation_resolve_assignees(
      p_tmpl.assignee,
      p_values,
      p_actor,
      p_record_id
    );
    if cardinality(assignee_ids) = 0 then
      rtype := coalesce(p_tmpl.assignee->>'type', 'currentUser');
      if rtype in ('currentUser', 'recordCreator') then
        assignee_ids := public.automation_resolve_assignees(
          '{"type":"currentUser"}'::jsonb,
          p_values,
          p_actor,
          p_record_id
        );
      end if;
    end if;
    if cardinality(assignee_ids) = 0 then
      rtype := coalesce(p_tmpl.assignee->>'type', 'currentUser');
      -- People from a record field may be intentionally empty (optional
      -- «принимающий»). Skipping lets «Принято» finish and leave the stage
      -- instead of aborting with AUTOMATION_ASSIGNEE_MISSING.
      if rtype in ('field', 'relationFieldFanOut', 'relatedField', 'none') then
        insert into public.automation_runs (
          id, cause, entity_id, record_id, task_id, actions_log, status, error
        ) values (
          'arun-' || gen_random_uuid()::text,
          'spawn',
          p_entity_id,
          p_record_id,
          null,
          jsonb_build_array(jsonb_build_object(
            'templateId', p_tmpl.id,
            'templateName', p_tmpl.name,
            'assigneeType', rtype,
            'skipped', true,
            'reason', 'optional_field_assignee_empty'
          )),
          'ok',
          format(
            'Пропущено задание «%s»: поле исполнителя пусто.',
            coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
          )
        );
        return null;
      end if;
      insert into public.automation_runs (
        id, cause, entity_id, record_id, task_id, actions_log, status, error
      ) values (
        'arun-' || gen_random_uuid()::text,
        'spawn',
        p_entity_id,
        p_record_id,
        null,
        jsonb_build_array(jsonb_build_object(
          'templateId', p_tmpl.id,
          'templateName', p_tmpl.name,
          'assigneeType', rtype
        )),
        'error',
        format(
          'Не найдены исполнители задания «%s». Сначала сохраните изменения.',
          coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        )
      );
      raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%». Сначала сохраните изменения.',
        coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        using errcode = 'P0001';
    end if;
    assignee_ids := array(
      select x from unnest(assignee_ids) as t(x)
      where x is not null and btrim(x) <> ''
    );
    if cardinality(assignee_ids) = 0 then
      rtype := coalesce(p_tmpl.assignee->>'type', 'currentUser');
      if rtype in ('field', 'relationFieldFanOut', 'relatedField', 'none') then
        return null;
      end if;
      raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%».',
        coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        using errcode = 'P0001';
    end if;
  end if;

  template_snapshot := jsonb_build_object(
    'id', p_tmpl.id,
    'scenarioId', p_tmpl.scenario_id,
    'name', p_tmpl.name,
    'nameTemplate', p_tmpl.name_template,
    'description', p_tmpl.description,
    'triggerOptionId', p_tmpl.trigger_option_id,
    'stepOrder', p_tmpl.step_order,
    'isBlocking', p_tmpl.is_blocking,
    'enabled', coalesce(p_tmpl.enabled, true),
    'kind', p_tmpl.kind,
    'launchPhase', launch_phase,
    'launchConditions', p_tmpl.launch_conditions,
    'assignee', p_tmpl.assignee,
    'watchers', p_tmpl.watchers,
    'outcomes', p_tmpl.outcomes,
    'sla', p_tmpl.sla,
    'materials', p_tmpl.materials,
    'fieldAccess', coalesce(p_tmpl.field_access, '{}'::jsonb),
    'actions', coalesce(p_tmpl.actions, '[]'::jsonb),
    'viewFieldsPlacement', coalesce(
      nullif(p_tmpl.view_fields_placement, ''),
      'afterSelect'
    )
  );

  task_name := public.automation_render_template(
    case
      when nullif(btrim(p_tmpl.name_template), '') is not null then p_tmpl.name_template
      else p_tmpl.name
    end,
    p_values,
    p_entity_id
  );
  if nullif(btrim(task_name), '') is null then
    task_name := p_tmpl.name;
  end if;

  task_description := public.automation_render_template(
    coalesce(p_tmpl.description, ''),
    p_values,
    p_entity_id
  );

  due := null;
  if p_tmpl.sla is not null and (p_tmpl.sla->>'hours') is not null then
    begin
      due := now() + ((p_tmpl.sla->>'hours')::numeric || ' hours')::interval;
    exception when others then
      due := null;
    end;
  end if;

  autofill_outcome_id := null;
  if is_silent then
    for outcome_elem in
      select value
      from jsonb_array_elements(coalesce(p_tmpl.outcomes, '[]'::jsonb)) as value
    loop
      if public.automation_conditions_match(
        coalesce(
          outcome_elem->'conditions',
          '{"version":1,"match":"all","rules":[]}'::jsonb
        ),
        p_values,
        p_old_values
      ) then
        autofill_outcome_id := outcome_elem->>'id';
        exit;
      end if;
    end loop;
    if autofill_outcome_id is null then
      autofill_outcome_id := coalesce(p_tmpl.outcomes->0->>'id', '');
    end if;
  end if;

  foreach assignee_id in array assignee_ids
  loop
    select exists (
      select 1
      from public.automation_tasks existing
      where existing.record_id = p_record_id
        and existing.template_id = p_tmpl.id
        and coalesce(existing.assignee_user_id, '') = coalesce(assignee_id, '')
        and existing.status in ('pending', 'returned')
    ) into already;
    if already then
      continue;
    end if;

    task_id := 'atask-' || gen_random_uuid()::text;
    begin
      insert into public.automation_tasks (
        id, process_id, scenario_id, template_id,
        entity_id, record_id, trigger_field_id, trigger_option_id,
        assignee_user_id, status, is_blocking, step_order,
        name, description, config, due_at, outcome_id
      ) values (
        task_id,
        p_process_id,
        p_tmpl.scenario_id,
        p_tmpl.id,
        p_entity_id,
        p_record_id,
        p_trigger_field_id,
        p_stored_option_id,
        assignee_id,
        'pending',
        p_tmpl.is_blocking,
        p_tmpl.step_order,
        task_name,
        task_description,
        template_snapshot,
        due,
        autofill_outcome_id
      );
      if first_task_id is null then
        first_task_id := task_id;
      end if;
    exception
      when unique_violation then
        continue;
      when others then
        raise warning 'automation spawn insert failed: %', sqlerrm;
        continue;
    end;

    if is_silent then
      begin
        if autofill_outcome_id is not null and btrim(autofill_outcome_id) <> '' then
          perform public.complete_automation_task(
            task_id,
            autofill_outcome_id,
            p_actor
          );
        end if;
      exception when others then
        raise warning 'automation silent auto-complete failed: %', sqlerrm;
      end;
      continue;
    end if;

    begin
      perform public.automation_notify_from_rules(
        p_tmpl.id,
        'assigned',
        p_values,
        p_old_values,
        p_actor,
        'Назначена задача',
        'Назначена задача: ' || task_name,
        p_entity_id,
        p_record_id,
        task_id,
        assignee_id
      );
    exception when others then
      raise warning 'automation spawn notify failed: %', sqlerrm;
    end;
  end loop;

  return first_task_id;
end;
$$;
