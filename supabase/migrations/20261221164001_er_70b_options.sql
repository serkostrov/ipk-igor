-- SQL kernel relation picker RPC: er_record_options (Stream A, A-13).
-- Mirrors src/entities/entity/model/field-value.ts (getRelationFieldOptions,
-- getRelationNestedParentField, getEntityParentLinkField) and contract 02-contracts.md §2 / §8:
--   - visibility gate (er_record_visible) on candidates and selectedIds
--   - relationFilter.matches (source field ids vs target field ids; empty source -> no constraint)
--   - relationFilter.conditions (er_condition_match_with_source, incl. equalsRecordField,
--     equalsCurrentUserField, notEqualsCurrentUserField, in/notIn exact parsed ids)
--   - nested parent cascade (sub-entity target + sibling relation on form targeting parentEntityId)
--   - belonging cycle prevention (candidate != form.recordId and parent chain never hits form.recordId)
--   - search via er_search_match (finds records beyond first page, e.g. 201st record)
--   - selected (accessible selectedIds even outside search page) & missingSelectedIds
--   - label via er_record_label_text (expands nameTemplate — documented improvement D-7)
--   - limit default 20, max 100 (invalid args -> er_bad_request)
--
-- Depends on: er_10_formula, er_20_viewer, er_30_visibility, er_40_conditions,
--             er_50_cells, er_60_labels, er_70_read_rpc.

-- ---- helper: infer source entity id for form context when not explicitly supplied ----

