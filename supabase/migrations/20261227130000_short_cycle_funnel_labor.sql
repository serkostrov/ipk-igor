-- Воронки ОСК, ЦАИ и Центра рисков: ГИ = ГИП = ведущий отдел.
-- После принятия решения лид сразу переходит к трудозатратам.
-- Стадии связанного лида — только те, где его отдел выбран в основном лиде.
-- Сущности, поля и воронки ищутся по именам, без литералов id стенда.

create or replace function public.short_cycle_funnel_ids()
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_funnel_entity text := public.related_leads_entity_id(array['Воронка', 'Воронки']);
  v_name jsonb;
  v_ids text[] := array[]::text[];
  v_id text;
  v_row jsonb;
begin
  if v_funnel_entity is null then
    return v_ids;
  end if;
  v_name := public.related_leads_name_field(v_funnel_entity);
  if v_name is null then
    return v_ids;
  end if;

  select coalesce(array_agg(r.id), array[]::text[])
    into v_ids
  from public.entity_records r
  where r.entity_id = v_funnel_entity
    and public.related_leads_norm(r.field_values ->> (v_name ->> 'id')) in (
      public.related_leads_norm('Обследования, стройконтроль'),
      public.related_leads_norm('Инженерные изыскания'),
      public.related_leads_norm('Спец. разделы, моделирование')
    );

  for v_row in
    select value
    from jsonb_array_elements(coalesce(public.related_leads_config() -> 'departments', '[]'::jsonb))
  loop
    if public.related_leads_norm(v_row ->> 'shortName') in ('оск', 'цаи', 'рискофф', 'риски')
       and nullif(v_row ->> 'funnelId', '') is not null
       and not (v_row ->> 'funnelId' = any (v_ids)) then
      v_ids := v_ids || (v_row ->> 'funnelId');
    end if;
  end loop;

  return v_ids;
end;
$$;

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
  v_funnel := public.related_leads_field(p_lead.entity_id, 'Воронка', 'relation');
  if v_funnel is null then
    return false;
  end if;
  v_funnel_id := (public.er_relation_ids(p_lead.field_values ->> (v_funnel ->> 'id')))[1];
  return v_funnel_id is not null and v_funnel_id = any (public.short_cycle_funnel_ids());
end;
$$;

create or replace function public.short_cycle_department_ids(p_lead public.entity_records)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_directions jsonb;
  v_funnel jsonb;
  v_funnel_id text;
  v_ids text[] := array[]::text[];
  v_row jsonb;
begin
  v_directions := public.related_leads_field(p_lead.entity_id, 'Направления связанного лида', 'relation');
  if v_directions is not null then
    v_ids := coalesce(public.er_relation_ids(p_lead.field_values ->> (v_directions ->> 'id')), array[]::text[]);
  end if;
  if cardinality(v_ids) > 0 then
    return v_ids;
  end if;

  v_funnel := public.related_leads_field(p_lead.entity_id, 'Воронка', 'relation');
  v_funnel_id := case
    when v_funnel is null then null
    else (public.er_relation_ids(p_lead.field_values ->> (v_funnel ->> 'id')))[1]
  end;
  if v_funnel_id is null then
    return array[]::text[];
  end if;

  for v_row in
    select value
    from jsonb_array_elements(coalesce(public.related_leads_config() -> 'departments', '[]'::jsonb))
  loop
    if v_row ->> 'funnelId' = v_funnel_id
       and nullif(v_row ->> 'departmentId', '') is not null
       and not (v_row ->> 'departmentId' = any (v_ids)) then
      v_ids := v_ids || (v_row ->> 'departmentId');
    end if;
  end loop;
  return v_ids;
end;
$$;

