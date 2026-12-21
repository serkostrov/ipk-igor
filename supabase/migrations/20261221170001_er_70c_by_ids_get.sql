-- SQL kernel read RPCs: er_records_by_ids & er_record_get (Stream A, A-14).
-- Implements 03-kernel-spec.md §8 and contract 02-contracts.md §2:
--   - er_records_by_ids(p_ids text[], p_options jsonb DEFAULT '{}'):
--       visible records in `records` (order arbitrary), invisible/deleted in `missingIds`;
--       when fieldIds is null/omitted -> only label fields in `values` (no cells);
--       when fieldIds is an array -> label fields + requested stored fields + computed cells for requested fieldIds;
--       `labels` contains er_labels of returned records and referenced relations.
--   - er_record_get(p_record_id text, p_options jsonb DEFAULT '{}'):
--       status: 'ok' | 'not_found' | 'forbidden';
--       `record` with full values + computed cells;
--       `related` = visible records referenced by card's relation/belonging fields (full stored values, no cells);
--       `labels` = er_labels of all ids referenced by `record` and `related`;
--       `permissions` = { canUpdate, canDelete (via er_record_may), fields (role field matrix) }.
--
-- Depends on: er_10_formula, er_20_viewer, er_30_visibility, er_40_conditions,
--             er_50_cells, er_60_labels, er_70_read_rpc.

-- ---- er_records_by_ids ----

