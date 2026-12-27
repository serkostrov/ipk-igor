-- SQL kernel read RPC v1: er_records_page (flat list) + er_record_view (Stream A, A-12b).
-- Implements the full pipeline from 03-kernel-spec.md §6–§7 and contract 02-contracts.md §2:
--   1. permissions gate (no read -> empty result with permissions.read = false)
--   2. visibility filter (er_record_visible) BEFORE totals, facets, filters, aggregates, LIMIT
--   3. cells materialization (er_record_cells: formula / numberSum / daysCount; others -> cellErrors)
--   4. facets over visible set (before search & filters)
--   5. search (port of recordMatchesSearch / fieldSearchText, skipping fields without `view`)
--   6. filters (all 14 ErFilterOp ops, port of recordMatchesFilters + createdAt) + excludeRecordIds
--   7. hidden list options (port of isEntityRecordHidden) -> total.{visible,filtered,hidden}
--   8. aggregates (count/sum/min/max/avg) over the whole shown set (after step 7, before LIMIT)
--   9. sort (port of getRecordFieldSortValue, empty ALWAYS last for asc & desc, tie-break created_at desc, id desc)
--  10. page slice (OFFSET/LIMIT, default 50, max 1000; invalid args -> er_bad_request)
--  11. labels (er_labels of all ids referenced by page items)
--  12. permissions matrix (read/create/update/delete + expanded fields map)
--
-- Depends on: er_10_formula, er_20_viewer, er_30_visibility, er_40_conditions, er_50_cells, er_60_labels.

-- ---- ErRecordView & ErEntityPermissions builders ----

