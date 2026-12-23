-- Подзадача отдела: «Шаблон» перед «Названием», живая «Стоимость»,
-- обязательные «Комплекты». Статусы «Расчет отдела» — подписи согласования.
-- Сущности и поля ищутся по именам / deptcalc_resolve_bindings(), без литералов id.

create or replace function public.deptcalc_norm(p_text text)
returns text
language sql
immutable
as $$
  select public.er_norm_name_e(coalesce(p_text, ''));
$$;

create or replace function public.deptcalc_field_by_name(
  p_entity_id text,
  p_name text,
  p_type text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_field jsonb;
  v_want text := public.deptcalc_norm(p_name);
begin
  if p_entity_id is null or v_want = '' then
    return null;
  end if;
  v_def := public.er_entity_def(p_entity_id);
  select f into v_field
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where public.deptcalc_norm(public.er_field_display_name(f)) = v_want
    and (p_type is null or f ->> 'type' = p_type)
  order by n
  limit 1;
  return v_field;
end;
$$;

create or replace function public.deptcalc_line_entity_id()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parent text := public.deptcalc_resolve_bindings() ->> 'entityId';
  v_id text;
begin
  if v_parent is null then
    return null;
  end if;
  select e.id into v_id
  from public.entities e
  where e.definition ->> 'parentEntityId' = v_parent
    and public.deptcalc_norm(e.definition ->> 'name') like '%подзадача отдела%'
  order by e.id
  limit 1;
  return v_id;
end;
$$;

do $$
declare
  v_line_id text := public.deptcalc_line_entity_id();
  v_def jsonb;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_name jsonb;
  v_template jsonb;
  v_cost jsonb;
  v_kits jsonb;
  v_rest jsonb := '[]'::jsonb;
  v_next int;
  v_changed boolean := false;
begin
  if v_line_id is null then
    return;
  end if;

  select definition into v_def
  from public.entities
  where id = v_line_id
  for update;
  if v_def is null then
    return;
  end if;

  v_name := public.deptcalc_field_by_name(v_line_id, 'Название');
  v_template := public.deptcalc_field_by_name(v_line_id, 'Шаблон', 'relation');
  v_cost := public.deptcalc_field_by_name(v_line_id, 'Стоимость', 'formula');
  v_kits := public.deptcalc_field_by_name(v_line_id, 'Комплекты', 'list');

  if v_kits is null then
    v_kits := jsonb_build_object(
      'id', 'field-deptline-kits',
      'name', 'Комплекты',
      'type', 'list',
      'hint', 'Коды комплектов из справочника графика проекта',
      'group', '',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 4,
      'rowSpan', 1,
      'decimals', 2,
      'required', true,
      'listFixed', true,
      'systemKey', null,
      'tableOrder', 20,
      'unitSuffix', null,
      'listOptions', '[]'::jsonb,
      'showInTable', true,
      'sumFieldIds', '[]'::jsonb,
      'listMultiple', true,
      'showOnCreate', true,
      'showOnRecord', true,
      'booleanInline', false,
      'listUseColors', false,
      'showInFilters', true,
      'includeInTotal', false,
      'listAllowOther', false,
      'datetimeWithTime', false,
      'relationEntityId', null,
      'relationMultiple', false,
      'listSourceFieldId', null,
      'tableWidthPercent', null,
      'listShowEmptyValue', true,
      'listDependsOnFieldId', null,
      'relationSpawnPerUser', false,
      'visibilityConditions', '[]'::jsonb,
      'relationCascadeDelete', false
    );
    v_changed := true;
  else
    v_kits := v_kits || jsonb_build_object(
      'required', true,
      'listFixed', true,
      'listMultiple', true,
      'showOnCreate', true,
      'showOnRecord', true
    );
    v_changed := true;
  end if;

  if v_cost is not null then
    v_cost := jsonb_set(
      v_cost,
      '{formula}',
      coalesce(v_cost -> 'formula', '{}'::jsonb) || jsonb_build_object('showOnCreate', true),
      true
    );
    v_cost := v_cost || jsonb_build_object('showOnCreate', true);
    v_changed := true;
  end if;

  for v_field in
    select f
    from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb)) with ordinality as t(f, n)
    order by n
  loop
    if v_template is not null and v_field ->> 'id' = v_template ->> 'id' then
      continue;
    end if;
    if v_name is not null and v_field ->> 'id' = v_name ->> 'id' then
      continue;
    end if;
    if v_kits is not null and v_field ->> 'id' = v_kits ->> 'id' then
      continue;
    end if;
    if v_cost is not null and v_field ->> 'id' = v_cost ->> 'id' then
      v_rest := v_rest || jsonb_build_array(v_cost);
      continue;
    end if;
    v_rest := v_rest || jsonb_build_array(v_field);
  end loop;

  if v_template is not null then
    v_fields := v_fields || jsonb_build_array(v_template);
  end if;
  if v_name is not null then
    v_fields := v_fields || jsonb_build_array(v_name);
  end if;
  v_fields := v_fields || v_rest;
  if v_kits is not null then
    v_fields := v_fields || jsonb_build_array(v_kits);
  end if;

  if v_fields is distinct from coalesce(v_def -> 'fields', '[]'::jsonb) then
    v_changed := true;
  end if;

  if not v_changed then
    return;
  end if;

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce((select published_version from public.entities where id = v_line_id), 1) + 1;

  update public.entities
  set definition = v_def,
      published_version = v_next,
      updated_at = now()
  where id = v_line_id;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_line_id, v_next, v_def, 'Подзадача отдела: шаблон, стоимость, комплекты')
  on conflict (entity_id, version) do nothing;
