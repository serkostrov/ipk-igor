-- Комплекты строки расчёта отдела ограничены листом шаблона этого отдела.
-- Сущности и поля ищутся по именам, без литералов id.

create or replace function public.deptcalc_kit_codes(p_raw text)
returns text[]
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_raw, ''));
  v_json jsonb;
  v_item text;
  v_out text[] := '{}';
begin
  if v_raw = '' then
    return v_out;
  end if;
  if left(v_raw, 1) = '[' then
    begin
      v_json := v_raw::jsonb;
    exception when others then
      v_json := null;
    end;
    if jsonb_typeof(v_json) = 'array' then
      for v_item in
        select btrim(value)
        from jsonb_array_elements_text(v_json) as t(value)
      loop
        if v_item <> '' and not v_item = any (v_out) then
          v_out := v_out || v_item;
        end if;
      end loop;
      return v_out;
    end if;
  end if;
  foreach v_item in array regexp_split_to_array(v_raw, '\s*,\s*')
  loop
    v_item := btrim(v_item);
    if v_item <> '' and not v_item = any (v_out) then
      v_out := v_out || v_item;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.deptcalc_relation_id(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_raw, ''));
  v_json jsonb;
begin
  if v_raw = '' then
    return null;
  end if;
  if left(v_raw, 1) = '[' then
    begin
      v_json := v_raw::jsonb;
      if jsonb_typeof(v_json) = 'array' then
        return nullif(btrim(v_json ->> 0), '');
      end if;
    exception when others then
      return null;
    end;
  end if;
  return v_raw;
end;
$$;

