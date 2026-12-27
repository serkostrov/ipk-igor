-- SQL kernel cells part 1: formula, numberSum, daysCount + schema versioning (Stream A, A-09).
-- Mirrors src/entities/entity/model/field-value.ts (getFormulaResult, resolveFormulaNumber,
-- isFormulaAutoSourceEmpty, getRecordFieldNumber, getRecordFieldFormulaValue) and
-- src/entities/entity/model/field.ts (parseEntityDecimal, parseEntityDaysCount, parseEntityPeriod).
--
-- Depends on:
--   - er_10_formula.sql (er_formula_parse, er_formula_eval_node, er_formula_cell_value,
--                        er_formula_extract_date, er_formula_empty, er_formula_truthy,
--                        er_formula_kind, er_formula_finite, er_formula_is_finite,
--                        er_formula_ws, er_formula_trim, er_formula_lower)
--   - er_20_viewer.sql  (er_entity_def, er_entity_fields, er_field_def, er_relation_ids,
--                        er_field_relation_target)
--
-- Computed types lookup / rollup / timeHours / relatedTimeHours report
-- cellErrors[fieldId] = 'not_implemented' here and are implemented in A-16 (er_50b_cells.sql).

-- ---- schema versioning (N1): formula definitions come from the record's snapshot ----

create or replace function public.er_schema_for_record(
  p_entity_id text,
  p_schema_version int
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select v.definition
      from public.entity_schema_versions v
      where p_schema_version is not null
        and v.entity_id = p_entity_id
        and v.version = p_schema_version
      limit 1
    ),
    public.er_entity_def(p_entity_id)
  );
$$;

-- ---- scalar & field-kind helpers (port of field.ts) ----

create or replace function public.er_is_computed_field_type(p_type text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_type, '') in (
    'numberSum',
    'formula',
    'rollup',
    'lookup',
    'timeHours',
    'relatedTimeHours'
  );
$$;

create or replace function public.er_is_manual_input_enabled(p_field jsonb)
returns boolean
language sql
immutable
as $$
  select p_field is not null
    and public.er_is_computed_field_type(p_field ->> 'type')
    and coalesce((p_field ->> 'allowManualInput')::boolean, false);
$$;

create or replace function public.er_is_formula_date_field(p_field jsonb)
returns boolean
language sql
immutable
as $$
  select p_field is not null
    and (p_field ->> 'type') = 'formula'
    and coalesce(p_field -> 'formula' ->> 'resultType', '') = 'date';
$$;

-- Port of parseEntityDecimal (field.ts:973-977): strip whitespace, first "," -> ".", finite float8.
create or replace function public.er_parse_decimal(p_raw text)
returns float8
language plpgsql
immutable
as $$
declare
  v_clean text;
  v_num float8;
begin
  if p_raw is null then
    return null;
  end if;
  -- JS: value.trim().replace(/\s/g, "").replace(",", ".") (note: only first comma in JS .replace)
  v_clean := public.er_formula_ws(public.er_formula_trim(p_raw));
  if v_clean = '' or v_clean = '-' or v_clean = '.' then
    return null;
  end if;
  if position(',' in v_clean) > 0 then
    v_clean := overlay(v_clean placing '.' from position(',' in v_clean) for 1);
  end if;
  if v_clean = '-' or v_clean = '.' then
    return null;
  end if;
  begin
    v_num := v_clean::float8;
  exception when others then
    return null;
  end;
  if not public.er_formula_is_finite(v_num) then
    return null;
  end if;
  return v_num;
end;
$$;

-- Port of parseEntityPeriod (field.ts:355-371).
create or replace function public.er_parse_period(p_raw text)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_trim text;
  v_json jsonb;
  v_start text;
  v_end text;
begin
  v_trim := public.er_formula_trim(coalesce(p_raw, ''));
  if v_trim = '' or left(v_trim, 1) <> '{' then
    return null;
  end if;
  begin
    v_json := v_trim::jsonb;
  exception when others then
    return null;
  end;
  if jsonb_typeof(v_json) <> 'object' then
    return null;
  end if;
  if jsonb_typeof(v_json -> 'start') <> 'string' or jsonb_typeof(v_json -> 'end') <> 'string' then
    return null;
  end if;
  v_start := public.er_formula_trim(v_json ->> 'start');
  v_end := public.er_formula_trim(v_json ->> 'end');
  if not (v_start ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') or not (v_end ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') then
    return null;
  end if;
  if v_start <= v_end then
    return jsonb_build_object('start', v_start, 'end', v_end);
  else
    return jsonb_build_object('start', v_end, 'end', v_start);
  end if;
