-- Процесс согласования графика по полю «Статус графика».
-- Идентификаторы полей берутся из project_schedule_approval_settings.

create or replace function public.psa_empty_field_access()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'reasonFieldId', null,
    'recordFieldIds', '[]'::jsonb,
    'commentFieldIds', '[]'::jsonb,
    'fieldAskOptions', '{}'::jsonb,
    'relatedReasonId', null,
    'visibleFieldIds', '[]'::jsonb,
    'relatedRecordIds', '[]'::jsonb,
    'requiredFieldIds', '[]'::jsonb,
    'relatedCommentIds', '[]'::jsonb,
    'requireAttachment', false,
    'relatedRequiredIds', '[]'::jsonb,
    'relatedVisibleFields', '[]'::jsonb
  );
$$;

create or replace function public.psa_ensure_automations()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_project text := v_cfg ->> 'projectEntityId';
  v_status_field text := v_cfg ->> 'statusFieldId';
  v_comment text := v_cfg ->> 'commentFieldId';
  v_approvers text := v_cfg ->> 'approversFieldId';
  v_gip text := v_cfg ->> 'gipFieldId';
  v_process_id text;
  v_scenario_id text;
  v_gantt_tab text := 'hardcode-project-gantt';
  v_actions jsonb;
  v_approve jsonb;
  v_return jsonb;
  v_rework_done jsonb;
