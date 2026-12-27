-- SQL kernel full 25-operator condition evaluator (Stream A, A-10).
-- Mirrors src/entities/entity/model/field-value.ts (matchesEntityConditions,
-- matchesEntityCondition, isRecordFieldEmpty, conditionOperandMissing) and
-- src/entities/entity/model/deadline.ts (isEntityDeadlineDone, getEntityDeadlineState).
--
-- Replaces the core er_condition_match stub from er_30_visibility.sql while preserving
-- its 6-argument signature, and exposes er_condition_match_with_source for picker
-- relationFilter conditions (`equalsRecordField` in A-13).
--
-- Depends on:
--   - er_10_formula.sql (er_formula_extract_date, er_formula_lower, er_formula_trim)
--   - er_20_viewer.sql  (er_entity_def, er_entity_fields, er_field_def, er_relation_ids,
--                        er_field_relation_target)
--   - er_30_visibility.sql (er_viewer_identity_ids, er_lookup_target, er_lookup_field_ids)
--   - er_50_cells.sql   (er_parse_decimal, er_parse_days_count, er_parse_period,
--                        er_is_days_count_field, er_cell_relation_label)

-- ---- list options & deadline helpers ----

create or replace function public.er_resolve_list_options(p_field jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_options jsonb;
  v_source_id text;
begin
  if p_field is null then
    return '[]'::jsonb;
  end if;
  v_options := p_field -> 'listOptions';
  if v_options is not null and jsonb_typeof(v_options) = 'array' and jsonb_array_length(v_options) > 0 then
    return v_options;
  end if;
  v_source_id := nullif(btrim(coalesce(p_field ->> 'listSourceFieldId', '')), '');
  if v_source_id is null then
    return '[]'::jsonb;
  end if;
  select f -> 'listOptions'
  into v_options
  from public.entities e,
       lateral jsonb_array_elements(public.er_entity_fields(e.definition)) as f
  where (f ->> 'id') = v_source_id
    and jsonb_typeof(f -> 'listOptions') = 'array'
  limit 1;
  return coalesce(v_options, '[]'::jsonb);
end;
$$;

-- Port of getEntityDeadlineState / isEntityDeadlineDone (deadline.ts:42-92)
-- for `overdue` / `today` condition matching.
create or replace function public.er_deadline_status(
  p_entity_def jsonb,
  p_values jsonb,
  p_field jsonb,
  p_today text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_date text;
  v_cfg jsonb;
  v_done_bool_id text;
  v_done_list_id text;
  v_list_field jsonb;
  v_first_opt_id text;
  v_opt jsonb;
begin
  if p_field is null or coalesce(p_field ->> 'type', '') <> 'datetime' then
    return 'none';
  end if;
  v_date := public.er_formula_extract_date(coalesce(p_values ->> (p_field ->> 'id'), ''));
  if v_date is null then
    return 'none';
  end if;

  v_cfg := p_field -> 'deadline';
  if v_cfg is not null and jsonb_typeof(v_cfg) = 'object' then
    v_done_bool_id := nullif(btrim(coalesce(v_cfg ->> 'doneBooleanFieldId', '')), '');
    if v_done_bool_id is not null and coalesce(p_values ->> v_done_bool_id, '') = 'true' then
      return 'done';
    end if;

    v_done_list_id := nullif(btrim(coalesce(v_cfg ->> 'doneListFieldId', '')), '');
    if v_done_list_id is not null and p_entity_def is not null then
      v_list_field := public.er_field_def(p_entity_def, v_done_list_id);
      if v_list_field is not null and (v_list_field ->> 'type') = 'list' then
        v_first_opt_id := (public.er_relation_ids(p_values ->> v_done_list_id))[1];
        if v_first_opt_id is not null then
          for v_opt in
            select o from jsonb_array_elements(public.er_resolve_list_options(v_list_field)) as o
          loop
            if (v_opt ->> 'id') = v_first_opt_id and coalesce((v_opt ->> 'final')::boolean, false) then
              return 'done';
            end if;
          end loop;
        end if;
      end if;
    end if;
  end if;

  if v_date < p_today then
    return 'overdue';
  end if;
  if v_date = p_today then
    return 'today';
  end if;
  return 'normal';
end;
$$;

-- ---- lookup cell resolution (port of resolveRecordFieldCells, depth <= 4) ----

create or replace function public.er_condition_resolve_cells(
  p_entity_id text,
  p_record_id text,
  p_values jsonb,
  p_field jsonb,
  p_depth int default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target jsonb;
  v_lookup jsonb;
  v_bridge jsonb;
  v_bridge_type text;
  v_target_entity_id text;
  v_target_field jsonb;
  v_bridge_ids text[];
  v_via_field_id text;
  v_bridge_id text;
  v_via_id text;
  v_via_ids text[];
  v_bridge_rec record;
  v_rec record;
  v_out jsonb := '[]'::jsonb;
  v_sub jsonb;
begin
  if p_field is null then
    return v_out;
  end if;

  if coalesce(p_field ->> 'type', '') <> 'lookup' then
    return jsonb_build_array(
      jsonb_build_object(
        'entityId', p_entity_id,
        'recordId', p_record_id,
        'field', p_field,
        'values', coalesce(p_values, '{}'::jsonb)
      )
    );
  end if;

  if p_depth >= 4 then
    return v_out;
  end if;

  v_target := public.er_lookup_target(p_entity_id, p_field, p_depth);
  if v_target is null then
    return v_out;
  end if;

  v_lookup := p_field -> 'lookup';
  v_bridge := v_target -> 'relationField';
  v_bridge_type := coalesce(v_bridge ->> 'type', '');
  v_target_entity_id := v_target ->> 'entityId';
  v_target_field := v_target -> 'field';

  if v_bridge_type in ('relation', 'belonging') then
    v_bridge_ids := public.er_relation_ids(coalesce(p_values, '{}'::jsonb) ->> (v_bridge ->> 'id'));
  elsif v_bridge_type = 'lookup' then
    v_bridge_ids := public.er_lookup_field_ids(p_entity_id, coalesce(p_values, '{}'::jsonb), v_bridge, false, p_depth + 1);
  else
    return v_out;
  end if;

  v_via_field_id := nullif(btrim(coalesce(v_lookup ->> 'viaFieldId', '')), '');

  foreach v_bridge_id in array v_bridge_ids loop
    if v_via_field_id is not null then
      select r.id, r.entity_id, r.field_values
      into v_bridge_rec
      from public.entity_records r
      where r.id = v_bridge_id
      limit 1;
      if not found then
        continue;
      end if;
      v_via_ids := public.er_relation_ids(v_bridge_rec.field_values ->> v_via_field_id);
      foreach v_via_id in array v_via_ids loop
        select r.id, r.entity_id, r.field_values
        into v_rec
        from public.entity_records r
        where r.id = v_via_id and r.entity_id = v_target_entity_id
        limit 1;
        if not found then
          continue;
        end if;
        if (v_target_field ->> 'type') = 'lookup' then
          v_sub := public.er_condition_resolve_cells(
            v_target_entity_id, v_rec.id, v_rec.field_values, v_target_field, p_depth + 1
          );
          v_out := v_out || v_sub;
        else
          v_out := v_out || jsonb_build_array(
            jsonb_build_object(
              'entityId', v_target_entity_id,
              'recordId', v_rec.id,
              'field', v_target_field,
              'values', coalesce(v_rec.field_values, '{}'::jsonb)
            )
          );
        end if;
      end loop;
    else
      select r.id, r.entity_id, r.field_values
      into v_rec
      from public.entity_records r
      where r.id = v_bridge_id and r.entity_id = v_target_entity_id
      limit 1;
      if not found then
        continue;
      end if;
      if (v_target_field ->> 'type') = 'lookup' then
        v_sub := public.er_condition_resolve_cells(
          v_target_entity_id, v_rec.id, v_rec.field_values, v_target_field, p_depth + 1
        );
        v_out := v_out || v_sub;
      else
        v_out := v_out || jsonb_build_array(
          jsonb_build_object(
            'entityId', v_target_entity_id,
            'recordId', v_rec.id,
            'field', v_target_field,
            'values', coalesce(v_rec.field_values, '{}'::jsonb)
          )
        );
      end if;
    end if;
  end loop;

  return v_out;
end;
$$;

-- ---- field id extraction (port of getRecordFieldIds for conditions) ----

create or replace function public.er_collect_relation_group_leaf_ids(p_nodes jsonb)
returns text[]
language plpgsql
immutable
as $$
declare
  v_out text[] := array[]::text[];
  v_node jsonb;
  v_children jsonb;
  v_id text;
  v_sub text[];
  v_el text;
begin
  if p_nodes is null or jsonb_typeof(p_nodes) <> 'array' then
    return v_out;
  end if;
  for v_node in select n from jsonb_array_elements(p_nodes) as n loop
    if jsonb_typeof(v_node) <> 'object' then
      continue;
    end if;
    v_children := v_node -> 'children';
    if v_children is not null and jsonb_typeof(v_children) = 'array' and jsonb_array_length(v_children) > 0 then
      v_sub := public.er_collect_relation_group_leaf_ids(v_children);
      foreach v_el in array v_sub loop
        if v_el <> '' and not (v_el = any(v_out)) then
          v_out := v_out || v_el;
        end if;
      end loop;
    else
      v_id := btrim(coalesce(v_node ->> 'id', ''));
      if v_id <> '' and not (v_id = any(v_out)) then
        v_out := v_out || v_id;
      end if;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.er_condition_field_ids(
  p_entity_id text,
  p_values jsonb,
  p_field jsonb
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text := coalesce(p_field ->> 'type', '');
  v_raw text := coalesce(p_values ->> (p_field ->> 'id'), '');
  v_cells jsonb;
  v_cell jsonb;
  v_cfield jsonb;
  v_cvals jsonb;
  v_nested text[];
  v_out text[] := array[]::text[];
  v_id text;
  v_parsed jsonb;
begin
  if p_field is null then
    return v_out;
  end if;

  if v_type in ('list', 'relation', 'belonging') then
    return public.er_relation_ids(v_raw);
  end if;

  if v_type = 'relationGroups' then
    begin
      v_parsed := nullif(btrim(v_raw), '')::jsonb;
    exception when others then
      v_parsed := null;
    end;
    return public.er_collect_relation_group_leaf_ids(v_parsed);
  end if;

  if v_type = 'lookup' then
    v_cells := public.er_condition_resolve_cells(p_entity_id, null, p_values, p_field, 0);
    for v_cell in select c from jsonb_array_elements(v_cells) as c loop
      v_cfield := v_cell -> 'field';
      v_cvals := v_cell -> 'values';
      v_nested := public.er_condition_field_ids(v_cell ->> 'entityId', v_cvals, v_cfield);
      if cardinality(v_nested) > 0 then
        foreach v_id in array v_nested loop
          if v_id <> '' and not (v_id = any(v_out)) then
            v_out := v_out || v_id;
          end if;
        end loop;
      elsif (v_cell ->> 'entityId') <> p_entity_id
            and nullif(btrim(coalesce(v_cell ->> 'recordId', '')), '') is not null then
        v_id := btrim(v_cell ->> 'recordId');
        if not (v_id = any(v_out)) then
          v_out := v_out || v_id;
        end if;
      end if;
    end loop;
    return v_out;
  end if;

  return v_out;
end;
$$;

-- ---- display text & emptiness helpers (port of formatRecordFieldValue + isRecordFieldEmpty) ----

create or replace function public.er_format_iso_date_ru(p_iso text)
returns text
language sql
immutable
as $$
  select case
    when p_iso is not null and p_iso ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' then
      substr(p_iso, 9, 2) || '.' || substr(p_iso, 6, 2) || '.' || substr(p_iso, 1, 4)
    else null
  end;
$$;

create or replace function public.er_condition_field_display(
  p_entity_id text,
  p_entity_def jsonb,
  p_values jsonb,
  p_field jsonb
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text := coalesce(p_field ->> 'type', '');
  v_raw text := coalesce(p_values ->> (p_field ->> 'id'), '');
  v_trim text := public.er_formula_trim(v_raw);
  v_ids text[];
  v_id text;
  v_opts jsonb;
  v_opt jsonb;
  v_parts text[] := array[]::text[];
  v_label text;
  v_period jsonb;
  v_date text;
  v_cells jsonb;
  v_cell jsonb;
  v_cdisp text;
  v_plain text;
  v_json jsonb;
  v_days int;
begin
  if p_field is null then
    return '—';
  end if;

  if v_type = 'lookup' then
    v_cells := public.er_condition_resolve_cells(p_entity_id, null, p_values, p_field, 0);
    for v_cell in select c from jsonb_array_elements(v_cells) as c loop
      v_cdisp := public.er_condition_field_display(
        v_cell ->> 'entityId',
        public.er_entity_def(v_cell ->> 'entityId'),
        v_cell -> 'values',
        v_cell -> 'field'
      );
      if v_cdisp is not null and v_cdisp <> '' and v_cdisp <> '—' then
        v_parts := v_parts || v_cdisp;
      end if;
    end loop;
    if cardinality(v_parts) > 0 then
      return array_to_string(v_parts, ', ');
    end if;
    return '—';
  end if;

  if v_type = 'list' then
    v_ids := public.er_relation_ids(v_raw);
    if cardinality(v_ids) = 0 then
      return '—';
    end if;
    v_opts := public.er_resolve_list_options(p_field);
    foreach v_id in array v_ids loop
      if v_id like '__other__:%' then
        v_label := nullif(btrim(substr(v_id, 11)), '');
        v_parts := v_parts || coalesce(v_label, 'Другое');
      else
        v_label := null;
        for v_opt in select o from jsonb_array_elements(v_opts) as o loop
          if (v_opt ->> 'id') = v_id then
            v_label := nullif(v_opt ->> 'name', '');
            exit;
          end if;
        end loop;
        if v_label is not null then
          v_parts := v_parts || v_label;
        end if;
      end if;
    end loop;
    if cardinality(v_parts) > 0 then
      return array_to_string(v_parts, ', ');
    end if;
    return '—';
  end if;

  if v_type in ('relation', 'belonging') then
    v_ids := public.er_relation_ids(v_raw);
    if cardinality(v_ids) = 0 then
      return '—';
    end if;
    foreach v_id in array v_ids loop
      v_label := public.er_cell_relation_label(p_field, v_id);
      if v_label is not null and v_label <> '' then
        v_parts := v_parts || v_label;
      end if;
    end loop;
    if cardinality(v_parts) > 0 then
      return array_to_string(v_parts, ', ');
    end if;
    return '—';
  end if;

  if v_type = 'boolean' then
    if v_trim = 'true' then return 'Да'; end if;
    if v_trim = 'false' then return 'Нет'; end if;
    return '—';
  end if;

  if v_type = 'datetime' then
    if v_trim = '' then return '—'; end if;
    v_period := public.er_parse_period(v_trim);
    if v_period is not null then
      return public.er_format_iso_date_ru(v_period ->> 'start')
        || ' — '
        || public.er_format_iso_date_ru(v_period ->> 'end');
    end if;
    v_date := public.er_formula_extract_date(v_trim);
    if v_date is not null then
      return public.er_format_iso_date_ru(v_date);
    end if;
    return '—';
  end if;

  if v_type = 'period' then
    v_period := public.er_parse_period(v_trim);
    if v_period is not null then
      return public.er_format_iso_date_ru(v_period ->> 'start')
        || ' — '
        || public.er_format_iso_date_ru(v_period ->> 'end');
    end if;
    return '—';
  end if;

  if v_type = 'daysCount' then
    v_days := public.er_parse_days_count(v_trim);
    if v_days is null then return '—'; end if;
    return v_days::text;
  end if;

  if v_type = 'file' then
    if v_trim = '' then return '—'; end if;
    begin
      v_json := v_trim::jsonb;
      if jsonb_typeof(v_json) = 'array' and jsonb_array_length(v_json) > 0 then
        return v_trim;
      elsif jsonb_typeof(v_json) = 'object' and (v_json ? 'path' or v_json ? 'name' or v_json ? 'entries') then
        if jsonb_typeof(v_json -> 'entries') = 'array' and jsonb_array_length(v_json -> 'entries') = 0 then
          return '—';
        end if;
        return v_trim;
      end if;
    exception when others then
      return '—';
    end;
    return '—';
  end if;

  if v_type = 'textarea' then
    if v_trim = '' then return '—'; end if;
    v_plain := public.er_formula_trim(regexp_replace(v_trim, '<[^>]+>', '', 'g'));
    return case when v_plain <> '' then v_plain else '—' end;
  end if;

  if v_type = 'formula' then
    if v_trim = '' then return '—'; end if;
    v_date := public.er_formula_extract_date(v_trim);
    if v_date is not null then
      return public.er_format_iso_date_ru(v_date);
    end if;
    return v_trim;
  end if;

  return case when v_trim <> '' then v_trim else '—' end;
end;
$$;

create or replace function public.er_condition_field_empty(
  p_entity_id text,
  p_entity_def jsonb,
  p_values jsonb,
  p_field jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text := coalesce(p_field ->> 'type', '');
  v_raw text := coalesce(p_values ->> (p_field ->> 'id'), '');
  v_trim text := public.er_formula_trim(v_raw);
  v_json jsonb;
  v_num float8;
  v_days int;
  v_disp text;
begin
  if p_field is null then
    return true;
  end if;

  if v_type in ('list', 'relation', 'belonging') then
    return cardinality(public.er_relation_ids(v_raw)) = 0;
  end if;

  if v_type = 'daysCount' then
    return public.er_parse_days_count(v_raw) is null;
  end if;

  if v_type in ('number', 'numberSum', 'rollup', 'timeHours', 'relatedTimeHours') then
    if v_type = 'number' and (public.er_is_days_count_field(p_field) or left(v_trim, 1) = '{') then
      v_days := public.er_parse_days_count(v_raw);
      if v_days is not null then
        return false;
      end if;
    end if;
    v_num := public.er_parse_decimal(v_raw);
    return v_num is null;
  end if;

  if v_type = 'formula' then
    if public.er_is_formula_date_field(p_field) then
      return public.er_formula_extract_date(v_raw) is null;
    end if;
    v_num := public.er_parse_decimal(v_raw);
    if v_num is not null then
      return false;
    end if;
    return public.er_formula_extract_date(v_raw) is null;
  end if;

  if v_type = 'period' then
    return public.er_parse_period(v_raw) is null;
  end if;

  if v_type in ('dependencies', 'relationGroups') then
    if v_trim = '' then
      return true;
    end if;
    begin
      v_json := v_trim::jsonb;
      return jsonb_typeof(v_json) <> 'array' or jsonb_array_length(v_json) = 0;
    exception when others then
      return true;
    end;
  end if;

  if v_type = 'lookup' then
    if cardinality(public.er_condition_field_ids(p_entity_id, p_values, p_field)) > 0 then
      return false;
    end if;
    v_disp := public.er_condition_field_display(p_entity_id, p_entity_def, p_values, p_field);
    return v_disp is null or v_disp = '' or v_disp = '—';
  end if;

  v_disp := public.er_condition_field_display(p_entity_id, p_entity_def, p_values, p_field);
  return v_disp is null or v_disp = '' or v_disp = '—';
end;
$$;

-- ---- full 25-operator evaluator ----

create or replace function public.er_condition_match_with_source(
  p_conditions jsonb,
  p_values jsonb,
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_missing_field_fails boolean default false,
  p_source_entity_id text default null,
  p_source_values jsonb default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_viewer_ids text[];
  v_today text;
  v_cond jsonb;
  v_field_id text;
  v_field jsonb;
  v_op text;
  v_raw text;
  v_scalar text;
  v_wanted text[];
  v_ids text[];
  v_is_name boolean;
  v_cells jsonb;
  v_cell jsonb;
  v_cfield jsonb;
  v_cvals jsonb;
  v_cdef jsonb;
  v_hit boolean;
  v_user_def jsonb;
  v_user_vals jsonb;
  v_user_field jsonb;
  v_user_ids text[];
  v_src_def jsonb;
  v_src_field jsonb;
  v_src_ids text[];
  v_num float8;
  v_op_num float8;
  v_op_date text;
  v_cdate text;
  v_days int;
  v_limit_date text;
  v_first_opt_id text;
  v_opts jsonb;
  v_opt jsonb;
  v_u_rec record;
  v_role_id text;
  v_id text;
  v_disp text;
  v_needle text;
  v_days_val int;
begin
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'array' or jsonb_array_length(p_conditions) = 0 then
    return true;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  v_viewer_ids := public.er_viewer_identity_ids(p_viewer);
  v_today := coalesce(
    nullif(btrim(coalesce(p_viewer ->> 'today', '')), ''),
    to_char((now() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD')
  );

  for v_cond in
    select c from jsonb_array_elements(p_conditions) as c
  loop
    v_field_id := btrim(coalesce(v_cond ->> 'fieldId', ''));
    v_op := coalesce(v_cond ->> 'operator', '');
    v_scalar := btrim(coalesce(v_cond ->> 'value', ''));

    select coalesce(array_agg(btrim(el)) filter (where btrim(el) <> ''), array[]::text[])
    into v_wanted
    from jsonb_array_elements_text(
      case when jsonb_typeof(v_cond -> 'values') = 'array' then v_cond -> 'values' else '[]'::jsonb end
    ) as el;

    v_field := case when v_def is not null then public.er_field_def(v_def, v_field_id) else null end;
    if v_field is null then
      if p_missing_field_fails then
        return false;
      end if;
      continue;
    end if;

    -- conditionOperandMissing (field-value.ts:2535-2561)
    if p_missing_field_fails then
      if v_op in ('in', 'notIn', 'userRoleIn', 'userRoleNotIn') and cardinality(v_wanted) = 0 then
        return false;
      elsif v_op in (
        'equalsCurrentUserField', 'notEqualsCurrentUserField', 'equalsRecordField',
        'gt', 'lt', 'eq', 'on', 'before', 'after', 'contains', 'withinDays'
      ) and v_scalar = '' then
        return false;
      elsif v_field_id = '' then
        return false;
      end if;
    end if;

    v_raw := coalesce(v_vals ->> v_field_id, '');
    v_is_name := coalesce((v_field ->> 'locked')::boolean, false);

    -- 1-2. empty / notEmpty
    if v_op = 'empty' then
      if not public.er_condition_field_empty(p_entity_id, v_def, v_vals, v_field) then
        return false;
      end if;
    elsif v_op = 'notEmpty' then
      if public.er_condition_field_empty(p_entity_id, v_def, v_vals, v_field) then
        return false;
      end if;

    -- 3-4. in / notIn
    elsif v_op in ('in', 'notIn') then
      if v_is_name and p_record_id is not null then
        v_ids := array[p_record_id];
      else
        v_ids := public.er_condition_field_ids(p_entity_id, v_vals, v_field);
        select coalesce(array_agg(case when x like '__other__:%' then '__other__' else x end), array[]::text[])
        into v_ids
        from unnest(v_ids) as x;
      end if;
      v_hit := v_ids && v_wanted;
      if (v_op = 'in' and not v_hit) or (v_op = 'notIn' and v_hit) then
        return false;
      end if;

    -- 5-7. final / notFinal / problem (checks first list option of each resolved cell)
    elsif v_op in ('final', 'notFinal', 'problem') then
      v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
      v_hit := false;
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        v_cfield := v_cell -> 'field';
        if coalesce(v_cfield ->> 'type', '') <> 'list' then
          continue;
        end if;
        v_first_opt_id := (public.er_relation_ids((v_cell -> 'values') ->> (v_cfield ->> 'id')))[1];
        if v_first_opt_id is null then
          continue;
        end if;
        v_opts := public.er_resolve_list_options(v_cfield);
        for v_opt in select o from jsonb_array_elements(v_opts) as o loop
          if (v_opt ->> 'id') = v_first_opt_id then
            if (v_op in ('final', 'notFinal') and coalesce((v_opt ->> 'final')::boolean, false))
               or (v_op = 'problem' and coalesce((v_opt ->> 'problem')::boolean, false)) then
              v_hit := true;
            end if;
            exit;
          end if;
        end loop;
        if v_hit then exit; end if;
      end loop;
      if (v_op in ('final', 'problem') and not v_hit) or (v_op = 'notFinal' and v_hit) then
        return false;
      end if;

    -- 8. isCurrentUser
    elsif v_op = 'isCurrentUser' then
      if cardinality(v_viewer_ids) = 0 then
        return false;
      end if;
      v_ids := public.er_condition_field_ids(p_entity_id, v_vals, v_field);
      if not (v_ids && v_viewer_ids) then
        return false;
      end if;

    -- 9-10. equalsCurrentUserField / notEqualsCurrentUserField
    elsif v_op in ('equalsCurrentUserField', 'notEqualsCurrentUserField') then
      v_user_vals := p_viewer -> 'profile' -> 'values';
      v_user_def := public.er_entity_def('entity-system-users');
      v_user_field := case when v_user_def is not null then public.er_field_def(v_user_def, v_scalar) else null end;
      if v_user_vals is null or jsonb_typeof(v_user_vals) <> 'object' or v_user_field is null then
        if v_op = 'equalsCurrentUserField' then
          return false;
        end if;
      else
        v_user_ids := public.er_condition_field_ids('entity-system-users', v_user_vals, v_user_field);
        if v_is_name and p_record_id is not null then
          v_ids := array[p_record_id];
        else
          v_ids := public.er_condition_field_ids(p_entity_id, v_vals, v_field);
        end if;
        v_hit := v_ids && v_user_ids;
        if (v_op = 'equalsCurrentUserField' and not v_hit)
           or (v_op = 'notEqualsCurrentUserField' and v_hit) then
          return false;
        end if;
      end if;

    -- 11-12. userRoleIn / userRoleNotIn
    elsif v_op in ('userRoleIn', 'userRoleNotIn') then
      if cardinality(v_wanted) = 0 then
        if v_op = 'userRoleIn' then
          return false;
        end if;
      else
        if v_is_name and p_record_id is not null then
          v_ids := array[p_record_id];
        else
          v_ids := public.er_condition_field_ids(p_entity_id, v_vals, v_field);
        end if;
        v_hit := false;
        foreach v_id in array v_ids loop
          select r.field_values into v_u_rec
          from public.entity_records r
          where r.id = v_id
          limit 1;
          if found then
            v_role_id := (public.er_relation_ids(v_u_rec.field_values ->> 'field-system-users-role'))[1];
            if v_role_id is not null and v_role_id = any(v_wanted) then
              v_hit := true;
              exit;
            end if;
          end if;
        end loop;
        if (v_op = 'userRoleIn' and not v_hit) or (v_op = 'userRoleNotIn' and v_hit) then
          return false;
        end if;
      end if;

    -- 13. equalsRecordField (picker relationFilter against source form/host record)
    elsif v_op = 'equalsRecordField' then
      if p_source_entity_id is not null and p_source_values is not null then
        v_src_def := public.er_entity_def(p_source_entity_id);
        v_src_field := case when v_src_def is not null then public.er_field_def(v_src_def, v_scalar) else null end;
        if v_src_field is not null then
          v_src_ids := public.er_condition_field_ids(p_source_entity_id, p_source_values, v_src_field);
          -- Source empty -> no constraint yet (field-value.ts:2676).
          if cardinality(v_src_ids) > 0 then
            v_ids := public.er_condition_field_ids(p_entity_id, v_vals, v_field);
            if not (v_ids && v_src_ids) then
              return false;
            end if;
          end if;
        end if;
      end if;

    -- 14-15. true / false
    elsif v_op in ('true', 'false') then
      v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
      v_hit := false;
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        v_cfield := v_cell -> 'field';
        if coalesce((v_cell -> 'values') ->> (v_cfield ->> 'id'), '') = 'true' then
          v_hit := true;
          exit;
        end if;
      end loop;
      if (v_op = 'true' and not v_hit) or (v_op = 'false' and v_hit) then
        return false;
      end if;

    -- 16-18. gt / lt / eq (eq tolerance 0.005)
    elsif v_op in ('gt', 'lt', 'eq') then
      v_op_num := public.er_parse_decimal(v_scalar);
      if v_op_num is null then
        return false;
      end if;
      if (v_field ->> 'type') = 'daysCount'
         or (
           (v_field ->> 'type') in ('number', 'text')
           and (public.er_is_days_count_field(v_field) or left(public.er_formula_trim(v_raw), 1) = '{')
         ) then
        v_days_val := public.er_parse_days_count(v_raw);
        v_num := case when v_days_val is not null then v_days_val::float8 else public.er_parse_decimal(v_raw) end;
      elsif (v_field ->> 'type') = 'lookup' then
        v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
        v_num := null;
        for v_cell in select c from jsonb_array_elements(v_cells) as c loop
          v_cfield := v_cell -> 'field';
          v_cvals := v_cell -> 'values';
          if public.er_parse_decimal(v_cvals ->> (v_cfield ->> 'id')) is not null then
            v_num := coalesce(v_num, 0) + public.er_parse_decimal(v_cvals ->> (v_cfield ->> 'id'));
          end if;
        end loop;
      else
        v_num := public.er_parse_decimal(v_raw);
      end if;
      if v_num is null then
        return false;
      end if;
      if (v_op = 'gt' and not (v_num > v_op_num))
         or (v_op = 'lt' and not (v_num < v_op_num))
         or (v_op = 'eq' and not (abs(v_num - v_op_num) < 0.005)) then
        return false;
      end if;

    -- 19-20. overdue / today (via getEntityDeadlineState)
    elsif v_op in ('overdue', 'today') then
      v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
      v_hit := false;
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        v_cfield := v_cell -> 'field';
        if coalesce(v_cfield ->> 'type', '') <> 'datetime' then
          continue;
        end if;
        v_cdef := case
          when (v_cell ->> 'entityId') = p_entity_id then v_def
          else public.er_entity_def(v_cell ->> 'entityId')
        end;
        if public.er_deadline_status(v_cdef, v_cell -> 'values', v_cfield, v_today) = v_op then
          v_hit := true;
          exit;
        end if;
      end loop;
      if not v_hit then
        return false;
      end if;

    -- 21-23. on / before / after
    elsif v_op in ('on', 'before', 'after') then
      v_op_date := public.er_formula_extract_date(v_scalar);
      if v_op_date is null then
        return false;
      end if;
      v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
      v_hit := false;
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        v_cfield := v_cell -> 'field';
        v_cdate := public.er_formula_extract_date((v_cell -> 'values') ->> (v_cfield ->> 'id'));
        if v_cdate is null then
          continue;
        end if;
        if (v_op = 'on' and v_cdate = v_op_date)
           or (v_op = 'before' and v_cdate < v_op_date)
           or (v_op = 'after' and v_cdate > v_op_date) then
          v_hit := true;
          exit;
        end if;
      end loop;
      if not v_hit then
        return false;
      end if;

    -- 24. withinDays (today .. today + max(0, round(days)))
    elsif v_op = 'withinDays' then
      v_days := greatest(0, round(coalesce(public.er_parse_decimal(v_scalar), 0))::int);
      v_limit_date := to_char(v_today::date + v_days, 'YYYY-MM-DD');
      v_cells := public.er_condition_resolve_cells(p_entity_id, p_record_id, v_vals, v_field, 0);
      v_hit := false;
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        v_cfield := v_cell -> 'field';
        v_cdate := public.er_formula_extract_date((v_cell -> 'values') ->> (v_cfield ->> 'id'));
        if v_cdate is not null and v_cdate >= v_today and v_cdate <= v_limit_date then
          v_hit := true;
          exit;
        end if;
      end loop;
      if not v_hit then
        return false;
      end if;

    -- 25. contains (case-insensitive substring over formatted display value)
    elsif v_op = 'contains' then
      v_needle := public.er_formula_lower(v_scalar);
      if v_needle <> '' then
        v_disp := public.er_condition_field_display(p_entity_id, v_def, v_vals, v_field);
        if position(v_needle in public.er_formula_lower(coalesce(v_disp, ''))) = 0 then
          return false;
        end if;
      end if;
    end if;
  end loop;

  return true;
end;
$$;

-- 6-argument overload used by er_30_visibility.sql and non-picker callers.
create or replace function public.er_condition_match(
  p_conditions jsonb,
  p_values jsonb,
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_missing_field_fails boolean default false
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.er_condition_match_with_source(
    p_conditions,
    p_values,
    p_viewer,
    p_entity_id,
    p_record_id,
    p_missing_field_fails,
    null,
    null
  );
$$;

notify pgrst, 'reload schema';