end;
$$;

-- Port of parseEntityDaysCount (field.ts:750-783) returning integer `days` or null.
create or replace function public.er_parse_days_count(p_raw text)
returns int
language plpgsql
immutable
as $$
declare
  v_trim text;
  v_json jsonb;
  v_days_json jsonb;
  v_days float8;
  v_kind text;
  v_fallback text;
begin
  v_trim := public.er_formula_trim(coalesce(p_raw, ''));
  if v_trim = '' then
    return null;
  end if;

  begin
    v_json := v_trim::jsonb;
    if jsonb_typeof(v_json) <> 'object' then
      return null;
    end if;
    v_days_json := v_json -> 'days';
    if jsonb_typeof(v_days_json) = 'number' then
      v_days := (v_days_json #>> '{}')::float8;
    elsif jsonb_typeof(v_days_json) = 'string' then
      v_days := public.er_formula_to_number_text(v_days_json #>> '{}');
    else
      return null;
    end if;
    if not public.er_formula_is_finite(v_days) then
      return null;
    end if;
    if jsonb_typeof(v_json -> 'kind') <> 'string' then
      return null;
    end if;
    v_kind := lower(public.er_formula_trim(v_json ->> 'kind'));
    if v_kind not in ('calendar', 'work', 'business') then
      return null;
    end if;
    return trunc(v_days)::int;
  exception when others then
    -- Mirrors JS catch block: Number(raw.replace(",", "."))
    v_fallback := v_trim;
    if position(',' in v_fallback) > 0 then
      v_fallback := overlay(v_fallback placing '.' from position(',' in v_fallback) for 1);
    end if;
    begin
      v_days := v_fallback::float8;
    exception when others then
      return null;
    end;
    if not public.er_formula_is_finite(v_days) then
      return null;
    end if;
    return trunc(v_days)::int;
  end;
end;
$$;

-- Port of isEntityDaysCountField (field.ts:811-837).
create or replace function public.er_is_days_count_field(p_field jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  v_type text;
  v_name text;
begin
  if p_field is null then
    return false;
  end if;
  v_type := coalesce(p_field ->> 'type', '');
  if v_type = 'daysCount' then
    return true;
  end if;
  if v_type not in ('number', 'text') then
    return false;
  end if;
  v_name := public.er_formula_lower(public.er_formula_trim(coalesce(p_field ->> 'name', '')));
  if v_name = '' then
    return false;
  end if;
  if position('отсрочк' in v_name) > 0 then
    return true;
  end if;
  if left(v_name, 13) in ('приемка этапа', 'приёмка этапа') then
    return true;
  end if;
  return v_name ~ '(срок при[её]мки|приемк.*дн|приёмк.*дн)';
end;
$$;

-- Resolve first list option display name for a list field operand (field-value.ts:1699-1705).
create or replace function public.er_list_first_option_name(
  p_entity_def jsonb,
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
  v_ids text[];
  v_first text;
  v_source_id text;
  v_options jsonb;
  v_opt jsonb;
  v_other_text text;
begin
  v_ids := public.er_relation_ids(p_raw);
  if cardinality(v_ids) = 0 then
    return null;
  end if;
  v_first := v_ids[1];

  -- Handle "__other__:custom" -> custom text (or "Другое")
  if v_first like '__other__:%' then
    v_other_text := btrim(substr(v_first, 11));
    if v_other_text <> '' then
      return v_other_text;
    end if;
    return 'Другое';
  end if;

  v_options := p_field -> 'listOptions';
  v_source_id := nullif(btrim(coalesce(p_field ->> 'listSourceFieldId', '')), '');
  if (v_options is null or jsonb_typeof(v_options) <> 'array' or jsonb_array_length(v_options) = 0)
     and v_source_id is not null then
    -- Search entities for listSourceFieldId (entity-level or cross-entity shared list)
    select f -> 'listOptions'
    into v_options
    from public.entities e,
         lateral jsonb_array_elements(public.er_entity_fields(e.definition)) as f
    where (f ->> 'id') = v_source_id
      and jsonb_typeof(f -> 'listOptions') = 'array'
    limit 1;
  end if;

  if v_options is null or jsonb_typeof(v_options) <> 'array' then
    return null;
  end if;

  for v_opt in select o from jsonb_array_elements(v_options) as o loop
    if (v_opt ->> 'id') = v_first then
      return nullif(v_opt ->> 'name', '');
    end if;
  end loop;

  return null;
end;
$$;

-- Simple relation label for formula operands (uses target name field; extended with nameTemplate in A-11).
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
  v_target_def jsonb;
  v_name_field_id text;
  v_rec_vals jsonb;
  v_label text;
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

  v_target_def := public.er_entity_def(v_target_entity_id);
  if v_target_def is null then
    return null;
  end if;

  select f ->> 'id'
  into v_name_field_id
  from jsonb_array_elements(public.er_entity_fields(v_target_def)) as f
  where coalesce((f ->> 'locked')::boolean, false)
  limit 1;

  if v_name_field_id is null then
    return 'Без названия';
  end if;

  v_label := nullif(btrim(coalesce(v_rec_vals ->> v_name_field_id, '')), '');
  return coalesce(v_label, 'Без названия');
end;
$$;

-- Resolve field definition from the record's schema snapshot, falling back to live definition.
create or replace function public.er_record_field_def(
  p_schema_def jsonb,
  p_live_def jsonb,
  p_field_id text
)
returns jsonb
language sql
immutable
as $$
  select coalesce(
    public.er_field_def(p_schema_def, p_field_id),
    public.er_field_def(p_live_def, p_field_id)
  );
$$;

-- ---- formula active-source completeness (port of areFormulaActiveSourcesIncomplete + isFieldMissingForManualSource) ----

create or replace function public.er_formula_active_sources_incomplete(
  p_viewer jsonb,
  p_record public.entity_records,
  p_schema_def jsonb,
  p_live_def jsonb,
  p_expression text,
  p_operands jsonb,
  p_today text,
  p_depth int default 0,
  p_stack text[] default array[]::text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parsed jsonb;
begin
  if btrim(coalesce(p_expression, '')) = '' then
    return true;
  end if;
  v_parsed := public.er_formula_parse(p_expression);
  if (v_parsed ->> 'ok')::boolean is not true then
    return true;
  end if;
  if jsonb_array_length(coalesce(v_parsed -> 'refs', '[]'::jsonb)) = 0 then
    return public.er_formula_kind(
      public.er_formula_eval_node(v_parsed -> 'ast', coalesce(p_operands, '{}'::jsonb), p_today)
    ) = 'null';
  end if;
  return public.er_formula_node_sources_incomplete(
    v_parsed -> 'ast',
    coalesce(p_operands, '{}'::jsonb),
    p_today,
    p_viewer,
    p_record,
    p_schema_def,
    p_live_def,
    p_depth,
    p_stack
  );
end;
$$;

create or replace function public.er_field_missing_for_manual_source(
  p_viewer jsonb,
  p_record public.entity_records,
  p_schema_def jsonb,
  p_live_def jsonb,
  p_field_id text,
  p_today text,
  p_depth int,
  p_stack text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ref jsonb;
  v_ref_type text;
  v_expr text;
  v_parsed jsonb;
  v_ops jsonb := '{}'::jsonb;
  v_rid text;
  v_key text;
  v_next_stack text[];
  v_sum_id text;
  v_has_any boolean := false;
begin
  if p_depth > 8 then
    return true;
  end if;
  v_ref := public.er_record_field_def(p_schema_def, p_live_def, p_field_id);
  if v_ref is null then
    return true;
  end if;

  -- Manual-enabled computed fields count only by stored value (avoids circular VAT deadlocks).
  if public.er_is_manual_input_enabled(v_ref) then
    return btrim(coalesce(p_record.field_values ->> p_field_id, '')) = '';
  end if;

  v_ref_type := coalesce(v_ref ->> 'type', '');

  if v_ref_type = 'formula' then
    v_expr := coalesce(v_ref -> 'formula' ->> 'expression', '');
    if btrim(v_expr) = '' then
      return true;
    end if;
    v_parsed := public.er_formula_parse(v_expr);
    if (v_parsed ->> 'ok')::boolean is not true then
      return true;
    end if;
    v_key := p_record.id || ':' || p_field_id;
    v_next_stack := case when v_key = any(p_stack) then p_stack else p_stack || v_key end;
    for v_rid in
      select jsonb_array_elements_text(coalesce(v_parsed -> 'refs', '[]'::jsonb))
    loop
      v_ops := v_ops || jsonb_build_object(
        v_rid,
        public.er_cell(p_viewer, p_record, v_rid, v_next_stack)
      );
    end loop;
    return public.er_formula_active_sources_incomplete(
      p_viewer,
      p_record,
      p_schema_def,
      p_live_def,
      v_expr,
      v_ops,
      p_today,
      p_depth + 1,
      v_next_stack
    );
  end if;

  if v_ref_type = 'numberSum' then
    if jsonb_typeof(v_ref -> 'sumFieldIds') = 'array' then
      for v_sum_id in select jsonb_array_elements_text(v_ref -> 'sumFieldIds') loop
        if btrim(v_sum_id) <> '' and btrim(coalesce(p_record.field_values ->> btrim(v_sum_id), '')) <> '' then
          v_has_any := true;
          exit;
        end if;
      end loop;
    end if;
    return not v_has_any;
  end if;

  if public.er_is_computed_field_type(v_ref_type) then
    -- lookup / rollup / timeHours / relatedTimeHours are implemented in A-16
    return true;
  end if;

  return btrim(coalesce(p_record.field_values ->> p_field_id, '')) = '';
end;
$$;

create or replace function public.er_formula_node_sources_incomplete(
  p_node jsonb,
  p_operands jsonb,
  p_today text,
  p_viewer jsonb,
  p_record public.entity_records,
  p_schema_def jsonb,
  p_live_def jsonb,
  p_depth int,
  p_stack text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ntype text := coalesce(p_node ->> 'type', '');
  v_op text;
  v_args jsonb;
  v_arg jsonb;
  v_lhs jsonb;
  v_rhs jsonb;
  v_cond jsonb;
  v_taken jsonb;
begin
  case v_ntype
    when 'number', 'string', 'boolean' then
      return false;
    when 'ref' then
      return public.er_field_missing_for_manual_source(
        p_viewer,
        p_record,
        p_schema_def,
        p_live_def,
        p_node ->> 'fieldId',
        p_today,
        p_depth,
        p_stack
      );
    when 'unary' then
      return public.er_formula_node_sources_incomplete(
        p_node -> 'arg', p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
      );
    when 'binary' then
      v_op := p_node ->> 'op';
      v_lhs := p_node -> 'left';
      v_rhs := p_node -> 'right';
      if v_op = 'AND' then
        if public.er_formula_node_sources_incomplete(
          v_lhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        ) then
          return true;
        end if;
        if not public.er_formula_truthy(public.er_formula_eval_node(v_lhs, p_operands, p_today)) then
          return false;
        end if;
        return public.er_formula_node_sources_incomplete(
          v_rhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        );
      elsif v_op = 'OR' then
        if public.er_formula_node_sources_incomplete(
          v_lhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        ) then
          return true;
        end if;
        if public.er_formula_truthy(public.er_formula_eval_node(v_lhs, p_operands, p_today)) then
          return false;
        end if;
        return public.er_formula_node_sources_incomplete(
          v_rhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        );
      else
        return public.er_formula_node_sources_incomplete(
          v_lhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        ) or public.er_formula_node_sources_incomplete(
          v_rhs, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        );
      end if;
    when 'call' then
      v_op := p_node ->> 'name';
      v_args := coalesce(p_node -> 'args', '[]'::jsonb);
      if v_op = 'IF' and jsonb_array_length(v_args) >= 3 then
        v_cond := v_args -> 0;
        if public.er_formula_node_sources_incomplete(
          v_cond, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        ) then
          return true;
        end if;
        if public.er_formula_truthy(public.er_formula_eval_node(v_cond, p_operands, p_today)) then
          v_taken := v_args -> 1;
        else
          v_taken := v_args -> 2;
        end if;
        return public.er_formula_node_sources_incomplete(
          v_taken, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
        );
      elsif v_op = 'COALESCE' then
        if jsonb_array_length(v_args) = 0 then
          return true;
        end if;
        for v_arg in select jsonb_array_elements(v_args) loop
          if public.er_formula_node_sources_incomplete(
            v_arg, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
          ) then
            continue;
          end if;
          if not public.er_formula_empty(public.er_formula_eval_node(v_arg, p_operands, p_today)) then
            return false;
          end if;
        end loop;
        return true;
      else
        for v_arg in select jsonb_array_elements(v_args) loop
          if public.er_formula_node_sources_incomplete(
            v_arg, p_operands, p_today, p_viewer, p_record, p_schema_def, p_live_def, p_depth, p_stack
          ) then
            return true;
          end if;
        end loop;
        return false;
      end if;
    else
      return false;
  end case;
end;
$$;

-- ---- public internal API: er_cell, er_record_cells, er_record_values_jsonb ----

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

    if public.er_is_formula_date_field(v_field) then
      if btrim(v_expr) <> '' then
        v_parsed := public.er_formula_parse(v_expr);
        if (v_parsed ->> 'ok')::boolean is true then
          for v_ref_id in
            select jsonb_array_elements_text(coalesce(v_parsed -> 'refs', '[]'::jsonb))
          loop
            v_operands := v_operands || jsonb_build_object(
              v_ref_id,
              public.er_cell(p_viewer, p_record, v_ref_id, v_next_stack)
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
            public.er_cell(p_viewer, p_record, v_ref_id, v_next_stack)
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

-- Collect all computed cells (plus daysCount) of one record: { cells, cellIds, cellErrors }.
create or replace function public.er_record_cells(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field_ids text[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_live_def jsonb := public.er_entity_def(p_record.entity_id);
  v_schema_def jsonb := public.er_schema_for_record(p_record.entity_id, p_record.schema_version);
  v_cells jsonb := '{}'::jsonb;
  v_cell_ids jsonb := '{}'::jsonb;
  v_cell_errors jsonb := '{}'::jsonb;
  v_field jsonb;
  v_fid text;
  v_type text;
  v_schema_field jsonb;
  v_expr text;
  v_parsed jsonb;
  v_val jsonb;
begin
  if v_live_def is null then
    return jsonb_build_object(
      'cells', v_cells,
      'cellIds', v_cell_ids,
      'cellErrors', v_cell_errors
    );
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_live_def)) as f
  loop
    v_fid := v_field ->> 'id';
    if v_fid is null or v_fid = '' then
      continue;
    end if;
    if p_field_ids is not null and not (v_fid = any(p_field_ids)) then
      continue;
    end if;

    v_type := coalesce(v_field ->> 'type', '');
    if v_type not in ('formula', 'numberSum', 'daysCount', 'lookup', 'rollup', 'timeHours', 'relatedTimeHours') then
      continue;
    end if;

    if v_type in ('lookup', 'rollup', 'timeHours', 'relatedTimeHours') then
      v_cells := v_cells || jsonb_build_object(v_fid, 'null'::jsonb);
      v_cell_errors := v_cell_errors || jsonb_build_object(v_fid, '"not_implemented"'::jsonb);
      continue;
    end if;

    v_val := public.er_cell(p_viewer, p_record, v_fid, array[]::text[]);
    v_cells := v_cells || jsonb_build_object(v_fid, coalesce(v_val, 'null'::jsonb));

    if v_type = 'formula' and (v_val is null or jsonb_typeof(v_val) = 'null') then
      v_schema_field := public.er_record_field_def(v_schema_def, v_live_def, v_fid);
      v_expr := coalesce(v_schema_field -> 'formula' ->> 'expression', '');
      if btrim(v_expr) <> '' then
        v_parsed := public.er_formula_parse(v_expr);
        if (v_parsed ->> 'ok')::boolean is not true then
          v_cell_errors := v_cell_errors || jsonb_build_object(
            v_fid,
            to_jsonb(coalesce(v_parsed ->> 'error', 'invalid_formula'))
          );
        end if;
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'cells', v_cells,
    'cellIds', v_cell_ids,
    'cellErrors', v_cell_errors
  );
end;
$$;

-- Merge stored field_values with materialized computed cells (values ∪ cells) as text scalars.
create or replace function public.er_record_values_jsonb(
  p_viewer jsonb,
  p_record public.entity_records,
  p_cells jsonb default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb := coalesce(p_record.field_values, '{}'::jsonb);
  v_cells jsonb;
  v_k text;
  v_v jsonb;
begin
  if p_cells is not null then
    v_cells := case when p_cells ? 'cells' then p_cells -> 'cells' else p_cells end;
  else
    v_cells := public.er_record_cells(p_viewer, p_record, null) -> 'cells';
  end if;

  if v_cells is null or jsonb_typeof(v_cells) <> 'object' then
    return v_out;
  end if;

  for v_k, v_v in select key, value from jsonb_each(v_cells) loop
    if v_v is not null and jsonb_typeof(v_v) <> 'null' then
      v_out := v_out || jsonb_build_object(v_k, to_jsonb(v_v #>> '{}'));
    end if;
  end loop;

  return v_out;
end;
$$;

notify pgrst, 'reload schema';