create or replace function public.er_record_view(
  p_record public.entity_records,
  p_cells_bundle jsonb default null
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_record.id,
    'entityId', p_record.entity_id,
    'values', coalesce(p_record.field_values, '{}'::jsonb),
    'cells', coalesce(p_cells_bundle -> 'cells', '{}'::jsonb),
    'cellIds', coalesce(p_cells_bundle -> 'cellIds', '{}'::jsonb),
    'cellErrors', coalesce(p_cells_bundle -> 'cellErrors', '{}'::jsonb),
    'schemaVersion', coalesce(p_record.schema_version, 1),
    'createdAt', case when p_record.created_at is not null
      then to_char(p_record.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null end,
    'updatedAt', case when p_record.updated_at is not null
      then to_char(p_record.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      else null end,
    'createdBy', p_record.created_by,
    'authUserId', p_record.auth_user_id::text
  );
$$;

create or replace function public.er_entity_permissions(
  p_viewer jsonb,
  p_entity_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_fields jsonb := '{}'::jsonb;
  v_field jsonb;
  v_fid text;
begin
  if v_def is not null then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    loop
      v_fid := v_field ->> 'id';
      if v_fid is null or v_fid = '' then
        continue;
      end if;
      v_fields := v_fields || jsonb_build_object(
        v_fid,
        jsonb_build_object(
          'view', public.er_field_may(p_viewer, p_entity_id, v_fid, 'view'),
          'edit', public.er_field_may(p_viewer, p_entity_id, v_fid, 'edit')
        )
      );
    end loop;
  end if;

  return jsonb_build_object(
    'read', public.er_entity_may(p_viewer, p_entity_id, 'read'),
    'create', public.er_entity_may(p_viewer, p_entity_id, 'create'),
    'update', public.er_entity_may(p_viewer, p_entity_id, 'update'),
    'delete', public.er_entity_may(p_viewer, p_entity_id, 'delete'),
    'fields', v_fields
  );
end;
$$;

-- ---- hidden list options (port of isEntityRecordHidden, record-scope.ts:43-52) ----

create or replace function public.er_record_hidden(
  p_record public.entity_records,
  p_hidden_option_ids jsonb
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_fid text;
  v_opts jsonb;
  v_first text;
begin
  if p_hidden_option_ids is null or jsonb_typeof(p_hidden_option_ids) <> 'object' then
    return false;
  end if;

  for v_fid, v_opts in select key, value from jsonb_each(p_hidden_option_ids) loop
    if jsonb_typeof(v_opts) <> 'array' or jsonb_array_length(v_opts) = 0 then
      continue;
    end if;
    v_first := (public.er_relation_ids(coalesce(p_record.field_values, '{}'::jsonb) ->> v_fid))[1];
    if v_first is not null and exists (
      select 1 from jsonb_array_elements_text(v_opts) as opt_id where opt_id = v_first
    ) then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

-- ---- file summary & search text (port of formatEntityFieldFilesSummary + fieldSearchText + recordMatchesSearch) ----

create or replace function public.er_format_files_summary(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_trim text := public.er_formula_trim(coalesce(p_raw, ''));
  v_json jsonb;
  v_item jsonb;
  v_names text[] := array[]::text[];
  v_name text;
  v_n int;
  v_mod10 int;
  v_mod100 int;
  v_word text;
begin
  if v_trim = '' then
    return '—';
  end if;
  begin
    v_json := v_trim::jsonb;
  exception when others then
    return '—';
  end;

  if jsonb_typeof(v_json) = 'array' then
    for v_item in select el from jsonb_array_elements(v_json) as el loop
      if jsonb_typeof(v_item) <> 'object' then
        continue;
      end if;
      if coalesce(v_item ->> 'kind', '') = 'folder' then
        continue;
      end if;
      v_name := public.er_formula_trim(coalesce(v_item ->> 'name', ''));
      if v_name <> '' then
        v_names := v_names || v_name;
      end if;
    end loop;

    v_n := cardinality(v_names);
    if v_n = 0 then
      return '—';
    elsif v_n = 1 then
      return v_names[1];
    end if;

    v_mod10 := v_n % 10;
    v_mod100 := v_n % 100;
    if v_mod10 = 1 and v_mod100 <> 11 then
      v_word := 'файл';
    elsif v_mod10 between 2 and 4 and not (v_mod100 between 12 and 14) then
      v_word := 'файла';
    else
      v_word := 'файлов';
    end if;
    return v_n::text || ' ' || v_word;
  elsif jsonb_typeof(v_json) = 'object' then
    v_name := public.er_formula_trim(coalesce(v_json ->> 'name', ''));
    if v_name <> '' and (v_json ? 'path' or v_json ? 'url' or v_json ? 'storagePath') then
      return v_name;
    end if;
  end if;

  return '—';
end;
$$;

-- Port of fieldSearchText (EntityBrowseFilters.tsx:202-228) over stored values + computed cells.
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
  v_rec record;
  v_parts text[] := array[]::text[];
  v_cells_arr jsonb;
  v_c jsonb;
  v_cdisp text;
  v_plain text;
  v_date text;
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

  if v_type in ('formula', 'numberSum') then
    if v_cell is null or jsonb_typeof(v_cell) = 'null' then
      return '';
    end if;
    if jsonb_typeof(v_cell) = 'string' then
      v_date := public.er_formula_extract_date(v_cell #>> '{}');
      if v_date is not null then
        return coalesce(public.er_format_iso_date_ru(v_date), '');
      end if;
      return public.er_formula_trim(v_cell #>> '{}');
    end if;
    v_decimals := case
      when v_type = 'formula' then coalesce(nullif(p_field -> 'formula' ->> 'decimals', '')::int, 2)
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
    if public.er_is_manual_input_enabled(p_field) and v_trim <> '' then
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

create or replace function public.er_search_match(
  p_viewer jsonb,
  p_entity_def jsonb,
  p_record public.entity_records,
  p_cells jsonb,
  p_search text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_needle text := public.er_formula_lower(public.er_formula_trim(coalesce(p_search, '')));
  v_field jsonb;
  v_fid text;
  v_text text;
begin
  if v_needle = '' then
    return true;
  end if;
  if p_entity_def is null then
    return false;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
  loop
    v_fid := v_field ->> 'id';
    if v_fid is null or v_fid = '' then
      continue;
    end if;
    -- Skip fields hidden by role (no `view` permission).
    if not public.er_field_may(p_viewer, p_record.entity_id, v_fid, 'view') then
      continue;
    end if;
    v_text := public.er_field_search_text(
      p_record.entity_id,
      p_entity_def,
      coalesce(p_record.field_values, '{}'::jsonb),
      p_cells,
      v_field
    );
    if v_text <> '' and position(v_needle in public.er_formula_lower(v_text)) > 0 then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

-- ---- browse filters (all 14 ErFilterOp ops, port of recordMatchesFilters + getBrowseFilterRawValues) ----

create or replace function public.er_browse_filter_raw_values(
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
  v_fid text := p_field ->> 'id';
  v_cells jsonb;
  v_c jsonb;
  v_out text[] := array[]::text[];
  v_raw text;
begin
  if coalesce(p_field ->> 'type', '') <> 'lookup' then
    return array[coalesce(p_values ->> v_fid, '')];
  end if;

  v_cells := public.er_condition_resolve_cells(p_entity_id, null, p_values, p_field, 0);
  for v_c in select c from jsonb_array_elements(v_cells) as c loop
    v_raw := coalesce((v_c -> 'values') ->> (v_c -> 'field' ->> 'id'), '');
    if public.er_formula_trim(v_raw) <> '' then
      v_out := v_out || v_raw;
    end if;
  end loop;

  if cardinality(v_out) > 0 then
    return v_out;
  end if;

  if public.er_is_manual_input_enabled(p_field) then
    v_raw := public.er_formula_trim(coalesce(p_values ->> v_fid, ''));
    if v_raw <> '' then
      return array[v_raw];
    end if;
  end if;

  return array[]::text[];
end;
$$;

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
  v_ids text[] := public.er_condition_field_ids(p_entity_id, p_values, p_field);
begin
  if cardinality(v_ids) > 0 then
    return v_ids;
  end if;
  if coalesce(p_field ->> 'type', '') = 'lookup' and public.er_is_manual_input_enabled(p_field) then
    return public.er_relation_ids(coalesce(p_values ->> (p_field ->> 'id'), ''));
  end if;
  return v_ids;
end;
$$;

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
  if v_type in ('formula', 'numberSum', 'daysCount', 'rollup', 'timeHours', 'relatedTimeHours') then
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

create or replace function public.er_effective_field_type(
  p_entity_id text,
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
  v_target jsonb;
begin
  if v_type <> 'lookup' then
    return v_type;
  end if;
  v_target := public.er_lookup_target(p_entity_id, p_field, 0);
  if v_target is not null and (v_target -> 'field') is not null then
    return coalesce(v_target -> 'field' ->> 'type', 'text');
  end if;
  return 'text';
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
            or (v_eff_type = 'formula' and not public.er_is_formula_date_field(v_field)) then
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

-- ---- sort key (port of getRecordFieldSortValue, field-value.ts:2464-2509) ----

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
     or (v_eff_type = 'formula' and not public.er_is_formula_date_field(v_field)) then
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

-- Collect all referenced record ids from one record (for er_labels).
create or replace function public.er_collect_record_label_ref_ids(
  p_entity_def jsonb,
  p_record public.entity_records,
  p_cell_ids jsonb default null
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids text[] := array[]::text[];
  v_field jsonb;
  v_type text;
  v_fids text[];
  v_id text;
  v_k text;
  v_arr jsonb;
begin
  if p_entity_def is not null then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
    loop
      v_type := coalesce(v_field ->> 'type', '');
      if v_type in ('relation', 'belonging', 'relationGroups') then
        v_fids := public.er_condition_field_ids(p_record.entity_id, coalesce(p_record.field_values, '{}'::jsonb), v_field);
        foreach v_id in array v_fids loop
          if v_id <> '' and not (v_id = any(v_ids)) then
            v_ids := v_ids || v_id;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  if p_cell_ids is not null and jsonb_typeof(p_cell_ids) = 'object' then
    for v_k, v_arr in select key, value from jsonb_each(p_cell_ids) loop
      if jsonb_typeof(v_arr) = 'array' then
        for v_id in select jsonb_array_elements_text(v_arr) loop
          if v_id <> '' and not (v_id = any(v_ids)) then
            v_ids := v_ids || v_id;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  if p_record.created_by is not null and btrim(p_record.created_by) <> ''
     and not (p_record.created_by = any(v_ids)) then
    v_ids := v_ids || p_record.created_by;
  end if;

  return v_ids;
end;
$$;

-- ---- core page pipeline (pure kernel taking p_viewer) ----

create or replace function public.er_records_page_internal(
  p_viewer jsonb,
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
  v_q jsonb := coalesce(p_query, '{}'::jsonb);
  v_def jsonb;
  v_perms jsonb;
  v_search text;
  v_filters jsonb;
  v_sort jsonb;
  v_sort_field text := 'createdAt';
  v_sort_dir text := 'desc';
  v_offset int := 0;
  v_limit int := 50;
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
  v_agg jsonb;
  v_agg_key text;
  v_agg_op text;
  v_agg_field text;
  v_agg_fdef jsonb;
  v_agg_val float8;
  v_facet_fid text;
  v_facet_fdef jsonb;
  v_facet_ids text[];
begin
  if jsonb_typeof(v_q) <> 'object' then
    raise exception 'p_query must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  -- Validate offset & limit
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
  end if;

  if v_q ? 'limit' and jsonb_typeof(v_q -> 'limit') <> 'null' then
    begin
      v_limit := (v_q ->> 'limit')::int;
    exception when others then
      raise exception 'Invalid limit'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_limit < 0 or v_limit > 1000 then
      raise exception 'limit must be between 0 and 1000'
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

  -- Steps 2–9 materialized into a transaction-free CTE-backed pass
  -- Compute visible rows + cells once, then derive facets, filtered/shown counts,
  -- aggregates, sorted page slice, and label refs cleanly.

  -- Facets (step 10a): distinct non-empty ids over the VISIBLE set (before search & filters).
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
        and public.er_record_visible(p_viewer, r)
        and btrim(coalesce(u, '')) <> '';
      v_facets_out := v_facets_out || jsonb_build_object(v_facet_fid, to_jsonb(coalesce(v_facet_ids, array[]::text[])));
    end loop;
  end if;

  -- Main pipeline: vis -> calc -> filtered -> shown -> totals + page + label refs
  with vis as (
    select r
    from public.entity_records r
    where r.entity_id = p_entity_id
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
    coalesce((select array_agg(rid) from ref_ids), array[]::text[])
  into
    v_total_visible,
    v_total_filtered,
    v_total_shown,
    v_items,
    v_label_ids;

  -- Aggregates (step 10): over the whole shown set (after hidden filter, before OFFSET/LIMIT).
  if v_aggregates is not null and jsonb_typeof(v_aggregates) = 'array' and jsonb_array_length(v_aggregates) > 0 then
    for v_agg in select a from jsonb_array_elements(v_aggregates) as a loop
      v_agg_key := v_agg ->> 'key';
      v_agg_op := v_agg ->> 'op';
      v_agg_field := v_agg ->> 'field';
      if v_agg_key is null or v_agg_key = '' then
        continue;
      end if;

      if v_agg_op = 'count' then
        v_agg_out := v_agg_out || jsonb_build_object(v_agg_key, to_jsonb(v_total_shown));
        continue;
      end if;

      v_agg_fdef := public.er_field_def(v_def, v_agg_field);
      if v_agg_fdef is null then
        v_agg_out := v_agg_out || jsonb_build_object(v_agg_key, 'null'::jsonb);
        continue;
      end if;

      with vis as (
        select r from public.entity_records r
        where r.entity_id = p_entity_id and public.er_record_visible(p_viewer, r)
      ),
      calc as (
        select v.r, public.er_record_cells(p_viewer, v.r, null) as bundle from vis v
      ),
      shown as (
        select c.r, c.bundle from calc c
        where public.er_search_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_search)
          and public.er_filters_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_filters)
          and (cardinality(v_exclude_ids) = 0 or not ((c.r).id = any(v_exclude_ids)))
          and (v_show_hidden or not public.er_record_hidden(c.r, v_hidden_opts))
      ),
      nums as (
        select public.er_field_numeric_value(coalesce((s.r).field_values, '{}'::jsonb), s.bundle -> 'cells', v_agg_fdef) as n
        from shown s
      )
      select case v_agg_op
        when 'sum' then sum(n::numeric)::float8
        when 'min' then min(n)
        when 'max' then max(n)
        when 'avg' then avg(n::numeric)::float8
        else null
      end
      into v_agg_val
      from nums
      where n is not null;

      v_agg_out := v_agg_out || jsonb_build_object(
        v_agg_key,
        case when v_agg_val is not null then public.er_formula_finite(v_agg_val) else 'null'::jsonb end
      );
    end loop;
  end if;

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

-- ---- Public RPC wrapper (called by client supabase.rpc("er_records_page", ...)) ----

create or replace function public.er_records_page(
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
  return public.er_records_page_internal(v_viewer, p_entity_id, p_query);
end;
$$;

revoke all on function public.er_records_page(text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_records_page(text, jsonb) from anon';
  end if;
end $$;
grant execute on function public.er_records_page(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
