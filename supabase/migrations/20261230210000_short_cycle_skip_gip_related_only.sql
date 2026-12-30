-- Стадию заполнения ГИПа, ведущий отдел и протокол пропускают только смежные
-- лиды воронок ОСК, ЦАИ и Центра рисков. Самостоятельный лид после решения
-- главного инженера остаётся на «ГИП / ведущий отдел» и получает задания ГИПа.
-- Сущности, поля, воронки и стадии ищутся по именам, без литералов id стенда.

create or replace function public.short_cycle_lead_is(p_lead public.entity_records)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_funnel jsonb;
  v_funnel_id text;
begin
  if not public.related_leads_lead_is_related(p_lead) then
    return false;
  end if;
  v_funnel := public.related_leads_field(p_lead.entity_id, 'Воронка', 'relation');
  if v_funnel is null then
    return false;
  end if;
  v_funnel_id := (public.er_relation_ids(p_lead.field_values ->> (v_funnel ->> 'id')))[1];
  return v_funnel_id is not null and v_funnel_id = any (public.short_cycle_funnel_ids());
end;
$$;

do $launch$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_funnel jsonb := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_parent jsonb := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_stage jsonb := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_decision text := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_ids text[] := public.short_cycle_funnel_ids();
  v_funnel_in jsonb;
  v_funnel_out jsonb;
  v_parent_empty jsonb;
  v_parent_filled jsonb;
  v_names text[] := array[
    'Выбрать ведущий отдел для работы с лидом',
    'Ознакомиться с ТЗ и заполнить шаблон запуска проекта',
    'Назначить ГИПа на пересчет',
    'Заполнить протокол запуска проекта — версия'
  ];
begin
  if v_lead_entity is null
     or v_funnel is null
     or v_parent is null
     or cardinality(v_ids) = 0 then
    return;
  end if;

  v_funnel_in := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-decision-only',
    'fieldId', v_funnel ->> 'id',
    'operator', 'in',
    'values', to_jsonb(v_ids)
  );
  v_funnel_out := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-standalone-funnel',
    'fieldId', v_funnel ->> 'id',
    'operator', 'notIn',
    'values', to_jsonb(v_ids)
  );
  v_parent_empty := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-standalone-parent',
    'fieldId', v_parent ->> 'id',
    'operator', 'empty',
    'values', '[]'::jsonb
  );
  v_parent_filled := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-related-parent',
    'fieldId', v_parent ->> 'id',
    'operator', 'notEmpty',
    'values', '[]'::jsonb
  );

  -- Обычное решение: самостоятельный лид любой воронки, включая короткие.
  update public.automation_task_templates t
  set launch_conditions = jsonb_build_object(
        'version', 1,
        'match', 'any',
        'rules', jsonb_build_array(v_funnel_out, v_parent_empty)
      ),
      trigger_option_id = coalesce(v_decision, t.trigger_option_id),
      step_order = 1,
      updated_at = now()
  where t.id = 'atpl-lead-chief-decision'
     or (
       public.related_leads_norm(t.name)
         = public.related_leads_norm('Принятие решения Главным инженером')
       and t.id <> 'atpl-lead-chief-decision-short-cycle'
       and exists (
         select 1
         from public.automation_scenarios s
         join public.automation_processes p on p.id = s.process_id
         where s.id = t.scenario_id
           and p.entity_id = v_lead_entity
       )
     );

  update public.automation_task_templates t
  set launch_conditions = jsonb_build_object(
        'version', 1,
        'match', 'all',
        'rules', jsonb_build_array(v_funnel_in, v_parent_filled)
      ),
      trigger_option_id = coalesce(v_decision, t.trigger_option_id),
      step_order = 1,
      updated_at = now()
  where t.id = 'atpl-lead-chief-decision-short-cycle';

  -- Задания ГИПа не выпускаются только у смежного лида короткой воронки.
  update public.automation_task_templates t
  set launch_conditions = jsonb_build_object(
        'version', 1,
        'match', 'any',
        'rules', jsonb_build_array(
          jsonb_build_object(
            'kind', 'rule',
            'id', 'ac-short-cycle-skip-gip-protocol',
            'fieldId', v_funnel ->> 'id',
            'operator', 'notIn',
            'values', to_jsonb(v_ids)
          ),
          v_parent_empty
        )
      ),
      updated_at = now()
  where public.related_leads_norm(t.name) in (
      select public.related_leads_norm(name) from unnest(v_names) as name
    )
    and exists (
      select 1
      from public.automation_scenarios s
      join public.automation_processes p on p.id = s.process_id
      where s.id = t.scenario_id
        and p.entity_id = v_lead_entity
        and p.enabled = true
    );
end;
$launch$;