create or replace function public.er_infer_form_entity_id(
  p_form jsonb,
  p_relation_filter jsonb
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_id text;
  v_record_id text;
  v_probe_fids text[] := array[]::text[];
  v_m jsonb;
  v_c jsonb;
  v_k text;
  v_fid text;
begin
  if p_form is null or jsonb_typeof(p_form) <> 'object' then
    return null;
  end if;

  -- 1. Explicit entityId if client supplied it.
  v_entity_id := nullif(btrim(coalesce(p_form ->> 'entityId', '')), '');
  if v_entity_id is not null then
    return v_entity_id;
  end if;

  -- 2. Look up form.recordId in entity_records.
  v_record_id := nullif(btrim(coalesce(p_form ->> 'recordId', '')), '');
  if v_record_id is not null then
    select r.entity_id into v_entity_id
    from public.entity_records r
    where r.id = v_record_id
    limit 1;
    if v_entity_id is not null then
      return v_entity_id;
    end if;
  end if;

  -- 3. Infer from sourceFieldId in matches / equalsRecordField / keys of form.values.
  if p_relation_filter is not null and jsonb_typeof(p_relation_filter) = 'object' then
    if jsonb_typeof(p_relation_filter -> 'matches') = 'array' then
      for v_m in select el from jsonb_array_elements(p_relation_filter -> 'matches') as el loop
        v_fid := btrim(coalesce(v_m ->> 'sourceFieldId', ''));
        if v_fid <> '' and not (v_fid = any(v_probe_fids)) then
          v_probe_fids := v_probe_fids || v_fid;
        end if;
      end loop;
    end if;
    if jsonb_typeof(p_relation_filter -> 'conditions') = 'array' then
      for v_c in select el from jsonb_array_elements(p_relation_filter -> 'conditions') as el loop
        if coalesce(v_c ->> 'operator', '') = 'equalsRecordField' then
          v_fid := btrim(coalesce(v_c ->> 'value', ''));
          if v_fid <> '' and not (v_fid = any(v_probe_fids)) then
            v_probe_fids := v_probe_fids || v_fid;
          end if;
        end if;
      end loop;
    end if;
  end if;

  if jsonb_typeof(p_form -> 'values') = 'object' then
    for v_k in select key from jsonb_object_keys(p_form -> 'values') as key loop
      if v_k <> '' and not (v_k = any(v_probe_fids)) then
        v_probe_fids := v_probe_fids || v_k;
      end if;
    end loop;
  end if;

  if cardinality(v_probe_fids) > 0 then
    select e.id into v_entity_id
    from public.entities e
    where exists (
      select 1
      from jsonb_array_elements(public.er_entity_fields(e.definition)) as f
      where (f ->> 'id') = any(v_probe_fids)
    )
    order by e.created_at asc, e.id asc
    limit 1;
    if v_entity_id is not null then
      return v_entity_id;
    end if;
  end if;

  return null;
end;
$$;

-- ---- helper: belonging cycle check (port of field-value.ts:2866-2891) ----

create or replace function public.er_belonging_would_cycle(
  p_target_entity_id text,
  p_belonging_field_id text,
  p_form_record_id text,
  p_candidate_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_walk text;
  v_seen text[] := array[]::text[];
  v_parent_id text;
  v_vals jsonb;
begin
  if p_belonging_field_id is null or p_belonging_field_id = ''
     or p_form_record_id is null or p_form_record_id = '' then
    return false;
  end if;

  if p_candidate_record.id = p_form_record_id then
    return true;
  end if;

  v_walk := p_candidate_record.id;
  while v_walk is not null and v_walk <> '' loop
    if v_walk = any(v_seen) then
      exit;
    end if;
    v_seen := v_seen || v_walk;

    if v_walk = p_candidate_record.id then
      v_vals := coalesce(p_candidate_record.field_values, '{}'::jsonb);
    else
      select r.field_values into v_vals
      from public.entity_records r
      where r.id = v_walk and r.entity_id = p_target_entity_id
      limit 1;
      if not found then
        exit;
      end if;
    end if;

    v_parent_id := (public.er_relation_ids(coalesce(v_vals, '{}'::jsonb) ->> p_belonging_field_id))[1];
    if v_parent_id is null or v_parent_id = '' then
      exit;
    end if;
    if v_parent_id = p_form_record_id then
      return true;
    end if;
    v_walk := v_parent_id;
  end loop;

  return false;
end;
$$;

-- ---- helper: candidate passes relationFilter + nested parent + belonging cycle ----

create or replace function public.er_option_candidate_matches(
  p_viewer jsonb,
  p_target_entity_id text,
  p_target_def jsonb,
  p_candidate public.entity_records,
  p_relation_filter jsonb,
  p_source_entity_id text,
  p_source_def jsonb,
  p_source_values jsonb,
  p_form_record_id text,
  p_belonging_field_id text,
  p_nested_parent_field_id text,
  p_parent_link_field_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cand_vals jsonb := coalesce(p_candidate.field_values, '{}'::jsonb);
  v_nested_parent_ids text[];
  v_linked_parent_ids text[];
  v_match jsonb;
  v_src_fid text;
  v_tgt_fid text;
  v_src_field jsonb;
  v_tgt_field jsonb;
  v_src_ids text[];
  v_tgt_ids text[];
  v_conds jsonb;
  v_merged_vals jsonb;
begin
  -- 1. Belonging cycle prevention.
  if p_belonging_field_id is not null and p_form_record_id is not null then
    if public.er_belonging_would_cycle(
      p_target_entity_id,
      p_belonging_field_id,
      p_form_record_id,
      p_candidate
    ) then
      return false;
    end if;
  end if;

  -- 2. Nested parent cascade (sub-entity target + sibling relation on form).
  if p_nested_parent_field_id is not null and p_parent_link_field_id is not null then
    v_nested_parent_ids := public.er_relation_ids(coalesce(p_source_values, '{}'::jsonb) ->> p_nested_parent_field_id);
    if cardinality(v_nested_parent_ids) = 0 then
      return false;
    end if;
    v_linked_parent_ids := public.er_relation_ids(v_cand_vals ->> p_parent_link_field_id);
    if not (v_linked_parent_ids && v_nested_parent_ids) then
      return false;
    end if;
  end if;

  -- 3. relationFilter.matches
  if p_relation_filter is not null and jsonb_typeof(p_relation_filter) = 'object' then
    if jsonb_typeof(p_relation_filter -> 'matches') = 'array' then
      for v_match in select m from jsonb_array_elements(p_relation_filter -> 'matches') as m loop
        v_src_fid := btrim(coalesce(v_match ->> 'sourceFieldId', ''));
        v_tgt_fid := btrim(coalesce(v_match ->> 'targetFieldId', ''));
        if v_src_fid = '' or v_tgt_fid = '' then
          continue;
        end if;
        v_tgt_field := public.er_field_def(p_target_def, v_tgt_fid);
        if v_tgt_field is null then
          continue;
        end if;

        if p_source_entity_id is not null and p_source_def is not null then
          v_src_field := public.er_field_def(p_source_def, v_src_fid);
          if v_src_field is null then
            continue;
          end if;
          v_src_ids := public.er_condition_field_ids(p_source_entity_id, coalesce(p_source_values, '{}'::jsonb), v_src_field);
        else
          v_src_ids := public.er_relation_ids(coalesce(p_source_values, '{}'::jsonb) ->> v_src_fid);
        end if;

        -- Empty source -> no constraint yet (field-value.ts:2909).
        if cardinality(v_src_ids) = 0 then
          continue;
        end if;

        v_tgt_ids := public.er_condition_field_ids(p_target_entity_id, v_cand_vals, v_tgt_field);
        if not (v_tgt_ids && v_src_ids) then
          return false;
        end if;
      end loop;
    end if;

    -- 4. relationFilter.conditions (via er_condition_match_with_source)
    v_conds := p_relation_filter -> 'conditions';
    if v_conds is not null and jsonb_typeof(v_conds) = 'array' and jsonb_array_length(v_conds) > 0 then
      v_merged_vals := public.er_record_values_jsonb(p_viewer, p_candidate, null);
      if not public.er_condition_match_with_source(
        v_conds,
        v_merged_vals,
        p_viewer,
        p_target_entity_id,
        p_candidate.id,
        false,
        p_source_entity_id,
        p_source_values
      ) then
        return false;
      end if;
    end if;
  end if;

  return true;
end;
$$;

-- ---- core picker pipeline (pure kernel taking p_viewer) ----

create or replace function public.er_record_options_internal(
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
  v_search text;
  v_offset int := 0;
  v_limit int := 20;
  v_selected_ids text[] := array[]::text[];
  v_exclude_ids text[] := array[]::text[];
  v_relation_filter jsonb;
  v_form jsonb;
  v_source_entity_id text;
  v_source_def jsonb;
  v_source_values jsonb := '{}'::jsonb;
  v_form_record_id text;
  v_form_field_id text;
  v_belonging_field_id text;
  v_target_parent_entity_id text;
  v_nested_parent_field_id text;
  v_parent_link_field_id text;
  v_items jsonb := '[]'::jsonb;
  v_total int := 0;
  v_selected jsonb := '[]'::jsonb;
  v_missing_selected text[] := array[]::text[];
  v_sel_id text;
  v_sel_rec public.entity_records%rowtype;
begin
  if jsonb_typeof(v_q) <> 'object' then
    raise exception 'p_query must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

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
    if v_limit < 0 or v_limit > 100 then
      raise exception 'limit must be between 0 and 100'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  if jsonb_typeof(v_q -> 'selectedIds') = 'array' then
    select coalesce(array_agg(distinct btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_selected_ids
    from jsonb_array_elements_text(v_q -> 'selectedIds') as x;
  end if;

  if jsonb_typeof(v_q -> 'excludeIds') = 'array' then
    select coalesce(array_agg(btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_exclude_ids
    from jsonb_array_elements_text(v_q -> 'excludeIds') as x;
  end if;

  v_search := v_q ->> 'search';
  v_relation_filter := case when jsonb_typeof(v_q -> 'relationFilter') = 'object' then v_q -> 'relationFilter' else null end;
  v_form := case when jsonb_typeof(v_q -> 'form') = 'object' then v_q -> 'form' else null end;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null or not public.er_entity_may(p_viewer, p_entity_id, 'read') then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'selected', '[]'::jsonb,
      'missingSelectedIds', to_jsonb(v_selected_ids)
    );
  end if;

  -- Resolve form context (source entity, nested parent cascade, belonging cycle field).
  if v_form is not null then
    v_form_record_id := nullif(btrim(coalesce(v_form ->> 'recordId', '')), '');
    v_form_field_id := nullif(btrim(coalesce(v_form ->> 'fieldId', '')), '');
    v_source_values := case when jsonb_typeof(v_form -> 'values') = 'object' then v_form -> 'values' else '{}'::jsonb end;
    v_source_entity_id := public.er_infer_form_entity_id(v_form, v_relation_filter);
    if v_source_entity_id is not null then
      v_source_def := public.er_entity_def(v_source_entity_id);
    end if;

    -- Belonging cycle prevention: explicit belonging fieldId OR self-belonging field on p_entity_id.
    if v_form_record_id is not null then
      if v_form_field_id is not null and v_source_def is not null then
        if coalesce(public.er_field_def(v_source_def, v_form_field_id) ->> 'type', '') = 'belonging'
           and public.er_field_relation_target(public.er_field_def(v_source_def, v_form_field_id)) = p_entity_id then
          v_belonging_field_id := v_form_field_id;
        end if;
      end if;
      if v_belonging_field_id is null and coalesce(v_source_entity_id, p_entity_id) = p_entity_id then
        select f ->> 'id' into v_belonging_field_id
        from jsonb_array_elements(public.er_entity_fields(v_def)) as f
        where (f ->> 'type') = 'belonging'
          and public.er_field_relation_target(f) = p_entity_id
        limit 1;
      end if;
    end if;

    -- Nested parent cascade (port of getRelationNestedParentField + getEntityParentLinkField).
    v_target_parent_entity_id := nullif(btrim(coalesce(v_def ->> 'parentEntityId', '')), '');
    if v_target_parent_entity_id is not null and v_source_def is not null then
      select f ->> 'id' into v_parent_link_field_id
      from jsonb_array_elements(public.er_entity_fields(v_def)) as f
      where (f ->> 'type') = 'relation'
        and public.er_field_relation_target(f) = v_target_parent_entity_id
      limit 1;

      if v_parent_link_field_id is not null then
        -- Find sibling relation on form targeting v_target_parent_entity_id (distinct from picker field).
        select f ->> 'id' into v_nested_parent_field_id
        from jsonb_array_elements(public.er_entity_fields(v_source_def)) as f
        where (f ->> 'type') = 'relation'
          and (v_form_field_id is null or (f ->> 'id') <> v_form_field_id)
          and public.er_field_relation_target(f) = v_target_parent_entity_id
        limit 1;
      end if;
    end if;
  end if;

  -- Selected items (resolved regardless of search / relationFilter / paging; gated by visibility).
  foreach v_sel_id in array v_selected_ids loop
    select r.* into v_sel_rec
    from public.entity_records r
    where r.id = v_sel_id and r.entity_id = p_entity_id
    limit 1;
    if found and public.er_record_visible(p_viewer, v_sel_rec) then
      v_selected := v_selected || jsonb_build_array(
        jsonb_build_object(
          'id', v_sel_rec.id,
          'entityId', v_sel_rec.entity_id,
          'label', public.er_record_label_text(v_sel_rec.entity_id, v_sel_rec.field_values, 0)
        )
      );
    else
      v_missing_selected := v_missing_selected || v_sel_id;
    end if;
  end loop;

  -- Candidates -> visibility -> excludeIds -> relationFilter/nested/belonging -> search -> sort -> page.
  with matched as (
    select
      r.id,
      r.entity_id,
      public.er_record_label_text(r.entity_id, r.field_values, 0) as label
    from public.entity_records r
    where r.entity_id = p_entity_id
      and (cardinality(v_exclude_ids) = 0 or not (r.id = any(v_exclude_ids)))
      and public.er_record_visible(p_viewer, r)
      and public.er_option_candidate_matches(
        p_viewer,
        p_entity_id,
        v_def,
        r,
        v_relation_filter,
        v_source_entity_id,
        v_source_def,
        v_source_values,
        v_form_record_id,
        v_belonging_field_id,
        v_nested_parent_field_id,
        v_parent_link_field_id
      )
      and (
        v_search is null
        or public.er_formula_trim(v_search) = ''
        or public.er_search_match(p_viewer, v_def, r, '{}'::jsonb, v_search)
      )
  ),
  paged as (
    select
      m.id,
      m.entity_id,
      m.label,
      row_number() over (order by public.er_formula_lower(m.label) asc, m.id asc) as ord
    from matched m
    order by public.er_formula_lower(m.label) asc, m.id asc
    offset v_offset
    limit v_limit
  )
  select
    (select count(*)::int from matched),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object('id', p.id, 'entityId', p.entity_id, 'label', p.label)
          order by p.ord
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_total, v_items;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'selected', v_selected,
    'missingSelectedIds', to_jsonb(v_missing_selected)
  );
end;
$$;

-- ---- Public RPC wrapper ----

create or replace function public.er_record_options(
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
  return public.er_record_options_internal(v_viewer, p_entity_id, p_query);
end;
$$;

revoke all on function public.er_record_options(text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_record_options(text, jsonb) from anon';
  end if;
end $$;
grant execute on function public.er_record_options(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
