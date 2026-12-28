-- Add one department to every selected stage of «Разбор ТКП».
-- Bindings come from tkp_resolve_bindings() / deptcalc_resolve_bindings();
-- no literal entity, field or option ids.

create or replace function public.deptcalc_role_entity_flag(
  p_role jsonb,
  p_entity_id text,
  p_flag text
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_entities jsonb;
  v_item jsonb;
begin
  if p_role is null or p_entity_id is null or p_flag is null then
    return false;
  end if;
  v_entities := p_role -> 'permissions' -> 'entities';
  if v_entities is null then
    return false;
  end if;
  if jsonb_typeof(v_entities) = 'object' then
    return coalesce((v_entities -> p_entity_id ->> p_flag)::boolean, false);
  end if;
  if jsonb_typeof(v_entities) <> 'array' then
    return false;
  end if;
  for v_item in
    select value from jsonb_array_elements(v_entities)
  loop
    if coalesce(v_item ->> 'entityId', v_item ->> 'id', '') = p_entity_id then
      return coalesce((v_item ->> p_flag)::boolean, false);
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.deptcalc_role_is_department_head(p_role jsonb)
returns boolean
language sql
immutable
as $$
  select
    public.deptcalc_norm(coalesce(p_role ->> 'name', '')) like '%руководитель отдела%'
    or public.deptcalc_norm(coalesce(p_role ->> 'name', '')) = 'руководитель'
    or (
      public.deptcalc_norm(coalesce(p_role ->> 'name', '')) like '%руковод%'
      and public.deptcalc_norm(coalesce(p_role ->> 'name', '')) like '%отдел%'
      and public.deptcalc_norm(coalesce(p_role ->> 'name', '')) not like '%коммерч%'
    );
$$;

create or replace function public.deptcalc_role_is_gip(p_role jsonb)
returns boolean
language sql
immutable
as $$
  select
    public.deptcalc_norm(coalesce(p_role ->> 'name', '')) like '%гип%'
    and public.deptcalc_norm(coalesce(p_role ->> 'name', '')) not like '%главн%';
$$;

create or replace function public.deptcalc_tkp_groups_field_id(p_tkp_entity_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  if p_tkp_entity_id is null then
    return null;
  end if;
  select f ->> 'id' into v_id
  from jsonb_array_elements(public.er_entity_fields(public.er_entity_def(p_tkp_entity_id)))
    with ordinality as t(f, n)
  where f ->> 'type' = 'relationGroups'
    and jsonb_typeof(f -> 'relationGroups' -> 'levels') = 'array'
    and jsonb_array_length(f -> 'relationGroups' -> 'levels') > 0
  order by n
  limit 1;
  return v_id;
end;
$$;

create or replace function public.deptcalc_tkp_is_frozen(
  p_tkp_entity_id text,
  p_values jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb;
  v_raw text;
begin
  v_field := public.deptcalc_field_by_name(p_tkp_entity_id, 'Заморожено', 'boolean');
  if v_field is null then
    return false;
  end if;
  v_raw := lower(btrim(coalesce(p_values ->> (v_field ->> 'id'), '')));
  return v_raw in ('true', '1', 'да');
end;
$$;

create or replace function public.deptcalc_viewer_may_add_department(
  p_viewer jsonb,
  p_dept_entity_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role jsonb := p_viewer -> 'role';
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;
  if public.deptcalc_role_is_gip(v_role) then
    return true;
  end if;
  if public.deptcalc_role_is_department_head(v_role) then
    return false;
  end if;
  return public.deptcalc_role_entity_flag(v_role, p_dept_entity_id, 'update');
end;
$$;

create or replace function public.deptcalc_add_department_to_stages(
  p_tkp_record_id text,
  p_department_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp_bind jsonb := public.tkp_resolve_bindings();
  v_tkp_entity_id text := v_tkp_bind ->> 'entityId';
  v_dept_entity_id text := v_bind ->> 'entityId';
  v_departments_entity_id text := v_bind ->> 'departmentsEntityId';
  v_groups_field_id text;
  v_tkp public.entity_records%rowtype;
  v_department public.entity_records%rowtype;
  v_raw text;
  v_nodes jsonb;
  v_next jsonb := '[]'::jsonb;
  v_node jsonb;
  v_children jsonb;
  v_child jsonb;
  v_stage_id text;
  v_has_department boolean;
  v_added text[] := array[]::text[];
  v_foreign text[];
  v_department_id text := btrim(coalesce(p_department_id, ''));
  v_tkp_id text := btrim(coalesce(p_tkp_record_id, ''));
begin
  if v_tkp_entity_id is null or v_dept_entity_id is null then
    raise exception 'Не настроены «Разбор ТКП» или «Расчёты отделов»';
  end if;
  if v_tkp_id = '' or v_department_id = '' then
    raise exception 'Выберите отдел';
  end if;
  if not public.deptcalc_viewer_may_add_department(v_viewer, v_dept_entity_id) then
    raise exception 'Недостаточно прав, чтобы добавить отдел';
  end if;

  select r.* into v_tkp
  from public.entity_records r
  where r.id = v_tkp_id and r.entity_id = v_tkp_entity_id;
  if v_tkp.id is null or not public.er_record_visible(v_viewer, v_tkp) then
    raise exception 'Разбор ТКП недоступен';
  end if;
  if public.deptcalc_tkp_is_frozen(v_tkp_entity_id, v_tkp.field_values) then
    raise exception 'Зафиксированную версию расчёта менять нельзя';
  end if;

  if v_departments_entity_id is not null then
    select r.* into v_department
    from public.entity_records r
    where r.id = v_department_id and r.entity_id = v_departments_entity_id;
    if v_department.id is null then
      raise exception 'Отдел не найден';
    end if;
  end if;

  v_foreign := public.related_leads_foreign_department_ids(v_tkp_id);
  if v_department_id = any (coalesce(v_foreign, array[]::text[])) then
    raise exception 'Этот отдел считается в связанном лиде';
  end if;

  v_groups_field_id := public.deptcalc_tkp_groups_field_id(v_tkp_entity_id);
  if v_groups_field_id is null then
    raise exception 'На разборе ТКП нет поля «Стадия/отделы»';
  end if;

  v_raw := coalesce(v_tkp.field_values ->> v_groups_field_id, '');
  begin
    v_nodes := case
      when btrim(v_raw) = '' then '[]'::jsonb
      else v_raw::jsonb
    end;
  exception when others then
    v_nodes := '[]'::jsonb;
  end;
  if jsonb_typeof(v_nodes) <> 'array' or jsonb_array_length(v_nodes) = 0 then
    raise exception 'Сначала выберите стадии расчёта';
  end if;

  for v_node in
    select value from jsonb_array_elements(v_nodes)
  loop
    v_stage_id := btrim(coalesce(v_node ->> 'id', ''));
    if v_stage_id = '' then
      continue;
    end if;
    v_children := case
      when jsonb_typeof(v_node -> 'children') = 'array' then v_node -> 'children'
      else '[]'::jsonb
    end;
    v_has_department := false;
    for v_child in
      select value from jsonb_array_elements(v_children)
    loop
      if btrim(coalesce(v_child ->> 'id', '')) = v_department_id then
        v_has_department := true;
        exit;
      end if;
    end loop;
    if not v_has_department then
      v_children := v_children || jsonb_build_array(
        jsonb_build_object('id', v_department_id, 'children', '[]'::jsonb)
      );
      v_added := array_append(v_added, v_stage_id);
    end if;
    v_next := v_next || jsonb_build_array(
      jsonb_build_object(
        'id', v_stage_id,
        'children', v_children
      )
    );
  end loop;

  if jsonb_array_length(v_next) = 0 then
    raise exception 'Сначала выберите стадии расчёта';
  end if;

  if cardinality(v_added) > 0 then
    update public.entity_records
    set field_values = jsonb_set(
      coalesce(field_values, '{}'::jsonb),
      array[v_groups_field_id],
      to_jsonb(v_next::text),
      true
    )
    where id = v_tkp_id;
  end if;

  return jsonb_build_object(
    'groupsValue', v_next::text,
    'addedStageIds', to_jsonb(v_added),
    'alreadyPresent', cardinality(v_added) = 0
  );
end;
$$;

create or replace function public.deptcalc_spawn_fill_if_department_stage(
  p_tkp_record_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp_bind jsonb := public.tkp_resolve_bindings();
  v_tkp public.entity_records%rowtype;
  v_stage_field text := v_tkp_bind ->> 'stageFieldId';
  v_stage text;
  v_stage_name text;
  v_fill public.automation_task_templates%rowtype;
  v_process public.automation_processes%rowtype;
begin
  if not public.deptcalc_viewer_may_add_department(
    v_viewer,
    v_bind ->> 'entityId'
  ) then
    raise exception 'Недостаточно прав, чтобы добавить отдел';
  end if;

  select r.* into v_tkp
  from public.entity_records r
  where r.id = btrim(coalesce(p_tkp_record_id, ''))
    and r.entity_id = v_tkp_bind ->> 'entityId';
  if v_tkp.id is null or not public.er_record_visible(v_viewer, v_tkp) then
    raise exception 'Разбор ТКП недоступен';
  end if;

  v_stage := coalesce(
    (public.automation_field_ids(v_tkp.field_values ->> v_stage_field))[1],
    nullif(v_tkp.field_values ->> v_stage_field, ''),
    ''
  );
  select o ->> 'name' into v_stage_name
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f,
    jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = v_tkp_bind ->> 'entityId'
    and f ->> 'id' = v_stage_field
    and o ->> 'id' = v_stage
  limit 1;

  if public.deptcalc_norm(coalesce(v_stage_name, '')) like '%выбор отдел%' then
    return null;
  end if;
  if public.deptcalc_norm(coalesce(v_stage_name, '')) not like '%заполнении отделами%'
     and not (
       public.deptcalc_norm(coalesce(v_stage_name, '')) like '%отделами%'
       and public.deptcalc_norm(coalesce(v_stage_name, '')) like '%расчет%'
     )
  then
    return null;
  end if;

  select t.* into v_fill
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp_bind ->> 'entityId'
    and public.deptcalc_norm(t.name) like '%заполнить разбор ткп%'
  order by t.created_at
  limit 1;
  if v_fill.id is null then
    return null;
  end if;

  select p.* into v_process
  from public.automation_processes p
  where p.id = (
    select s.process_id from public.automation_scenarios s where s.id = v_fill.scenario_id
  );

  return public.automation_spawn_template_for_record(
    v_fill,
    v_process.id,
    v_tkp_bind ->> 'entityId',
    v_tkp.id,
    v_process.trigger_field_id,
    v_fill.trigger_option_id,
    coalesce(v_tkp.field_values, '{}'::jsonb),
    coalesce(v_tkp.field_values, '{}'::jsonb),
    v_viewer ->> 'authUserId'
  );
end;
$$;

revoke all on function public.deptcalc_role_entity_flag(jsonb, text, text) from public;
revoke all on function public.deptcalc_role_is_department_head(jsonb) from public;
revoke all on function public.deptcalc_role_is_gip(jsonb) from public;
revoke all on function public.deptcalc_tkp_groups_field_id(text) from public;
revoke all on function public.deptcalc_tkp_is_frozen(text, jsonb) from public;
revoke all on function public.deptcalc_viewer_may_add_department(jsonb, text) from public;
revoke all on function public.deptcalc_add_department_to_stages(text, text) from public;
revoke all on function public.deptcalc_spawn_fill_if_department_stage(text) from public;

grant execute on function public.deptcalc_add_department_to_stages(text, text) to authenticated;
grant execute on function public.deptcalc_spawn_fill_if_department_stage(text) to authenticated;
