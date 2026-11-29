-- Lead → TKP parity hardening (ТЗ §10 п.1,4,9 + blocking gate).
-- 1) Spawn skip-gates: only open tasks block re-spawn (drop 'completed').
-- 2) Interactive spawn: never insert assignee_user_id null.
-- 3) Silent autofill/actions: complete via RPC on spawn (setField path).
-- 4) Stage write: block while open blocking interactive tasks exist.
-- «Берем в работу» завершает задание и меняет стадию при automation.inside_complete=1.
-- В automation_spawn_on_record_change и automation_ensure_before_enter_prep
-- переменная tmpl (automation_task_templates%rowtype) совпадала с алиасом
-- join automation_task_templates tmpl, и Postgres поднимал
-- column reference "tmpl.id" is ambiguous. Алиас переименован в tpl.

-- Fix: outcome «На пересчёт» / stage return via complete_automation_task was
-- skipping automation_supersede_stage_tasks (inside_complete=1). Destination
-- templates stayed blocked by old completed rows → no re-spawn, process looks
-- stopped.
--
-- Keep the beforeEnter first-land safety (no prior onEnter → no supersede),
-- but supersede on true re-entry during complete — same idea as
-- automation_ensure_before_enter_prep.

create or replace function public.automation_spawn_on_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := '{}'::jsonb;
  new_values jsonb := '{}'::jsonb;
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  tmpl public.automation_task_templates%rowtype;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  entered boolean;
  depth text;
  actor text;
  stored_option_id text;
  v_launch_phase text;
  store_on_prev boolean;
  is_prep_from_prev boolean;
  release_mode text;
  has_earlier boolean;
  inside_complete boolean;
  should_supersede boolean;
