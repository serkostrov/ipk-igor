-- Самостоятельный лид воронок ОСК, ЦАИ и Центра рисков после решения
-- главного инженера сразу переходит к трудозатратам. Ведущий отдел,
-- протокол и выбор руководителей на этих воронках не запрашиваются,
-- поэтому «Стадия/отделы» оставались пустыми и трудозатраты не стартовали:
-- лид останавливался на «ГИП / ведущий отдел» без следующих заданий.
-- Для такого лида стадия берётся из воронки, отдел — из настроек связанных лидов.
-- Связанный лид по-прежнему ждёт стадии основного лида.
-- Сущности, поля, воронки и стадии ищутся по именам, без литералов id стенда.

create or replace function public.short_cycle_funnel_stage_name(p_lead public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_funnel jsonb;
  v_funnel_id text;
  v_funnel_entity text := public.related_leads_entity_id(array['Воронка', 'Воронки']);
  v_name jsonb;
  v_funnel_name text;
begin
  if v_funnel_entity is null then
    return '';
  end if;
  v_funnel := public.related_leads_field(p_lead.entity_id, 'Воронка', 'relation');
  if v_funnel is null then
    return '';
  end if;
  v_funnel_id := (public.er_relation_ids(p_lead.field_values ->> (v_funnel ->> 'id')))[1];
  if coalesce(v_funnel_id, '') = '' then
    return '';
  end if;
  v_name := public.related_leads_name_field(v_funnel_entity);
  if v_name is null then
    return '';
  end if;
  select r.field_values ->> (v_name ->> 'id')
    into v_funnel_name
  from public.entity_records r
  where r.id = v_funnel_id
    and r.entity_id = v_funnel_entity;
  if public.related_leads_norm(v_funnel_name)
       = public.related_leads_norm('Инженерные изыскания') then
    return 'ИИ';
  end if;
  if public.related_leads_norm(v_funnel_name)
       = public.related_leads_norm('Обследования, стройконтроль') then
    return 'ОСК';
  end if;
  if public.related_leads_norm(v_funnel_name)
       = public.related_leads_norm('Спец. разделы, моделирование') then
    return 'Спец. разделы';
  end if;
  return '';
end;
$$;

create or replace function public.short_cycle_stage_record_id(p_stage_name text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_groups jsonb;
  v_stage_entity text;
  v_name jsonb;
  v_id text;
begin
  if v_tkp_entity is null or coalesce(p_stage_name, '') = '' then
    return null;
  end if;
  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  v_stage_entity := nullif(
    v_groups -> 'relationGroups' -> 'levels' -> 0 -> 'source' ->> 'entityId',
    ''
  );
  if v_stage_entity is null then
    return null;
  end if;
  v_name := public.related_leads_name_field(v_stage_entity);
  if v_name is null then
    return null;
  end if;
  select r.id
    into v_id
  from public.entity_records r
  where r.entity_id = v_stage_entity
    and public.related_leads_norm(r.field_values ->> (v_name ->> 'id'))
      = public.related_leads_norm(p_stage_name)
  order by r.created_at, r.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.short_cycle_default_groups(p_lead public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_stage_id text;
  v_dept_ids text[];
  v_dept_id text;
  v_children jsonb := '[]'::jsonb;
begin
  v_stage_id := public.short_cycle_stage_record_id(
    public.short_cycle_funnel_stage_name(p_lead)
  );
  if coalesce(v_stage_id, '') = '' then
    return '';
  end if;
  v_dept_ids := public.short_cycle_department_ids(p_lead);
  if cardinality(v_dept_ids) = 0 then
    return '';
  end if;
  foreach v_dept_id in array v_dept_ids
  loop
    if coalesce(v_dept_id, '') = '' then
      continue;
    end if;
    v_children := v_children || jsonb_build_array(
      jsonb_build_object('id', v_dept_id, 'children', '[]'::jsonb)
    );
  end loop;
  if jsonb_array_length(v_children) = 0 then
    return '';
  end if;
  return jsonb_build_array(
    jsonb_build_object('id', v_stage_id, 'children', v_children)
  )::text;
end;
$$;

create or replace function public.short_cycle_allowed_groups(p_lead_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_groups jsonb;
  v_parent text;
  v_parent_field jsonb;
  v_parent_id text;
  v_dept_ids text[];
  v_filtered text;
begin
  select * into v_lead from public.entity_records where id = p_lead_id;
  if not found or not public.short_cycle_lead_is(v_lead) then
    return '';
  end if;

  v_dept_ids := public.short_cycle_department_ids(v_lead);
  v_parent := public.short_cycle_parent_groups(v_lead);
  if coalesce(v_parent, '') <> '' then
    return public.related_leads_filter_groups(v_parent, v_dept_ids);
  end if;

  v_parent_field := public.related_leads_field(v_lead.entity_id, 'Основной лид', 'relation');
  if v_parent_field is not null then
    v_parent_id := (public.er_relation_ids(v_lead.field_values ->> (v_parent_field ->> 'id')))[1];
  end if;

  v_groups := public.related_leads_field(v_lead.entity_id, 'Стадия/отделы', 'relationGroups');
  if v_groups is not null then
    v_filtered := public.related_leads_filter_groups(
      v_lead.field_values ->> (v_groups ->> 'id'),
      v_dept_ids
    );
  end if;
  if coalesce(v_filtered, '') <> '' then
    return v_filtered;
  end if;

  -- Связанный лид без стадий основного лида ждёт основной разбор.
  if coalesce(v_parent_id, '') <> '' then
    return '';
  end if;
  return public.short_cycle_default_groups(v_lead);
end;
$$;

-- Лиды, которые уже приняты и остановились без стадий, переходят к трудозатратам.
do $backfill$
declare
  v_lead record;
begin
  for v_lead in
    select r.id
    from public.entity_records r
    where r.entity_id = public.related_leads_entity_id(array['Лид', 'Лиды'])
      and public.short_cycle_lead_is(r)
  loop
    perform public.short_cycle_start_labor(v_lead.id);
  end loop;
end;
$backfill$;

grant execute on function public.short_cycle_funnel_stage_name(public.entity_records) to authenticated, service_role;
grant execute on function public.short_cycle_stage_record_id(text) to authenticated, service_role;
grant execute on function public.short_cycle_default_groups(public.entity_records) to authenticated, service_role;
grant execute on function public.short_cycle_allowed_groups(text) to authenticated, service_role;
