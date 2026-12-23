-- SQL kernel cells part 2: lookup, rollup, timeHours, relatedTimeHours (Stream A, A-16).
-- Mirrors src/entities/entity/model/field-value.ts (resolveRecordFieldCells,
-- getRecordFieldNumber, getRecordFieldFormulaValue, getRecordFieldIds, getRollupResult,
-- sumRecordCombinedTimeHours, getRelatedTimeHoursResult) and
-- src/entities/entity/model/time-tracking.ts (getEntityTimeTracking, sumRecordTimeHours).
--
-- Depends on:
--   - er_10_formula.sql (+ 20261222210000_formula_duration.sql, 20261223172000_formula_date_parts.sql)
--   - er_20_viewer.sql
--   - er_30_visibility.sql (er_record_visible, er_lookup_target, er_lookup_user_anchor)
--   - er_40_conditions.sql (er_condition_match, er_collect_relation_group_leaf_ids)
--   - er_50_cells.sql (+ 20261222211000_dev_request_time_to_publish.sql)
--   - er_60_labels.sql (er_cell_relation_label)

-- ---- relationGroups depth extraction (port of collectRelationGroupsIdsAtDepth) ----

create or replace function public.er_collect_relation_group_ids_at_depth(
  p_nodes jsonb,
  p_depth int
)
returns text[]
language plpgsql
immutable
as $$
declare
  v_out text[] := array[]::text[];
  v_node jsonb;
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
    if coalesce(p_depth, 0) <= 0 then
      v_id := btrim(coalesce(v_node ->> 'id', ''));
      if v_id <> '' and not (v_id = any(v_out)) then
        v_out := v_out || v_id;
      end if;
    else
      v_sub := public.er_collect_relation_group_ids_at_depth(v_node -> 'children', p_depth - 1);
      foreach v_el in array v_sub loop
        if v_el <> '' and not (v_el = any(v_out)) then
          v_out := v_out || v_el;
        end if;
      end loop;
    end if;
  end loop;
  return v_out;
end;
$$;

-- ---- er_lookup_target: extend with relationGroups support on viaFieldId (field-value.ts:640) ----