begin
  depth := coalesce(current_setting('automation.execution_depth', true), '0');
  if depth <> '' and depth::integer > 0 then
    return NEW;
  end if;

  if TG_OP <> 'INSERT' then
    old_values := coalesce(OLD.field_values, '{}'::jsonb);
  end if;
  if TG_OP <> 'DELETE' then
    new_values := coalesce(NEW.field_values, '{}'::jsonb);
  end if;

  actor := coalesce(auth.uid()::text, null);
  inside_complete :=
    coalesce(current_setting('automation.inside_complete', true), '') = '1';

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = NEW.entity_id
      and p.enabled = true
      and p.trigger_field_id <> ''
  loop
    old_opt := coalesce(old_values->>proc.trigger_field_id, '');
    new_opt := coalesce(new_values->>proc.trigger_field_id, '');
    old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
    new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');

    if TG_OP = 'UPDATE'
       and old_opt_id <> ''
       and old_opt_id is distinct from new_opt_id
    then
      perform public.automation_assert_no_blocking(
        NEW.entity_id,
        NEW.id,
        proc.trigger_field_id,
        old_opt_id
      );
    end if;

    entered := false;
    if proc.trigger_kind = 'recordCreated' and TG_OP = 'INSERT' then
      entered := true;
    elsif proc.trigger_kind = 'recordUpdated' and TG_OP = 'UPDATE' then
      entered := old_values is distinct from new_values;
    elsif proc.trigger_kind in ('fieldEnter', 'fieldTransition') then
      entered := new_opt_id is distinct from old_opt_id and new_opt_id <> '';
    elsif proc.trigger_kind = 'fieldLeave' then
      entered := new_opt_id is distinct from old_opt_id and old_opt_id <> '';
    end if;

    if not entered then
      continue;
    end if;

    select * into scenario
    from public.automation_scenarios s
    where s.process_id = proc.id
      and s.is_default = false
      and jsonb_typeof(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) > 0
      and public.automation_conditions_match(s.entry_conditions, new_values, old_values)
    order by s.priority desc, s.created_at asc
    limit 1;

    if not found then
      select * into scenario
      from public.automation_scenarios s
      where s.process_id = proc.id
        and s.is_default = true
      order by (
          select count(*)::int
          from public.automation_task_templates t
          where t.scenario_id = s.id
            and coalesce(t.enabled, true) = true
        ) desc,
        s.created_at asc
      limit 1;
    end if;

    if not found then
      continue;
    end if;

    -- Rework supersede on stage change:
    -- • outside complete → always (UI / ensure_before_enter)
    -- • inside complete → only true re-entry (prior completed onEnter for the
    --   destination, or beforeEnter revisit from another stage). First land
    --   after beforeEnter prep still skips supersede so prep is not cancelled
    --   and not duplicated.
    should_supersede := false;
    if new_opt_id <> '' and old_opt_id is distinct from new_opt_id then
      if not inside_complete then
        should_supersede := true;
      elsif exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'onEnter'
          and (
            tpl.trigger_option_id = new_opt_id
            or t.trigger_option_id = new_opt_id
          )
      ) then
        should_supersede := true;
      elsif exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = new_opt_id
      )
      and not exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status in ('pending', 'returned', 'completed')
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = new_opt_id
          and t.trigger_option_id = old_opt_id
      ) then
        should_supersede := true;
      end if;
    end if;

    if should_supersede then
      perform public.automation_supersede_stage_tasks(
        NEW.id,
        proc.id,
        new_opt_id
      );
    end if;

    for tmpl in
      select *
      from public.automation_task_templates t
      where t.scenario_id = scenario.id
        and coalesce(t.enabled, true) = true
        and public.automation_conditions_match(t.launch_conditions, new_values, old_values)
        and (
          (
            coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'onEnter'
            and nullif(btrim(t.trigger_option_id), '') is not null
            and (
              t.trigger_option_id = new_opt
              or t.trigger_option_id = new_opt_id
              or t.trigger_option_id = any(public.automation_field_ids(new_opt))
            )
          )
          or (
            coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
            and (
              exists (
                select 1
                from jsonb_array_elements(
                  coalesce(scenario.stage_transitions, '[]'::jsonb)
                ) st
                where coalesce(st->>'fromOptionId', st->>'from_option_id', '')
                      in (new_opt_id, new_opt)
                  and coalesce(st->>'toOptionId', st->>'to_option_id', '')
                      = t.trigger_option_id
              )
              or (
                (
                  t.trigger_option_id = new_opt
                  or t.trigger_option_id = new_opt_id
                  or t.trigger_option_id = any(public.automation_field_ids(new_opt))
                )
                and not exists (
                  select 1
                  from public.automation_tasks existing
                  where existing.record_id = NEW.id
                    and existing.template_id = t.id
                    and existing.status in ('pending', 'returned')
                )
              )
            )
          )
        )
      order by
        case
          when coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
            then 0
          else 1
        end,
        t.step_order asc,
        t.created_at asc,
        t.id asc
    loop
      v_launch_phase := coalesce(nullif(tmpl.launch_phase, ''), 'onEnter');

      is_prep_from_prev :=
        v_launch_phase = 'beforeEnter'
        and exists (
          select 1
          from jsonb_array_elements(
            coalesce(scenario.stage_transitions, '[]'::jsonb)
          ) st
          where coalesce(st->>'fromOptionId', st->>'from_option_id', '')
                in (new_opt_id, new_opt)
            and coalesce(st->>'toOptionId', st->>'to_option_id', '')
                = tmpl.trigger_option_id
        );

      store_on_prev := is_prep_from_prev;

      release_mode := coalesce(
        nullif(scenario.stage_task_release->>tmpl.trigger_option_id, ''),
        'parallel'
      );

      if release_mode = 'sequential' then
        select exists (
          select 1
          from public.automation_task_templates earlier
          where earlier.scenario_id = scenario.id
            and coalesce(earlier.enabled, true) = true
            and earlier.trigger_option_id = tmpl.trigger_option_id
            and coalesce(nullif(earlier.launch_phase, ''), 'onEnter') = v_launch_phase
            and (
              earlier.step_order < tmpl.step_order
              or (
                earlier.step_order = tmpl.step_order
                and (
                  earlier.created_at < tmpl.created_at
                  or (
                    earlier.created_at = tmpl.created_at
                    and earlier.id < (tmpl).id
                  )
                )
              )
            )
            and public.automation_conditions_match(
              earlier.launch_conditions,
              new_values,
              old_values
            )
        ) into has_earlier;
        if has_earlier then
          continue;
        end if;

        if v_launch_phase = 'onEnter' then
          select exists (
            select 1
            from public.automation_task_templates be
            where be.scenario_id = scenario.id
              and coalesce(be.enabled, true) = true
              and be.trigger_option_id = tmpl.trigger_option_id
              and coalesce(nullif(be.launch_phase, ''), 'onEnter') = 'beforeEnter'
              and public.automation_conditions_match(
                be.launch_conditions,
                new_values,
                old_values
              )
              and (
                (
                  be.kind not in ('autofill', 'actions')
                  and not exists (
                    select 1
                    from public.automation_tasks done
                    where done.record_id = NEW.id
                      and done.template_id = be.id
                      and done.status = 'completed'
                  )
                )
                or (
                  be.kind in ('autofill', 'actions')
                  and not exists (
                    select 1
                    from public.automation_tasks spawned
                    where spawned.record_id = NEW.id
                      and spawned.template_id = be.id
                      and spawned.status in ('pending', 'returned', 'completed')
                  )
                )
              )
          ) into has_earlier;
          if has_earlier then
            continue;
          end if;
        end if;
      end if;

      if store_on_prev then
        stored_option_id := coalesce(nullif(new_opt_id, ''), new_opt);
      else
        stored_option_id := coalesce(
          nullif(tmpl.trigger_option_id, ''),
          nullif(new_opt_id, ''),
          new_opt
        );
      end if;

      perform public.automation_spawn_template_for_record(
        tmpl,
        proc.id,
        NEW.entity_id,
        NEW.id,
        proc.trigger_field_id,
        stored_option_id,
        new_values,
        old_values,
        actor
      );
    end loop;
  end loop;

  return NEW;