-- Самостоятельные короткие лиды, которые предыдущий переход сразу отправил
-- в трудозатраты и где отдел ещё не сдал расчёт, возвращаются на стадию ГИПа.
do $restore$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_stage jsonb := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_gip_stage text := public.related_leads_option_id(v_stage, 'ГИП / ведущий отдел');
  v_calc_stage text := public.related_leads_option_id(v_stage, 'Расчет ТКП');
  v_lead_link jsonb;
  v_tkp_status jsonb;
  v_tkp_groups jsonb;
  v_created text;
  v_select text;
  v_labor text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_parent_field text;
  v_status_field jsonb;
  v_new_status text;
  v_lead public.entity_records%rowtype;
  v_tkp public.entity_records%rowtype;
  v_status_now text;
  v_funnel jsonb;
  v_funnel_id text;
begin
  if v_lead_entity is null
     or v_tkp_entity is null
     or v_stage is null
     or v_gip_stage is null
     or v_calc_stage is null then
    return;
  end if;

  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_tkp_status := public.related_leads_field(v_tkp_entity, 'Статус', 'list');
  v_tkp_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  v_created := public.related_leads_option_id(v_tkp_status, 'Создано');
  v_select := public.related_leads_option_id(v_tkp_status, 'Выбор отделов');
  v_labor := public.related_leads_option_id(v_tkp_status, 'На заполнении отделами');
  v_funnel := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  if v_lead_link is null or v_tkp_status is null or v_created is null or v_funnel is null then
    return;
  end if;

  select value into v_parent_field
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  if v_calc_entity is not null then
    v_status_field := public.related_leads_field(v_calc_entity, 'Статус', 'list');
    v_new_status := public.related_leads_option_id_by_name(v_status_field, 'новый');
  end if;

  for v_lead in
    select r.*
    from public.entity_records r
    where r.entity_id = v_lead_entity
      and not public.related_leads_lead_is_related(r)
      and coalesce(r.field_values ->> (v_stage ->> 'id'), '') = v_calc_stage
  loop
    v_funnel_id := (public.er_relation_ids(v_lead.field_values ->> (v_funnel ->> 'id')))[1];
    if v_funnel_id is null or not (v_funnel_id = any (public.short_cycle_funnel_ids())) then
      continue;
    end if;

    select * into v_tkp
    from public.entity_records r
    where r.entity_id = v_tkp_entity
      and v_lead.id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
    order by r.created_at desc
    limit 1;
    if not found then
      continue;
    end if;

    v_status_now := coalesce(v_tkp.field_values ->> (v_tkp_status ->> 'id'), '');
    if v_status_now is distinct from v_labor
       and v_status_now is distinct from v_select
       and v_status_now is distinct from v_created then
      continue;
    end if;

    if exists (
      select 1
      from public.automation_tasks t
      where t.record_id = v_tkp.id
        and t.status = 'completed'
        and public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
    ) then
      continue;
    end if;

    if v_calc_entity is not null and v_parent_field is not null and v_status_field is not null then
      if exists (
        select 1
        from public.entity_records c
        where c.entity_id = v_calc_entity
          and v_tkp.id = any (public.er_relation_ids(coalesce(c.field_values ->> v_parent_field, '')))
          and coalesce(c.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_new_status
      ) then
        continue;
      end if;
    end if;

    update public.automation_tasks
    set status = 'cancelled',
        updated_at = now()
    where record_id = v_tkp.id
      and status in ('pending', 'returned')
      and (
        public.related_leads_norm(name) like '%заполнить разбор ткп%'
        or public.related_leads_norm(name) like '%выбрать руководителей отделов%'
        or public.related_leads_norm(name) like '%согласовать расчет отдела%'
        or public.related_leads_norm(name) like '%переход к расчету гипа%'
      );

    if v_calc_entity is not null and v_parent_field is not null then
      delete from public.entity_records c
      where c.entity_id = v_calc_entity
        and v_tkp.id = any (public.er_relation_ids(coalesce(c.field_values ->> v_parent_field, '')))
        and (
          v_status_field is null
          or v_new_status is null
          or coalesce(c.field_values ->> (v_status_field ->> 'id'), '') = v_new_status
        );
    end if;

    if v_tkp_groups is not null then
      update public.entity_records
      set field_values = field_values || jsonb_build_object(v_tkp_groups ->> 'id', ''),
          updated_at = now()
      where id = v_tkp.id;
    end if;

    perform public.short_cycle_set_stage(v_tkp.id, v_tkp_status ->> 'id', v_created);
    perform public.short_cycle_set_stage(v_lead.id, v_stage ->> 'id', v_gip_stage);
  end loop;
end;
$restore$;

grant execute on function public.short_cycle_lead_is(public.entity_records) to authenticated, service_role;