create or replace function public.short_cycle_parent_groups(p_lead public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parent_field jsonb;
  v_parent_id text;
  v_parent public.entity_records%rowtype;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_groups jsonb;
  v_value text;
begin
  v_parent_field := public.related_leads_field(p_lead.entity_id, 'Основной лид', 'relation');
  if v_parent_field is null then
    return '';
  end if;
  v_parent_id := (public.er_relation_ids(p_lead.field_values ->> (v_parent_field ->> 'id')))[1];
  if coalesce(v_parent_id, '') = '' then
    return '';
  end if;

  if v_tkp_entity is not null then
    v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
    v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
    if v_lead_link is not null and v_groups is not null then
      select r.field_values ->> (v_groups ->> 'id')
        into v_value
      from public.entity_records r
      where r.entity_id = v_tkp_entity
        and v_parent_id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
      order by r.created_at desc
      limit 1;
    end if;
  end if;

  if coalesce(v_value, '') <> '' then
    return v_value;
  end if;

  select * into v_parent from public.entity_records where id = v_parent_id;
  if not found then
    return '';
  end if;
  v_groups := public.related_leads_field(v_parent.entity_id, 'Стадия/отделы', 'relationGroups');
  if v_groups is null then
    return '';
  end if;
  return coalesce(v_parent.field_values ->> (v_groups ->> 'id'), '');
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

  v_groups := public.related_leads_field(v_lead.entity_id, 'Стадия/отделы', 'relationGroups');
  if v_groups is null then
    return '';
  end if;
  v_filtered := public.related_leads_filter_groups(
    v_lead.field_values ->> (v_groups ->> 'id'),
    v_dept_ids
  );
  return coalesce(v_filtered, '');
end;
$$;

create or replace function public.related_leads_allowed_stage_ids(p_tkp_record_id text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_lead_link jsonb;
  v_lead_id text;
  v_lead public.entity_records%rowtype;
  v_groups text;
  v_ids text[] := array[]::text[];
  v_root jsonb;
begin
  if v_tkp_entity is null or v_lead_entity is null then
    return null;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_lead_link is null then
    return null;
  end if;
  select (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))[1]
    into v_lead_id
  from public.entity_records r
  where r.id = p_tkp_record_id and r.entity_id = v_tkp_entity;
  if coalesce(v_lead_id, '') = '' then
    return null;
  end if;
  select * into v_lead
  from public.entity_records
  where id = v_lead_id and entity_id = v_lead_entity;
  if not found or not public.short_cycle_lead_is(v_lead) then
    return null;
  end if;
  if coalesce(public.short_cycle_parent_groups(v_lead), '') = '' then
    return null;
  end if;

  v_groups := public.short_cycle_allowed_groups(v_lead.id);
  if coalesce(v_groups, '') = '' or v_groups not like '[%' then
    return array[]::text[];
  end if;
  for v_root in select value from jsonb_array_elements(v_groups::jsonb)
  loop
    if nullif(v_root ->> 'id', '') is not null then
      v_ids := v_ids || (v_root ->> 'id');
    end if;
  end loop;
  return v_ids;
end;
$$;

create or replace function public.short_cycle_gi(p_lead public.entity_records)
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
  v_gi_field jsonb;
  v_gi text;
  v_gip jsonb;
  v_dept_id text;
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_head jsonb;
begin
  v_funnel := public.related_leads_field(p_lead.entity_id, 'Воронка', 'relation');
  v_funnel_id := case
    when v_funnel is null then null
    else (public.er_relation_ids(p_lead.field_values ->> (v_funnel ->> 'id')))[1]
  end;
  if v_funnel_id is not null and v_funnel_entity is not null then
    v_gi_field := public.related_leads_field(v_funnel_entity, 'Главный инженер', 'relation');
    if v_gi_field is not null then
      select (public.er_relation_ids(f.field_values ->> (v_gi_field ->> 'id')))[1]
        into v_gi
      from public.entity_records f
      where f.id = v_funnel_id;
    end if;
  end if;
  if coalesce(v_gi, '') <> '' then
    return v_gi;
  end if;

  v_gip := public.related_leads_field(p_lead.entity_id, 'ГИП', 'relation');
  if v_gip is not null then
    v_gi := (public.er_relation_ids(p_lead.field_values ->> (v_gip ->> 'id')))[1];
  end if;
  if coalesce(v_gi, '') <> '' then
    return v_gi;
  end if;

  v_dept_id := (public.short_cycle_department_ids(p_lead))[1];
  v_head := public.related_leads_field(v_dept_entity, 'Руководитель', 'relation');
  if v_dept_id is not null and v_head is not null then
    select (public.er_relation_ids(d.field_values ->> (v_head ->> 'id')))[1]
      into v_gi
    from public.entity_records d
    where d.id = v_dept_id;
  end if;
  return v_gi;
end;
$$;

create or replace function public.short_cycle_department_head(p_department_id text, p_fallback text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_head jsonb;
  v_manager text;
begin
  v_head := public.related_leads_field(v_dept_entity, 'Руководитель', 'relation');
  if v_head is not null then
    select (public.er_relation_ids(d.field_values ->> (v_head ->> 'id')))[1]
      into v_manager
    from public.entity_records d
    where d.id = p_department_id;
  end if;
  return coalesce(nullif(v_manager, ''), nullif(p_fallback, ''));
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
    and (
      public.related_leads_norm(t.name) like '%выбрать ведущий отдел%'
      or public.related_leads_norm(t.name) like '%заполнить шаблон запуска%'
      or public.related_leads_norm(t.name) like '%ознакомиться с тз%'
      or public.related_leads_norm(t.name) like '%выбрать руководителей отделов%'
      or public.related_leads_norm(t.name) like '%назначить гипа%'
      or public.related_leads_norm(t.name) like '%протокол запуска проекта%'
    );
end;
$$;

create or replace function public.short_cycle_ensure_calc_rows(
  p_tkp_id text,
  p_groups text,
  p_gi text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_groups_field text := v_bind ->> 'groupsFieldId';
  v_manager_field text := nullif(v_bind ->> 'managerFieldId', '');
  v_parent_field text;
  v_dept_field jsonb;
  v_status_field jsonb;
  v_name_field jsonb;
  v_new_status text;
  v_root jsonb;
  v_child jsonb;
  v_stage_id text;
  v_dept_id text;
  v_calc_id text;
  v_manager text;
  v_pair jsonb;
  v_published int;
begin
  if v_calc_entity is null or coalesce(p_groups, '') = '' or p_groups not like '[%' then
    return;
  end if;
  select value into v_parent_field
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_dept_field := public.related_leads_field(v_calc_entity, 'Отдел', 'relation');
  v_status_field := public.related_leads_field(v_calc_entity, 'Статус', 'list');
  v_name_field := public.related_leads_name_field(v_calc_entity);
  v_new_status := public.related_leads_option_id_by_name(v_status_field, 'новый');
  v_published := coalesce((select published_version from public.entities where id = v_calc_entity), 1);

  for v_root in select value from jsonb_array_elements(p_groups::jsonb)
  loop
    v_stage_id := v_root ->> 'id';
    for v_child in
      select value from jsonb_array_elements(coalesce(v_root -> 'children', '[]'::jsonb))
    loop
      v_dept_id := v_child ->> 'id';
      if coalesce(v_stage_id, '') = '' or coalesce(v_dept_id, '') = '' then
        continue;
      end if;
      v_manager := public.short_cycle_department_head(v_dept_id, p_gi);
      v_calc_id := null;
      select r.id into v_calc_id
      from public.entity_records r
      where r.entity_id = v_calc_entity
        and p_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_field, '')))
        and exists (
          select 1
          from jsonb_array_elements(
            case
              when coalesce(r.field_values ->> v_groups_field, '') like '[%'
                then (r.field_values ->> v_groups_field)::jsonb
              else '[]'::jsonb
            end
          ) root
          where root ->> 'id' = v_stage_id
            and exists (
              select 1
              from jsonb_array_elements(coalesce(root -> 'children', '[]'::jsonb)) dep
              where dep ->> 'id' = v_dept_id
            )
        )
      limit 1;

      v_pair := jsonb_build_array(jsonb_build_object(
        'id', v_stage_id,
        'children', jsonb_build_array(jsonb_build_object('id', v_dept_id, 'children', '[]'::jsonb))
      ));

      if v_calc_id is null then
        insert into public.entity_records (id, entity_id, field_values, schema_version)
        values (
          'record-' || gen_random_uuid()::text,
          v_calc_entity,
          jsonb_strip_nulls(jsonb_build_object(
            v_name_field ->> 'id', 'Расчёт отдела',
            v_parent_field, p_tkp_id,
            v_groups_field, v_pair::text,
            v_dept_field ->> 'id', v_dept_id,
            v_manager_field, v_manager,
            v_status_field ->> 'id', v_new_status
          )),
          v_published
        );
      elsif v_manager_field is not null and coalesce(v_manager, '') <> '' then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_manager_field, v_manager),
            updated_at = now()
        where id = v_calc_id
          and coalesce(field_values ->> v_manager_field, '') = '';
      end if;
    end loop;
  end loop;