end;
$$;

CREATE OR REPLACE FUNCTION public.automation_ensure_before_enter_prep(p_record_id text, p_to_option_id text)
 RETURNS SETOF automation_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.entity_records%rowtype;
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  tmpl public.automation_task_templates%rowtype;
  values jsonb;
  old_values jsonb := '{}'::jsonb;
  actor text;
  from_opt text;
  to_opt text;
  spawned_id text;
begin
  if p_record_id is null or btrim(p_record_id) = '' then
    return;
  end if;
  to_opt := nullif(btrim(coalesce(p_to_option_id, '')), '');
  if to_opt is null then
    return;
  end if;

  select * into rec from public.entity_records where id = p_record_id;
  if rec.id is null then
    return;
  end if;

  values := coalesce(rec.field_values, '{}'::jsonb);
  actor := coalesce(auth.uid()::text, null);

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = rec.entity_id
      and p.enabled = true
      and p.trigger_field_id <> ''
  loop
    from_opt := coalesce(
      (public.automation_field_ids(coalesce(values->>proc.trigger_field_id, '')))[1],
      ''
    );
    if from_opt = '' or from_opt = to_opt then
      continue;
    end if;

    select * into scenario
    from public.automation_scenarios s
    where s.process_id = proc.id
      and s.is_default = false
      and jsonb_typeof(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) > 0
      and public.automation_conditions_match(s.entry_conditions, values, old_values)
    order by s.priority desc, s.created_at asc
    limit 1;

    if not found then
      select * into scenario
      from public.automation_scenarios s
      where s.process_id = proc.id
        and s.is_default = true
      order by (
          select count(*)::int
          from public.automation_task_templates t
          where t.scenario_id = s.id
            and coalesce(t.enabled, true) = true
        ) desc,
        s.created_at asc
      limit 1;
    end if;

    if not found then
      continue;
    end if;

    -- Re-visit only: prior completed onEnter for destination, or beforeEnter
    -- completed from a different stage than the current one (not the prep
    -- just finished on this from_opt while first attempting the move).
    if exists (
      select 1
      from public.automation_tasks t
      join public.automation_task_templates tpl on tpl.id = t.template_id
      where t.record_id = rec.id
        and t.process_id = proc.id
        and t.status = 'completed'
        and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'onEnter'
        and (
          tpl.trigger_option_id = to_opt
          or t.trigger_option_id = to_opt
        )
    )
    or (
      exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = rec.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = to_opt
      )
      and not exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = rec.id
          and t.process_id = proc.id
          and t.status in ('pending', 'returned', 'completed')
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = to_opt
          and t.trigger_option_id = from_opt
      )
    ) then
      perform public.automation_supersede_stage_tasks(rec.id, proc.id, to_opt);
    end if;

    for tmpl in
      select *
      from public.automation_task_templates t
      where t.scenario_id = scenario.id
        and coalesce(t.enabled, true) = true
        and coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
        and t.trigger_option_id = to_opt
        and public.automation_conditions_match(t.launch_conditions, values, old_values)
      order by t.step_order asc, t.created_at asc
    loop
      if exists (
        select 1
        from public.automation_tasks existing
        where existing.record_id = rec.id
          and existing.template_id = (tmpl).id
          and existing.status in ('pending', 'returned')
      ) then
        continue;
      end if;

      spawned_id := public.automation_spawn_template_for_record(
        tmpl,
        proc.id,
        rec.entity_id,
        rec.id,
        proc.trigger_field_id,
        from_opt,
        values,
        old_values,
        actor
      );
    end loop;
  end loop;

  return query
  select t.*
  from public.automation_tasks t
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and (
      coalesce(t.config->>'launchPhase', t.config->>'launch_phase', '') = 'beforeEnter'
      or t.trigger_option_id = to_opt
    );