create or replace function public.er_records_by_ids_internal(
  p_viewer jsonb,
  p_ids text[],
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_opts jsonb := coalesce(p_options, '{}'::jsonb);
  v_has_field_ids boolean := false;
  v_field_ids text[] := array[]::text[];
  v_wanted_ids text[] := array[]::text[];
  v_records jsonb := '[]'::jsonb;
  v_found_ids text[] := array[]::text[];
  v_missing_ids text[] := array[]::text[];
  v_label_ids text[] := array[]::text[];
  v_labels jsonb := '{}'::jsonb;
  v_rec public.entity_records%rowtype;
  v_def jsonb;
  v_parts jsonb;
  v_projected_vals jsonb;
  v_fid text;
  v_bundle jsonb;
  v_view jsonb;
  v_ref_id text;
  v_id text;
begin
  if jsonb_typeof(v_opts) <> 'object' then
    raise exception 'p_options must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  if v_opts ? 'fieldIds' and jsonb_typeof(v_opts -> 'fieldIds') <> 'null' then
    if jsonb_typeof(v_opts -> 'fieldIds') <> 'array' then
      raise exception 'options.fieldIds must be an array or null'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    v_has_field_ids := true;
    select coalesce(array_agg(distinct btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_field_ids
    from jsonb_array_elements_text(v_opts -> 'fieldIds') as x;
  end if;

  if p_ids is not null and cardinality(p_ids) > 0 then
    select coalesce(array_agg(distinct btrim(x)) filter (where btrim(coalesce(x, '')) <> ''), array[]::text[])
    into v_wanted_ids
    from unnest(p_ids) as x;
  end if;

  if cardinality(v_wanted_ids) = 0 then
    return jsonb_build_object(
      'records', '[]'::jsonb,
      'labels', '{}'::jsonb,
      'missingIds', '[]'::jsonb
    );
  end if;

  for v_rec in
    select r.*
    from public.entity_records r
    where r.id = any(v_wanted_ids)
  loop
    if not public.er_record_visible(p_viewer, v_rec) then
      continue;
    end if;

    v_found_ids := v_found_ids || v_rec.id;
    if not (v_rec.id = any(v_label_ids)) then
      v_label_ids := v_label_ids || v_rec.id;
    end if;

    v_def := public.er_entity_def(v_rec.entity_id);
    v_parts := public.er_record_label_parts(v_def, v_rec.field_values);
    v_projected_vals := coalesce(v_parts -> 'values', '{}'::jsonb);

    if v_has_field_ids then
      foreach v_fid in array v_field_ids loop
        if coalesce(v_rec.field_values, '{}'::jsonb) ? v_fid then
          v_projected_vals := v_projected_vals || jsonb_build_object(v_fid, v_rec.field_values -> v_fid);
        end if;
      end loop;
      v_bundle := public.er_record_cells(p_viewer, v_rec, v_field_ids);
      -- Also collect labels for any relation fields requested in fieldIds.
      foreach v_ref_id in array public.er_collect_record_label_ref_ids(v_def, v_rec, v_bundle -> 'cellIds') loop
        if v_ref_id <> '' and not (v_ref_id = any(v_label_ids)) then
          v_label_ids := v_label_ids || v_ref_id;
        end if;
      end loop;
    else
      v_bundle := null;
    end if;

    v_view := public.er_record_view(v_rec, v_bundle);
    v_view := jsonb_set(v_view, '{values}', v_projected_vals, true);
    v_records := v_records || jsonb_build_array(v_view);
  end loop;

  foreach v_id in array v_wanted_ids loop
    if not (v_id = any(v_found_ids)) then
      v_missing_ids := v_missing_ids || v_id;
    end if;
  end loop;

  if cardinality(v_label_ids) > 0 then
    v_labels := public.er_labels(v_label_ids);
  end if;

  return jsonb_build_object(
    'records', v_records,
    'labels', v_labels,
    'missingIds', to_jsonb(v_missing_ids)
  );
end;
$$;

create or replace function public.er_records_by_ids(
  p_ids text[],
  p_options jsonb default '{}'::jsonb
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
  return public.er_records_by_ids_internal(v_viewer, p_ids, p_options);
end;
$$;

-- ---- er_record_get ----

create or replace function public.er_record_get_internal(
  p_viewer jsonb,
  p_record_id text,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_opts jsonb := coalesce(p_options, '{}'::jsonb);
  v_rec public.entity_records%rowtype;
  v_def jsonb;
  v_bundle jsonb;
  v_record_view jsonb;
  v_field jsonb;
  v_related_ids text[] := array[]::text[];
  v_fids text[];
  v_rid text;
  v_rel_rec public.entity_records%rowtype;
  v_rel_def jsonb;
  v_related jsonb := '[]'::jsonb;
  v_label_ids text[] := array[]::text[];
  v_labels jsonb := '{}'::jsonb;
  v_perms jsonb;
begin
  if jsonb_typeof(v_opts) <> 'object' then
    raise exception 'p_options must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  if p_record_id is null or btrim(p_record_id) = '' then
    return jsonb_build_object(
      'status', 'not_found',
      'record', null,
      'related', '[]'::jsonb,
      'labels', '{}'::jsonb,
      'permissions', jsonb_build_object(
        'canUpdate', false,
        'canDelete', false,
        'fields', '{}'::jsonb
      )
    );
  end if;

  select r.* into v_rec
  from public.entity_records r
  where r.id = btrim(p_record_id)
  limit 1;

  if not found then
    return jsonb_build_object(
      'status', 'not_found',
      'record', null,
      'related', '[]'::jsonb,
      'labels', '{}'::jsonb,
      'permissions', jsonb_build_object(
        'canUpdate', false,
        'canDelete', false,
        'fields', '{}'::jsonb
      )
    );
  end if;

  if not public.er_record_visible(p_viewer, v_rec) then
    return jsonb_build_object(
      'status', 'forbidden',
      'record', null,
      'related', '[]'::jsonb,
      'labels', '{}'::jsonb,
      'permissions', jsonb_build_object(
        'canUpdate', false,
        'canDelete', false,
        'fields', '{}'::jsonb
      )
    );
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  v_bundle := public.er_record_cells(p_viewer, v_rec, null);
  v_record_view := public.er_record_view(v_rec, v_bundle);

  -- Collect relation / belonging targets for `related` (direct parents/links of the card).
  if v_def is not null then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    loop
      if coalesce(v_field ->> 'type', '') in ('relation', 'belonging') then
        v_fids := public.er_relation_ids(coalesce(v_rec.field_values, '{}'::jsonb) ->> (v_field ->> 'id'));
        foreach v_rid in array v_fids loop
          if v_rid <> '' and v_rid <> v_rec.id and not (v_rid = any(v_related_ids)) then
            v_related_ids := v_related_ids || v_rid;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  -- Seed label ids with all references of the main card.
  foreach v_rid in array public.er_collect_record_label_ref_ids(v_def, v_rec, v_bundle -> 'cellIds') loop
    if v_rid <> '' and not (v_rid = any(v_label_ids)) then
      v_label_ids := v_label_ids || v_rid;
    end if;
  end loop;

  -- Materialize visible `related` records (full stored values, empty cells); skip invisible ones.
  if cardinality(v_related_ids) > 0 then
    for v_rel_rec in
      select r.*
      from public.entity_records r
      where r.id = any(v_related_ids)
      order by r.id asc
    loop
      if not public.er_record_visible(p_viewer, v_rel_rec) then
        continue;
      end if;
      v_related := v_related || jsonb_build_array(public.er_record_view(v_rel_rec, null));

      if not (v_rel_rec.id = any(v_label_ids)) then
        v_label_ids := v_label_ids || v_rel_rec.id;
      end if;
      v_rel_def := public.er_entity_def(v_rel_rec.entity_id);
      foreach v_rid in array public.er_collect_record_label_ref_ids(v_rel_def, v_rel_rec, null) loop
        if v_rid <> '' and not (v_rid = any(v_label_ids)) then
          v_label_ids := v_label_ids || v_rid;
        end if;
      end loop;
    end loop;
  end if;

  if cardinality(v_label_ids) > 0 then
    v_labels := public.er_labels(v_label_ids);
  end if;

  v_perms := public.er_entity_permissions(p_viewer, v_rec.entity_id);

  return jsonb_build_object(
    'status', 'ok',
    'record', v_record_view,
    'related', v_related,
    'labels', v_labels,
    'permissions', jsonb_build_object(
      'canUpdate', public.er_record_may(p_viewer, v_rec, 'update'),
      'canDelete', public.er_record_may(p_viewer, v_rec, 'delete'),
      'fields', coalesce(v_perms -> 'fields', '{}'::jsonb)
    )
  );
end;
$$;

create or replace function public.er_record_get(
  p_record_id text,
  p_options jsonb default '{}'::jsonb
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
  return public.er_record_get_internal(v_viewer, p_record_id, p_options);
end;
$$;

revoke all on function public.er_records_by_ids(text[], jsonb) from public;
revoke all on function public.er_record_get(text, jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_records_by_ids(text[], jsonb) from anon';
    execute 'revoke all on function public.er_record_get(text, jsonb) from anon';
  end if;
end $$;
grant execute on function public.er_records_by_ids(text[], jsonb) to authenticated;
grant execute on function public.er_record_get(text, jsonb) to authenticated;

notify pgrst, 'reload schema';