end;
$$;

create or replace function public.short_cycle_drop_extra_calc_rows(
  p_tkp_id text,
  p_groups text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_groups_field text := v_bind ->> 'groupsFieldId';
  v_parent_field text;
  v_status_field jsonb;
  v_new_status text;
  v_allowed text[] := array[]::text[];
  v_root jsonb;
  v_child jsonb;
  v_calc record;
  v_stage text;
  v_dept text;
begin
  if v_calc_entity is null then
    return;
  end if;
  select value into v_parent_field
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_status_field := public.related_leads_field(v_calc_entity, 'Статус', 'list');
  v_new_status := public.related_leads_option_id_by_name(v_status_field, 'новый');

  if coalesce(p_groups, '') like '[%' then
    for v_root in select value from jsonb_array_elements(p_groups::jsonb)
    loop
      for v_child in
        select value from jsonb_array_elements(coalesce(v_root -> 'children', '[]'::jsonb))
      loop
        v_allowed := v_allowed || ((v_root ->> 'id') || ':' || (v_child ->> 'id'));
      end loop;
    end loop;
  end if;

  for v_calc in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_calc_entity
      and p_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_field, '')))
  loop
    if v_status_field is not null
       and v_new_status is not null
       and coalesce(v_calc.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_new_status then
      continue;
    end if;
    v_stage := null;
    v_dept := null;
    if coalesce(v_calc.field_values ->> v_groups_field, '') like '[%' then
      v_stage := v_calc.field_values ->> v_groups_field;
      v_stage := ((v_stage::jsonb) -> 0 ->> 'id');
      v_dept := (((v_calc.field_values ->> v_groups_field)::jsonb) -> 0 -> 'children' -> 0 ->> 'id');
    end if;
    if v_stage is null or v_dept is null then
      continue;
    end if;
    if (v_stage || ':' || v_dept) = any (v_allowed) then
      continue;
    end if;
    delete from public.entity_records where id = v_calc.id;
  end loop;
end;
$$;

create or replace function public.short_cycle_set_stage(
  p_record_id text,
  p_field_id text,
  p_stage_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(p_record_id, '') = '' or coalesce(p_field_id, '') = '' or coalesce(p_stage_id, '') = '' then
    return;
  end if;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(p_field_id, p_stage_id),
      updated_at = now()
  where id = p_record_id
    and coalesce(field_values ->> p_field_id, '') is distinct from p_stage_id;
end;
$$;

create or replace function public.short_cycle_restrict_stages(p_lead_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_groups text;
  v_lead_groups jsonb;
  v_lead_depts jsonb;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_tkp_id text;
  v_lead_link jsonb;
  v_tkp_groups jsonb;
  v_dept_ids text[];
begin
  select * into v_lead from public.entity_records where id = p_lead_id;
  if not found or not public.short_cycle_lead_is(v_lead) then
    return '';
  end if;
  if coalesce(public.short_cycle_parent_groups(v_lead), '') = '' then
    return '';
  end if;
  v_groups := public.short_cycle_allowed_groups(v_lead.id);
  v_lead_groups := public.related_leads_field(v_lead.entity_id, 'Стадия/отделы', 'relationGroups');
  v_lead_depts := public.related_leads_field(v_lead.entity_id, 'Отделы для расчёта', 'relation');
  v_dept_ids := public.short_cycle_department_ids(v_lead);

  if v_lead_groups is not null
     and coalesce(v_lead.field_values ->> (v_lead_groups ->> 'id'), '') is distinct from coalesce(v_groups, '') then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(v_lead_groups ->> 'id', coalesce(v_groups, '')),
        updated_at = now()
    where id = v_lead.id;
  end if;
  if v_lead_depts is not null and cardinality(v_dept_ids) > 0 then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(
          v_lead_depts ->> 'id',
          array_to_string(v_dept_ids, ',')
        ),
        updated_at = now()
    where id = v_lead.id
      and coalesce(field_values ->> (v_lead_depts ->> 'id'), '') is distinct from array_to_string(v_dept_ids, ',');
  end if;

  if v_tkp_entity is null then
    return v_groups;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_tkp_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  select r.id into v_tkp_id
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and v_lead.id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
  order by r.created_at desc
  limit 1;
  if v_tkp_id is null or v_tkp_groups is null then
    return v_groups;
  end if;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_tkp_groups ->> 'id', coalesce(v_groups, '')),
      updated_at = now()
  where id = v_tkp_id
    and coalesce(field_values ->> (v_tkp_groups ->> 'id'), '') is distinct from coalesce(v_groups, '');

  perform public.short_cycle_drop_extra_calc_rows(v_tkp_id, v_groups);
  perform public.short_cycle_ensure_calc_rows(v_tkp_id, v_groups, public.short_cycle_gi(v_lead));
  return v_groups;
end;
$$;

create or replace function public.short_cycle_start_labor(p_lead_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_stage jsonb;
  v_gip jsonb;
  v_decision text;
  v_gip_stage text;
  v_fill_stage text;
  v_calc_stage text;
  v_stage_now text;
  v_gi text;
  v_groups text;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_tkp public.entity_records%rowtype;
  v_lead_link jsonb;
  v_tkp_status jsonb;
  v_tkp_groups jsonb;
  v_created text;
  v_select text;
  v_labor text;
  v_status_now text;
  v_protocol text := public.related_leads_entity_id(array['Протокол запуска']);
  v_proto_lead jsonb;
  v_proto_dept jsonb;
  v_dept_id text;
begin
  if current_setting('short_cycle.advancing', true) = '1' then
    return;
  end if;
  select * into v_lead from public.entity_records where id = p_lead_id;
  if not found or not public.short_cycle_lead_is(v_lead) then
    return;
  end if;
  perform set_config('short_cycle.advancing', '1', true);

  v_stage := public.related_leads_field(v_lead.entity_id, 'Стадия', 'list');
  v_decision := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_gip_stage := public.related_leads_option_id(v_stage, 'ГИП / ведущий отдел');
  v_fill_stage := public.related_leads_option_id(v_stage, 'На заполнение у ГИПа');
  v_calc_stage := public.related_leads_option_id(v_stage, 'Расчет ТКП');
  v_stage_now := coalesce(v_lead.field_values ->> (v_stage ->> 'id'), '');

  if v_tkp_entity is null then
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_tkp_status := public.related_leads_field(v_tkp_entity, 'Статус', 'list');
  v_tkp_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  select * into v_tkp
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and v_lead.id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
  order by r.created_at desc
  limit 1;
  if not found then
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;

  v_created := public.related_leads_option_id(v_tkp_status, 'Создано');
  v_select := public.related_leads_option_id(v_tkp_status, 'Выбор отделов');
  v_labor := public.related_leads_option_id(v_tkp_status, 'На заполнении отделами');
  v_status_now := coalesce(v_tkp.field_values ->> (v_tkp_status ->> 'id'), '');

  -- Уже на трудозатратах или дальше: только вернуть стадии основного лида.
  if v_status_now is distinct from v_created
     and v_status_now is distinct from v_select
     and v_status_now <> '' then
    perform public.short_cycle_restrict_stages(v_lead.id);
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;

  if v_stage_now = v_decision or v_stage_now = '' then
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;

  v_groups := public.short_cycle_allowed_groups(v_lead.id);
  if coalesce(v_groups, '') = '' and coalesce(public.short_cycle_parent_groups(v_lead), '') <> '' then
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;
  if coalesce(v_groups, '') = '' then
    v_groups := coalesce(v_tkp.field_values ->> (v_tkp_groups ->> 'id'), '');
  end if;
  if coalesce(v_groups, '') = '' or v_groups = '[]' then
    perform set_config('short_cycle.advancing', '0', true);
    return;
  end if;

  v_gi := public.short_cycle_gi(v_lead);
  v_gip := public.related_leads_field(v_lead.entity_id, 'ГИП', 'relation');
  if v_gip is not null and coalesce(v_gi, '') <> '' then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(v_gip ->> 'id', v_gi),
        updated_at = now()
    where id = v_lead.id
      and coalesce(field_values ->> (v_gip ->> 'id'), '') is distinct from v_gi;
  end if;

  v_dept_id := (public.short_cycle_department_ids(v_lead))[1];
  if v_protocol is not null and v_dept_id is not null then
    v_proto_lead := public.related_leads_field(v_protocol, 'Лид', 'relation');
    v_proto_dept := public.related_leads_field(v_protocol, 'Ведущий отдел', 'relation');
    if v_proto_lead is not null and v_proto_dept is not null then
      update public.entity_records
      set field_values = field_values || jsonb_build_object(v_proto_dept ->> 'id', v_dept_id),
          updated_at = now()
      where entity_id = v_protocol
        and v_lead.id = any (public.er_relation_ids(field_values ->> (v_proto_lead ->> 'id')));
    end if;
  end if;

  perform public.short_cycle_restrict_stages(v_lead.id);
  -- Для самостоятельного лида restrict ничего не пишет: стадии уже выбраны.
  if coalesce(public.short_cycle_parent_groups(v_lead), '') = '' then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(v_tkp_groups ->> 'id', v_groups),
        updated_at = now()
    where id = v_tkp.id;
    perform public.short_cycle_ensure_calc_rows(v_tkp.id, v_groups, v_gi);
  end if;

  perform public.short_cycle_cancel_skip_tasks(array[v_lead.id, v_tkp.id]);

  if v_stage_now = v_gip_stage then
    perform public.short_cycle_set_stage(v_lead.id, v_stage ->> 'id', v_fill_stage);
    v_stage_now := v_fill_stage;
  end if;
  if v_stage_now = v_fill_stage and v_calc_stage is not null then
    perform public.short_cycle_set_stage(v_lead.id, v_stage ->> 'id', v_calc_stage);
  end if;

  if v_status_now = v_created or v_status_now = '' then
    perform public.short_cycle_set_stage(v_tkp.id, v_tkp_status ->> 'id', v_select);
    v_status_now := v_select;
  end if;
  perform public.short_cycle_cancel_skip_tasks(array[v_lead.id, v_tkp.id]);
  if v_status_now = v_select and v_labor is not null then
    perform public.short_cycle_set_stage(v_tkp.id, v_tkp_status ->> 'id', v_labor);
  end if;

  perform set_config('short_cycle.advancing', '0', true);
exception when others then
  perform set_config('short_cycle.advancing', '0', true);
  raise;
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
  perform public.short_cycle_start_labor(new.id);
  return new;
end;
$$;

create or replace function public.short_cycle_on_tkp_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_lead_id text;
begin
  if v_tkp_entity is null or new.entity_id is distinct from v_tkp_entity then
    return new;
  end if;
  if current_setting('short_cycle.advancing', true) = '1' then
    return new;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_lead_link is null then
    return new;
  end if;
  v_lead_id := (public.er_relation_ids(new.field_values ->> (v_lead_link ->> 'id')))[1];
  if coalesce(v_lead_id, '') = '' then
    return new;
  end if;
  perform public.short_cycle_start_labor(v_lead_id);
  return new;
end;
$$;

drop trigger if exists trg_short_cycle_on_lead_change on public.entity_records;
create trigger trg_short_cycle_on_lead_change
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.short_cycle_on_lead_change();

drop trigger if exists trg_short_cycle_on_tkp_change on public.entity_records;
create trigger trg_short_cycle_on_tkp_change
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.short_cycle_on_tkp_change();

-- Задания назначения ГИПа, ведущего отдела и протокола на этих воронках не выпускаются.
do $skip_templates$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_funnel jsonb := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_ids text[] := public.short_cycle_funnel_ids();
  v_rule jsonb;
  v_names text[] := array[
    'Выбрать ведущий отдел для работы с лидом',
    'Ознакомиться с ТЗ и заполнить шаблон запуска проекта',
    'Назначить ГИПа на пересчет',
    'Заполнить протокол запуска проекта — версия'
  ];
begin
  if v_funnel is null or cardinality(v_ids) = 0 then
    return;
  end if;
  v_rule := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-short-cycle-skip-gip-protocol',
    'fieldId', v_funnel ->> 'id',
    'operator', 'notIn',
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
              where rule ->> 'id' is distinct from 'ac-short-cycle-skip-gip-protocol'
            ),
            '[]'::jsonb
          ) || jsonb_build_array(v_rule)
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
$skip_templates$;

-- Уже идущие связанные лиды: стадии только из основного лида.
-- Если решение принято, а трудозатраты ещё не начаты — перейти к ним.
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

grant execute on function public.short_cycle_funnel_ids() to authenticated, service_role;
grant execute on function public.short_cycle_allowed_groups(text) to authenticated, service_role;
grant execute on function public.related_leads_allowed_stage_ids(text) to authenticated, service_role;
grant execute on function public.short_cycle_start_labor(text) to authenticated, service_role;
grant execute on function public.short_cycle_restrict_stages(text) to authenticated, service_role;
