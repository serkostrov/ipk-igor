-- SQL kernel record labels & nameTemplate resolver (Stream A, A-11).
-- Mirrors src/entities/entity/model/types.ts (resolveRecordNameLabel,
-- resolveRelationRecordLabel, computeRecordLabel) and field.ts scalar formatters.
--
-- Depends on:
--   - er_10_formula.sql (er_formula_extract_date, er_formula_trim, er_formula_ws)
--   - er_20_viewer.sql  (er_entity_def, er_entity_fields, er_field_def, er_relation_ids,
--                        er_field_relation_target)
--   - er_40_conditions.sql (er_resolve_list_options, er_format_iso_date_ru)
--   - er_50_cells.sql   (er_parse_decimal, er_parse_days_count, er_parse_period,
--                        er_is_days_count_field)

-- ---- scalar display formatters matching field.ts ----

create or replace function public.er_format_days_count_display(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_trim text := public.er_formula_trim(coalesce(p_raw, ''));
  v_days int;
  v_json jsonb;
  v_kind text := 'work';
begin
  if v_trim = '' then
    return '—';
  end if;
  v_days := public.er_parse_days_count(v_trim);
  if v_days is null then
    return '—';
  end if;
  if left(v_trim, 1) = '{' then
    begin
      v_json := v_trim::jsonb;
      if lower(public.er_formula_trim(coalesce(v_json ->> 'kind', ''))) = 'calendar' then
        v_kind := 'calendar';
      end if;
    exception when others then
      v_kind := 'work';
    end;
  end if;
  return v_days::text || ' ' || case when v_kind = 'calendar' then 'кал.' else 'раб.' end;
end;
$$;

create or replace function public.er_format_period_display(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  v_period jsonb := public.er_parse_period(p_raw);
  v_start text;
  v_end text;
begin
  if v_period is null then
    return '—';
  end if;
  v_start := public.er_format_iso_date_ru(v_period ->> 'start');
  v_end := public.er_format_iso_date_ru(v_period ->> 'end');
  if v_start is null or v_end is null then
    return '—';
  end if;
  if (v_period ->> 'start') = (v_period ->> 'end') then
    return v_start;
  end if;
  return v_start || ' — ' || v_end;
end;
$$;

-- Port of formatEntityNumberDisplay (field.ts:1209-1228) using regular space grouping
-- (resolveRecordNameLabel collapses all whitespace including NBSP to regular space).
create or replace function public.er_format_number_ru(
  p_raw text,
  p_decimals int default 2
)
returns text
language plpgsql
immutable
as $$
declare
  v_trim text := public.er_formula_ws(public.er_formula_trim(coalesce(p_raw, '')));
  v_days_disp text;
  v_num float8;
  v_digits int := greatest(0, least(6, coalesce(p_decimals, 2)));
  v_rounded numeric;
  v_neg boolean;
  v_abs numeric;
  v_str text;
  v_dot int;
  v_int_part text;
  v_frac_part text;
  v_grouped text := '';
  v_len int;
  v_i int;
begin
  if v_trim = '' then
    return '';
  end if;
  if left(v_trim, 1) = '{' then
    v_days_disp := public.er_format_days_count_display(v_trim);
    if v_days_disp <> '—' then
      return v_days_disp;
    end if;
  end if;
  v_num := public.er_parse_decimal(v_trim);
  if v_num is null then
    return public.er_formula_trim(coalesce(p_raw, ''));
  end if;

  v_rounded := round(v_num::numeric, v_digits);
  if v_rounded = 0 then
    return '0';
  end if;
  v_neg := v_rounded < 0;
  v_abs := abs(v_rounded);
  v_str := v_abs::text;
  v_dot := position('.' in v_str);
  if v_dot > 0 then
    v_int_part := substr(v_str, 1, v_dot - 1);
    v_frac_part := rtrim(substr(v_str, v_dot + 1), '0');
  else
    v_int_part := v_str;
    v_frac_part := '';
  end if;

  -- ru-RU Intl.NumberFormat groups thousands when >= 1000 (including 4-digit numbers -> "1 000")
  v_len := char_length(v_int_part);
  for v_i in 1..v_len loop
    if v_i > 1 and ((v_len - v_i + 1) % 3) = 0 then
      v_grouped := v_grouped || ' ';
    end if;
    v_grouped := v_grouped || substr(v_int_part, v_i, 1);
  end loop;

  return (case when v_neg then '-' else '' end)
    || v_grouped
    || (case when v_frac_part <> '' then ',' || v_frac_part else '' end);
end;
$$;

-- Port of formatEntityFieldScalarValue / formatEntityScalarFieldValue (field.ts:1266-1361).
create or replace function public.er_format_scalar_label(
  p_field jsonb,
  p_raw text
)
returns text
language plpgsql
immutable
as $$
declare
  v_type text := coalesce(p_field ->> 'type', '');
  v_trim text := public.er_formula_trim(coalesce(p_raw, ''));
  v_decimals int;
  v_formatted text;
  v_unit text;
  v_period jsonb;
  v_date text;
  v_time_match text[];
  v_hh int;
  v_mm int;
  v_with_time boolean;
begin
  if v_trim = '' then
    return '—';
  end if;

  if v_type in ('number', 'numberSum') then
    v_decimals := coalesce(nullif(p_field ->> 'decimals', '')::int, 2);
    v_formatted := public.er_format_number_ru(v_trim, v_decimals);
    if v_formatted = '' then
      return '—';
    end if;
    v_unit := public.er_formula_trim(coalesce(p_field ->> 'unitSuffix', ''));
    return case when v_unit <> '' then v_formatted || ' ' || v_unit else v_formatted end;
  end if;

  if v_type = 'boolean' then
    if v_trim = 'true' then return 'Да'; end if;
    if v_trim = 'false' then return 'Нет'; end if;
    return '—';
  end if;

  if v_type = 'datetime' then
    v_period := public.er_parse_period(v_trim);
    if v_period is not null then
      return public.er_format_period_display(v_trim);
    end if;
    v_with_time := coalesce((p_field ->> 'datetimeWithTime')::boolean, false);
    v_date := public.er_formula_extract_date(v_trim);
    if v_date is null then
      return v_trim;
    end if;
    v_formatted := public.er_format_iso_date_ru(v_date);
    if v_with_time and v_trim ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]([0-9]{2}:[0-9]{2})' then
      v_formatted := v_formatted || ' ' || substr(v_trim, 12, 5);
    end if;
    return coalesce(v_formatted, '—');
  end if;

  if v_type = 'period' then
    return public.er_format_period_display(v_trim);
  end if;

  if v_type = 'daysCount' then
    return public.er_format_days_count_display(v_trim);
  end if;

  if left(v_trim, 1) = '{' and public.er_parse_days_count(v_trim) is not null then
    return public.er_format_days_count_display(v_trim);
  end if;

  if v_type = 'time' then
    v_time_match := regexp_match(v_trim, '^([0-9]{1,2}):([0-9]{2})$');
    if v_time_match is not null then
      v_hh := v_time_match[1]::int;
      v_mm := v_time_match[2]::int;
      if v_hh between 0 and 23 and v_mm between 0 and 59 then
        return lpad(v_hh::text, 2, '0') || ':' || lpad(v_mm::text, 2, '0');
      end if;
    end if;
    return v_trim;
  end if;

  return v_trim;
end;
$$;

-- Format list field for label templates (port of formatEntityListFieldValue, types.ts:2415-2443).
create or replace function public.er_format_list_label(
  p_field jsonb,
  p_raw text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trim text := public.er_formula_trim(coalesce(p_raw, ''));
  v_multiple boolean := coalesce((p_field ->> 'listMultiple')::boolean, false);
  v_allow_other boolean := coalesce((p_field ->> 'listAllowOther')::boolean, false);
  v_ids text[];
  v_opts jsonb;
  v_id text;
  v_opt jsonb;
  v_parts text[] := array[]::text[];
  v_other_text text;
begin
  if v_trim = '' then
    return '—';
  end if;

  if not v_multiple and v_allow_other and v_trim like '__other__:%' then
    v_other_text := public.er_formula_trim(substr(v_trim, 11));
    return case when v_other_text <> '' then v_other_text else 'Другое' end;
  end if;

  v_ids := public.er_relation_ids(v_trim);
  if cardinality(v_ids) = 0 then
    return '—';
  end if;

  v_opts := public.er_resolve_list_options(p_field);
  if not v_multiple then
    v_id := v_ids[1];
    for v_opt in select o from jsonb_array_elements(v_opts) as o loop
      if (v_opt ->> 'id') = v_id then
        return coalesce(nullif(v_opt ->> 'name', ''), '—');
      end if;
    end loop;
    return '—';
  end if;

  foreach v_id in array v_ids loop
    for v_opt in select o from jsonb_array_elements(v_opts) as o loop
      if (v_opt ->> 'id') = v_id and nullif(v_opt ->> 'name', '') is not null then
        v_parts := v_parts || (v_opt ->> 'name');
        exit;
      end if;
    end loop;
  end loop;

  if cardinality(v_parts) = 0 then
    return '—';
  end if;
  return array_to_string(v_parts, ', ');
end;
$$;

-- ---- core record label resolver (port of resolveRecordNameLabel, types.ts:2446-2484) ----

create or replace function public.er_record_label_text(
  p_entity_id text,
  p_values jsonb,
  p_depth int default 0
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_name_field jsonb;
  v_name_raw text;
  v_template text;
  v_raw text;
  v_result text := '';
  v_pos int := 1;
  v_len int;
  v_open int;
  v_close int;
  v_token text;
  v_ref_field jsonb;
  v_ref_type text;
  v_part text;
  v_target_entity_id text;
  v_rel_ids text[];
  v_rel_id text;
  v_rel_rec record;
  v_rel_labels text[];
begin
  if p_depth > 3 then
    return 'Без названия';
  end if;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return 'Без названия';
  end if;

  select f into v_name_field
  from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  where coalesce((f ->> 'locked')::boolean, false)
  limit 1;

  if v_name_field is null then
    return 'Без названия';
  end if;

  v_name_raw := public.er_formula_trim(coalesce(v_vals ->> (v_name_field ->> 'id'), ''));
  v_template := public.er_formula_trim(coalesce(v_def ->> 'nameTemplate', ''));
  v_raw := case when v_name_raw <> '' then v_name_raw else v_template end;

  if v_raw = '' then
    return 'Без названия';
  end if;

  if position('{{' in v_raw) = 0 then
    return v_raw;
  end if;

  v_len := char_length(v_raw);
  while v_pos <= v_len loop
    v_open := strpos(substr(v_raw, v_pos), '{{');
    if v_open = 0 then
      v_result := v_result || substr(v_raw, v_pos);
      exit;
    end if;
    if v_open > 1 then
      v_result := v_result || substr(v_raw, v_pos, v_open - 1);
    end if;
    v_close := strpos(substr(v_raw, v_pos + v_open + 1), '}}');
    if v_close = 0 then
      v_result := v_result || substr(v_raw, v_pos + v_open - 1);
      exit;
    end if;

    v_token := public.er_formula_trim(substr(v_raw, v_pos + v_open + 1, v_close - 1));
    v_pos := v_pos + v_open + v_close + 2;

    v_ref_field := public.er_field_def(v_def, v_token);
    if v_ref_field is null or coalesce((v_ref_field ->> 'locked')::boolean, false) then
      continue;
    end if;

    v_ref_type := coalesce(v_ref_field ->> 'type', '');
    v_part := '';

    if v_ref_type = 'list' then
      v_part := public.er_format_list_label(v_ref_field, v_vals ->> v_token);
      if v_part = '—' then v_part := ''; end if;
    elsif v_ref_type = 'relation' then
      v_target_entity_id := public.er_field_relation_target(v_ref_field);
      v_rel_ids := public.er_relation_ids(v_vals ->> v_token);
      if v_target_entity_id is not null and cardinality(v_rel_ids) > 0 then
        v_rel_labels := array[]::text[];
        foreach v_rel_id in array v_rel_ids loop
          select r.entity_id, r.field_values into v_rel_rec
          from public.entity_records r
          where r.id = v_rel_id and r.entity_id = v_target_entity_id
          limit 1;
          if found then
            v_rel_labels := v_rel_labels || public.er_record_label_text(
              v_rel_rec.entity_id, v_rel_rec.field_values, p_depth + 1
            );
          else
            v_rel_labels := v_rel_labels || 'Без названия'::text;
          end if;
        end loop;
        v_part := array_to_string(v_rel_labels, ', ');
      end if;
    else
      v_part := public.er_format_scalar_label(v_ref_field, v_vals ->> v_token);
      if v_part = '—' then v_part := ''; end if;
    end if;

    v_result := v_result || coalesce(v_part, '');
  end loop;

  v_result := public.er_formula_trim(regexp_replace(v_result, '\s+', ' ', 'g'));
  return case when v_result <> '' then v_result else 'Без названия' end;
end;
$$;

-- Extract ONLY the stored field values needed to render this record's label
-- (name field + template fields), plus ids of related records referenced by template relations.
create or replace function public.er_record_label_parts(
  p_entity_def jsonb,
  p_values jsonb
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_name_field jsonb;
  v_name_id text;
  v_name_raw text;
  v_template text;
  v_raw text;
  v_needed_vals jsonb := '{}'::jsonb;
  v_related_ids text[] := array[]::text[];
  v_m text[];
  v_fid text;
  v_ref_field jsonb;
  v_rel_id text;
begin
  if p_entity_def is null then
    return jsonb_build_object('values', v_needed_vals, 'relatedIds', '[]'::jsonb);
  end if;

  select f into v_name_field
  from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
  where coalesce((f ->> 'locked')::boolean, false)
  limit 1;

  if v_name_field is not null then
    v_name_id := v_name_field ->> 'id';
    if v_vals ? v_name_id then
      v_needed_vals := v_needed_vals || jsonb_build_object(v_name_id, v_vals -> v_name_id);
    end if;
    v_name_raw := public.er_formula_trim(coalesce(v_vals ->> v_name_id, ''));
  else
    v_name_raw := '';
  end if;

  v_template := public.er_formula_trim(coalesce(p_entity_def ->> 'nameTemplate', ''));
  v_raw := case when v_name_raw <> '' then v_name_raw else v_template end;

  if position('{{' in v_raw) > 0 then
    for v_m in select regexp_matches(v_raw, '\{\{([^}]+)\}\}', 'g') loop
      v_fid := public.er_formula_trim(v_m[1]);
      if v_fid = '' then
        continue;
      end if;
      v_ref_field := public.er_field_def(p_entity_def, v_fid);
      if v_ref_field is null or coalesce((v_ref_field ->> 'locked')::boolean, false) then
        continue;
      end if;
      if v_vals ? v_fid then
        v_needed_vals := v_needed_vals || jsonb_build_object(v_fid, v_vals -> v_fid);
      end if;
      if coalesce(v_ref_field ->> 'type', '') = 'relation' then
        foreach v_rel_id in array public.er_relation_ids(v_vals ->> v_fid) loop
          if v_rel_id <> '' and not (v_rel_id = any(v_related_ids)) then
            v_related_ids := v_related_ids || v_rel_id;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'values', v_needed_vals,
    'relatedIds', to_jsonb(v_related_ids)
  );
end;
$$;

-- Public internal API: er_labels(p_ids text[]) -> ErLabels (Record<id, {entityId, label, values}>).
-- Missing record ids are omitted. Includes label stubs for template-referenced relations (depth <= 3).
create or replace function public.er_labels(p_ids text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb := '{}'::jsonb;
  v_frontier text[];
  v_next text[];
  v_seen text[] := array[]::text[];
  v_depth int := 0;
  v_rec record;
  v_def jsonb;
  v_label text;
  v_parts jsonb;
  v_rel_id text;
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return v_out;
  end if;

  select coalesce(array_agg(distinct btrim(x)) filter (where btrim(coalesce(x, '')) <> ''), array[]::text[])
  into v_frontier
  from unnest(p_ids) as x;

  while cardinality(v_frontier) > 0 and v_depth <= 3 loop
    v_next := array[]::text[];
    v_seen := v_seen || v_frontier;

    for v_rec in
      select r.id, r.entity_id, r.field_values
      from public.entity_records r
      where r.id = any(v_frontier)
    loop
      v_def := public.er_entity_def(v_rec.entity_id);
      v_label := public.er_record_label_text(v_rec.entity_id, v_rec.field_values, 0);
      v_parts := public.er_record_label_parts(v_def, v_rec.field_values);

      v_out := v_out || jsonb_build_object(
        v_rec.id,
        jsonb_build_object(
          'entityId', v_rec.entity_id,
          'label', v_label,
          'values', coalesce(v_parts -> 'values', '{}'::jsonb)
        )
      );

      if v_depth < 3 then
        for v_rel_id in
          select jsonb_array_elements_text(coalesce(v_parts -> 'relatedIds', '[]'::jsonb))
        loop
          if v_rel_id <> '' and not (v_rel_id = any(v_seen)) and not (v_rel_id = any(v_next)) then
            v_next := v_next || v_rel_id;
          end if;
        end loop;
      end if;
    end loop;

    v_frontier := v_next;
    v_depth := v_depth + 1;
  end loop;

  return v_out;
end;
$$;

-- Upgrade er_cell_relation_label (from er_50_cells.sql) to use full nameTemplate resolution.
create or replace function public.er_cell_relation_label(
  p_field jsonb,
  p_raw text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target_entity_id text;
  v_ids text[];
  v_rec_id text;
  v_rec_vals jsonb;
begin
  v_target_entity_id := public.er_field_relation_target(p_field);
  if v_target_entity_id is null then
    return null;
  end if;
  v_ids := public.er_relation_ids(p_raw);
  if cardinality(v_ids) = 0 then
    return null;
  end if;
  v_rec_id := v_ids[1];

  select r.field_values
  into v_rec_vals
  from public.entity_records r
  where r.id = v_rec_id and r.entity_id = v_target_entity_id
  limit 1;
  if not found then
    return null;
  end if;

  return public.er_record_label_text(v_target_entity_id, v_rec_vals, 0);
end;
$$;

notify pgrst, 'reload schema';