create or replace function public.er_lookup_target(
  p_entity_id text,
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
  v_lookup jsonb;
  v_def jsonb;
  v_bridge jsonb;
  v_bridge_type text;
  v_bridge_target_id text;
  v_bridge_target_def jsonb;
  v_via_field_id text;
  v_via_field jsonb;
  v_via_target_id text;
  v_target_def jsonb;
  v_target_field_id text;
  v_target_field jsonb;
  v_nested jsonb;
  v_rg_levels jsonb;
  v_rg_depth int;
begin
  if p_depth >= 4 or p_field is null or p_field ->> 'type' <> 'lookup' then
    return null;
  end if;

  v_lookup := p_field -> 'lookup';
  if v_lookup is null or jsonb_typeof(v_lookup) <> 'object' then
    return null;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return null;
  end if;

  v_bridge := public.er_field_def(v_def, v_lookup ->> 'relationFieldId');
  if v_bridge is null then
    return null;
  end if;

  v_bridge_type := coalesce(v_bridge ->> 'type', '');
  if v_bridge_type in ('relation', 'belonging') then
    v_bridge_target_id := public.er_field_relation_target(v_bridge);
  elsif v_bridge_type = 'relationGroups' then
    v_rg_levels := v_bridge -> 'relationGroups' -> 'levels';
    if v_rg_levels is not null and jsonb_typeof(v_rg_levels) = 'array' and jsonb_array_length(v_rg_levels) > 0 then
      if v_lookup ->> 'relationGroupsDepth' is not null
         and (v_lookup ->> 'relationGroupsDepth') ~ '^-?[0-9]+$' then
        v_rg_depth := greatest(0, least(jsonb_array_length(v_rg_levels) - 1, (v_lookup ->> 'relationGroupsDepth')::int));
      else
        v_rg_depth := jsonb_array_length(v_rg_levels) - 1;
      end if;
      v_bridge_target_id := nullif(btrim(coalesce(v_rg_levels -> v_rg_depth -> 'source' ->> 'entityId', '')), '');
    end if;
  elsif v_bridge_type = 'lookup' then
    v_nested := public.er_lookup_target(p_entity_id, v_bridge, p_depth + 1);
    if v_nested is null then
      return null;
    end if;
    v_bridge_target_id := public.er_field_relation_target(v_nested -> 'field');
    if v_bridge_target_id is null and (v_nested -> 'field' ->> 'type') = 'lookup' then
      v_nested := public.er_lookup_target(v_nested ->> 'entityId', v_nested -> 'field', p_depth + 1);
      if v_nested is not null then
        v_bridge_target_id := public.er_field_relation_target(v_nested -> 'field');
      end if;
    end if;
  else
    return null;
  end if;

  if v_bridge_target_id is null then
    return null;
  end if;

  v_bridge_target_def := public.er_entity_def(v_bridge_target_id);
  if v_bridge_target_def is null then
    return null;
  end if;

  v_via_field_id := nullif(btrim(coalesce(v_lookup ->> 'viaFieldId', '')), '');
  if v_via_field_id is not null then
    v_via_field := public.er_field_def(v_bridge_target_def, v_via_field_id);
    if v_via_field is null then
      return null;
    end if;
    if coalesce(v_via_field ->> 'type', '') = 'relationGroups' then
      v_rg_levels := v_via_field -> 'relationGroups' -> 'levels';
      if v_rg_levels is not null and jsonb_typeof(v_rg_levels) = 'array' and jsonb_array_length(v_rg_levels) > 0 then
        if v_lookup ->> 'viaRelationGroupsDepth' is not null
           and (v_lookup ->> 'viaRelationGroupsDepth') ~ '^-?[0-9]+$' then
          v_rg_depth := greatest(0, least(jsonb_array_length(v_rg_levels) - 1, (v_lookup ->> 'viaRelationGroupsDepth')::int));
        else
          v_rg_depth := jsonb_array_length(v_rg_levels) - 1;
        end if;
        v_via_target_id := nullif(btrim(coalesce(v_rg_levels -> v_rg_depth -> 'source' ->> 'entityId', '')), '');
      end if;
    else
      v_via_target_id := public.er_field_relation_target(v_via_field);
    end if;
    if v_via_target_id is null then
      return null;
    end if;
    v_target_def := public.er_entity_def(v_via_target_id);
    if v_target_def is null then
      return null;
    end if;
    v_bridge_target_id := v_via_target_id;
  else
    v_target_def := v_bridge_target_def;
  end if;

  v_target_field_id := nullif(btrim(coalesce(v_lookup ->> 'targetFieldId', '')), '');
  if v_target_field_id is null then
    return null;
  end if;
  v_target_field := public.er_field_def(v_target_def, v_target_field_id);
  if v_target_field is null then
    return null;
  end if;

  return jsonb_build_object(
    'relationField', v_bridge,
    'entityId', v_bridge_target_id,
    'field', v_target_field
  );
end;
$$;

-- ---- shared list options resolver (port of resolveEntityListFieldOptions) ----

create or replace function public.er_resolve_list_options(p_field jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_source_id text;
  v_options jsonb;
begin
  if p_field is null then
    return '[]'::jsonb;
  end if;
  v_source_id := nullif(btrim(coalesce(p_field ->> 'listSourceFieldId', '')), '');
  if v_source_id is not null then
    select f -> 'listOptions'
    into v_options
    from public.entities e,
         lateral jsonb_array_elements(public.er_entity_fields(e.definition)) as f
    where (f ->> 'id') = v_source_id
      and jsonb_typeof(f -> 'listOptions') = 'array'
    limit 1;
    if v_options is not null and jsonb_typeof(v_options) = 'array' then
      return v_options;
    end if;
  end if;
  if jsonb_typeof(p_field -> 'listOptions') = 'array' then
    return p_field -> 'listOptions';
  end if;
  return '[]'::jsonb;
end;
$$;

-- ---- field value kind (port of getEntityFieldValueKind, field-value.ts:1322) ----

create or replace function public.er_field_value_kind(
  p_entity_id text,
  p_field jsonb,
  p_depth int default 0
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_type text;
  v_rt text;
  v_target jsonb;
begin
  if p_field is null then
    return 'text';
  end if;
  v_type := coalesce(p_field ->> 'type', '');
  case v_type
    when 'list' then return 'list';
    when 'relation', 'belonging', 'relationGroups' then return 'relation';
    when 'boolean' then return 'boolean';
    when 'number', 'numberSum', 'rollup', 'timeHours', 'relatedTimeHours', 'daysCount' then return 'number';
    when 'formula' then
      v_rt := coalesce(p_field -> 'formula' ->> 'resultType', '');
      if v_rt = 'date' then return 'date'; end if;
      if v_rt = 'text' then return 'text'; end if;
      return 'number';
    when 'datetime', 'period' then return 'date';
    when 'time' then return 'text';
    when 'lookup' then
      if p_depth >= 4 then
        return 'text';
      end if;
      if public.er_lookup_user_anchor(p_entity_id, p_field, p_depth) is not null then
        return 'relation';
      end if;
      v_target := public.er_lookup_target(p_entity_id, p_field, p_depth);
      if v_target is null then
        return 'text';
      end if;
      return public.er_field_value_kind(v_target ->> 'entityId', v_target -> 'field', p_depth + 1);
    else
      return 'text';
  end case;
end;
$$;

-- ---- lookup cell resolution (port of resolveRecordFieldCells + viaFieldId + relationGroups) ----

create or replace function public.er_extract_rg_ids(
  p_raw text,
  p_rg_depth int default null
)
returns text[]
language plpgsql
immutable
as $$
declare
  v_parsed jsonb;
begin
  if btrim(coalesce(p_raw, '')) = '' then
    return array[]::text[];
  end if;
  begin
    v_parsed := btrim(p_raw)::jsonb;
  exception when others then
    return array[]::text[];
  end;
  if p_rg_depth is not null then
    return public.er_collect_relation_group_ids_at_depth(v_parsed, greatest(0, p_rg_depth));
  end if;
  return public.er_collect_relation_group_leaf_ids(v_parsed);
end;
$$;

-- Resolve lookup cells into jsonb array of { entityId, recordId, fieldId }.
-- Mirrors resolveRecordFieldCells (field-value.ts:1430), depth limit = 4.
create or replace function public.er_lookup_resolve_cells(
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
  v_rg_depth int;
  v_via_rg_depth int;
  v_bridge_ids text[] := array[]::text[];
  v_bridge_cells jsonb;
  v_bcell jsonb;
  v_bcell_rec public.entity_records;
  v_bcell_def jsonb;
  v_bcell_field jsonb;
  v_via_field_id text;
  v_bridge_id text;
  v_bridge_rec public.entity_records;
  v_bridge_def jsonb;
  v_via_field jsonb;
  v_via_ids text[];
  v_via_id text;
  v_rec public.entity_records;
  v_id text;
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
        'fieldId', p_field ->> 'id'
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

  if v_lookup ->> 'relationGroupsDepth' is not null
     and (v_lookup ->> 'relationGroupsDepth') ~ '^-?[0-9]+$' then
    v_rg_depth := (v_lookup ->> 'relationGroupsDepth')::int;
  else
    v_rg_depth := null;
  end if;

  if v_lookup ->> 'viaRelationGroupsDepth' is not null
     and (v_lookup ->> 'viaRelationGroupsDepth') ~ '^-?[0-9]+$' then
    v_via_rg_depth := (v_lookup ->> 'viaRelationGroupsDepth')::int;
  else
    v_via_rg_depth := null;
  end if;

  -- Extract bridge target record ids (relation / belonging / relationGroups / nested lookup)
  if v_bridge_type in ('relation', 'belonging') then
    v_bridge_ids := public.er_relation_ids(coalesce(p_values, '{}'::jsonb) ->> (v_bridge ->> 'id'));
  elsif v_bridge_type = 'relationGroups' then
    v_bridge_ids := public.er_extract_rg_ids(coalesce(p_values, '{}'::jsonb) ->> (v_bridge ->> 'id'), v_rg_depth);
  elsif v_bridge_type = 'lookup' then
    v_bridge_cells := public.er_lookup_resolve_cells(p_entity_id, p_record_id, p_values, v_bridge, p_depth + 1);
    for v_bcell in select c from jsonb_array_elements(v_bridge_cells) as c loop
      select * into v_bcell_rec
      from public.entity_records r
      where r.id = (v_bcell ->> 'recordId') and r.entity_id = (v_bcell ->> 'entityId')
      limit 1;
      if not found then
        continue;
      end if;
      v_bcell_def := public.er_entity_def(v_bcell_rec.entity_id);
      v_bcell_field := public.er_field_def(v_bcell_def, v_bcell ->> 'fieldId');
      if v_bcell_field is not null and (v_bcell_field ->> 'type') in ('relation', 'belonging') then
        foreach v_id in array public.er_relation_ids(v_bcell_rec.field_values ->> (v_bcell_field ->> 'id')) loop
          if v_id <> '' and not (v_id = any(v_bridge_ids)) then
            v_bridge_ids := v_bridge_ids || v_id;
          end if;
        end loop;
      end if;
    end loop;
  else
    return v_out;
  end if;

  v_via_field_id := nullif(btrim(coalesce(v_lookup ->> 'viaFieldId', '')), '');

  foreach v_bridge_id in array v_bridge_ids loop
    if v_via_field_id is not null then
      select * into v_bridge_rec
      from public.entity_records r
      where r.id = v_bridge_id
      limit 1;
      if not found then
        continue;
      end if;
      v_bridge_def := public.er_entity_def(v_bridge_rec.entity_id);
      v_via_field := public.er_field_def(v_bridge_def, v_via_field_id);
      if v_via_field is null then
        continue;
      end if;
      if (v_via_field ->> 'type') in ('relation', 'belonging') then
        v_via_ids := public.er_relation_ids(v_bridge_rec.field_values ->> v_via_field_id);
      elsif (v_via_field ->> 'type') = 'relationGroups' then
        v_via_ids := public.er_extract_rg_ids(v_bridge_rec.field_values ->> v_via_field_id, v_via_rg_depth);
      else
        v_via_ids := array[]::text[];
      end if;

      foreach v_via_id in array v_via_ids loop
        select * into v_rec
        from public.entity_records r
        where r.id = v_via_id and r.entity_id = v_target_entity_id
        limit 1;
        if not found then
          continue;
        end if;
        if (v_target_field ->> 'type') = 'lookup' then
          v_sub := public.er_lookup_resolve_cells(
            v_target_entity_id, v_rec.id, v_rec.field_values, v_target_field, p_depth + 1
          );
          v_out := v_out || v_sub;
        else
          v_out := v_out || jsonb_build_array(
            jsonb_build_object(
              'entityId', v_target_entity_id,
              'recordId', v_rec.id,
              'fieldId', v_target_field ->> 'id'
            )
          );
        end if;
      end loop;
    else
      select * into v_rec
      from public.entity_records r
      where r.id = v_bridge_id and r.entity_id = v_target_entity_id
      limit 1;
      if not found then
        continue;
      end if;
      if (v_target_field ->> 'type') = 'lookup' then
        v_sub := public.er_lookup_resolve_cells(
          v_target_entity_id, v_rec.id, v_rec.field_values, v_target_field, p_depth + 1
        );
        v_out := v_out || v_sub;
      else
        v_out := v_out || jsonb_build_array(
          jsonb_build_object(
            'entityId', v_target_entity_id,
            'recordId', v_rec.id,
            'fieldId', v_target_field ->> 'id'
          )
        );
      end if;
    end if;
  end loop;

  return v_out;
end;
$$;

-- ---- lookup cellIds (port of getRecordFieldIds for lookup, field-value.ts:1540) ----

create or replace function public.er_lookup_cell_ids(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field jsonb
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_def jsonb;
  v_lookup jsonb;
  v_bridge jsonb;
  v_target jsonb;
  v_display_on_users boolean := false;
  v_via_field_id text;
  v_rg_depth int;
  v_via_rg_depth int;
  v_bridge_ids text[];
  v_bridge_id text;
  v_bridge_rec public.entity_records;
  v_bridge_def jsonb;
  v_via_field jsonb;
  v_via_ids text[];
  v_out text[] := array[]::text[];
  v_cells jsonb;
  v_cell jsonb;
  v_crec public.entity_records;
  v_cdef jsonb;
  v_cfield jsonb;
  v_ctype text;
  v_nested text[];
  v_id text;
  v_raw text;
  v_tfield jsonb;
  v_ttype text;
begin
  if p_field is null or coalesce(p_field ->> 'type', '') <> 'lookup' then
    return v_out;
  end if;

  v_entity_def := public.er_entity_def(p_record.entity_id);
  v_lookup := p_field -> 'lookup';
  if v_lookup is not null and jsonb_typeof(v_lookup) = 'object' then
    v_bridge := public.er_field_def(v_entity_def, v_lookup ->> 'relationFieldId');
    v_target := public.er_lookup_target(p_record.entity_id, p_field, 0);
    if v_bridge is not null and v_target is not null then
      v_display_on_users :=
        (v_target ->> 'entityId') = 'entity-system-users'
        and public.er_field_value_kind(v_target ->> 'entityId', v_target -> 'field', 0) <> 'relation';

      v_via_field_id := nullif(btrim(coalesce(v_lookup ->> 'viaFieldId', '')), '');
      if v_lookup ->> 'relationGroupsDepth' is not null
         and (v_lookup ->> 'relationGroupsDepth') ~ '^-?[0-9]+$' then
        v_rg_depth := (v_lookup ->> 'relationGroupsDepth')::int;
      end if;
      if v_lookup ->> 'viaRelationGroupsDepth' is not null
         and (v_lookup ->> 'viaRelationGroupsDepth') ~ '^-?[0-9]+$' then
        v_via_rg_depth := (v_lookup ->> 'viaRelationGroupsDepth')::int;
      end if;

      if v_via_field_id is not null and v_display_on_users then
        v_bridge_ids := case
          when (v_bridge ->> 'type') in ('relation', 'belonging') then
            public.er_relation_ids(p_record.field_values ->> (v_bridge ->> 'id'))
          when (v_bridge ->> 'type') = 'relationGroups' then
            public.er_extract_rg_ids(p_record.field_values ->> (v_bridge ->> 'id'), v_rg_depth)
          else array[]::text[]
        end;
        foreach v_bridge_id in array v_bridge_ids loop
          select * into v_bridge_rec from public.entity_records r where r.id = v_bridge_id limit 1;
          if not found then continue; end if;
          v_bridge_def := public.er_entity_def(v_bridge_rec.entity_id);
          v_via_field := public.er_field_def(v_bridge_def, v_via_field_id);
          if v_via_field is null then continue; end if;
          if public.er_field_relation_target(v_via_field) = 'entity-system-users' then
            v_via_ids := case
              when (v_via_field ->> 'type') in ('relation', 'belonging') then
                public.er_relation_ids(v_bridge_rec.field_values ->> v_via_field_id)
              when (v_via_field ->> 'type') = 'relationGroups' then
                public.er_extract_rg_ids(v_bridge_rec.field_values ->> v_via_field_id, v_via_rg_depth)
              else array[]::text[]
            end;
            foreach v_id in array v_via_ids loop
              if v_id <> '' and not (v_id = any(v_out)) then
                v_out := v_out || v_id;
              end if;
            end loop;
          end if;
        end loop;
        if cardinality(v_out) > 0 then
          return v_out;
        end if;
      end if;

      if v_via_field_id is null and v_display_on_users
         and public.er_field_relation_target(v_bridge) = 'entity-system-users' then
        v_out := public.er_relation_ids(p_record.field_values ->> (v_bridge ->> 'id'));
        if cardinality(v_out) > 0 then
          return v_out;
        end if;
      end if;
    end if;
  end if;

  v_cells := public.er_lookup_resolve_cells(
    p_record.entity_id, p_record.id, p_record.field_values, p_field, 0
  );

  for v_cell in select c from jsonb_array_elements(v_cells) as c loop
    select * into v_crec
    from public.entity_records r
    where r.id = (v_cell ->> 'recordId') and r.entity_id = (v_cell ->> 'entityId')
    limit 1;
    if not found then
      continue;
    end if;
    v_cdef := public.er_entity_def(v_crec.entity_id);
    v_cfield := public.er_field_def(v_cdef, v_cell ->> 'fieldId');
    if v_cfield is null then
      continue;
    end if;
    v_ctype := coalesce(v_cfield ->> 'type', '');
    if v_ctype in ('list', 'relation', 'belonging') then
      v_nested := public.er_relation_ids(v_crec.field_values ->> (v_cfield ->> 'id'));
    elsif v_ctype = 'relationGroups' then
      v_nested := public.er_extract_rg_ids(v_crec.field_values ->> (v_cfield ->> 'id'), null);
    else
      v_nested := array[]::text[];
    end if;

    if cardinality(v_nested) > 0 then
      foreach v_id in array v_nested loop
        if v_id <> '' and not (v_id = any(v_out)) then
          v_out := v_out || v_id;
        end if;
      end loop;
    elsif v_crec.entity_id <> p_record.entity_id and btrim(v_crec.id) <> '' then
      if not (btrim(v_crec.id) = any(v_out)) then
        v_out := v_out || btrim(v_crec.id);
      end if;
    end if;
  end loop;

  if cardinality(v_out) > 0 then
    return v_out;
  end if;

  -- Stored fallback when live lookup is empty (allowManualInput / copied stored slot)
  v_raw := coalesce(p_record.field_values ->> (p_field ->> 'id'), '');
  if btrim(v_raw) <> '' then
    v_target := coalesce(v_target, public.er_lookup_target(p_record.entity_id, p_field, 0));
    v_tfield := case when v_target is not null then v_target -> 'field' else null end;
    v_ttype := coalesce(v_tfield ->> 'type', '');
    if v_ttype in ('list', 'relation', 'belonging') then
      return public.er_relation_ids(v_raw);
    elsif v_ttype = 'relationGroups' then
      return public.er_extract_rg_ids(v_raw, null);
    end if;
  end if;

  return v_out;
end;
$$;

-- ---- numeric coercion helper (port of getRecordFieldNumber) ----

create or replace function public.er_cell_number(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field_id text,
  p_stack text[] default array[]::text[]
)
returns float8
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_live_def jsonb := public.er_entity_def(p_record.entity_id);
  v_schema_def jsonb := public.er_schema_for_record(p_record.entity_id, p_record.schema_version);
  v_field jsonb := public.er_record_field_def(v_schema_def, v_live_def, p_field_id);
  v_type text;
  v_val jsonb;
  v_kind text;
  v_num float8;
begin
  if v_field is null then
    return null;
  end if;
  v_type := coalesce(v_field ->> 'type', '');
  if v_type = 'formula' and coalesce(v_field -> 'formula' ->> 'resultType', '') in ('date', 'text') then
    return null;
  end if;
  if v_type not in (
    'number', 'text', 'daysCount', 'numberSum', 'formula',
    'rollup', 'timeHours', 'relatedTimeHours', 'lookup', 'boolean'
  ) then
    return null;
  end if;
  if v_type = 'text' and not public.er_is_days_count_field(v_field) then
    return null;
  end if;

  v_val := public.er_cell(p_viewer, p_record, p_field_id, p_stack);
  v_kind := public.er_formula_kind(v_val);
  if v_kind = 'number' then
    v_num := (v_val #>> '{}')::float8;
    return case when public.er_formula_is_finite(v_num) then v_num else null end;
  end if;
  if v_kind = 'boolean' then
    return case when (v_val #>> '{}') = 'true' then 1::float8 else 0::float8 end;
  end if;
  return null;
end;
$$;

-- ---- lookup value evaluator (port of getRecordFieldFormulaValue / getRecordFieldNumber for lookup) ----

create or replace function public.er_eval_lookup_cell(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field jsonb,
  p_stack text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cells jsonb;
  v_kind text;
  v_cell jsonb;
  v_crec public.entity_records;
  v_sum numeric := 0;
  v_has_num boolean := false;
  v_num float8;
  v_first jsonb;
  v_val jsonb;
  v_raw text;
  v_target jsonb;
  v_tfield jsonb;
  v_ttype text;
  v_date text;
  v_period jsonb;
  v_label text;
begin
  v_cells := public.er_lookup_resolve_cells(
    p_record.entity_id, p_record.id, p_record.field_values, p_field, 0
  );
  v_kind := public.er_field_value_kind(p_record.entity_id, p_field, 0);

  if jsonb_array_length(v_cells) > 0 then
    if v_kind = 'number' then
      for v_cell in select c from jsonb_array_elements(v_cells) as c loop
        select * into v_crec
        from public.entity_records r
        where r.id = (v_cell ->> 'recordId') and r.entity_id = (v_cell ->> 'entityId')
        limit 1;
        if not found then
          continue;
        end if;
        v_num := public.er_cell_number(p_viewer, v_crec, v_cell ->> 'fieldId', p_stack);
        if v_num is not null then
          v_sum := v_sum + v_num::numeric;
          v_has_num := true;
        end if;
      end loop;
      if v_has_num then
        return public.er_formula_finite(round(v_sum, 8)::float8);
      end if;
    else
      v_first := v_cells -> 0;
      select * into v_crec
      from public.entity_records r
      where r.id = (v_first ->> 'recordId') and r.entity_id = (v_first ->> 'entityId')
      limit 1;
      if found then
        v_val := public.er_cell(p_viewer, v_crec, v_first ->> 'fieldId', p_stack);
        if v_val is not null and jsonb_typeof(v_val) <> 'null' then
          return v_val;
        end if;
      end if;
    end if;
  end if;

  -- Fallback to stored value on the host record (manual override or copied lookup slot)
  v_raw := coalesce(p_record.field_values ->> (p_field ->> 'id'), '');
  if btrim(v_raw) = '' then
    return 'null'::jsonb;
  end if;

  v_target := public.er_lookup_target(p_record.entity_id, p_field, 0);
  v_tfield := case when v_target is not null then v_target -> 'field' else null end;
  v_ttype := coalesce(v_tfield ->> 'type', 'text');

  if v_kind = 'number' or v_ttype in ('number', 'numberSum', 'rollup', 'timeHours', 'relatedTimeHours', 'daysCount') then
    v_num := public.er_parse_decimal(v_raw);
    return case when v_num is not null then public.er_formula_finite(v_num) else 'null'::jsonb end;
  end if;

  if v_ttype = 'boolean' then
    return to_jsonb(v_raw = 'true');
  end if;

  if v_ttype = 'datetime' or v_kind = 'date' then
    v_period := public.er_parse_period(v_raw);
    if v_period is not null then
      return to_jsonb(v_period ->> 'start');
    end if;
    v_date := public.er_formula_extract_date(v_raw);
    return case when v_date is not null then to_jsonb(v_date) else 'null'::jsonb end;
  end if;

  if v_ttype = 'list' then
    v_label := public.er_list_first_option_name(null, v_tfield, v_raw);
    return case when v_label is not null then to_jsonb(v_label) else 'null'::jsonb end;
  end if;

  if v_ttype in ('relation', 'belonging') then
    v_label := public.er_cell_relation_label(v_tfield, v_raw);
    return case when v_label is not null then to_jsonb(v_label) else 'null'::jsonb end;
  end if;

  return to_jsonb(btrim(v_raw));
end;
$$;

-- ---- rollup evaluator (port of getRollupResult, field-value.ts:2070) ----

create or replace function public.er_eval_rollup_cell(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field jsonb,
  p_stack text[] default array[]::text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := p_field -> 'rollup';
  v_source_id text;
  v_link_field_id text;
  v_agg text;
  v_val_field_id text;
  v_conds jsonb;
  v_has_conds boolean := false;
  v_cond_computed_ids text[] := array[]::text[];
  v_source_def jsonb;
  v_link_field jsonb;
  v_val_field jsonb;
  v_list_options jsonb;
  v_final_option_ids text[] := array[]::text[];
  v_child public.entity_records;
  v_child_vals jsonb;
  v_child_cells jsonb;
  v_child_count int := 0;
  v_done_count int := 0;
  v_opt_ids text[];
  v_num float8;
  v_num_count int := 0;
  v_sum numeric := 0;
  v_min float8 := null;
  v_max float8 := null;
  v_res float8 := null;
  v_manual float8;
  v_cond jsonb;
  v_cfid text;
  v_cf jsonb;
begin
  if v_cfg is null or jsonb_typeof(v_cfg) <> 'object' then
    return 'null'::jsonb;
  end if;

  v_source_id := nullif(btrim(coalesce(v_cfg ->> 'sourceEntityId', '')), '');
  v_link_field_id := nullif(btrim(coalesce(v_cfg ->> 'linkFieldId', '')), '');
  v_agg := coalesce(v_cfg ->> 'aggregation', '');
  v_val_field_id := nullif(btrim(coalesce(v_cfg ->> 'valueFieldId', '')), '');
  v_conds := v_cfg -> 'conditions';

  if v_source_id is null or v_link_field_id is null then
    return 'null'::jsonb;
  end if;

  v_source_def := public.er_entity_def(v_source_id);
  if v_source_def is null then
    return 'null'::jsonb;
  end if;

  v_link_field := public.er_field_def(v_source_def, v_link_field_id);
  if v_link_field is null or coalesce(v_link_field ->> 'type', '') <> 'relation' then
    return 'null'::jsonb;
  end if;

  if v_agg in ('countFinal', 'percentFinal') then
    if v_val_field_id is null then return 'null'::jsonb; end if;
    v_val_field := public.er_field_def(v_source_def, v_val_field_id);
    if v_val_field is null or coalesce(v_val_field ->> 'type', '') <> 'list' then
      return 'null'::jsonb;
    end if;
    v_list_options := public.er_resolve_list_options(v_val_field);
    select coalesce(array_agg(o ->> 'id'), array[]::text[])
    into v_final_option_ids
    from jsonb_array_elements(v_list_options) as o
    where coalesce((o ->> 'final')::boolean, false) = true;
  elsif v_agg in ('sum', 'avg', 'min', 'max') then
    if v_val_field_id is null then return 'null'::jsonb; end if;
    v_val_field := public.er_field_def(v_source_def, v_val_field_id);
    if v_val_field is null then
      return 'null'::jsonb;
    end if;
  elsif v_agg <> 'count' then
    return 'null'::jsonb;
  end if;

  if v_conds is not null and jsonb_typeof(v_conds) = 'array' and jsonb_array_length(v_conds) > 0 then
    v_has_conds := true;
    -- Collect only computed fields referenced in conditions so we avoid evaluating unrelated cells per child
    for v_cond in select c from jsonb_array_elements(v_conds) as c loop
      v_cfid := nullif(btrim(coalesce(v_cond ->> 'fieldId', '')), '');
      if v_cfid is not null then
        v_cf := public.er_field_def(v_source_def, v_cfid);
        if v_cf is not null and (public.er_is_computed_field_type(v_cf ->> 'type') or (v_cf ->> 'type') = 'daysCount') then
          if not (v_cfid = any(v_cond_computed_ids)) then
            v_cond_computed_ids := v_cond_computed_ids || v_cfid;
          end if;
        end if;
      end if;
    end loop;
  end if;

  -- Fast C-level strpos prefilter skips non-matching children without entering er_relation_ids
  for v_child in
    select r.*
    from public.entity_records r
    where r.entity_id = v_source_id
      and strpos(coalesce(r.field_values ->> v_link_field_id, ''), p_record.id) > 0
      and p_record.id = any(public.er_relation_ids(r.field_values ->> v_link_field_id))
  loop
    -- Rollup only aggregates children visible to the viewer (role scope / legal entities)
    if not public.er_record_visible(p_viewer, v_child) then
      continue;
    end if;

    if v_has_conds then
      if cardinality(v_cond_computed_ids) > 0 then
        v_child_cells := public.er_record_cells(p_viewer, v_child, v_cond_computed_ids);
        v_child_vals := public.er_record_values_jsonb(p_viewer, v_child, v_child_cells);
      else
        v_child_vals := coalesce(v_child.field_values, '{}'::jsonb);
      end if;
      if not public.er_condition_match(v_conds, v_child_vals, p_viewer, v_source_id, v_child.id) then
        continue;
      end if;
    end if;

    v_child_count := v_child_count + 1;

    if v_agg in ('countFinal', 'percentFinal') then
      v_opt_ids := public.er_relation_ids(v_child.field_values ->> v_val_field_id);
      if cardinality(v_opt_ids) > 0 and v_opt_ids[1] = any(v_final_option_ids) then
        v_done_count := v_done_count + 1;
      end if;
    elsif v_agg in ('sum', 'avg', 'min', 'max') then
      v_num := public.er_cell_number(p_viewer, v_child, v_val_field_id, p_stack);
      if v_num is not null then
        v_num_count := v_num_count + 1;
        v_sum := v_sum + v_num::numeric;
        if v_min is null or v_num < v_min then v_min := v_num; end if;
        if v_max is null or v_num > v_max then v_max := v_num; end if;
      end if;
    end if;
  end loop;

  if v_agg = 'count' then
    v_res := v_child_count::float8;
  elsif v_agg = 'countFinal' then
    v_res := v_done_count::float8;
  elsif v_agg = 'percentFinal' then
    if v_child_count > 0 then
      v_res := round((v_done_count::numeric / v_child_count::numeric) * 100.0, 8)::float8;
    else
      v_res := null;
    end if;
  elsif v_agg = 'sum' then
    -- Empty sum -> 0 (exact match to field-value.ts:2127)
    v_res := round(v_sum, 8)::float8;
  elsif v_num_count > 0 then
    if v_agg = 'min' then
      v_res := v_min;
    elsif v_agg = 'max' then
      v_res := v_max;
    elsif v_agg = 'avg' then
      v_res := round(v_sum / v_num_count::numeric, 8)::float8;
    end if;
  end if;

  if v_res is not null then
    return public.er_formula_finite(v_res);
  end if;

  if public.er_is_manual_input_enabled(p_field) then
    v_manual := public.er_parse_decimal(p_record.field_values ->> (p_field ->> 'id'));
    if v_manual is not null then
      return public.er_formula_finite(v_manual);
    end if;
  end if;

  return 'null'::jsonb;
end;
$$;

-- ---- timeHours & relatedTimeHours evaluators (port of time-tracking.ts + field-value.ts) ----

-- Sum of stored hours on a record's time-tracking journal.
-- Returns null when tracking is not configured; 0 when configured with no logged hours.
create or replace function public.er_record_journal_time_hours(
  p_entity_def jsonb,
  p_record_id text
)
returns float8
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tt jsonb;
  v_entry_entity_id text;
  v_entry_def jsonb;
  v_link_id text;
  v_emp_id text;
  v_start_id text;
  v_end_id text;
  v_hours_id text;
  v_sum numeric := 0;
  v_rec public.entity_records;
  v_h float8;
begin
  if p_entity_def is null then
    return null;
  end if;
  v_tt := p_entity_def -> 'timeTracking';
  if v_tt is null or jsonb_typeof(v_tt) <> 'object' then
    return null;
  end if;

  v_entry_entity_id := nullif(btrim(coalesce(v_tt ->> 'entryEntityId', '')), '');
  v_link_id := nullif(btrim(coalesce(v_tt ->> 'linkFieldId', '')), '');
  v_emp_id := nullif(btrim(coalesce(v_tt ->> 'employeeFieldId', '')), '');
  v_start_id := nullif(btrim(coalesce(v_tt ->> 'startFieldId', '')), '');
  v_end_id := nullif(btrim(coalesce(v_tt ->> 'endFieldId', '')), '');
  v_hours_id := nullif(btrim(coalesce(v_tt ->> 'hoursFieldId', '')), '');

  if v_entry_entity_id is null or v_link_id is null or v_emp_id is null
     or v_start_id is null or v_end_id is null or v_hours_id is null then
    return null;
  end if;

  v_entry_def := public.er_entity_def(v_entry_entity_id);
  if v_entry_def is null then
    return null;
  end if;

  if public.er_field_def(v_entry_def, v_link_id) is null
     or public.er_field_def(v_entry_def, v_emp_id) is null
     or public.er_field_def(v_entry_def, v_start_id) is null
     or public.er_field_def(v_entry_def, v_end_id) is null
     or public.er_field_def(v_entry_def, v_hours_id) is null then
    return null;
  end if;

  for v_rec in
    select r.*
    from public.entity_records r
    where r.entity_id = v_entry_entity_id
      and strpos(coalesce(r.field_values ->> v_link_id, ''), p_record_id) > 0
      and p_record_id = any(public.er_relation_ids(r.field_values ->> v_link_id))
  loop
    v_h := public.er_parse_decimal(v_rec.field_values ->> v_hours_id);
    if v_h is not null then
      v_sum := v_sum + v_h::numeric;
    end if;
  end loop;

  return round(v_sum, 2)::float8;
end;
$$;

-- Sum of closed automation-task timer sessions for a record (hours, 2 decimals).
-- Returns null when no closed sessions exist for this record.
create or replace function public.er_record_automation_time_hours(
  p_entity_id text,
  p_record_id text
)
returns float8
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cnt bigint;
  v_total_sec numeric;
begin
  select count(*), coalesce(sum(greatest(0, coalesce(s.seconds, 0))), 0)
  into v_cnt, v_total_sec
  from public.automation_tasks t
  join public.automation_task_time_sessions s on s.task_id = t.id
  where t.entity_id = p_entity_id
    and t.record_id = p_record_id
    and s.ended_at is not null;

  if coalesce(v_cnt, 0) = 0 then
    return null;
  end if;

  return round(v_total_sec / 3600.0, 2)::float8;
end;
$$;

-- Port of sumRecordCombinedTimeHours (field-value.ts:126) + manual fallback.
create or replace function public.er_eval_time_hours_cell(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_record.entity_id);
  v_hours float8;
  v_manual float8;
begin
  v_hours := public.er_record_journal_time_hours(v_def, p_record.id);
  if v_hours is null then
    v_hours := public.er_record_automation_time_hours(p_record.entity_id, p_record.id);
  end if;
  if v_hours is not null then
    return public.er_formula_finite(v_hours);
  end if;

  if public.er_is_manual_input_enabled(p_field) then
    v_manual := public.er_parse_decimal(p_record.field_values ->> (p_field ->> 'id'));
    if v_manual is not null then
      return public.er_formula_finite(v_manual);
    end if;
  end if;
  return 'null'::jsonb;
end;
$$;

-- Port of resolveEntityTabParentLinkFieldId (parent-visibility.ts:39-59).
create or replace function public.er_resolve_tab_parent_link_field_id(
  p_tab jsonb,
  p_linked_def jsonb,
  p_parent_entity_id text
)
returns text
language plpgsql
immutable
as $$
declare
  v_configured text := nullif(btrim(coalesce(p_tab ->> 'parentLinkFieldId', '')), '');
  v_f jsonb;
  v_cfg_field jsonb := null;
  v_visible_id text := null;
  v_first_id text := null;
  v_is_visible boolean;
begin
  if p_linked_def is null or nullif(btrim(coalesce(p_parent_entity_id, '')), '') is null then
    return null;
  end if;

  for v_f in select f from jsonb_array_elements(public.er_entity_fields(p_linked_def)) as f loop
    if coalesce(v_f ->> 'type', '') not in ('relation', 'belonging') then
      continue;
    end if;
    if public.er_field_relation_target(v_f) <> p_parent_entity_id then
      continue;
    end if;

    if v_first_id is null then
      v_first_id := v_f ->> 'id';
    end if;

    v_is_visible :=
      coalesce((v_f ->> 'showOnRecord')::boolean, true)
      or coalesce((v_f ->> 'showOnCreate')::boolean, true);

    if v_configured is not null and (v_f ->> 'id') = v_configured then
      v_cfg_field := v_f;
    end if;
    if v_is_visible and v_visible_id is null then
      v_visible_id := v_f ->> 'id';
    end if;
  end loop;

  if v_cfg_field is not null and (
    coalesce((v_cfg_field ->> 'showOnRecord')::boolean, true)
    or coalesce((v_cfg_field ->> 'showOnCreate')::boolean, true)
  ) then
    return v_cfg_field ->> 'id';
  end if;
  if v_visible_id is not null then
    return v_visible_id;
  end if;
  if v_cfg_field is not null then
    return v_cfg_field ->> 'id';
  end if;
  return v_first_id;
end;
$$;

-- Port of getRelatedTimeHoursResult (field-value.ts:1900-1965) + manual fallback.
create or replace function public.er_eval_related_time_hours_cell(
  p_viewer jsonb,
  p_record public.entity_records,
  p_field jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := p_field -> 'relatedTimeHours';
  v_def jsonb := public.er_entity_def(p_record.entity_id);
  v_source text;
  v_tab jsonb;
  v_rel_field jsonb;
  v_target_id text;
  v_target_def jsonb;
  v_link_field_id text;
  v_related_ids text[] := array[]::text[];
  v_child public.entity_records;
  v_rid text;
  v_h float8;
  v_sum numeric := 0;
  v_saw_tracking boolean := false;
  v_manual float8;
begin
  if v_cfg is null or jsonb_typeof(v_cfg) <> 'object' or v_def is null then
    return 'null'::jsonb;
  end if;

  v_source := coalesce(v_cfg ->> 'source', '');

  if v_source = 'tab' then
    select t into v_tab
    from jsonb_array_elements(coalesce(v_def -> 'tabs', '[]'::jsonb)) as t
    where (t ->> 'id') = (v_cfg ->> 'tabId')
      and (t ->> 'kind') = 'entity'
    limit 1;
    if v_tab is null then
      return 'null'::jsonb;
    end if;
    v_target_id := nullif(btrim(coalesce(v_tab ->> 'linkedEntityId', '')), '');
    if v_target_id is null then
      return 'null'::jsonb;
    end if;
    v_target_def := public.er_entity_def(v_target_id);
    if v_target_def is null then
      return 'null'::jsonb;
    end if;
    v_link_field_id := public.er_resolve_tab_parent_link_field_id(v_tab, v_target_def, p_record.entity_id);
    if v_link_field_id is null then
      return 'null'::jsonb;
    end if;
    for v_child in
      select r.*
      from public.entity_records r
      where r.entity_id = v_target_id
        and strpos(coalesce(r.field_values ->> v_link_field_id, ''), p_record.id) > 0
        and p_record.id = any(public.er_relation_ids(r.field_values ->> v_link_field_id))
    loop
      if public.er_record_visible(p_viewer, v_child) then
        v_related_ids := v_related_ids || v_child.id;
      end if;
    end loop;
  elsif v_source = 'relation' then
    v_rel_field := public.er_field_def(v_def, v_cfg ->> 'relationFieldId');
    if v_rel_field is null or coalesce(v_rel_field ->> 'type', '') not in ('relation', 'belonging') then
      return 'null'::jsonb;
    end if;
    v_target_id := public.er_field_relation_target(v_rel_field);
    if v_target_id is null then
      return 'null'::jsonb;
    end if;
    v_target_def := public.er_entity_def(v_target_id);
    if v_target_def is null then
      return 'null'::jsonb;
    end if;
    v_related_ids := public.er_relation_ids(p_record.field_values ->> (v_rel_field ->> 'id'));
  else
    return 'null'::jsonb;
  end if;

  -- Empty related set -> 0 (exact match to sumTimeHoursForRelatedIds, field-value.ts:1886)
  if cardinality(v_related_ids) = 0 then
    return '0'::jsonb;
  end if;

  foreach v_rid in array v_related_ids loop
    v_h := public.er_record_journal_time_hours(v_target_def, v_rid);
    if v_h is null then
      continue;
    end if;
    v_saw_tracking := true;
    v_sum := v_sum + v_h::numeric;
  end loop;

  if v_saw_tracking then
    return public.er_formula_finite(round(v_sum, 2)::float8);
  end if;

  if public.er_is_manual_input_enabled(p_field) then
    v_manual := public.er_parse_decimal(p_record.field_values ->> (p_field ->> 'id'));
    if v_manual is not null then
      return public.er_formula_finite(v_manual);
    end if;
  end if;

  return 'null'::jsonb;
end;
$$;

-- ---- update er_field_missing_for_manual_source to evaluate lookup/rollup/timeHours/relatedTimeHours ----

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
  v_val jsonb;
begin
  if p_depth > 8 then
    return true;
  end if;
  v_ref := public.er_record_field_def(p_schema_def, p_live_def, p_field_id);
  if v_ref is null then
    return true;
  end if;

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

  if v_ref_type in ('lookup', 'rollup', 'timeHours', 'relatedTimeHours') then
    v_val := public.er_cell(p_viewer, p_record, p_field_id, p_stack);
    if v_val is null or jsonb_typeof(v_val) = 'null' then
      return true;
    end if;
    if jsonb_typeof(v_val) = 'string' then
      return btrim(v_val #>> '{}') = '';
    end if;
    return false;
  end if;

  return btrim(coalesce(p_record.field_values ->> p_field_id, '')) = '';
end;
$$;

-- ---- update er_cell with full lookup, rollup, timeHours, relatedTimeHours support ----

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

  -- 2. numberSum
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

  -- 3. daysCount
  if v_type = 'daysCount' then
    v_days := public.er_parse_days_count(v_raw);
    return case when v_days is not null then to_jsonb(v_days) else 'null'::jsonb end;
  end if;

  -- 4. Related computed types (A-16)
  if v_type = 'lookup' then
    return public.er_eval_lookup_cell(p_viewer, p_record, v_field, v_next_stack);
  end if;

  if v_type = 'rollup' then
    return public.er_eval_rollup_cell(p_viewer, p_record, v_field, v_next_stack);
  end if;

  if v_type = 'timeHours' then
    return public.er_eval_time_hours_cell(p_viewer, p_record, v_field);
  end if;

  if v_type = 'relatedTimeHours' then
    return public.er_eval_related_time_hours_cell(p_viewer, p_record, v_field);
  end if;

  -- 5. Stored fields when resolved as formula/lookup/rollup operands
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

-- ---- update er_record_cells: compute all cell types and populate cellIds for lookups ----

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
  v_ids text[];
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

    v_val := public.er_cell(p_viewer, p_record, v_fid, array[]::text[]);
    v_cells := v_cells || jsonb_build_object(v_fid, coalesce(v_val, 'null'::jsonb));

    if v_type = 'lookup' then
      v_ids := public.er_lookup_cell_ids(p_viewer, p_record, v_field);
      if cardinality(v_ids) > 0 then
        v_cell_ids := v_cell_ids || jsonb_build_object(v_fid, to_jsonb(v_ids));
      end if;
    elsif v_type = 'formula' and (v_val is null or jsonb_typeof(v_val) = 'null') then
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

notify pgrst, 'reload schema';
