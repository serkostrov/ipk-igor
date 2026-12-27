-- Задания пересчёта создаёт RPC, а не смена стадии лида.
-- Иначе шаблон протокола появляется на лиде до назначения ГИПа.

create or replace function public.tkp_recalc_ensure_automations()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead_process_id text;
  v_tkp_process_id text;
  v_scenario_id text;
  v_stage text := v_cfg ->> 'recalcStageOptionId';
  v_gip_field text := v_cfg ->> 'leadGipFieldId';
  v_chief_field text := v_cfg ->> 'leadChiefFieldId';
  v_tmpl_id text;
  v_outcomes jsonb;
  v_outcome jsonb;
  v_next jsonb := '[]'::jsonb;
  v_reason_field text;
begin
  if to_regclass('public.automation_task_templates') is null then
    return;
  end if;
  if v_stage is null then
    return;
  end if;

  execute $q$
    select id
    from public.automation_processes
    where public.tkp_recalc_norm(name) = public.tkp_recalc_norm('Лид · автоматизация')
      and entity_id = $1
    order by created_at, id
    limit 1
  $q$
  into v_lead_process_id
  using v_cfg ->> 'leadEntityId';

  if v_lead_process_id is not null then
    execute $q$
      select s.id
      from public.automation_scenarios s
      where s.process_id = $1
      order by s.is_default desc, s.created_at, s.id
      limit 1
    $q$
    into v_scenario_id
    using v_lead_process_id;

    if v_scenario_id is not null
      and not exists (
        select 1 from public.automation_task_templates
        where scenario_id = v_scenario_id
          and public.tkp_recalc_norm(name)
            = public.tkp_recalc_norm('Назначить ГИПа на пересчет')
      )
    then
      insert into public.automation_task_templates (
        id, scenario_id, name, name_template, trigger_option_id, step_order,
        is_blocking, kind, assignee, outcomes
      ) values (
        'atmpl-tkp-recalc-assign-gip',
        v_scenario_id,
        'Назначить ГИПа на пересчет',
        'Назначить ГИПа на пересчет',
        '',
        10,
        true,
        'single',
        jsonb_build_object(
          'type', 'relatedField',
          'fieldId', v_chief_field,
          'relationFieldId', ''
        ),
        jsonb_build_array(jsonb_build_object(
          'id', 'aout-tkp-recalc-assign-gip',
          'label', 'Назначить',
          'isReturn', false,
          'actions', '[]'::jsonb,
          'fieldAccess', jsonb_build_object(
            'visibleFieldIds', jsonb_build_array(v_gip_field),
            'requiredFieldIds', jsonb_build_array(v_gip_field),
            'recordFieldIds', jsonb_build_array(v_gip_field)
          )
        ))
      );
    end if;

    if v_scenario_id is not null
      and not exists (
        select 1 from public.automation_task_templates
        where scenario_id = v_scenario_id
          and public.tkp_recalc_norm(name) = public.tkp_recalc_norm(
            'Заполнить протокол запуска проекта — версия'
          )
      )
    then
      insert into public.automation_task_templates (
        id, scenario_id, name, name_template, trigger_option_id, step_order,
        is_blocking, kind, assignee, outcomes
      ) values (
        'atmpl-tkp-recalc-fill-protocol',
        v_scenario_id,
        'Заполнить протокол запуска проекта — версия',
        'Заполнить протокол запуска проекта — версия',
        '',
        20,
        true,
        'single',
        jsonb_build_object('type', 'field', 'fieldId', v_gip_field),
        jsonb_build_array(jsonb_build_object(
          'id', 'aout-tkp-recalc-fill-protocol',
          'label', 'Протокол заполнен',
          'isReturn', false,
          'actions', '[]'::jsonb
        ))
      );
    end if;

    execute $q$
      update public.automation_task_templates t
      set trigger_option_id = '',
          updated_at = now()
      from public.automation_scenarios s
      where t.scenario_id = s.id
        and s.process_id = $1
        and public.tkp_recalc_norm(t.name) in (
          public.tkp_recalc_norm('Назначить ГИПа на пересчет'),
          public.tkp_recalc_norm('Заполнить протокол запуска проекта — версия')
        )
        and coalesce(t.trigger_option_id, '') <> ''
    $q$
    using v_lead_process_id;
  end if;

  execute $q$
    select id
    from public.automation_processes
    where public.tkp_recalc_norm(name) = public.tkp_recalc_norm('Разбор ТКП · автоматизация')
      and entity_id = $1
    order by created_at, id
    limit 1
  $q$
  into v_tkp_process_id
  using v_cfg ->> 'tkpEntityId';

  if v_tkp_process_id is null then
    return;
  end if;

  v_reason_field := public.tkp_recalc_field_id(
    v_cfg ->> 'tkpEntityId',
    'Причина возврата на доработку'
  );

  for v_tmpl_id, v_outcomes in
    execute $q$
      select t.id, coalesce(t.outcomes, '[]'::jsonb)
      from public.automation_task_templates t
      join public.automation_scenarios s on s.id = t.scenario_id
      where s.process_id = $1
        and public.tkp_recalc_norm(t.name) = public.tkp_recalc_norm('Решение заказчика')
    $q$
    using v_tkp_process_id
  loop
    v_outcomes := coalesce(v_outcomes, '[]'::jsonb);
    v_next := '[]'::jsonb;
    for v_outcome in select value from jsonb_array_elements(v_outcomes)
    loop
      if public.tkp_recalc_norm(v_outcome ->> 'label')
        = public.tkp_recalc_norm('Нужен пересчет')
      then
        v_outcome := v_outcome
          || jsonb_build_object(
            'isReturn', false,
            'actions', '[]'::jsonb
          );
        if v_reason_field is not null then
          v_outcome := jsonb_set(
            v_outcome,
            '{fieldAccess,requiredFieldIds}',
            jsonb_build_array(v_reason_field),
            true
          );
        end if;
      end if;
      v_next := v_next || jsonb_build_array(v_outcome);
    end loop;
    update public.automation_task_templates
    set outcomes = v_next, updated_at = now()
    where id = v_tmpl_id;
  end loop;
end;
$$;

select public.tkp_recalc_ensure_automations();

do $cleanup$
declare
  v_cfg jsonb := public.tkp_recalc_config();
begin
  if to_regclass('public.automation_tasks') is null
    or to_regclass('public.automation_task_templates') is null
  then
    return;
  end if;
  update public.automation_tasks t
  set status = 'cancelled',
      description = 'Аннулировано в связи с пересчетом',
      updated_at = now()
  where t.status = 'pending'
    and t.entity_id = v_cfg ->> 'leadEntityId'
    and t.template_id in (
      select tmpl.id
      from public.automation_task_templates tmpl
      where public.tkp_recalc_norm(tmpl.name)
        = public.tkp_recalc_norm('Заполнить протокол запуска проекта — версия')
    );
end;
$cleanup$;