create or replace function public.deptcalc_schedule_department_code(p_label text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_label text := public.deptcalc_norm(p_label);
  v_stripped text;
  v_config jsonb;
  v_dept jsonb;
  v_alias text;
  v_sheet jsonb;
begin
  if v_label = '' then
    return null;
  end if;
  if v_label like 'отдел %' then
    v_stripped := btrim(substr(v_label, 7));
  else
    v_stripped := v_label;
  end if;

  select config into v_config
  from public.schedule_settings
  where id = 'default';
  if v_config is null then
    return null;
  end if;

  for v_dept in
    select value from jsonb_array_elements(coalesce(v_config -> 'departments', '[]'::jsonb))
  loop
    if public.deptcalc_norm(v_dept ->> 'code') in (v_label, v_stripped)
      or public.deptcalc_norm(v_dept ->> 'name') in (v_label, v_stripped)
    then
      return v_dept ->> 'code';
    end if;
    for v_alias in
      select public.deptcalc_norm(value)
      from jsonb_array_elements_text(coalesce(v_dept -> 'aliases', '[]'::jsonb))
    loop
      if v_alias in (v_label, v_stripped) then
        return v_dept ->> 'code';
      end if;
    end loop;
  end loop;

  -- Имена справочника «Отдел», которых нет среди кодов графика.
  if v_stripped in ('то') then
    return 'ТО(НК)';
  end if;
  if v_stripped in ('отдел генеральных планов', 'генеральных планов')
    or v_label = 'отдел генеральных планов'
  then
    return 'ГП';
  end if;

  for v_sheet in
    select value from jsonb_array_elements(coalesce(v_config -> 'templateSheets', '[]'::jsonb))
  loop
    if public.deptcalc_norm(v_sheet ->> 'departmentCode') in (v_label, v_stripped)
      or public.deptcalc_norm(v_sheet ->> 'sheet') in (v_label, v_stripped)
    then
      return coalesce(nullif(v_sheet ->> 'departmentCode', ''), v_sheet ->> 'sheet');
    end if;
  end loop;
  return null;
end;
$$;

create or replace function public.deptcalc_department_kit_codes(p_department_code text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb;
  v_sheet jsonb;
  v_kit text;
  v_out text[] := '{}';
  v_code text := public.deptcalc_norm(p_department_code);
begin
  if v_code = '' then
    return v_out;
  end if;
  select config into v_config
  from public.schedule_settings
  where id = 'default';
  for v_sheet in
    select value from jsonb_array_elements(coalesce(v_config -> 'templateSheets', '[]'::jsonb))
  loop
    if public.deptcalc_norm(v_sheet ->> 'departmentCode') = v_code
      or public.deptcalc_norm(v_sheet ->> 'sheet') = v_code
      or public.deptcalc_schedule_department_code(v_sheet ->> 'departmentCode') = p_department_code
    then
      for v_kit in
        select btrim(value)
        from jsonb_array_elements_text(coalesce(v_sheet -> 'kits', '[]'::jsonb))
      loop
        if v_kit <> '' and not v_kit = any (v_out) then
          v_out := v_out || v_kit;
        end if;
      end loop;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.deptcalc_line_kits_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line_id text := public.deptcalc_line_entity_id();
  v_calc_id text := public.deptcalc_resolve_bindings() ->> 'entityId';
  v_dept_entity text := public.deptcalc_resolve_bindings() ->> 'departmentsEntityId';
  v_parent_field text;
  v_kits_field text;
  v_calc_dept_field text;
  v_dept_name_field text;
  v_parent_id text;
  v_dept_id text;
  v_dept_name text;
  v_code text;
  v_allowed text[];
  v_selected text[];
  v_kit text;
begin
  if v_line_id is null or new.entity_id is distinct from v_line_id then
    return new;
  end if;
  if tg_op = 'UPDATE'
    and new.field_values -> (public.deptcalc_field_by_name(v_line_id, 'Комплекты', 'list') ->> 'id')
      is not distinct from old.field_values -> (public.deptcalc_field_by_name(v_line_id, 'Комплекты', 'list') ->> 'id')
    and new.field_values -> (public.deptcalc_field_by_name(v_line_id, 'Расчёты отделов', 'relation') ->> 'id')
      is not distinct from old.field_values -> (public.deptcalc_field_by_name(v_line_id, 'Расчёты отделов', 'relation') ->> 'id')
  then
    return new;
  end if;

  v_kits_field := public.deptcalc_field_by_name(v_line_id, 'Комплекты', 'list') ->> 'id';
  v_parent_field := public.deptcalc_field_by_name(v_line_id, 'Расчёты отделов', 'relation') ->> 'id';
  if v_kits_field is null or v_parent_field is null or v_calc_id is null then
    return new;
  end if;

  v_selected := public.deptcalc_kit_codes(new.field_values ->> v_kits_field);
  v_parent_id := public.deptcalc_relation_id(new.field_values ->> v_parent_field);
  if v_parent_id is null then
    if coalesce(array_length(v_selected, 1), 0) > 0 then
      raise exception 'Нельзя выбрать комплекты без расчёта отдела';
    end if;
    return new;
  end if;

  v_calc_dept_field := public.deptcalc_field_by_name(v_calc_id, 'Отдел', 'relation') ->> 'id';
  select public.deptcalc_relation_id(field_values ->> v_calc_dept_field)
    into v_dept_id
  from public.entity_records
  where id = v_parent_id
    and entity_id = v_calc_id;

  v_dept_name_field := public.deptcalc_field_by_name(v_dept_entity, 'Название', 'text') ->> 'id';
  select field_values ->> v_dept_name_field
    into v_dept_name
  from public.entity_records
  where id = v_dept_id;

  v_code := public.deptcalc_schedule_department_code(v_dept_name);
  if v_code is null then
    if coalesce(array_length(v_selected, 1), 0) > 0 then
      raise exception 'Выберите комплекты только своего отдела';
    end if;
    return new;
  end if;

  v_allowed := public.deptcalc_department_kit_codes(v_code);
  foreach v_kit in array v_selected
  loop
    if not v_kit = any (v_allowed) then
      raise exception 'Выберите комплекты только своего отдела';
    end if;
  end loop;
  if coalesce(array_length(v_allowed, 1), 0) > 0
    and coalesce(array_length(v_selected, 1), 0) = 0
  then
    raise exception 'Выберите хотя бы один комплект';
  end if;
  return new;
end;
$$;

drop trigger if exists deptcalc_line_kits_guard on public.entity_records;
create trigger deptcalc_line_kits_guard
before insert or update of field_values on public.entity_records
for each row
execute function public.deptcalc_line_kits_guard();
