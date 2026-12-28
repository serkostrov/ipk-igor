-- Смежные лиды воронок ОСК, ЦАИ и Центра рисков:
-- решение главного инженера без назначения ГИПа,
-- ведущий отдел и протокол не запрашиваются,
-- после «Берем в работу» сразу трудозатраты.
-- Поля и шаблоны находятся по именам, без литералов id стенда.

create or replace function public.short_cycle_decision_outcomes(p_outcomes jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_outcome jsonb;
  v_access jsonb;
  v_result jsonb := '[]'::jsonb;
begin
  if p_outcomes is null or jsonb_typeof(p_outcomes) <> 'array' then
    return coalesce(p_outcomes, '[]'::jsonb);
  end if;

  for v_outcome in
    select value from jsonb_array_elements(p_outcomes)
  loop
    if public.related_leads_norm(v_outcome ->> 'label')
         = public.related_leads_norm('Берем в работу') then
      v_access := coalesce(v_outcome -> 'fieldAccess', '{}'::jsonb);
      v_access := v_access || jsonb_build_object(
        'visibleFieldIds', '[]'::jsonb,
        'requiredFieldIds', '[]'::jsonb,
        'recordFieldIds', '[]'::jsonb,
        'commentFieldIds', '[]'::jsonb
      );
      v_outcome := jsonb_set(v_outcome, '{fieldAccess}', v_access, true);
      v_outcome := jsonb_set(
        v_outcome,
        '{id}',
        to_jsonb('aout-short-cycle-chief-accept'::text),
        true
      );
    elsif public.related_leads_norm(v_outcome ->> 'label')
         = public.related_leads_norm('Не берем в работу') then
      v_outcome := jsonb_set(
        v_outcome,
        '{id}',
        to_jsonb('aout-short-cycle-chief-reject'::text),
        true
      );
    end if;
    v_result := v_result || jsonb_build_array(v_outcome);
  end loop;

  return v_result;
end;
$$;

create or replace function public.short_cycle_record_lead(p_record_id text)
returns public.entity_records
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_record public.entity_records%rowtype;
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_lead_id text;
  v_lead public.entity_records%rowtype;
begin
  if coalesce(p_record_id, '') = '' or v_lead_entity is null then
    return v_lead;
  end if;

  select * into v_record
  from public.entity_records
  where id = p_record_id;
  if not found then
    return v_lead;
  end if;
  if v_record.entity_id = v_lead_entity then
    return v_record;
  end if;
  if v_tkp_entity is null or v_record.entity_id is distinct from v_tkp_entity then
    return v_lead;
  end if;

  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_lead_link is null then
    return v_lead;
  end if;
  v_lead_id := (public.er_relation_ids(v_record.field_values ->> (v_lead_link ->> 'id')))[1];
  if coalesce(v_lead_id, '') = '' then
    return v_lead;
  end if;
  select * into v_lead
  from public.entity_records
  where id = v_lead_id and entity_id = v_lead_entity;
  return v_lead;
end;
$$;

create or replace function public.short_cycle_task_is_skipped(p_record_id text, p_task_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_name text := public.related_leads_norm(p_task_name);
begin
  v_lead := public.short_cycle_record_lead(p_record_id);
  if v_lead.id is null or not public.short_cycle_lead_is(v_lead) then
    return false;
  end if;
  return v_name like '%выбрать ведущий отдел%'
    or v_name like '%заполнить шаблон запуска%'
    or v_name like '%ознакомиться с тз%'
    or v_name like '%выбрать руководителей отделов%'
    or v_name like '%назначить гипа%'
    or v_name like '%протокол запуска проекта%';
end;
$$;

create or replace function public.short_cycle_cancel_skip_tasks(p_record_ids text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.automation_tasks t
  set status = 'cancelled',
      updated_at = now()
  where t.record_id = any (p_record_ids)
    and t.status in ('pending', 'returned')
    and public.short_cycle_task_is_skipped(t.record_id, t.name);

  delete from public.notifications n
  where n.task_id in (
    select t.id
    from public.automation_tasks t
    where t.record_id = any (p_record_ids)
      and t.status = 'cancelled'
      and public.short_cycle_task_is_skipped(t.record_id, t.name)
  );
end;
$$;

create or replace function public.short_cycle_stamp_gip(p_lead_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_gip jsonb;
  v_date jsonb;
  v_gi text;
  v_patch jsonb := '{}'::jsonb;
begin
  select * into v_lead from public.entity_records where id = p_lead_id;
  if not found or not public.short_cycle_lead_is(v_lead) then
    return;
  end if;

  v_gi := public.short_cycle_gi(v_lead);
  v_gip := public.related_leads_field(v_lead.entity_id, 'ГИП', 'relation');
  v_date := public.related_leads_field(v_lead.entity_id, 'Дата назначения ГИПа', 'datetime');
  if v_date is null then
    v_date := public.related_leads_field(v_lead.entity_id, 'Дата назначения ГИПа', null);
  end if;

  if v_gip is not null
     and coalesce(v_gi, '') <> ''
     and coalesce(v_lead.field_values ->> (v_gip ->> 'id'), '') is distinct from v_gi then
    v_patch := v_patch || jsonb_build_object(v_gip ->> 'id', v_gi);
  end if;
  if v_date is not null
     and coalesce(v_lead.field_values ->> (v_date ->> 'id'), '') = '' then
    v_patch := v_patch || jsonb_build_object(v_date ->> 'id', to_char(current_date, 'YYYY-MM-DD'));
  end if;
  if v_patch = '{}'::jsonb then
    return;
  end if;

  update public.entity_records
  set field_values = field_values || v_patch,
      updated_at = now()
  where id = v_lead.id;
end;
$$;

create or replace function public.short_cycle_on_lead_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
begin
  if v_lead_entity is null or new.entity_id is distinct from v_lead_entity then
    return new;
  end if;
  if current_setting('short_cycle.advancing', true) = '1' then
    return new;
  end if;
  perform public.short_cycle_stamp_gip(new.id);
  perform public.short_cycle_start_labor(new.id);
  return new;
end;
$$;

create or replace function public.short_cycle_on_task_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status not in ('pending', 'returned') then
    return new;
  end if;
  if not public.short_cycle_task_is_skipped(new.record_id, new.name) then
    return new;
  end if;
  update public.automation_tasks
  set status = 'cancelled',
      updated_at = now()
  where id = new.id
    and status in ('pending', 'returned');
  delete from public.notifications
  where task_id = new.id;
  return new;
end;
$$;

create or replace function public.short_cycle_on_notification_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.automation_tasks%rowtype;
begin
  if new.task_id is null then
    return new;
  end if;
  select * into v_task
  from public.automation_tasks
  where id = new.task_id;
  if not found then
    return new;
  end if;
  if public.short_cycle_task_is_skipped(v_task.record_id, v_task.name) then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_short_cycle_on_task_change on public.automation_tasks;
create trigger trg_short_cycle_on_task_change
  after insert on public.automation_tasks
  for each row
  execute function public.short_cycle_on_task_change();

drop trigger if exists trg_short_cycle_on_notification_insert on public.notifications;
create trigger trg_short_cycle_on_notification_insert
  before insert on public.notifications
  for each row
  execute function public.short_cycle_on_notification_insert();

do $decision_templates$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_funnel jsonb := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_ids text[] := public.short_cycle_funnel_ids();
  v_src public.automation_task_templates%rowtype;
  v_short public.automation_task_templates%rowtype;
  v_skip_rule jsonb;
  v_take_rule jsonb;
  v_short_id text := 'atpl-lead-chief-decision-short-cycle';
begin
  if v_lead_entity is null or v_funnel is null or cardinality(v_ids) = 0 then
    return;
  end if;

  select t.*
    into v_src
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_lead_entity
    and t.id <> v_short_id
    and public.related_leads_norm(t.name)
      = public.related_leads_norm('Принятие решения Главным инженером')
  order by t.created_at, t.id
  limit 1;
  if v_src.id is null then
    return;
  end if;

  v_skip_rule := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-decision-skip',
    'fieldId', v_funnel ->> 'id',
    'operator', 'notIn',
    'values', to_jsonb(v_ids)
  );
  v_take_rule := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-decision-only',
    'fieldId', v_funnel ->> 'id',
    'operator', 'in',
    'values', to_jsonb(v_ids)
  );

  update public.automation_task_templates t
  set launch_conditions = jsonb_build_object(
        'version', 1,
        'match', 'all',
        'rules',
          coalesce(
            (
              select jsonb_agg(rule)
              from jsonb_array_elements(coalesce(t.launch_conditions -> 'rules', '[]'::jsonb)) rule
              where rule ->> 'id' is distinct from 'ac-short-cycle-decision-skip'
            ),
            '[]'::jsonb
          ) || jsonb_build_array(v_skip_rule)
      ),
      updated_at = now()
  where t.id = v_src.id;

  v_short := v_src;
  v_short.id := v_short_id;
  v_short.name := 'Принятие решения Главным инженером';
  v_short.outcomes := public.short_cycle_decision_outcomes(v_src.outcomes);
  v_short.launch_conditions := jsonb_build_object(
    'version', 1,
    'match', 'all',
    'rules', jsonb_build_array(v_take_rule)
  );
  v_short.created_at := now();
  v_short.updated_at := now();

  insert into public.automation_task_templates
  values (v_short.*)
  on conflict (id) do update
    set scenario_id = excluded.scenario_id,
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
        actions = excluded.actions,
        field_access = excluded.field_access,
        sla = excluded.sla,
        materials = excluded.materials,
        view_fields_placement = excluded.view_fields_placement,
        updated_at = now();
end;
$decision_templates$;

-- Лиды короткого цикла, которые ещё ждут решения по старому заданию,
-- получают задание без полей назначения ГИПа.
do $respawn_pending_decisions$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_stage jsonb := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_decision text := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_short public.automation_task_templates%rowtype;
  v_process_id text;
  v_lead public.entity_records%rowtype;
begin
  if v_lead_entity is null or v_stage is null or v_decision is null then
    return;
  end if;

  select * into v_short
  from public.automation_task_templates
  where id = 'atpl-lead-chief-decision-short-cycle';
  if v_short.id is null then
    return;
  end if;

  select s.process_id into v_process_id
  from public.automation_scenarios s
  where s.id = v_short.scenario_id;

  for v_lead in
    select r.*
    from public.entity_records r
    where r.entity_id = v_lead_entity
      and public.short_cycle_lead_is(r)
      and coalesce(r.field_values ->> (v_stage ->> 'id'), '') = v_decision
  loop
    update public.automation_tasks
    set status = 'cancelled',
        updated_at = now()
    where record_id = v_lead.id
      and status in ('pending', 'returned')
      and public.related_leads_norm(name) like '%принятие решения главным инженером%'
      and template_id is distinct from v_short.id;

    if v_process_id is not null
       and not exists (
         select 1
         from public.automation_tasks t
         where t.record_id = v_lead.id
           and t.template_id = v_short.id
           and t.status in ('pending', 'returned', 'completed')
       ) then
      perform public.automation_spawn_template_for_record(
        v_short,
        v_process_id,
        v_lead_entity,
        v_lead.id,
        v_stage ->> 'id',
        v_decision,
        v_lead.field_values,
        v_lead.field_values,
        null
      );
    end if;

    perform public.short_cycle_stamp_gip(v_lead.id);
  end loop;
end;
$respawn_pending_decisions$;

do $cancel_open_skip_tasks$
declare
  v_ids text[];
begin
  select coalesce(array_agg(distinct t.record_id), array[]::text[])
    into v_ids
  from public.automation_tasks t
  where t.status in ('pending', 'returned')
    and public.short_cycle_task_is_skipped(t.record_id, t.name);
  if cardinality(v_ids) > 0 then
    perform public.short_cycle_cancel_skip_tasks(v_ids);
  end if;
end;
$cancel_open_skip_tasks$;

grant execute on function public.short_cycle_decision_outcomes(jsonb) to authenticated, service_role;
grant execute on function public.short_cycle_record_lead(text) to authenticated, service_role;
grant execute on function public.short_cycle_task_is_skipped(text, text) to authenticated, service_role;
grant execute on function public.short_cycle_stamp_gip(text) to authenticated, service_role;
