-- Text formula cells, datetime stamps for DURATION, and the «Время до публикации» field.

create or replace function public.er_is_formula_text_field(p_field jsonb)
returns boolean
language sql
immutable
as $$
  select p_field is not null
    and (p_field ->> 'type') = 'formula'
    and coalesce(p_field -> 'formula' ->> 'resultType', '') = 'text';
$$;

create or replace function public.er_formula_operand(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field_id text,
  p_stack text[],
  p_keep_time boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_live_def jsonb;
  v_schema_def jsonb;
  v_field jsonb;
  v_raw text;
begin
  if not coalesce(p_keep_time, false) then
    return public.er_cell(p_viewer, p_record, p_field_id, p_stack);
  end if;
  v_live_def := public.er_entity_def(p_record.entity_id);
  v_schema_def := public.er_schema_for_record(p_record.entity_id, p_record.schema_version);
  v_field := public.er_record_field_def(v_schema_def, v_live_def, p_field_id);
  if coalesce(v_field ->> 'type', '') = 'datetime' then
    v_raw := public.er_formula_trim(coalesce(p_record.field_values ->> p_field_id, ''));
    if v_raw = '' then
      return 'null'::jsonb;
    end if;
    return to_jsonb(v_raw);
  end if;
  return public.er_cell(p_viewer, p_record, p_field_id, p_stack);
end;
$$;

create or replace function public.er_cell(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field_id text,
  p_stack text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_key text := p_record.id || ':' || p_field_id;
  v_next_stack text[];
  v_live_def jsonb;
  v_schema_def jsonb;
  v_field jsonb;
  v_type text;
  v_raw text;
  v_today text;
  v_expr text;
  v_parsed jsonb;
  v_operands jsonb := '{}'::jsonb;
  v_ref_id text;
  v_live jsonb;
  v_live_kind text;
  v_date text;
  v_manual_num float8;
  v_stored_num float8;
  v_stored_date text;
  v_sum_ids text[] := array[]::text[];
  v_sum_id text;
  v_has_any boolean := false;
  v_sum numeric := 0;
  v_part float8;
  v_days int;
  v_period jsonb;
  v_trimmed text;
  v_keep_time boolean := false;
begin
  if p_field_id is null or btrim(p_field_id) = '' then
    return 'null'::jsonb;
  end if;

  if v_key = any(p_stack) then
    return 'null'::jsonb;
  end if;
  v_next_stack := p_stack || v_key;

  v_live_def := public.er_entity_def(p_record.entity_id);
  v_schema_def := public.er_schema_for_record(p_record.entity_id, p_record.schema_version);
  v_field := public.er_record_field_def(v_schema_def, v_live_def, p_field_id);
  if v_field is null then
    return 'null'::jsonb;
  end if;

  v_type := coalesce(v_field ->> 'type', '');
  v_raw := coalesce(p_record.field_values ->> p_field_id, '');
  v_today := coalesce(
    nullif(btrim(coalesce(p_viewer ->> 'today', '')), ''),
    to_char((now() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD')
  );

  -- 1. Formula
  if v_type = 'formula' then
    v_expr := coalesce(v_field -> 'formula' ->> 'expression', '');
    v_keep_time := public.er_formula_uses_duration(v_expr);

    if public.er_is_formula_date_field(v_field) then
      if btrim(v_expr) <> '' then
        v_parsed := public.er_formula_parse(v_expr);
        if (v_parsed ->> 'ok')::boolean is true then
          for v_ref_id in
            select jsonb_array_elements_text(coalesce(v_parsed -> 'refs', '[]'::jsonb))
          loop
            v_operands := v_operands || jsonb_build_object(
              v_ref_id,
              public.er_formula_operand(p_viewer, p_record, v_ref_id, v_next_stack, v_keep_time)
            );
          end loop;
          v_live := public.er_formula_cell_value(v_expr, v_operands, v_today);
          if public.er_formula_kind(v_live) = 'string' then
            v_date := public.er_formula_extract_date(v_live #>> '{}');
            if v_date is not null then
              return to_jsonb(v_date);
            end if;
          end if;
        end if;
      end if;
      v_stored_date := public.er_formula_extract_date(v_raw);
      if v_stored_date is not null then
        return to_jsonb(v_stored_date);
      end if;
      return 'null'::jsonb;
    end if;


    if public.er_is_formula_text_field(v_field) then
      v_live := 'null'::jsonb;
      if btrim(v_expr) <> '' then
        v_parsed := public.er_formula_parse(v_expr);
        if (v_parsed ->> 'ok')::boolean is true then
          for v_ref_id in
            select jsonb_array_elements_text(coalesce(v_parsed -> 'refs', '[]'::jsonb))
          loop
            v_operands := v_operands || jsonb_build_object(
              v_ref_id,
              public.er_formula_operand(p_viewer, p_record, v_ref_id, v_next_stack, v_keep_time)
            );
          end loop;
          v_live := public.er_formula_cell_value(v_expr, v_operands, v_today);
        end if;
      end if;
      if public.er_formula_kind(v_live) = 'string' then
        v_trimmed := public.er_formula_trim(v_live #>> '{}');
        if v_trimmed <> '' then
          return to_jsonb(v_trimmed);
        end if;
      end if;
      return 'null'::jsonb;
    end if;

    -- Non-date formula: manual number override wins when allowManualInput is enabled.
    if public.er_is_manual_input_enabled(v_field) then
      v_manual_num := public.er_parse_decimal(v_raw);
      if v_manual_num is not null then
        return public.er_formula_finite(v_manual_num);
      end if;
    end if;

    v_live := 'null'::jsonb;
    if btrim(v_expr) <> '' then
      v_parsed := public.er_formula_parse(v_expr);
      if (v_parsed ->> 'ok')::boolean is true then
        for v_ref_id in
          select jsonb_array_elements_text(coalesce(v_parsed -> 'refs', '[]'::jsonb))
        loop
          v_operands := v_operands || jsonb_build_object(
            v_ref_id,
            public.er_formula_operand(p_viewer, p_record, v_ref_id, v_next_stack, v_keep_time)
          );
        end loop;
        v_live := public.er_formula_cell_value(v_expr, v_operands, v_today);
      end if;
    end if;

    v_live_kind := public.er_formula_kind(v_live);

    if v_live_kind = 'string' then
      v_date := public.er_formula_extract_date(v_live #>> '{}');
      if v_date is not null then
        return to_jsonb(v_date);
      end if;
    elsif v_live_kind = 'boolean' then
      return case when (v_live #>> '{}') = 'true' then '1'::jsonb else '0'::jsonb end;
    elsif v_live_kind = 'number' then
      if public.er_formula_active_sources_incomplete(
        p_viewer, p_record, v_schema_def, v_live_def, v_expr, v_operands, v_today, 0, v_next_stack
      ) then
        v_stored_num := public.er_parse_decimal(v_raw);
        if v_stored_num is not null then
          return public.er_formula_finite(v_stored_num);
        end if;
        v_stored_date := public.er_formula_extract_date(v_raw);
        if v_stored_date is not null then
          return to_jsonb(v_stored_date);
        end if;
        return 'null'::jsonb;
      end if;
      return v_live;
    end if;

    -- Fallback to stored number or ISO date when live formula returned null / non-date string.
    v_stored_num := public.er_parse_decimal(v_raw);
    if v_stored_num is not null then
      return public.er_formula_finite(v_stored_num);
    end if;
    v_stored_date := public.er_formula_extract_date(v_raw);
    if v_stored_date is not null then
      return to_jsonb(v_stored_date);
    end if;
    return 'null'::jsonb;
  end if;

  -- 2. numberSum (port of field-value.ts:1429-1439 + field.ts:1081-1084)
  if v_type = 'numberSum' then
    if jsonb_typeof(v_field -> 'sumFieldIds') = 'array' then
      for v_sum_id in select jsonb_array_elements_text(v_field -> 'sumFieldIds') loop
        v_trimmed := btrim(coalesce(v_sum_id, ''));
        if v_trimmed <> '' and not (v_trimmed = any(v_sum_ids)) then
          v_sum_ids := v_sum_ids || v_trimmed;
        end if;
      end loop;
    end if;

    foreach v_sum_id in array v_sum_ids loop
      if btrim(coalesce(p_record.field_values ->> v_sum_id, '')) <> '' then
        v_has_any := true;
      end if;
      v_part := public.er_parse_decimal(p_record.field_values ->> v_sum_id);
      if v_part is not null then
        v_sum := v_sum + v_part::numeric;
      end if;
    end loop;

    if v_has_any then
      return public.er_formula_finite(v_sum::float8);
    end if;

    if public.er_is_manual_input_enabled(v_field) then
      v_manual_num := public.er_parse_decimal(v_raw);
      if v_manual_num is not null then
        return public.er_formula_finite(v_manual_num);
      end if;
    end if;
    return 'null'::jsonb;
  end if;

  -- 3. daysCount (port of field-value.ts:1425-1428)
  if v_type = 'daysCount' then
    v_days := public.er_parse_days_count(v_raw);
    return case when v_days is not null then to_jsonb(v_days) else 'null'::jsonb end;
  end if;

  -- 4. Computed types deferred to A-16
  if v_type in ('lookup', 'rollup', 'timeHours', 'relatedTimeHours') then
    return 'null'::jsonb;
  end if;

  -- 5. Stored fields when resolved as formula operands (port of getRecordFieldFormulaValue)
  if v_type = 'number' then
    if public.er_is_days_count_field(v_field) then
      v_days := public.er_parse_days_count(v_raw);
      return case when v_days is not null then to_jsonb(v_days) else 'null'::jsonb end;
    end if;
    if left(public.er_formula_trim(v_raw), 1) = '{' then
      v_days := public.er_parse_days_count(v_raw);
      if v_days is not null then
        return to_jsonb(v_days);
      end if;
    end if;
    v_stored_num := public.er_parse_decimal(v_raw);
    return case when v_stored_num is not null then public.er_formula_finite(v_stored_num) else 'null'::jsonb end;
  end if;

  if v_type = 'text' and public.er_is_days_count_field(v_field) then
    v_days := public.er_parse_days_count(v_raw);
    return case when v_days is not null then to_jsonb(v_days) else 'null'::jsonb end;
  end if;

  if v_type = 'boolean' then
    return to_jsonb(v_raw = 'true');
  end if;

  if v_type = 'datetime' then
    v_period := public.er_parse_period(v_raw);
    if v_period is not null then
      return to_jsonb(v_period ->> 'start');
    end if;
    v_date := public.er_formula_extract_date(v_raw);
    return case when v_date is not null then to_jsonb(v_date) else 'null'::jsonb end;
  end if;

  if v_type = 'period' then
    v_period := public.er_parse_period(v_raw);
    if v_period is not null then
      return to_jsonb((v_period ->> 'start') || '/' || (v_period ->> 'end'));
    end if;
    return 'null'::jsonb;
  end if;

  if v_type = 'time' then
    v_trimmed := public.er_formula_trim(v_raw);
    if v_trimmed ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then
      return to_jsonb(v_trimmed);
    end if;
    return 'null'::jsonb;
  end if;

  if v_type = 'list' then
    v_trimmed := public.er_list_first_option_name(v_live_def, v_field, v_raw);
    return case when v_trimmed is not null then to_jsonb(v_trimmed) else 'null'::jsonb end;
  end if;

  if v_type in ('relation', 'belonging') then
    v_trimmed := public.er_cell_relation_label(v_field, v_raw);
    return case when v_trimmed is not null then to_jsonb(v_trimmed) else 'null'::jsonb end;
  end if;

  if v_type in ('dependencies', 'relationGroups', 'file') then
    return 'null'::jsonb;
  end if;

  v_trimmed := public.er_formula_trim(v_raw);
  return case when v_trimmed <> '' then to_jsonb(v_trimmed) else 'null'::jsonb end;
end;
$$;

create or replace function public.er_filters_match(
  p_viewer jsonb,
  p_entity_def jsonb,
  p_record public.entity_records,
  p_cells jsonb,
  p_filters jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_vals jsonb := coalesce(p_record.field_values, '{}'::jsonb);
  v_merged jsonb;
  v_flt jsonb;
  v_fid text;
  v_op text;
  v_field jsonb;
  v_eff_type text;
  v_created_date text;
  v_from_txt text;
  v_to_txt text;
  v_val_txt text;
  v_wanted text[];
  v_ids text[];
  v_raws text[];
  v_raw text;
  v_date text;
  v_period jsonb;
  v_hit boolean;
  v_num float8;
  v_from_num float8;
  v_to_num float8;
  v_op_num float8;
  v_search_txt text;
begin
  if p_filters is null or jsonb_typeof(p_filters) <> 'array' or jsonb_array_length(p_filters) = 0 then
    return true;
  end if;

  for v_flt in select f from jsonb_array_elements(p_filters) as f loop
    v_fid := btrim(coalesce(v_flt ->> 'field', ''));
    v_op := coalesce(v_flt ->> 'op', '');

    if v_op not in (
      'eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty',
      'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'between', 'overlaps'
    ) then
      raise exception 'Unknown filter operator: %', v_op
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;

    v_from_txt := public.er_formula_trim(coalesce(v_flt ->> 'from', ''));
    v_to_txt := public.er_formula_trim(coalesce(v_flt ->> 'to', ''));
    v_val_txt := coalesce(v_flt ->> 'value', '');

    -- System column: createdAt (date compared in Europe/Moscow like getLocalTimestampParts)
    if v_fid = 'createdAt' then
      v_created_date := case when p_record.created_at is not null
        then to_char(p_record.created_at at time zone 'Europe/Moscow', 'YYYY-MM-DD')
        else null end;
      if v_op = 'isEmpty' then
        if v_created_date is not null then return false; end if;
      elsif v_op = 'isNotEmpty' then
        if v_created_date is null then return false; end if;
      elsif v_op = 'between' then
        if v_from_txt = '' and v_to_txt = '' then continue; end if;
        if v_created_date is null then return false; end if;
        if v_from_txt <> '' and v_created_date < v_from_txt then return false; end if;
        if v_to_txt <> '' and v_created_date > v_to_txt then return false; end if;
      elsif v_op = 'eq' then
        if v_created_date is distinct from v_val_txt then return false; end if;
      elsif v_op = 'neq' then
        if v_created_date is not distinct from v_val_txt then return false; end if;
      elsif v_op = 'gte' then
        if v_created_date is null or v_created_date < v_val_txt then return false; end if;
      elsif v_op = 'gt' then
        if v_created_date is null or v_created_date <= v_val_txt then return false; end if;
      elsif v_op = 'lte' then
        if v_created_date is null or v_created_date > v_val_txt then return false; end if;
      elsif v_op = 'lt' then
        if v_created_date is null or v_created_date >= v_val_txt then return false; end if;
      end if;
      continue;
    end if;

    v_field := case when p_entity_def is not null then public.er_field_def(p_entity_def, v_fid) else null end;
    if v_field is null then
      -- Unknown field id -> non-matching only for positive assertions; skip safely
      continue;
    end if;
    v_eff_type := public.er_effective_field_type(p_record.entity_id, v_field);

    -- isEmpty / isNotEmpty
    if v_op in ('isEmpty', 'isNotEmpty') then
      if v_merged is null then
        v_merged := public.er_record_values_jsonb(p_viewer, p_record, p_cells);
      end if;
      v_hit := public.er_condition_field_empty(p_record.entity_id, p_entity_def, v_merged, v_field);
      if (v_op = 'isEmpty' and not v_hit) or (v_op = 'isNotEmpty' and v_hit) then
        return false;
      end if;

    -- in / notIn (ID-fields compare parsed ids, never substring — N8)
    elsif v_op in ('in', 'notIn') then
      select coalesce(array_agg(btrim(el)) filter (where btrim(el) <> ''), array[]::text[])
      into v_wanted
      from jsonb_array_elements_text(
        case when jsonb_typeof(v_flt -> 'values') = 'array' then v_flt -> 'values' else '[]'::jsonb end
      ) as el;
      if cardinality(v_wanted) = 0 then
        continue;
      end if;
      if v_eff_type in ('list', 'relation', 'belonging', 'relationGroups') then
        v_ids := public.er_browse_field_ids(p_record.entity_id, v_vals, v_field);
      else
        v_ids := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
      end if;
      v_hit := v_ids && v_wanted;
      if (v_op = 'in' and not v_hit) or (v_op = 'notIn' and v_hit) then
        return false;
      end if;

    -- overlaps (period fields: period.end >= from AND period.start <= to)
    elsif v_op = 'overlaps' then
      if v_from_txt = '' and v_to_txt = '' then
        continue;
      end if;
      v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
      v_hit := false;
      foreach v_raw in array v_raws loop
        v_period := public.er_parse_period(v_raw);
        if v_period is null then continue; end if;
        if (v_from_txt = '' or (v_period ->> 'end') >= v_from_txt)
           and (v_to_txt = '' or (v_period ->> 'start') <= v_to_txt) then
          v_hit := true;
          exit;
        end if;
      end loop;
      if not v_hit then
        return false;
      end if;

    -- between (datetime / date formula OR numeric)
    elsif v_op = 'between' then
      if v_from_txt = '' and v_to_txt = '' then
        continue;
      end if;
      if v_eff_type = 'datetime' or public.er_is_formula_date_field(v_field) then
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        if public.er_is_formula_date_field(v_field) and (p_cells ? v_fid) and jsonb_typeof(p_cells -> v_fid) = 'string' then
          v_raws := array[p_cells ->> v_fid];
        end if;
        v_hit := false;
        foreach v_raw in array v_raws loop
          v_date := public.er_formula_extract_date(replace(v_raw, ' ', 'T'));
          if v_date is null then continue; end if;
          if (v_from_txt = '' or v_date >= v_from_txt)
             and (v_to_txt = '' or v_date <= v_to_txt) then
            v_hit := true;
            exit;
          end if;
        end loop;
        if not v_hit then
          return false;
        end if;
      else
        v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
        if v_num is null then
          return false;
        end if;
        if v_from_txt <> '' then
          v_from_num := public.er_parse_decimal(v_from_txt);
          if v_from_num is not null and v_num < v_from_num then
            return false;
          end if;
        end if;
        if v_to_txt <> '' then
          v_to_num := public.er_parse_decimal(v_to_txt);
          if v_to_num is not null and v_num > v_to_num then
            return false;
          end if;
        end if;
      end if;

    -- contains / notContains (over fieldSearchText, case-insensitive)
    elsif v_op in ('contains', 'notContains') then
      v_val_txt := public.er_formula_lower(public.er_formula_trim(v_val_txt));
      if v_val_txt = '' then
        continue;
      end if;
      v_search_txt := public.er_formula_lower(
        public.er_field_search_text(p_record.entity_id, p_entity_def, v_vals, p_cells, v_field)
      );
      v_hit := position(v_val_txt in v_search_txt) > 0;
      if (v_op = 'contains' and not v_hit) or (v_op = 'notContains' and v_hit) then
        return false;
      end if;

    -- eq / neq (boolean, id, numeric, or scalar string)
    elsif v_op in ('eq', 'neq') then
      if v_eff_type = 'boolean' then
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        v_hit := (v_val_txt = any(v_raws));
      elsif v_eff_type in ('list', 'relation', 'belonging', 'relationGroups') then
        v_ids := public.er_browse_field_ids(p_record.entity_id, v_vals, v_field);
        v_hit := (btrim(v_val_txt) = any(v_ids));
      elsif v_eff_type in ('number', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours')
            or (v_eff_type = 'formula' and not public.er_is_formula_date_field(v_field) and not public.er_is_formula_text_field(v_field)) then
        v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
        v_op_num := public.er_parse_decimal(v_val_txt);
        v_hit := (v_num is not null and v_op_num is not null and abs(v_num - v_op_num) < 0.005);
      else
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        v_hit := (v_val_txt = any(v_raws));
      end if;
      if (v_op = 'eq' and not v_hit) or (v_op = 'neq' and v_hit) then
        return false;
      end if;

    -- gt / gte / lt / lte (numeric or ISO date)
    elsif v_op in ('gt', 'gte', 'lt', 'lte') then
      if v_eff_type = 'datetime' or public.er_is_formula_date_field(v_field) then
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        if public.er_is_formula_date_field(v_field) and (p_cells ? v_fid) and jsonb_typeof(p_cells -> v_fid) = 'string' then
          v_raws := array[p_cells ->> v_fid];
        end if;
        v_hit := false;
        foreach v_raw in array v_raws loop
          v_date := public.er_formula_extract_date(replace(v_raw, ' ', 'T'));
          if v_date is null then continue; end if;
          if (v_op = 'gt' and v_date > v_val_txt)
             or (v_op = 'gte' and v_date >= v_val_txt)
             or (v_op = 'lt' and v_date < v_val_txt)
             or (v_op = 'lte' and v_date <= v_val_txt) then
            v_hit := true;
            exit;
          end if;
        end loop;
        if not v_hit then
          return false;
        end if;
      else
        v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
        v_op_num := public.er_parse_decimal(v_val_txt);
        if v_num is null or v_op_num is null then
          return false;
        end if;
        if (v_op = 'gt' and not (v_num > v_op_num))
           or (v_op = 'gte' and not (v_num >= v_op_num))
           or (v_op = 'lt' and not (v_num < v_op_num))
           or (v_op = 'lte' and not (v_num <= v_op_num)) then
          return false;
        end if;
      end if;
    end if;
  end loop;

  return true;
end;
$$;

create or replace function public.er_sort_key(
  p_entity_def jsonb,
  p_record public.entity_records,
  p_cells jsonb,
  p_sort_field text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_vals jsonb := coalesce(p_record.field_values, '{}'::jsonb);
  v_field jsonb;
  v_type text;
  v_eff_type text;
  v_num float8;
  v_txt text;
  v_raw text;
  v_period jsonb;
  v_date text;
  v_first_id text;
  v_opts jsonb;
  v_idx int;
  v_opt jsonb;
begin
  if p_sort_field is null or p_sort_field = '' or p_sort_field = 'createdAt' then
    if p_record.created_at is null then
      return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
    end if;
    return jsonb_build_object(
      'isEmpty', false,
      'num', extract(epoch from p_record.created_at),
      'txt', null
    );
  end if;

  v_field := case when p_entity_def is not null then public.er_field_def(p_entity_def, p_sort_field) else null end;
  if v_field is null then
    return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
  end if;

  v_type := coalesce(v_field ->> 'type', '');
  v_eff_type := public.er_effective_field_type(p_record.entity_id, v_field);
  v_raw := coalesce(v_vals ->> p_sort_field, '');

  -- Number family -> numeric
  if v_eff_type in ('number', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours')
     or (v_eff_type = 'formula' and not public.er_is_formula_date_field(v_field) and not public.er_is_formula_text_field(v_field)) then
    v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
    if v_num is null then
      return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
    end if;
    return jsonb_build_object('isEmpty', false, 'num', v_num, 'txt', null);
  end if;

  -- Boolean -> 1 / 0 (same as field-value.ts:2491)
  if v_eff_type = 'boolean' then
    v_num := case when v_raw = 'true' then 1 else 0 end;
    return jsonb_build_object('isEmpty', false, 'num', v_num, 'txt', null);
  end if;

  -- Date / period / date formula -> ISO string
  if v_eff_type in ('datetime', 'period') or public.er_is_formula_date_field(v_field) then
    if public.er_is_formula_date_field(v_field) then
      v_date := case
        when (p_cells ? p_sort_field) and jsonb_typeof(p_cells -> p_sort_field) = 'string'
          then public.er_formula_extract_date(p_cells ->> p_sort_field)
        else null
      end;
    elsif v_eff_type = 'period' then
      v_period := public.er_parse_period(v_raw);
      v_date := case when v_period is not null then v_period ->> 'start' else null end;
    else
      v_period := public.er_parse_period(v_raw);
      v_date := case
        when v_period is not null then v_period ->> 'start'
        else public.er_formula_extract_date(v_raw)
      end;
    end if;
    if v_date is null then
      return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
    end if;
    return jsonb_build_object('isEmpty', false, 'num', null, 'txt', v_date);
  end if;

  -- List -> option index in definition order!
  if v_eff_type = 'list' then
    v_first_id := (public.er_browse_field_ids(p_record.entity_id, v_vals, v_field))[1];
    if v_first_id is null then
      return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
    end if;
    v_opts := public.er_resolve_list_options(
      case when v_type = 'lookup' then coalesce(public.er_lookup_target(p_record.entity_id, v_field, 0) -> 'field', v_field) else v_field end
    );
    v_idx := 0;
    for v_opt in select o from jsonb_array_elements(v_opts) as o loop
      if (v_opt ->> 'id') = v_first_id then
        return jsonb_build_object('isEmpty', false, 'num', v_idx, 'txt', null);
      end if;
      v_idx := v_idx + 1;
    end loop;
    return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
  end if;

  -- Everything else -> lowercased display text (empty -> null)
  v_txt := public.er_formula_lower(
    public.er_formula_trim(
      public.er_field_search_text(p_record.entity_id, p_entity_def, v_vals, p_cells, v_field)
    )
  );
  if v_txt = '' then
    return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
  end if;
  return jsonb_build_object('isEmpty', false, 'num', null, 'txt', v_txt);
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
    if public.er_is_formula_text_field(p_field) then
      return v_trim = '';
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

-- Add «Время до публикации» to «Разработчикам» by field names, then publish a schema version.
-- Old schema snapshots stored the same dates under earlier field ids. Copy those
-- saved values onto the current ids so the formula stays readable in settings
-- and does not treat leftover copies on newer records as a publication.
do $$
declare
  v_entity public.entities%rowtype;
  v_def jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_assigned_id text;
  v_published_id text;
  v_legacy_assigned_id text;
  v_legacy_published_id text;
  v_id text;
  v_name text;
  v_group text;
  v_type text;
  v_new_id text;
  v_expr text;
  v_insert_at int;
  v_next int;
  v_snapshot jsonb;
  v_field_exists boolean := false;
begin
  select * into v_entity
  from public.entities
  where coalesce(definition ->> 'name', '') = 'Разработчикам'
  order by id
  limit 1;

  if v_entity.id is null then
    return;
  end if;

  v_def := v_entity.definition;
  v_fields := coalesce(v_def -> 'fields', '[]'::jsonb);

  v_field_exists := exists (
    select 1
    from jsonb_array_elements(v_fields) f
    where f ->> 'name' = 'Время до публикации'
  );

  for v_field in select value from jsonb_array_elements(v_fields)
  loop
    v_id := v_field ->> 'id';
    v_name := v_field ->> 'name';
    v_group := coalesce(v_field ->> 'group', '');
    v_type := v_field ->> 'type';
    if v_type is distinct from 'datetime' or v_id is null then
      continue;
    end if;
    if v_name = 'Дата назначения ответственного' and v_group = 'Основное' then
      v_assigned_id := v_id;
    elsif v_name = 'Дата публикации на рабочую базу' and v_group = 'Основное' then
      v_published_id := v_id;
      select ordinality::int into v_insert_at
      from jsonb_array_elements(v_fields) with ordinality as t(value, ordinality)
      where t.value ->> 'id' = v_id
      limit 1;
    end if;
  end loop;

  if v_assigned_id is null or v_published_id is null or v_insert_at is null then
    raise exception 'Не найдены поля дат заявки «Разработчикам»';
  end if;

  select f ->> 'id' into v_legacy_assigned_id
  from public.entity_schema_versions v
  cross join lateral jsonb_array_elements(coalesce(v.definition -> 'fields', '[]'::jsonb)) f
  where v.entity_id = v_entity.id
    and f ->> 'type' = 'datetime'
    and f ->> 'name' = 'Дата передачи в работу'
  order by v.version
  limit 1;

  select f ->> 'id' into v_legacy_published_id
  from public.entity_schema_versions v
  cross join lateral jsonb_array_elements(coalesce(v.definition -> 'fields', '[]'::jsonb)) f
  where v.entity_id = v_entity.id
    and f ->> 'type' = 'datetime'
    and f ->> 'name' = 'Дата публикации'
    and coalesce(f ->> 'group', '') = 'Основное'
  order by v.version
  limit 1;

  -- v1 records keep dates only on the earlier field ids. Newer records may still
  -- carry those ids as leftovers while the current publication field is empty.
  update public.entity_records r
  set field_values = r.field_values
    || case
         when v_legacy_assigned_id is not null
          and coalesce(nullif(btrim(r.field_values ->> v_assigned_id), ''), '') = ''
          and coalesce(nullif(btrim(r.field_values ->> v_legacy_assigned_id), ''), '') <> ''
         then jsonb_build_object(
           v_assigned_id,
           r.field_values ->> v_legacy_assigned_id
         )
         else '{}'::jsonb
       end
    || case
         when r.schema_version = 1
          and v_legacy_published_id is not null
          and coalesce(nullif(btrim(r.field_values ->> v_published_id), ''), '') = ''
          and coalesce(nullif(btrim(r.field_values ->> v_legacy_published_id), ''), '') <> ''
         then jsonb_build_object(
           v_published_id,
           r.field_values ->> v_legacy_published_id
         )
         else '{}'::jsonb
       end,
      updated_at = now()
  where r.entity_id = v_entity.id
    and (
      (
        v_legacy_assigned_id is not null
        and coalesce(nullif(btrim(r.field_values ->> v_assigned_id), ''), '') = ''
        and coalesce(nullif(btrim(r.field_values ->> v_legacy_assigned_id), ''), '') <> ''
      )
      or (
        r.schema_version = 1
        and v_legacy_published_id is not null
        and coalesce(nullif(btrim(r.field_values ->> v_published_id), ''), '') = ''
        and coalesce(nullif(btrim(r.field_values ->> v_legacy_published_id), ''), '') <> ''
      )
    );

  if v_field_exists then
    return;
  end if;

  v_expr := 'IF({{' || v_published_id || '}}; IF({{' || v_assigned_id
    || '}}; DURATION({{' || v_assigned_id || '}}; {{' || v_published_id
    || '}}); "Нет даты назначения"); "Не опубликовано")';

  v_new_id := 'field-' || gen_random_uuid()::text;
  v_field := jsonb_build_object(
    'id', v_new_id,
    'name', 'Время до публикации',
    'type', 'formula',
    'hint', 'Считается от назначения ответственного до публикации на рабочую базу',
    'group', 'Основное',
    'tabId', coalesce((
      select f ->> 'tabId' from jsonb_array_elements(v_fields) f
      where f ->> 'id' = v_published_id
    ), 'overview'),
    'required', false,
    'locked', false,
    'systemKey', null,
    'showInTable', false,
    'showInFilters', false,
    'showOnRecord', true,
    'showOnCreate', false,
    'visibilityConditions', '[]'::jsonb,
    'includeInTotal', false,
    'tableOrder', 0,
    'tableWidthPercent', null,
    'relationEntityId', null,
    'relationMultiple', false,
    'relationSpawnPerUser', false,
    'relationCascadeDelete', false,
    'unitSuffix', null,
    'decimals', 0,
    'sumFieldIds', '[]'::jsonb,
    'listOptions', '[]'::jsonb,
    'listSourceFieldId', null,
    'listFixed', false,
    'listMultiple', false,
    'listAllowOther', false,
    'listDependsOnFieldId', null,
    'listUseColors', true,
    'listShowEmptyValue', true,
    'datetimeWithTime', false,
    'booleanInline', false,
    'colSpan', 1,
    'rowSpan', 1,
    'formula', jsonb_build_object(
      'expression', v_expr,
      'decimals', 0,
      'resultType', 'text'
    )
  );

  v_fields := (
    select jsonb_agg(
      case
        when f ->> 'id' in (v_assigned_id, v_published_id)
          then f || jsonb_build_object('datetimeWithTime', true)
        else f
      end
      order by ordinality
    )
    from jsonb_array_elements(v_fields) with ordinality as t(f, ordinality)
  );

  v_fields := (
    select coalesce(jsonb_agg(item order by ord), '[]'::jsonb)
    from (
      select f as item, ordinality::numeric as ord
      from jsonb_array_elements(v_fields) with ordinality as t(f, ordinality)
      where ordinality <= v_insert_at
      union all
      select v_field, v_insert_at + 0.5
      union all
      select f, ordinality::numeric
      from jsonb_array_elements(v_fields) with ordinality as t(f, ordinality)
      where ordinality > v_insert_at
    ) s
  );

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce(v_entity.published_version, 1) + 1;
  v_snapshot := v_def;

  update public.entities
  set definition = v_def,
      published_version = v_next,
      updated_at = now()
  where id = v_entity.id;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_entity.id, v_next, v_snapshot, 'Поле «Время до публикации»')
  on conflict (entity_id, version) do nothing;
end $$;

notify pgrst, 'reload schema';
