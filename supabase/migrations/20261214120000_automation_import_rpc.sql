-- Atomic transactional RPC for applying an automation import plan.
-- Guarantees:
--  1) Single Postgres transaction (no partial writes on error).
--  2) Safe default-scenario transition without hitting automation_scenarios_one_default_uidx.
--  3) Safe `replace` cleanup: templates with existing automation_tasks are disabled
--     (`enabled = false`) instead of cascade-deleting historical tasks/comments/time sessions.
--  4) Pure text IDs (never uuid) and zero reads of public.entity_records.

create index if not exists automation_tasks_template_id_idx
  on public.automation_tasks (template_id);

create or replace function public.apply_automation_import(
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_sync_mode text := coalesce(nullif(btrim(p_payload ->> 'syncMode'), ''), 'merge');
  v_processes jsonb := coalesce(p_payload -> 'processes', '[]'::jsonb);
  v_scenarios jsonb := coalesce(p_payload -> 'scenarios', '[]'::jsonb);
  v_templates jsonb := coalesce(p_payload -> 'templates', '[]'::jsonb);
  v_rules jsonb := coalesce(p_payload -> 'notificationRules', '[]'::jsonb);
  v_removed_template_ids jsonb := coalesce(p_payload -> 'removedTemplateIds', '[]'::jsonb);
  v_removed_rule_ids jsonb := coalesce(p_payload -> 'removedRuleIds', '[]'::jsonb);

  v_item jsonb;
  v_id text;
  v_proc_id text;
  v_scen_id text;
  v_tpl_id text;
  v_is_default boolean;
  v_default_seen text[] := array[]::text[];
  v_launch_phase text;
  v_view_placement text;
  v_row_count int;

  v_applied_processes int := 0;
  v_applied_scenarios int := 0;
  v_applied_templates int := 0;
  v_applied_rules int := 0;
  v_deleted_templates int := 0;
  v_disabled_templates int := 0;
  v_deleted_rules int := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'apply_automation_import: payload must be a JSON object';
  end if;

  -- 1) Processes
  if jsonb_typeof(v_processes) = 'array' then
    for v_item in select value from jsonb_array_elements(v_processes)
    loop
      v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
      if v_id is null then
        continue;
      end if;

      insert into public.automation_processes (
        id,
        name,
        description,
        entity_id,
        trigger_field_id,
        trigger_kind,
        enabled,
        version,
        updated_at
      ) values (
        v_id,
        coalesce(nullif(btrim(v_item ->> 'name'), ''), 'Процесс'),
        coalesce(v_item ->> 'description', ''),
        coalesce(v_item ->> 'entityId', ''),
        coalesce(v_item ->> 'triggerFieldId', ''),
        coalesce(nullif(btrim(v_item ->> 'triggerKind'), ''), 'fieldEnter'),
        coalesce((v_item ->> 'enabled')::boolean, true),
        greatest(1, coalesce((v_item ->> 'version')::int, 1)),
        v_now
      )
      on conflict (id) do update set
        name = excluded.name,
        description = excluded.description,
        entity_id = excluded.entity_id,
        trigger_field_id = excluded.trigger_field_id,
        trigger_kind = excluded.trigger_kind,
        enabled = excluded.enabled,
        version = excluded.version,
        updated_at = v_now;

      v_applied_processes := v_applied_processes + 1;
    end loop;
  end if;

  -- 2) Scenarios: demote conflicting defaults first, then upsert non-defaults before defaults.
  if jsonb_typeof(v_scenarios) = 'array' then
    for v_item in
      select value
      from jsonb_array_elements(v_scenarios)
      where coalesce((value ->> 'isDefault')::boolean, false) = true
    loop
      v_scen_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
      v_proc_id := nullif(btrim(coalesce(v_item ->> 'processId', '')), '');
      if v_scen_id is null or v_proc_id is null then
        continue;
      end if;
      if v_proc_id = any (v_default_seen) then
        continue;
      end if;
      v_default_seen := array_append(v_default_seen, v_proc_id);

      update public.automation_scenarios
      set is_default = false,
          updated_at = v_now
      where process_id = v_proc_id
        and is_default = true
        and id <> v_scen_id;
    end loop;

    v_default_seen := array[]::text[];

    for v_item in
      select value
      from jsonb_array_elements(v_scenarios)
      order by coalesce((value ->> 'isDefault')::boolean, false) asc
    loop
      v_scen_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
      v_proc_id := nullif(btrim(coalesce(v_item ->> 'processId', '')), '');
      if v_scen_id is null or v_proc_id is null then
        continue;
      end if;

      v_is_default := coalesce((v_item ->> 'isDefault')::boolean, false);
      if v_is_default then
        if v_proc_id = any (v_default_seen) then
          v_is_default := false;
        else
          v_default_seen := array_append(v_default_seen, v_proc_id);
        end if;
      end if;

      insert into public.automation_scenarios (
        id,
        process_id,
        name,
        is_default,
        entry_conditions,
        priority,
        canvas_layout,
        stage_transitions,
        stage_task_release,
        updated_at
      ) values (
        v_scen_id,
        v_proc_id,
        coalesce(nullif(btrim(v_item ->> 'name'), ''), 'Сценарий'),
        v_is_default,
        coalesce(v_item -> 'entryConditions', '{"version":1,"match":"all","rules":[]}'::jsonb),
        coalesce((v_item ->> 'priority')::int, 0),
        coalesce(v_item -> 'canvasLayout', '{"positions":{},"collapsedStageIds":[],"hiddenStageLinkKeys":[]}'::jsonb),
        coalesce(v_item -> 'stageTransitions', '[]'::jsonb),
        coalesce(v_item -> 'stageTaskRelease', '{}'::jsonb),
        v_now
      )
      on conflict (id) do update set
        process_id = excluded.process_id,
        name = excluded.name,
        is_default = excluded.is_default,
        entry_conditions = excluded.entry_conditions,
        priority = excluded.priority,
        canvas_layout = excluded.canvas_layout,
        stage_transitions = excluded.stage_transitions,
        stage_task_release = excluded.stage_task_release,
        updated_at = v_now;

      v_applied_scenarios := v_applied_scenarios + 1;
    end loop;
  end if;

  -- 3) Task templates
  if jsonb_typeof(v_templates) = 'array' then
    for v_item in select value from jsonb_array_elements(v_templates)
    loop
      v_tpl_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
      v_scen_id := nullif(btrim(coalesce(v_item ->> 'scenarioId', '')), '');
      if v_tpl_id is null or v_scen_id is null then
        continue;
      end if;

      v_launch_phase := case
        when v_item ->> 'launchPhase' = 'beforeEnter' then 'beforeEnter'
        else 'onEnter'
      end;
      v_view_placement := case
        when v_item ->> 'viewFieldsPlacement' = 'beforeOutcomes' then 'beforeOutcomes'
        else 'afterSelect'
      end;

      insert into public.automation_task_templates (
        id,
        scenario_id,
        name,
        name_template,
        description,
        trigger_option_id,
        step_order,
        is_blocking,
        enabled,
        kind,
        launch_phase,
        launch_conditions,
        assignee,
        watchers,
        outcomes,
        sla,
        materials,
        field_access,
        actions,
        view_fields_placement,
        updated_at
      ) values (
        v_tpl_id,
        v_scen_id,
        coalesce(nullif(btrim(v_item ->> 'name'), ''), 'Задача'),
        coalesce(v_item ->> 'nameTemplate', ''),
        coalesce(v_item ->> 'description', ''),
        coalesce(v_item ->> 'triggerOptionId', ''),
        greatest(0, coalesce((v_item ->> 'stepOrder')::int, 0)),
        coalesce((v_item ->> 'isBlocking')::boolean, false),
        coalesce((v_item ->> 'enabled')::boolean, true),
        coalesce(nullif(btrim(v_item ->> 'kind'), ''), 'decision'),
        v_launch_phase,
        coalesce(v_item -> 'launchConditions', '{"version":1,"match":"all","rules":[]}'::jsonb),
        coalesce(v_item -> 'assignee', '{"type":"currentUser"}'::jsonb),
        coalesce(v_item -> 'watchers', '{"type":"none"}'::jsonb),
        coalesce(v_item -> 'outcomes', '[]'::jsonb),
        case
          when v_item -> 'sla' is null or v_item -> 'sla' = 'null'::jsonb then null
          else v_item -> 'sla'
        end,
        coalesce(v_item -> 'materials', '[]'::jsonb),
        coalesce(v_item -> 'fieldAccess', '{}'::jsonb),
        coalesce(v_item -> 'actions', '[]'::jsonb),
        v_view_placement,
        v_now
      )
      on conflict (id) do update set
        scenario_id = excluded.scenario_id,
        name = excluded.name,
        name_template = excluded.name_template,
        description = excluded.description,
        trigger_option_id = excluded.trigger_option_id,
        step_order = excluded.step_order,
        is_blocking = excluded.is_blocking,
        enabled = excluded.enabled,
        kind = excluded.kind,
        launch_phase = excluded.launch_phase,
        launch_conditions = excluded.launch_conditions,
        assignee = excluded.assignee,
        watchers = excluded.watchers,
        outcomes = excluded.outcomes,
        sla = excluded.sla,
        materials = excluded.materials,
        field_access = excluded.field_access,
        actions = excluded.actions,
        view_fields_placement = excluded.view_fields_placement,
        updated_at = v_now;

      v_applied_templates := v_applied_templates + 1;
    end loop;
  end if;

  -- 4) Notification rules
  if jsonb_typeof(v_rules) = 'array' then
    for v_item in select value from jsonb_array_elements(v_rules)
    loop
      v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
      v_tpl_id := nullif(btrim(coalesce(v_item ->> 'templateId', '')), '');
      if v_id is null or v_tpl_id is null then
        continue;
      end if;

      insert into public.automation_notification_rules (
        id,
        template_id,
        event,
        recipients,
        conditions,
        message_template,
        updated_at
      ) values (
        v_id,
        v_tpl_id,
        coalesce(nullif(btrim(v_item ->> 'event'), ''), 'assigned'),
        coalesce(v_item -> 'recipients', '{"type":"none"}'::jsonb),
        coalesce(v_item -> 'conditions', '{"version":1,"match":"all","rules":[]}'::jsonb),
        coalesce(v_item ->> 'messageTemplate', ''),
        v_now
      )
      on conflict (id) do update set
        template_id = excluded.template_id,
        event = excluded.event,
        recipients = excluded.recipients,
        conditions = excluded.conditions,
        message_template = excluded.message_template,
        updated_at = v_now;

      v_applied_rules := v_applied_rules + 1;
    end loop;
  end if;

  -- 5) Replace-mode cleanup (safe: never cascade-delete historical automation_tasks)
  if v_sync_mode = 'replace' then
    if jsonb_typeof(v_removed_rule_ids) = 'array' then
      for v_id in
        select distinct nullif(btrim(x), '')
        from jsonb_array_elements_text(v_removed_rule_ids) as t(x)
      loop
        if v_id is null then
          continue;
        end if;
        delete from public.automation_notification_rules where id = v_id;
        get diagnostics v_row_count = row_count;
        v_deleted_rules := v_deleted_rules + v_row_count;
      end loop;
    end if;

    if jsonb_typeof(v_removed_template_ids) = 'array' then
      for v_tpl_id in
        select distinct nullif(btrim(x), '')
        from jsonb_array_elements_text(v_removed_template_ids) as t(x)
      loop
        if v_tpl_id is null then
          continue;
        end if;

        if exists (
          select 1 from public.automation_tasks t where t.template_id = v_tpl_id
        ) then
          update public.automation_task_templates
          set enabled = false,
              updated_at = v_now
          where id = v_tpl_id
            and enabled is distinct from false;
          get diagnostics v_row_count = row_count;
          v_disabled_templates := v_disabled_templates + v_row_count;
        else
          delete from public.automation_task_templates where id = v_tpl_id;
          get diagnostics v_row_count = row_count;
          v_deleted_templates := v_deleted_templates + v_row_count;
        end if;
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'appliedProcesses', v_applied_processes,
    'appliedScenarios', v_applied_scenarios,
    'appliedTemplates', v_applied_templates,
    'appliedRules', v_applied_rules,
    'deletedTemplates', v_deleted_templates,
    'disabledTemplates', v_disabled_templates,
    'deletedRules', v_deleted_rules
  );
end;
$$;

grant execute on function public.apply_automation_import(jsonb)
  to anon, authenticated, service_role;