end $$;

do $$
declare
  v_dept_id text := public.deptcalc_resolve_bindings() ->> 'entityId';
  v_dept_catalog text := public.deptcalc_resolve_bindings() ->> 'departmentsEntityId';
  v_def jsonb;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_status jsonb;
  v_status_id text;
  v_new_id text;
  v_dept_field jsonb;
  v_dept_name_field jsonb;
  v_next int;
  v_options jsonb;
begin
  if v_dept_id is null then
    return;
  end if;

  select definition into v_def
  from public.entities
  where id = v_dept_id
  for update;
  if v_def is null then
    return;
  end if;

  v_status := public.deptcalc_field_by_name(v_dept_id, 'Статус', 'list');
  if v_status is null then
    return;
  end if;
  v_status_id := v_status ->> 'id';

  v_options := jsonb_build_array(
    jsonb_build_object('id', 'list-deptcalc-status-new', 'name', 'новый', 'color', '#6b7280', 'parentOptionId', null),
    jsonb_build_object('id', 'list-deptcalc-status-awaiting', 'name', 'на утверждении ГИПом', 'color', '#f59e0b', 'parentOptionId', null),
    jsonb_build_object('id', 'list-deptcalc-status-rework', 'name', 'на доработке', 'color', '#f97316', 'parentOptionId', null),
    jsonb_build_object('id', 'list-deptcalc-status-approved', 'name', 'утвержден', 'color', '#22c55e', 'parentOptionId', null)
  );

  v_new_id := (
    select o ->> 'id'
    from jsonb_array_elements(v_options) o
    where public.deptcalc_norm(o ->> 'name') = 'новый'
    limit 1
  );

  for v_field in
    select f
    from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb)) with ordinality as t(f, n)
    order by n
  loop
    if v_field ->> 'id' = v_status_id then
      v_fields := v_fields || jsonb_build_array(
        v_field || jsonb_build_object(
          'listOptions', v_options,
          'listFixed', true,
          'listUseColors', true,
          'showOnCreate', false
        )
      );
    else
      v_fields := v_fields || jsonb_build_array(v_field);
    end if;
  end loop;

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce((select published_version from public.entities where id = v_dept_id), 1) + 1;

  update public.entities
  set definition = v_def,
      published_version = v_next,
      updated_at = now()
  where id = v_dept_id;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_dept_id, v_next, v_def, 'Статусы согласования расчёта отдела')
  on conflict (entity_id, version) do nothing;

  v_dept_field := public.deptcalc_field_by_name(v_dept_id, 'Отдел', 'relation');
  if v_dept_catalog is not null then
    v_dept_name_field := public.deptcalc_field_by_name(v_dept_catalog, 'Название', 'text');
  end if;

  if v_new_id is not null and v_status_id is not null then
    update public.entity_records r
    set field_values = coalesce(r.field_values, '{}'::jsonb) || jsonb_build_object(v_status_id, v_new_id),
        updated_at = now()
    where r.entity_id = v_dept_id
      and coalesce(nullif(btrim(r.field_values ->> v_status_id), ''), '') = ''
      and (
        v_dept_field is null
        or v_dept_name_field is null
        or not exists (
          select 1
          from public.entity_records d
          where d.entity_id = v_dept_catalog
            and d.id = any (public.er_relation_ids(r.field_values ->> (v_dept_field ->> 'id')))
            and public.deptcalc_norm(d.field_values ->> (v_dept_name_field ->> 'id')) = 'гип'
        )
      );
  end if;
end $$;

notify pgrst, 'reload schema';