end;
$function$;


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
          'Не найдены исполнители задания «%s». Сначала сохраните руководителей отделов.',
          coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        )
      );
      raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%». Сначала сохраните руководителей отделов.',
        coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        using errcode = 'P0001';
    end if;
    -- Drop accidental nulls from resolver edge cases.
    assignee_ids := array(
      select x from unnest(assignee_ids) as t(x)
      where x is not null and btrim(x) <> ''
    );
    if cardinality(assignee_ids) = 0 then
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

  -- Always pass p_entity_id (even null) so Postgres never picks between
  -- legacy (text, jsonb) and (text, jsonb, text) overloads.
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
      -- Server-complete silent steps (setField/cancelTasks). Client host remains
      -- a fallback for templates that still need rich browser actions.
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


-- Block stage leave while open blocking interactive tasks exist (ТЗ ТК-17).
create or replace function public.automation_assert_no_blocking_on_stage_leave()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := coalesce(OLD.field_values, '{}'::jsonb);
  new_values jsonb := coalesce(NEW.field_values, '{}'::jsonb);
  proc public.automation_processes%rowtype;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  names text;
  inside text;
begin
  if TG_OP <> 'UPDATE' then
    return NEW;
  end if;

  inside := coalesce(current_setting('automation.inside_complete', true), '0');
  if inside = '1' then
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

    select string_agg(
      coalesce(nullif(btrim(t.name), ''), 'Задача'),
      ', '
      order by t.step_order, t.created_at
    )
    into names
    from public.automation_tasks t
    where t.record_id = NEW.id
      and t.status in ('pending', 'returned')
      and t.is_blocking = true
      and coalesce(t.config->>'kind', '') not in ('autofill', 'actions')
      and coalesce(
        nullif(btrim(coalesce(t.config->>'triggerOptionId', '')), ''),
        nullif(btrim(coalesce(t.trigger_option_id, '')), ''),
        ''
      ) in (old_opt_id, old_opt);

    if names is not null and btrim(names) <> '' then
      raise exception 'AUTOMATION_BLOCKED: Сначала выполните: %', names
        using errcode = 'P0001';
    end if;
  end loop;

  return NEW;
end;
$$;

drop trigger if exists trg_automation_assert_blocking_stage_leave on public.entity_records;
create trigger trg_automation_assert_blocking_stage_leave
  before update of field_values on public.entity_records
  for each row
  execute function public.automation_assert_no_blocking_on_stage_leave();