begin
  if v_project is null or v_status_field is null or v_approvers is null then
    return;
  end if;
  if to_regclass('public.automation_task_templates') is null then
    return;
  end if;

  v_actions := jsonb_build_array(jsonb_build_object(
    'id', 'psa-act-view-gantt',
    'kind', 'viewTabs',
    'tabIds', jsonb_build_array(v_gantt_tab),
    'filesTabEntryIds', '{}'::jsonb,
    'filesTabAllowMove', false
  ));

  v_approve := jsonb_build_object(
    'id', 'psa-out-approve',
    'label', 'Согласовать',
    'color', '#22c55e',
    'isReturn', false,
    'keepFilledData', true,
    'buttonMode', 'auto',
    'actions', '[]'::jsonb,
    'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'fieldAccess', public.psa_empty_field_access()
  );
  v_return := jsonb_build_object(
    'id', 'psa-out-return',
    'label', 'Вернуть на доработку',
    'color', '#ef4444',
    'isReturn', false,
    'keepFilledData', true,
    'buttonMode', 'auto',
    'actions', '[]'::jsonb,
    'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'fieldAccess', public.psa_empty_field_access() || jsonb_build_object(
      'visibleFieldIds', jsonb_build_array(v_comment),
      'requiredFieldIds', jsonb_build_array(v_comment),
      'recordFieldIds', jsonb_build_array(v_comment)
    )
  );
  v_rework_done := jsonb_build_object(
    'id', 'psa-out-rework-done',
    'label', 'График доработан',
    'color', '#22c55e',
    'isReturn', false,
    'keepFilledData', true,
    'buttonMode', 'auto',
    'actions', '[]'::jsonb,
    'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'fieldAccess', public.psa_empty_field_access()
  );

  select id into v_process_id
  from public.automation_processes
  where public.psa_norm(name) = public.psa_norm('Проект · график')
    and entity_id = v_project
  order by created_at, id
  limit 1;

  if v_process_id is null then
    v_process_id := 'aproc-project-schedule-approval';
    insert into public.automation_processes (
      id, name, description, entity_id, trigger_field_id, trigger_kind, enabled, version
    ) values (
      v_process_id,
      'Проект · график',
      'Согласование графика: ведущий отдел, участники, СМО, публикация.',
      v_project,
      v_status_field,
      'fieldEnter',
      true,
      1
    );
  else
    update public.automation_processes
    set trigger_field_id = v_status_field,
        trigger_kind = 'fieldEnter',
        enabled = true,
        updated_at = now()
    where id = v_process_id;
  end if;

  select id into v_scenario_id
  from public.automation_scenarios
  where process_id = v_process_id
    and is_default = true
  order by created_at, id
  limit 1;

  if v_scenario_id is null then
    v_scenario_id := 'ascen-project-schedule-approval';
    insert into public.automation_scenarios (
      id, process_id, name, is_default, entry_conditions, priority
    ) values (
      v_scenario_id,
      v_process_id,
      'Основной',
      true,
      jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
      0
    );
  end if;

  insert into public.automation_task_templates (
    id, scenario_id, name, name_template, description, trigger_option_id, step_order,
    is_blocking, kind, assignee, outcomes, actions, enabled
  ) values
  (
    'atmpl-psa-leading',
    v_scenario_id,
    'Согласовать график ведущим отделом',
    'Согласовать график ведущим отделом',
    'Проверьте график проекта и согласуйте его или верните ГИПу на доработку.',
    v_cfg ->> 'statusLeadingId',
    10, true, 'decision',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_array(v_approve, v_return),
    v_actions,
    true
  ),
  (
    'atmpl-psa-departments',
    v_scenario_id,
    'Согласовать график отделом',
    'Согласовать график отделом',
    'Проверьте график проекта и согласуйте его или верните ГИПу на доработку.',
    v_cfg ->> 'statusDepartmentsId',
    20, true, 'decision',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_array(
      v_approve || jsonb_build_object('id', 'psa-out-approve-dept'),
      v_return || jsonb_build_object('id', 'psa-out-return-dept')
    ),
    v_actions,
    true
  ),
  (
    'atmpl-psa-smo',
    v_scenario_id,
    'Согласовать график СМО',
    'Согласовать график СМО',
    'Проверьте график проекта и согласуйте его или верните ГИПу на доработку.',
    v_cfg ->> 'statusSmoId',
    30, true, 'decision',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_array(
      v_approve || jsonb_build_object('id', 'psa-out-approve-smo'),
      v_return || jsonb_build_object('id', 'psa-out-return-smo')
    ),
    v_actions,
    true
  ),
  (
    'atmpl-psa-rework',
    v_scenario_id,
    'Доработать график',
    'Доработать график',
    'График возвращён. Исправьте его на вкладке «График» и отправьте повторно.',
    v_cfg ->> 'statusReworkId',
    40, true, 'single',
    jsonb_build_object('type', 'field', 'fieldId', v_gip),
    jsonb_build_array(v_rework_done),
    v_actions,
    true
  )
  on conflict (id) do update set
    scenario_id = excluded.scenario_id,
    name = excluded.name,
    name_template = excluded.name_template,
    description = excluded.description,
    trigger_option_id = excluded.trigger_option_id,
    step_order = excluded.step_order,
    is_blocking = excluded.is_blocking,
    kind = excluded.kind,
    assignee = excluded.assignee,
    outcomes = excluded.outcomes,
    actions = excluded.actions,
    enabled = true,
    updated_at = now();

  insert into public.automation_notification_rules (
    id, template_id, event, recipients, conditions, message_template
  ) values
  (
    'anr-psa-leading-assigned',
    'atmpl-psa-leading',
    'assigned',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'График проекта передан ведущему отделу на согласование.'
  ),
  (
    'anr-psa-departments-assigned',
    'atmpl-psa-departments',
    'assigned',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'Открыто согласование графика участвующими отделами.'
  ),
  (
    'anr-psa-smo-assigned',
    'atmpl-psa-smo',
    'assigned',
    jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_approvers, 'completeWhen', 'all'),
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'Открыто согласование графика отделом СМО.'
  ),
  (
    'anr-psa-rework-assigned',
    'atmpl-psa-rework',
    'assigned',
    jsonb_build_object('type', 'field', 'fieldId', v_gip),
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'График возвращён на доработку.'
  )
  on conflict (id) do update set
    template_id = excluded.template_id,
    event = excluded.event,
    recipients = excluded.recipients,
    conditions = excluded.conditions,
    message_template = excluded.message_template,
    updated_at = now();
end;
$$;

select public.psa_ensure_automations();
