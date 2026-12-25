-- SQL kernel read RPC v2: er_records_page (all cell types), er_records_linked,
-- and er_records_export (Stream A, A-17, Gate G2).
--
-- Depends on:
--   - er_10_formula (+ formula_duration, formula_date_parts)
--   - er_20_viewer, er_30_visibility, er_40_conditions
--   - er_50_cells (+ dev_request_time_to_publish), er_50b_cells (A-16)
--   - er_60_labels, er_70_read_rpc (A-12b)

-- ---- 1. Numeric value helper: include `lookup` alongside other computed cell types ----

create or replace function public.er_field_numeric_value(
  p_values jsonb,
  p_cells jsonb,
  p_field jsonb
)
returns float8
language plpgsql
immutable
as $$
declare
  v_fid text := p_field ->> 'id';
  v_type text := coalesce(p_field ->> 'type', '');
  v_cell jsonb := coalesce(p_cells, '{}'::jsonb) -> v_fid;
  v_raw text := coalesce(p_values ->> v_fid, '');
  v_days int;
begin
  if v_type in ('formula', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours', 'lookup') then
    if v_cell is not null and jsonb_typeof(v_cell) = 'number' then
      return (v_cell #>> '{}')::float8;
    end if;
    if v_type = 'daysCount' then
      v_days := public.er_parse_days_count(v_raw);
      return case when v_days is not null then v_days::float8 else null end;
    end if;
    return null;
  end if;

  if v_type = 'number' then
    if public.er_is_days_count_field(p_field) or left(public.er_formula_trim(v_raw), 1) = '{' then
      v_days := public.er_parse_days_count(v_raw);
      if v_days is not null then
        return v_days::float8;
      end if;
    end if;
    return public.er_parse_decimal(v_raw);
  end if;

  if v_type = 'text' and public.er_is_days_count_field(p_field) then
    v_days := public.er_parse_days_count(v_raw);
    return case when v_days is not null then v_days::float8 else null end;
  end if;

  return public.er_parse_decimal(v_raw);
end;
$$;

-- ---- 2. Search text helper: support rollup, timeHours, relatedTimeHours, and full lookup cells ----

create or replace function public.er_field_search_text(
  p_entity_id text,
  p_entity_def jsonb,
  p_values jsonb,
  p_cells jsonb,
  p_field jsonb
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fid text := p_field ->> 'id';
  v_type text := coalesce(p_field ->> 'type', '');
  v_raw text := coalesce(p_values ->> v_fid, '');
  v_trim text := public.er_formula_trim(v_raw);
  v_cell jsonb := coalesce(p_cells, '{}'::jsonb) -> v_fid;
  v_disp text;
  v_decimals int;
  v_unit text;
  v_ids text[];
  v_id text;
  v_target_id text;
  v_target jsonb;
  v_tfield jsonb;
  v_rec record;
  v_parts text[] := array[]::text[];
  v_cells_arr jsonb;
  v_c jsonb;
  v_cdisp text;
  v_plain text;
  v_date text;
  v_eff_type text;
begin
  if p_field is null then
    return '';
  end if;

  if v_type = 'boolean' then
    if v_raw = 'true' then return 'да true'; end if;
    if v_raw = 'false' then return 'нет false'; end if;
    return '';
  end if;

  if v_type = 'file' then
    v_disp := public.er_format_files_summary(v_raw);
    return case when v_disp = '—' then '' else v_disp end;
  end if;

  if v_type = 'datetime' then
    v_disp := public.er_format_scalar_label(p_field, v_raw);
    if v_disp = '—' then v_disp := ''; end if;
    return public.er_formula_trim(v_raw || ' ' || v_disp);
  end if;

  if v_type = 'period' then
    v_disp := public.er_format_period_display(v_raw);
    return case when v_disp = '—' then '' else v_disp end;
  end if;

  if v_type = 'daysCount' then
    v_disp := public.er_format_days_count_display(v_raw);
    return case when v_disp = '—' then '' else v_disp end;
  end if;

  if v_type in ('formula', 'numberSum', 'rollup', 'timeHours', 'relatedTimeHours') then
    if v_cell is null or jsonb_typeof(v_cell) = 'null' then
      return '';
    end if;
    if jsonb_typeof(v_cell) = 'string' then
      if public.er_is_formula_text_field(p_field) then
        return public.er_formula_trim(v_cell #>> '{}');
      end if;
      v_date := public.er_formula_extract_date(v_cell #>> '{}');
      if v_date is not null then
        return coalesce(public.er_format_iso_date_ru(v_date), '');
      end if;
      return public.er_formula_trim(v_cell #>> '{}');
    end if;
    if jsonb_typeof(v_cell) = 'boolean' then
      return case when (v_cell #>> '{}') = 'true' then 'да true' else 'нет false' end;
    end if;
    v_decimals := case
      when v_type = 'formula' then coalesce(nullif(p_field -> 'formula' ->> 'decimals', '')::int, 2)
      when v_type = 'rollup' then coalesce(nullif(p_field -> 'rollup' ->> 'decimals', '')::int, 2)
      else coalesce(nullif(p_field ->> 'decimals', '')::int, 2)
    end;
    v_disp := public.er_format_number_ru(v_cell #>> '{}', v_decimals);
    if v_disp = '' then return ''; end if;
    v_unit := public.er_formula_trim(coalesce(p_field ->> 'unitSuffix', ''));
    return case when v_unit <> '' then v_disp || ' ' || v_unit else v_disp end;
  end if;

  if v_type = 'list' then
    v_disp := public.er_format_list_label(p_field, v_raw);
    return case when v_disp = '—' then '' else v_disp end;
  end if;

  if v_type in ('relation', 'belonging') then
    v_target_id := public.er_field_relation_target(p_field);
    if v_target_id is null then return ''; end if;
    v_ids := public.er_relation_ids(v_raw);
    if cardinality(v_ids) = 0 then return ''; end if;
    foreach v_id in array v_ids loop
      select r.entity_id, r.field_values into v_rec
      from public.entity_records r
      where r.id = v_id and r.entity_id = v_target_id
      limit 1;
      if found then
        v_parts := v_parts || public.er_record_label_text(v_rec.entity_id, v_rec.field_values, 0);
      else
        v_parts := v_parts || 'Без названия'::text;
      end if;
    end loop;
    return array_to_string(v_parts, ', ');
  end if;

  if v_type = 'lookup' then
    v_target := public.er_lookup_target(p_entity_id, p_field, 0);
    v_tfield := case when v_target is not null then v_target -> 'field' else null end;
    v_eff_type := coalesce(v_tfield ->> 'type', 'text');

    -- Numeric lookup: format the aggregated number from p_cells
    if v_cell is not null and jsonb_typeof(v_cell) = 'number' then
      v_decimals := coalesce(
        nullif(v_tfield -> 'formula' ->> 'decimals', '')::int,
        nullif(v_tfield -> 'rollup' ->> 'decimals', '')::int,
        nullif(v_tfield ->> 'decimals', '')::int,
        nullif(p_field ->> 'decimals', '')::int,
        2
      );
      v_disp := public.er_format_number_ru(v_cell #>> '{}', v_decimals);
      if v_disp = '' then return ''; end if;
      v_unit := public.er_formula_trim(
        coalesce(nullif(btrim(coalesce(p_field ->> 'unitSuffix', '')), ''), v_tfield ->> 'unitSuffix', '')
      );
      return case when v_unit <> '' then v_disp || ' ' || v_unit else v_disp end;
    end if;

    -- Multi-cell display for list / relation / belonging lookups
    v_cells_arr := public.er_condition_resolve_cells(p_entity_id, null, p_values, p_field, 0);
    for v_c in select c from jsonb_array_elements(v_cells_arr) as c loop
      v_cdisp := public.er_field_search_text(
        v_c ->> 'entityId',
        public.er_entity_def(v_c ->> 'entityId'),
        v_c -> 'values',
        '{}'::jsonb,
        v_c -> 'field'
      );
      if v_cdisp <> '' then
        v_parts := v_parts || v_cdisp;
      end if;
    end loop;
    if cardinality(v_parts) > 0 then
      return array_to_string(v_parts, ', ');
    end if;

    -- Fallback to computed cell value (covers viaFieldId / relationGroups / stored fallback)
    if v_cell is not null and jsonb_typeof(v_cell) <> 'null' then
      if jsonb_typeof(v_cell) = 'boolean' then
        return case when (v_cell #>> '{}') = 'true' then 'да true' else 'нет false' end;
      end if;
      if jsonb_typeof(v_cell) = 'string' then
        if v_eff_type in ('datetime', 'period') or public.er_is_formula_date_field(v_tfield) then
          v_date := public.er_formula_extract_date(v_cell #>> '{}');
          if v_date is not null then
            return public.er_formula_trim((v_cell #>> '{}') || ' ' || coalesce(public.er_format_iso_date_ru(v_date), ''));
          end if;
        end if;
        return public.er_formula_trim(v_cell #>> '{}');
      end if;
    end if;

    if v_trim <> '' then
      return v_trim;
    end if;
    return '';
  end if;

  if v_type = 'textarea' then
    if v_trim = '' then return ''; end if;
    v_plain := public.er_formula_trim(regexp_replace(v_trim, '<[^>]+>', '', 'g'));
    return v_plain;
  end if;

  if coalesce((p_field ->> 'locked')::boolean, false) then
    if v_trim = '' and public.er_formula_trim(coalesce(p_entity_def ->> 'nameTemplate', '')) = '' then
      return '';
    end if;
    v_disp := public.er_record_label_text(p_entity_id, p_values, 0);
    return case when v_disp = 'Без названия' and v_trim = '' then '' else v_disp end;
  end if;

  v_disp := public.er_format_scalar_label(p_field, v_raw);
  return case when v_disp = '—' then '' else v_disp end;
end;
$$;

-- ---- 3. Browse field IDs helper: support viaFieldId & relationGroups lookups + stored fallback ----

create or replace function public.er_browse_field_ids(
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
  v_dummy public.entity_records;
  v_ids text[];
begin
  if v_type = 'lookup' then
    v_dummy.id := '';
    v_dummy.entity_id := p_entity_id;
    v_dummy.field_values := coalesce(p_values, '{}'::jsonb);
    return public.er_lookup_cell_ids(null, v_dummy, p_field);
  end if;

  v_ids := public.er_condition_field_ids(p_entity_id, p_values, p_field);
  return v_ids;
end;
$$;

-- ---- 4. Filters match v2: full computed cells support + preserve text formulas ----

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
  v_type text;
  v_eff_type text;
  v_target jsonb;
  v_tfield jsonb;
  v_is_date_eff boolean;
  v_is_text_formula boolean;
  v_is_num_eff boolean;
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
  v_cell jsonb;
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
      continue;
    end if;

    v_type := coalesce(v_field ->> 'type', '');
    v_eff_type := public.er_effective_field_type(p_record.entity_id, v_field);
    if v_type = 'lookup' then
      v_target := public.er_lookup_target(p_record.entity_id, v_field, 0);
      v_tfield := case when v_target is not null then v_target -> 'field' else null end;
    else
      v_tfield := v_field;
    end if;

    v_is_date_eff :=
      v_eff_type = 'datetime'
      or public.er_is_formula_date_field(v_field)
      or public.er_is_formula_date_field(v_tfield);
    v_is_text_formula :=
      public.er_is_formula_text_field(v_field)
      or public.er_is_formula_text_field(v_tfield);
    v_is_num_eff :=
      v_eff_type in ('number', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours')
      or (v_eff_type = 'formula' and not v_is_date_eff and not v_is_text_formula);
    v_cell := coalesce(p_cells, '{}'::jsonb) -> v_fid;

    -- isEmpty / isNotEmpty
    if v_op in ('isEmpty', 'isNotEmpty') then
      if v_type in ('formula', 'numberSum', 'rollup', 'timeHours', 'relatedTimeHours') then
        v_hit :=
          v_cell is null
          or jsonb_typeof(v_cell) = 'null'
          or (jsonb_typeof(v_cell) = 'string' and public.er_formula_trim(v_cell #>> '{}') = '');
      elsif v_type = 'lookup' then
        v_hit :=
          cardinality(public.er_browse_field_ids(p_record.entity_id, v_vals, v_field)) = 0
          and (
            v_cell is null
            or jsonb_typeof(v_cell) = 'null'
            or (jsonb_typeof(v_cell) = 'string' and public.er_formula_trim(v_cell #>> '{}') = '')
          );
      else
        if v_merged is null then
          v_merged := public.er_record_values_jsonb(p_viewer, p_record, p_cells);
        end if;
        v_hit := public.er_condition_field_empty(p_record.entity_id, p_entity_def, v_merged, v_field);
      end if;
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
      if cardinality(v_raws) = 0 and v_cell is not null and jsonb_typeof(v_cell) = 'string' then
        v_raws := array[v_cell #>> '{}'];
      end if;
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

    -- between (datetime / date formula / date lookup OR numeric)
    elsif v_op = 'between' then
      if v_from_txt = '' and v_to_txt = '' then
        continue;
      end if;
      if v_is_date_eff then
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        if (public.er_is_formula_date_field(v_field) or v_type = 'lookup')
           and v_cell is not null and jsonb_typeof(v_cell) = 'string' then
          v_raws := array[v_cell #>> '{}'];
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
        if v_type = 'lookup' and v_cell is not null and jsonb_typeof(v_cell) = 'boolean' then
          v_hit := ((v_cell #>> '{}') = v_val_txt);
        else
          v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
          v_hit := (v_val_txt = any(v_raws));
        end if;
      elsif v_eff_type in ('list', 'relation', 'belonging', 'relationGroups') then
        v_ids := public.er_browse_field_ids(p_record.entity_id, v_vals, v_field);
        v_hit := (btrim(v_val_txt) = any(v_ids));
      elsif v_is_num_eff then
        v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
        v_op_num := public.er_parse_decimal(v_val_txt);
        v_hit := (v_num is not null and v_op_num is not null and abs(v_num - v_op_num) < 0.005);
      elsif v_type in ('formula', 'lookup') and v_cell is not null and jsonb_typeof(v_cell) = 'string' then
        v_hit := ((v_cell #>> '{}') = v_val_txt);
      else
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        v_hit := (v_val_txt = any(v_raws));
      end if;
      if (v_op = 'eq' and not v_hit) or (v_op = 'neq' and v_hit) then
        return false;
      end if;

    -- gt / gte / lt / lte (numeric or ISO date)
    elsif v_op in ('gt', 'gte', 'lt', 'lte') then
      if v_is_date_eff then
        v_raws := public.er_browse_filter_raw_values(p_record.entity_id, v_vals, v_field);
        if (public.er_is_formula_date_field(v_field) or v_type = 'lookup')
           and v_cell is not null and jsonb_typeof(v_cell) = 'string' then
          v_raws := array[v_cell #>> '{}'];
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

-- ---- 5. Sort key v2: support numeric/date/boolean/list/text lookups, rollups, timeHours, text formulas ----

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
  v_target jsonb;
  v_tfield jsonb;
  v_is_date_eff boolean;
  v_is_text_formula boolean;
  v_cell jsonb;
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
  if v_type = 'lookup' then
    v_target := public.er_lookup_target(p_record.entity_id, v_field, 0);
    v_tfield := case when v_target is not null then v_target -> 'field' else null end;
  else
    v_tfield := v_field;
  end if;

  v_is_date_eff :=
    v_eff_type in ('datetime', 'period')
    or public.er_is_formula_date_field(v_field)
    or public.er_is_formula_date_field(v_tfield);
  v_is_text_formula :=
    public.er_is_formula_text_field(v_field)
    or public.er_is_formula_text_field(v_tfield);
  v_raw := coalesce(v_vals ->> p_sort_field, '');
  v_cell := coalesce(p_cells, '{}'::jsonb) -> p_sort_field;

  -- Number family -> numeric (covers number, numberSum, daysCount, rollup, timeHours, relatedTimeHours, numeric formula & numeric lookup)
  if v_eff_type in ('number', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours')
     or (v_eff_type = 'formula' and not v_is_date_eff and not v_is_text_formula) then
    v_num := public.er_field_numeric_value(v_vals, p_cells, v_field);
    if v_num is null then
      return jsonb_build_object('isEmpty', true, 'num', null, 'txt', null);
    end if;
    return jsonb_build_object('isEmpty', false, 'num', v_num, 'txt', null);
  end if;

  -- Boolean -> 1 / 0 (same as field-value.ts:2491)
  if v_eff_type = 'boolean' then
    if v_type = 'lookup' and v_cell is not null and jsonb_typeof(v_cell) = 'boolean' then
      v_num := case when (v_cell #>> '{}') = 'true' then 1 else 0 end;
    else
      v_num := case when v_raw = 'true' then 1 else 0 end;
    end if;
    return jsonb_build_object('isEmpty', false, 'num', v_num, 'txt', null);
  end if;

  -- Date / period / date formula / date lookup -> ISO string
  if v_is_date_eff then
    if public.er_is_formula_date_field(v_field) or v_type = 'lookup' then
      if v_cell is not null and jsonb_typeof(v_cell) = 'string' then
        v_period := public.er_parse_period(v_cell #>> '{}');
        v_date := case
          when v_period is not null then v_period ->> 'start'
          else public.er_formula_extract_date(v_cell #>> '{}')
        end;
      else
        v_date := null;
      end if;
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
    v_opts := public.er_resolve_list_options(coalesce(v_tfield, v_field));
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

-- ---- 6. Shared core query pipeline for er_records_page, er_records_linked, er_records_export ----

create or replace function public.er_records_query_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_query jsonb default '{}'::jsonb,
  p_default_limit int default 50,
  p_max_limit int default 1000,
  p_allow_offset boolean default true,
  p_link_field_id text default null,
  p_link_record_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q jsonb := coalesce(p_query, '{}'::jsonb);
  v_def jsonb;
  v_perms jsonb;
  v_search text;
  v_filters jsonb;
  v_sort jsonb;
  v_sort_field text := 'createdAt';
  v_sort_dir text := 'desc';
  v_offset int := 0;
  v_limit int := p_default_limit;
  v_aggregates jsonb;
  v_facets_req jsonb;
  v_exclude_ids text[] := array[]::text[];
  v_show_hidden boolean := false;
  v_hidden_opts jsonb;
  v_total_visible int := 0;
  v_total_filtered int := 0;
  v_total_shown int := 0;
  v_items jsonb := '[]'::jsonb;
  v_agg_out jsonb := '{}'::jsonb;
  v_facets_out jsonb := '{}'::jsonb;
  v_label_ids text[] := array[]::text[];
  v_labels jsonb := '{}'::jsonb;
  v_facet_fid text;
  v_facet_fdef jsonb;
  v_facet_ids text[];
  v_link_fid text := nullif(btrim(coalesce(p_link_field_id, '')), '');
  v_link_rid text := nullif(btrim(coalesce(p_link_record_id, '')), '');
  v_has_aggs boolean := false;
begin
  if jsonb_typeof(v_q) <> 'object' then
    raise exception 'p_query must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  -- Validate offset
  if v_q ? 'offset' and jsonb_typeof(v_q -> 'offset') <> 'null' then
    begin
      v_offset := (v_q ->> 'offset')::int;
    exception when others then
      raise exception 'Invalid offset'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_offset < 0 then
      raise exception 'offset must be >= 0'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    if not p_allow_offset and v_offset > 0 then
      raise exception 'offset is not allowed for export'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate limit
  if v_q ? 'limit' and jsonb_typeof(v_q -> 'limit') <> 'null' then
    begin
      v_limit := (v_q ->> 'limit')::int;
    exception when others then
      raise exception 'Invalid limit'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_limit < 0 or v_limit > p_max_limit then
      raise exception 'limit must be between 0 and %', p_max_limit
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate sort
  v_sort := v_q -> 'sort';
  if v_sort is not null and jsonb_typeof(v_sort) <> 'null' then
    if jsonb_typeof(v_sort) <> 'object' then
      raise exception 'sort must be an object'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    v_sort_field := coalesce(nullif(btrim(coalesce(v_sort ->> 'field', '')), ''), 'createdAt');
    v_sort_dir := lower(coalesce(v_sort ->> 'dir', ''));
    if v_sort_dir not in ('asc', 'desc') then
      raise exception 'sort.dir must be asc or desc'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate filters array & operators upfront (even if 0 visible rows)
  v_filters := v_q -> 'filters';
  if v_filters is not null and jsonb_typeof(v_filters) <> 'null' then
    if jsonb_typeof(v_filters) <> 'array' then
      raise exception 'filters must be an array'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_filters) as flt
      where coalesce(flt ->> 'op', '') not in (
        'eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty',
        'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'between', 'overlaps'
      )
    ) then
      raise exception 'Unknown filter operator'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate aggregates array & ops upfront
  v_aggregates := v_q -> 'aggregates';
  if v_aggregates is not null and jsonb_typeof(v_aggregates) <> 'null' then
    if jsonb_typeof(v_aggregates) <> 'array' then
      raise exception 'aggregates must be an array'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_aggregates) as agg
      where coalesce(agg ->> 'op', '') not in ('count', 'sum', 'min', 'max', 'avg')
    ) then
      raise exception 'Unknown aggregate operator'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    v_has_aggs := jsonb_array_length(v_aggregates) > 0;
  end if;

  v_search := v_q ->> 'search';
  v_facets_req := v_q -> 'facets';
  v_show_hidden := coalesce((v_q ->> 'showHidden')::boolean, false);
  v_hidden_opts := v_q -> 'hiddenOptionIds';

  if jsonb_typeof(v_q -> 'excludeRecordIds') = 'array' then
    select coalesce(array_agg(btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_exclude_ids
    from jsonb_array_elements_text(v_q -> 'excludeRecordIds') as x;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  v_perms := public.er_entity_permissions(p_viewer, p_entity_id);

  -- Step 1: permissions gate
  if not coalesce((v_perms ->> 'read')::boolean, false) or v_def is null then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'total', jsonb_build_object('visible', 0, 'filtered', 0, 'hidden', 0),
      'labels', '{}'::jsonb,
      'aggregates', '{}'::jsonb,
      'facets', '{}'::jsonb,
      'permissions', v_perms
    );
  end if;

  -- Step 10a: Facets over the VISIBLE set (scoped to linked parent when p_link_field_id is set)
  if v_facets_req is not null and jsonb_typeof(v_facets_req) = 'array' then
    for v_facet_fid in select jsonb_array_elements_text(v_facets_req) loop
      v_facet_fdef := public.er_field_def(v_def, v_facet_fid);
      if v_facet_fdef is null then
        v_facets_out := v_facets_out || jsonb_build_object(v_facet_fid, '[]'::jsonb);
        continue;
      end if;
      select coalesce(array_agg(distinct u order by u), array[]::text[])
      into v_facet_ids
      from public.entity_records r,
           lateral unnest(public.er_browse_field_ids(p_entity_id, coalesce(r.field_values, '{}'::jsonb), v_facet_fdef)) as u
      where r.entity_id = p_entity_id
        and (
          v_link_fid is null
          or (
            strpos(coalesce(r.field_values ->> v_link_fid, ''), v_link_rid) > 0
            and v_link_rid = any(public.er_relation_ids(r.field_values ->> v_link_fid))
          )
        )
        and public.er_record_visible(p_viewer, r)
        and btrim(coalesce(u, '')) <> '';
      v_facets_out := v_facets_out || jsonb_build_object(v_facet_fid, to_jsonb(coalesce(v_facet_ids, array[]::text[])));
    end loop;
  end if;

  -- Single-pass CTE pipeline: vis -> calc -> filtered -> shown -> totals + aggregates + page + label refs
  with vis as (
    select r
    from public.entity_records r
    where r.entity_id = p_entity_id
      and (
        v_link_fid is null
        or (
          strpos(coalesce(r.field_values ->> v_link_fid, ''), v_link_rid) > 0
          and v_link_rid = any(public.er_relation_ids(r.field_values ->> v_link_fid))
        )
      )
      and public.er_record_visible(p_viewer, r)
  ),
  calc as (
    select v.r,
           public.er_record_cells(p_viewer, v.r, null) as bundle
    from vis v
  ),
  filtered as (
    select c.r, c.bundle
    from calc c
    where public.er_search_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_search)
      and public.er_filters_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_filters)
      and (cardinality(v_exclude_ids) = 0 or not ((c.r).id = any(v_exclude_ids)))
  ),
  shown as (
    select f.r, f.bundle,
           public.er_sort_key(v_def, f.r, f.bundle -> 'cells', v_sort_field) as sk
    from filtered f
    where v_show_hidden or not public.er_record_hidden(f.r, v_hidden_opts)
  ),
  agg_defs as (
    select
      a ->> 'key' as agg_key,
      a ->> 'op' as agg_op,
      public.er_field_def(v_def, a ->> 'field') as fdef
    from jsonb_array_elements(case when v_has_aggs then v_aggregates else '[]'::jsonb end) as a
    where nullif(btrim(coalesce(a ->> 'key', '')), '') is not null
  ),
  agg_rows as (
    select
      ad.agg_key,
      case
        when ad.agg_op = 'count' then to_jsonb((select count(*)::int from shown))
        when ad.fdef is null then 'null'::jsonb
        else (
          select
            case when val is not null then public.er_formula_finite(val) else 'null'::jsonb end
          from (
            select case ad.agg_op
              when 'sum' then sum(n::numeric)::float8
              when 'min' then min(n)
              when 'max' then max(n)
              when 'avg' then avg(n::numeric)::float8
              else null
            end as val
            from (
              select public.er_field_numeric_value(coalesce((s.r).field_values, '{}'::jsonb), s.bundle -> 'cells', ad.fdef) as n
              from shown s
            ) nums
            where n is not null
          ) agg_calc
        )
      end as agg_val
    from agg_defs ad
  ),
  paged as (
    select s.r, s.bundle,
           row_number() over (
             order by
               coalesce((s.sk ->> 'isEmpty')::boolean, true) asc,
               case when v_sort_dir = 'asc'  and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end asc nulls last,
               case when v_sort_dir = 'desc' and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end desc nulls last,
               case when v_sort_dir = 'asc'  and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end asc nulls last,
               case when v_sort_dir = 'desc' and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end desc nulls last,
               (s.r).created_at desc nulls last,
               (s.r).id desc
           ) as ord
    from shown s
    order by
      coalesce((s.sk ->> 'isEmpty')::boolean, true) asc,
      case when v_sort_dir = 'asc'  and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end asc nulls last,
      case when v_sort_dir = 'desc' and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end desc nulls last,
      case when v_sort_dir = 'asc'  and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end asc nulls last,
      case when v_sort_dir = 'desc' and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end desc nulls last,
      (s.r).created_at desc nulls last,
      (s.r).id desc
    offset v_offset
    limit v_limit
  ),
  ref_ids as (
    select distinct rid
    from paged p,
         lateral unnest(public.er_collect_record_label_ref_ids(v_def, p.r, p.bundle -> 'cellIds')) as rid
  )
  select
    (select count(*)::int from vis),
    (select count(*)::int from filtered),
    (select count(*)::int from shown),
    coalesce((select jsonb_agg(public.er_record_view(p.r, p.bundle) order by p.ord) from paged p), '[]'::jsonb),
    coalesce((select jsonb_object_agg(ar.agg_key, ar.agg_val) from agg_rows ar), '{}'::jsonb),
    coalesce((select array_agg(rid) from ref_ids), array[]::text[])
  into
    v_total_visible,
    v_total_filtered,
    v_total_shown,
    v_items,
    v_agg_out,
    v_label_ids;

  -- Labels (step 12)
  if cardinality(v_label_ids) > 0 then
    v_labels := public.er_labels(v_label_ids);
  end if;

  return jsonb_build_object(
    'items', v_items,
    'total', jsonb_build_object(
      'visible', v_total_visible,
      'filtered', v_total_filtered,
      'hidden', greatest(0, v_total_filtered - v_total_shown)
    ),
    'labels', v_labels,
    'aggregates', v_agg_out,
    'facets', v_facets_out,
    'permissions', v_perms
  );
end;
$$;

-- ---- 7. er_records_page_internal & er_records_page (v2) ----

create or replace function public.er_records_page_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.er_records_query_internal(
    p_viewer,
    p_entity_id,
    p_query,
    50,
    1000,
    true,
    null,
    null
  );
$$;

-- ---- 8. er_records_linked_internal & er_records_linked ----

create or replace function public.er_records_linked_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_field_id text,
  p_record_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if nullif(btrim(coalesce(p_field_id, '')), '') is null
     or nullif(btrim(coalesce(p_record_id, '')), '') is null then
    raise exception 'p_field_id and p_record_id are required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  return public.er_records_query_internal(
    p_viewer,
    p_entity_id,
    p_query,
    50,
    1000,
    true,
    p_field_id,
    p_record_id
  );
end;
$$;

create or replace function public.er_records_linked(
  p_entity_id text,
  p_field_id text,
  p_record_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_records_linked_internal(v_viewer, p_entity_id, p_field_id, p_record_id, p_query);
end;
$$;

revoke all on function public.er_records_linked(text, text, text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_records_linked(text, text, text, jsonb) from anon';
  end if;
end $$;
grant execute on function public.er_records_linked(text, text, text, jsonb) to authenticated;

-- ---- 9. er_records_export_internal & er_records_export ----

create or replace function public.er_records_export_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.er_records_query_internal(
    p_viewer,
    p_entity_id,
    p_query,
    5000,
    5000,
    false,
    null,
    null
  );
$$;

create or replace function public.er_records_export(
  p_entity_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_records_export_internal(v_viewer, p_entity_id, p_query);
end;
$$;

revoke all on function public.er_records_export(text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_records_export(text, jsonb) from anon';
  end if;
end $$;
grant execute on function public.er_records_export(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
