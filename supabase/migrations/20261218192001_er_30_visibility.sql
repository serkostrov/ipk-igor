-- Record kernel row-level visibility (V1–V12) and record mutation guard (Stream A, A-08).
-- Depends on: 20261218172001_er_20_viewer.sql (er_viewer_context, er_entity_def, er_entity_fields,
--             er_field_def, er_entity_access, er_entity_may, er_relation_ids, er_norm_name, ...).
-- Mirrors:
--   - src/entities/access/model/permissions.ts (V1–V12, filterVisibleEntityRecords, canViewRecordForDataScope, canViewRecordForLegalEntitiesAllowingOwn)
--   - src/entities/entity/model/own-scope.ts (V6)
--   - src/entities/entity/model/departments.ts (V7)
--   - src/entities/entity/lib/hardcode-tkp-gip.ts (V9, V10)
--   - src/entities/entity/model/parent-visibility.ts (V11)
--   - src/entities/entity/model/legal-entities.ts (V12)
--   - src/entities/entity/model/project-task-edit-policy.ts (er_record_may)

-- ---- shared identity & field-matching helpers ----

create or replace function public.er_viewer_identity_ids(p_viewer jsonb)
returns text[]
language plpgsql
immutable
as $$
declare
  v_out text[] := array[]::text[];
  v_auth text := nullif(btrim(coalesce(p_viewer ->> 'authUserId', '')), '');
  v_prof text := nullif(btrim(coalesce(p_viewer -> 'profile' ->> 'id', '')), '');
begin
  if v_auth is not null then
    v_out := v_out || v_auth;
  end if;
  if v_prof is not null and not (v_prof = any(v_out)) then
    v_out := v_out || v_prof;
  end if;
  return v_out;
end;
$$;

-- Mirrors fieldNameMatches (hardcode-tkp-gip.ts:122-136):
-- exact match, spaced prefix, or short Russian plural/case ending (1..3 chars from а/е/и/ы/я).
create or replace function public.er_field_name_matches_ru(p_field jsonb, p_keys text[])
returns boolean
language plpgsql
immutable
as $$
declare
  v_name text := public.er_norm_name_e(public.er_field_display_name(p_field));
  v_key text;
  v_needle text;
  v_suffix text;
begin
  if v_name = '' then
    return false;
  end if;
  foreach v_key in array p_keys loop
    v_needle := public.er_norm_name_e(v_key);
    if v_needle = '' then
      continue;
    end if;
    if v_name = v_needle or left(v_name, char_length(v_needle) + 1) = v_needle || ' ' then
      return true;
    end if;
    if left(v_name, char_length(v_needle)) = v_needle and char_length(v_name) > char_length(v_needle) then
      v_suffix := substr(v_name, char_length(v_needle) + 1);
      if v_suffix ~ '^[аеиыя]{1,3}$' then
        return true;
      end if;
    end if;
  end loop;
  return false;
end;
$$;

-- Mirrors getEntityFieldValueKind for lookup target inspection (relation vs scalar).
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
      if v_lookup ->> 'relationGroupsDepth' is not null then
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
    v_via_target_id := public.er_field_relation_target(v_via_field);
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

-- Resolve ids reached by a lookup field (depth <= 4).
-- When p_return_target_record_ids is true, returns the reached target catalog record ids
-- (used by department lookup when target entity is Departments and displays Name).
create or replace function public.er_lookup_field_ids(
  p_entity_id text,
  p_record_values jsonb,
  p_field jsonb,
  p_return_target_record_ids boolean default false,
  p_depth int default 0
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target jsonb;
  v_bridge jsonb;
  v_bridge_type text;
  v_bridge_ids text[] := array[]::text[];
  v_lookup jsonb;
  v_via_field_id text;
  v_target_entity_id text;
  v_target_field jsonb;
  v_target_field_type text;
  v_bridge_rec record;
  v_via_rec record;
  v_rec record;
  v_out text[] := array[]::text[];
  v_id text;
  v_sub text[];
  v_bridge_id text;
  v_via_id text;
  v_via_ids text[];
begin
  if p_depth >= 4 or p_field is null or p_field ->> 'type' <> 'lookup' then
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
  v_target_field_type := coalesce(v_target_field ->> 'type', '');

  if v_bridge_type in ('relation', 'belonging') then
    v_bridge_ids := public.er_relation_ids(p_record_values ->> (v_bridge ->> 'id'));
  elsif v_bridge_type = 'lookup' then
    v_bridge_ids := public.er_lookup_field_ids(p_entity_id, p_record_values, v_bridge, false, p_depth + 1);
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
        into v_via_rec
        from public.entity_records r
        where r.id = v_via_id and r.entity_id = v_target_entity_id
        limit 1;
        if not found then
          continue;
        end if;
        if p_return_target_record_ids then
          if not (v_via_rec.id = any(v_out)) then
            v_out := v_out || v_via_rec.id;
          end if;
        elsif v_target_field_type = 'lookup' then
          v_sub := public.er_lookup_field_ids(v_target_entity_id, v_via_rec.field_values, v_target_field, false, p_depth + 1);
          foreach v_id in array v_sub loop
            if v_id <> '' and not (v_id = any(v_out)) then v_out := v_out || v_id; end if;
          end loop;
        else
          foreach v_id in array public.er_relation_ids(v_via_rec.field_values ->> (v_target_field ->> 'id')) loop
            if v_id <> '' and not (v_id = any(v_out)) then v_out := v_out || v_id; end if;
          end loop;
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
      if p_return_target_record_ids then
        if not (v_rec.id = any(v_out)) then
          v_out := v_out || v_rec.id;
        end if;
      elsif v_target_field_type = 'lookup' then
        v_sub := public.er_lookup_field_ids(v_target_entity_id, v_rec.field_values, v_target_field, false, p_depth + 1);
        foreach v_id in array v_sub loop
          if v_id <> '' and not (v_id = any(v_out)) then v_out := v_out || v_id; end if;
        end loop;
      else
        foreach v_id in array public.er_relation_ids(v_rec.field_values ->> (v_target_field ->> 'id')) loop
          if v_id <> '' and not (v_id = any(v_out)) then v_out := v_out || v_id; end if;
        end loop;
      end if;
    end if;
  end loop;

  return v_out;
end;
$$;

-- ---- V6: own scope (port of own-scope.ts:24-121) ----

create or replace function public.er_lookup_user_anchor(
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
  v_def jsonb;
  v_lookup jsonb;
  v_bridge jsonb;
  v_target jsonb;
  v_target_field_type text;
  v_via_field_id text;
  v_bridge_target_id text;
  v_bridge_target_def jsonb;
  v_via_field jsonb;
begin
  if p_depth >= 4 or p_field is null or p_field ->> 'type' <> 'lookup' then
    return null;
  end if;
  v_lookup := p_field -> 'lookup';
  if v_lookup is null then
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

  if public.er_field_relation_target(v_bridge) = 'entity-system-users' then
    v_target := public.er_lookup_target(p_entity_id, p_field, p_depth);
    if v_target is not null and (v_target ->> 'entityId') = 'entity-system-users' then
      v_target_field_type := coalesce(v_target -> 'field' ->> 'type', '');
      if v_target_field_type not in ('relation', 'belonging') then
        return jsonb_build_object('entityId', p_entity_id, 'fieldId', v_bridge ->> 'id');
      end if;
    end if;
  end if;

  v_via_field_id := nullif(btrim(coalesce(v_lookup ->> 'viaFieldId', '')), '');
  if v_via_field_id is not null then
    v_bridge_target_id := public.er_field_relation_target(v_bridge);
    if v_bridge_target_id is not null then
      v_bridge_target_def := public.er_entity_def(v_bridge_target_id);
      v_via_field := public.er_field_def(v_bridge_target_def, v_via_field_id);
      if v_via_field is not null and public.er_field_relation_target(v_via_field) = 'entity-system-users' then
        v_target := public.er_lookup_target(p_entity_id, p_field, p_depth);
        if v_target is not null and (v_target ->> 'entityId') = 'entity-system-users'
           and coalesce(v_target -> 'field' ->> 'type', '') not in ('relation', 'belonging') then
          return jsonb_build_object('entityId', v_bridge_target_id, 'fieldId', v_via_field ->> 'id');
        end if;
      end if;
    end if;
  end if;

  v_target := public.er_lookup_target(p_entity_id, p_field, p_depth);
  if v_target is not null and (v_target -> 'field' ->> 'type') = 'lookup' then
    return public.er_lookup_user_anchor(v_target ->> 'entityId', v_target -> 'field', p_depth + 1);
  end if;

  return null;
end;
$$;

create or replace function public.er_record_matches_own_scope(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer_ids text[] := public.er_viewer_identity_ids(p_viewer);
  v_profile_id text := nullif(btrim(coalesce(p_viewer -> 'profile' ->> 'id', '')), '');
  v_def jsonb;
  v_field jsonb;
  v_ftype text;
  v_own_flag jsonb;
  v_target jsonb;
  v_anchor jsonb;
  v_bridge_id text;
  v_ids text[];
begin
  if cardinality(v_viewer_ids) = 0 then
    return false;
  end if;

  v_def := public.er_entity_def(p_record.entity_id);
  if v_def is not null then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    loop
      v_own_flag := v_field -> 'ownScope';
      if v_own_flag = 'false'::jsonb then
        continue;
      end if;

      v_ftype := coalesce(v_field ->> 'type', '');
      if v_ftype in ('relation', 'belonging') then
        if public.er_field_relation_target(v_field) = 'entity-system-users' then
          v_ids := public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id'));
          if v_ids && v_viewer_ids then
            return true;
          end if;
        end if;
      elsif v_ftype = 'lookup' then
        v_anchor := public.er_lookup_user_anchor(p_record.entity_id, v_field, 0);
        if v_anchor is not null then
          v_bridge_id := v_field -> 'lookup' ->> 'relationFieldId';
          -- Direct same-entity user lookup (e.g. «Имя исполнителя») participates ONLY if ownScope = true.
          if (v_anchor ->> 'entityId') = p_record.entity_id
             and (v_anchor ->> 'fieldId') = v_bridge_id then
            if v_own_flag is distinct from 'true'::jsonb then
              continue;
            end if;
          end if;
          v_ids := public.er_lookup_field_ids(p_record.entity_id, p_record.field_values, v_field, true, 0);
          if v_ids && v_viewer_ids then
            return true;
          end if;
        else
          v_target := public.er_lookup_target(p_record.entity_id, v_field, 0);
          if v_target is not null
             and public.er_field_relation_target(v_target -> 'field') = 'entity-system-users' then
            -- Cross-entity lookup targeting a Users relation (own-scope.ts:70): ownScope === true required
            -- unless anchor matched above; check both lookup target relation & ownScope flag.
            if v_own_flag = 'true'::jsonb then
              v_ids := public.er_lookup_field_ids(p_record.entity_id, p_record.field_values, v_field, false, 0);
              if v_ids && v_viewer_ids then
                return true;
              end if;
            end if;
          end if;
        end if;
      end if;
    end loop;
  end if;

  if p_record.created_by is not null and p_record.created_by = any(v_viewer_ids) then
    return true;
  end if;
  if p_record.auth_user_id is not null and p_record.auth_user_id::text = any(v_viewer_ids) then
    return true;
  end if;
  if v_profile_id is not null and p_record.id = v_profile_id then
    return true;
  end if;

  return false;
end;
$$;

-- ---- V7: department scope (port of departments.ts:270-891) ----

create or replace function public.er_entity_is_commercial_group(p_entity_id text, p_sys jsonb)
returns boolean
language sql
immutable
as $$
  select exists (
    select 1
    from jsonb_array_elements_text(coalesce(p_sys -> 'commercialGroups', '[]'::jsonb)) as cg
    where cg = p_entity_id
  );
$$;

create or replace function public.er_entity_has_structural_dept_binding(
  p_entity_id text,
  p_dept_entity_id text,
  p_sys jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_field jsonb;
  v_target_id text;
begin
  if v_def is null then
    return false;
  end if;
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null then
      continue;
    end if;
    if v_target_id = p_dept_entity_id then
      return true;
    end if;
    if public.er_entity_is_commercial_group(v_target_id, p_sys) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.er_entity_has_explicit_dept_binding(
  p_entity_id text,
  p_dept_entity_id text,
  p_sys jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_field jsonb;
  v_target jsonb;
begin
  if public.er_entity_has_structural_dept_binding(p_entity_id, p_dept_entity_id, p_sys) then
    return true;
  end if;
  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return false;
  end if;
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if v_field ->> 'type' <> 'lookup' then
      continue;
    end if;
    v_target := public.er_lookup_target(p_entity_id, v_field, 0);
    if v_target is not null and (
      (v_target ->> 'entityId') = p_dept_entity_id
      or public.er_field_relation_target(v_target -> 'field') = p_dept_entity_id
    ) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.er_entity_can_link_to_departments(
  p_entity_id text,
  p_dept_entity_id text,
  p_sys jsonb,
  p_depth int default 0,
  p_seen text[] default array[]::text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_field jsonb;
  v_target_id text;
  v_lookup_t jsonb;
  v_next_seen text[];
  v_is_cg boolean;
begin
  if p_entity_id = p_dept_entity_id or p_entity_id = 'entity-system-users' then
    return true;
  end if;
  if p_depth > 3 or p_entity_id = any(p_seen) then
    return false;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return false;
  end if;
  v_next_seen := p_seen || p_entity_id;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id = p_dept_entity_id or v_target_id = 'entity-system-users' then
      return true;
    end if;
    if v_field ->> 'type' = 'lookup' then
      v_lookup_t := public.er_lookup_target(p_entity_id, v_field, 0);
      if v_lookup_t is not null and (
        (v_lookup_t ->> 'entityId') = p_dept_entity_id
        or public.er_field_relation_target(v_lookup_t -> 'field') = p_dept_entity_id
      ) then
        return true;
      end if;
    end if;
  end loop;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null or v_target_id = p_dept_entity_id then
      continue;
    end if;
    v_is_cg := public.er_entity_is_commercial_group(v_target_id, p_sys);
    if (v_field ->> 'type') = 'relation'
       and coalesce((v_field ->> 'relationMultiple')::boolean, false)
       and not v_is_cg then
      continue;
    end if;
    if v_is_cg then
      return true;
    end if;
    if public.er_entity_can_link_to_departments(v_target_id, p_dept_entity_id, p_sys, p_depth + 1, v_next_seen) then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

create or replace function public.er_collect_record_department_ids(
  p_record public.entity_records,
  p_dept_entity_id text,
  p_sys jsonb,
  p_depth int default 0,
  p_visited text[] default array[]::text[]
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_key text := p_record.entity_id || ':' || p_record.id;
  v_next_visited text[];
  v_def jsonb;
  v_field jsonb;
  v_found text[] := array[]::text[];
  v_id text;
  v_sub text[];
  v_explicit_only boolean;
  v_structural boolean;
  v_target_id text;
  v_is_cg boolean;
  v_lookup_t jsonb;
  v_rel_id text;
  v_rel_rec public.entity_records%rowtype;
  v_fname text;
begin
  if p_depth > 3 or v_key = any(p_visited) then
    return v_found;
  end if;
  v_next_visited := p_visited || v_key;

  if p_record.entity_id = p_dept_entity_id then
    return array[p_record.id];
  end if;

  if p_record.entity_id = 'entity-system-users' then
    return public.er_collect_viewer_department_ids(p_record.id, coalesce(p_record.field_values, '{}'::jsonb), p_sys);
  end if;

  v_def := public.er_entity_def(p_record.entity_id);
  if v_def is null then
    return v_found;
  end if;

  -- Commercial group: only direct «Отдел», never head Users.
  if public.er_entity_is_commercial_group(p_record.entity_id, p_sys) then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    loop
      if public.er_field_relation_target(v_field) = p_dept_entity_id then
        foreach v_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
          if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
        end loop;
      end if;
    end loop;
    return v_found;
  end if;

  v_explicit_only := public.er_entity_has_explicit_dept_binding(p_record.entity_id, p_dept_entity_id, p_sys);

  -- Direct department links and lookup department links.
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if public.er_field_relation_target(v_field) = p_dept_entity_id then
      foreach v_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
        if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
      end loop;
    elsif (v_field ->> 'type') = 'lookup' then
      v_lookup_t := public.er_lookup_target(p_record.entity_id, v_field, 0);
      if v_lookup_t is not null then
        if (v_lookup_t ->> 'entityId') = p_dept_entity_id then
          v_sub := public.er_lookup_field_ids(p_record.entity_id, p_record.field_values, v_field, true, 0);
          foreach v_id in array v_sub loop
            if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
          end loop;
        elsif public.er_field_relation_target(v_lookup_t -> 'field') = p_dept_entity_id then
          v_sub := public.er_lookup_field_ids(p_record.entity_id, p_record.field_values, v_field, false, 0);
          foreach v_id in array v_sub loop
            if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
          end loop;
        end if;
      end if;
    end if;
  end loop;

  -- Relation / belonging hops (commercial groups always; other single hops when not explicitOnly).
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null or v_target_id = p_dept_entity_id or v_target_id = 'entity-system-users' then
      continue;
    end if;
    v_is_cg := public.er_entity_is_commercial_group(v_target_id, p_sys);
    if (v_field ->> 'type') = 'relation'
       and coalesce((v_field ->> 'relationMultiple')::boolean, false)
       and not v_is_cg then
      continue;
    end if;
    if v_explicit_only and not v_is_cg then
      continue;
    end if;
    if not v_is_cg
       and not public.er_entity_can_link_to_departments(v_target_id, p_dept_entity_id, p_sys, 0, array[p_record.entity_id]) then
      continue;
    end if;
    foreach v_rel_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
      select r.* into v_rel_rec
      from public.entity_records r
      where r.id = v_rel_id and r.entity_id = v_target_id
      limit 1;
      if not found then
        continue;
      end if;
      v_sub := public.er_collect_record_department_ids(v_rel_rec, p_dept_entity_id, p_sys, p_depth + 1, v_next_visited);
      foreach v_id in array v_sub loop
        if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
      end loop;
    end loop;
  end loop;

  -- Responsible-user fallback when there is no structural dept/commercial-group binding.
  v_structural := public.er_entity_has_structural_dept_binding(p_record.entity_id, p_dept_entity_id, p_sys);
  if not v_structural then
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    loop
      if public.er_field_relation_target(v_field) <> 'entity-system-users' then
        continue;
      end if;
      v_fname := public.er_norm_name(public.er_field_display_name(v_field));
      if position('менеджер' in v_fname) = 0
         and position('руководитель' in v_fname) = 0
         and position('исполнител' in v_fname) = 0
         and position('ответствен' in v_fname) = 0 then
        continue;
      end if;
      foreach v_rel_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
        select r.* into v_rel_rec
        from public.entity_records r
        where r.id = v_rel_id and r.entity_id = 'entity-system-users'
        limit 1;
        if not found then
          continue;
        end if;
        v_sub := public.er_collect_viewer_department_ids(v_rel_rec.id, coalesce(v_rel_rec.field_values, '{}'::jsonb), p_sys);
        foreach v_id in array v_sub loop
          if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
        end loop;
      end loop;
    end loop;
  end if;

  return v_found;
end;
$$;

create or replace function public.er_record_matches_department_scope(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_sys jsonb := coalesce(p_viewer -> 'systemEntityIds', '{}'::jsonb);
  v_dept_entity_id text := nullif(v_sys ->> 'departments', '');
  v_viewer_depts text[];
  v_record_depts text[];
begin
  if v_dept_entity_id is null then
    return false;
  end if;

  if not public.er_entity_can_link_to_departments(p_record.entity_id, v_dept_entity_id, v_sys, 0, array[]::text[]) then
    return false;
  end if;

  select coalesce(array_agg(el), array[]::text[])
  into v_viewer_depts
  from jsonb_array_elements_text(coalesce(p_viewer -> 'departmentIds', '[]'::jsonb)) as el;

  if cardinality(v_viewer_depts) = 0 then
    return false;
  end if;

  v_record_depts := public.er_collect_record_department_ids(p_record, v_dept_entity_id, v_sys, 0, array[]::text[]);
  if cardinality(v_record_depts) = 0 then
    return false;
  end if;

  return v_record_depts && v_viewer_depts;
end;
$$;

-- ---- V8: condition match (core evaluator for scopeFilter; extended in A-10 with computed cells) ----

create or replace function public.er_condition_match(
  p_conditions jsonb,
  p_values jsonb,
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_missing_field_fails boolean default false
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_cond jsonb;
  v_field_id text;
  v_field jsonb;
  v_op text;
  v_raw text;
  v_scalar text;
  v_wanted text[];
  v_ids text[];
  v_viewer_ids text[];
  v_is_name boolean;
  v_hit boolean;
  v_user_field_id text;
  v_user_vals jsonb;
  v_user_ids text[];
  v_num numeric;
  v_op_num numeric;
  v_date date;
  v_op_date date;
  v_today date;
  v_days int;
  v_opt jsonb;
  v_role_id text;
  v_u_rec record;
  v_id text;
begin
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'array' or jsonb_array_length(p_conditions) = 0 then
    return true;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  v_viewer_ids := public.er_viewer_identity_ids(p_viewer);
  v_today := coalesce(nullif(p_viewer ->> 'today', '')::date, (now() at time zone 'Europe/Moscow')::date);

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

    v_raw := coalesce(p_values ->> v_field_id, '');
    v_is_name := coalesce((v_field ->> 'locked')::boolean, false);

    if (v_field ->> 'type') = 'lookup' then
      v_ids := public.er_lookup_field_ids(p_entity_id, coalesce(p_values, '{}'::jsonb), v_field, false, 0);
    else
      v_ids := public.er_relation_ids(v_raw);
    end if;

    if v_op = 'empty' then
      if (v_field ->> 'type') in ('list', 'relation', 'belonging', 'dependencies', 'lookup') then
        if cardinality(v_ids) > 0 then return false; end if;
      else
        if btrim(v_raw) <> '' then return false; end if;
      end if;
    elsif v_op = 'notEmpty' then
      if (v_field ->> 'type') in ('list', 'relation', 'belonging', 'dependencies', 'lookup') then
        if cardinality(v_ids) = 0 then return false; end if;
      else
        if btrim(v_raw) = '' then return false; end if;
      end if;
    elsif v_op in ('in', 'notIn') then
      if v_is_name and p_record_id is not null then
        v_ids := array[p_record_id];
      else
        select coalesce(array_agg(case when x like '__other__:%' then '__other__' else x end), array[]::text[])
        into v_ids
        from unnest(v_ids) as x;
      end if;
      v_hit := v_ids && v_wanted;
      if (v_op = 'in' and not v_hit) or (v_op = 'notIn' and v_hit) then return false; end if;
    elsif v_op in ('final', 'notFinal', 'problem') then
      v_hit := false;
      if jsonb_typeof(v_field -> 'listOptions') = 'array' then
        select exists (
          select 1
          from jsonb_array_elements(v_field -> 'listOptions') as opt
          where (opt ->> 'id') = any(v_ids)
            and (
              (v_op in ('final', 'notFinal') and coalesce((opt ->> 'final')::boolean, false))
              or (v_op = 'problem' and coalesce((opt ->> 'problem')::boolean, false))
            )
        ) into v_hit;
      end if;
      if (v_op in ('final', 'problem') and not v_hit) or (v_op = 'notFinal' and v_hit) then
        return false;
      end if;
    elsif v_op = 'isCurrentUser' then
      if cardinality(v_viewer_ids) = 0 or not (v_ids && v_viewer_ids) then return false; end if;
    elsif v_op in ('userRoleIn', 'userRoleNotIn') then
      if cardinality(v_wanted) = 0 then
        if v_op = 'userRoleIn' then return false; end if;
      else
        if v_is_name and p_record_id is not null then
          v_ids := array[p_record_id];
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
    elsif v_op in ('equalsCurrentUserField', 'notEqualsCurrentUserField') then
      v_user_vals := p_viewer -> 'profile' -> 'values';
      v_user_field_id := v_scalar;
      if v_user_vals is null or public.er_field_def(public.er_entity_def('entity-system-users'), v_user_field_id) is null then
        if v_op = 'equalsCurrentUserField' then return false; end if;
      else
        v_user_ids := public.er_relation_ids(v_user_vals ->> v_user_field_id);
        if v_is_name and p_record_id is not null then
          v_ids := array[p_record_id];
        end if;
        v_hit := v_ids && v_user_ids;
        if (v_op = 'equalsCurrentUserField' and not v_hit)
           or (v_op = 'notEqualsCurrentUserField' and v_hit) then
          return false;
        end if;
      end if;
    elsif v_op = 'equalsRecordField' then
      -- No external source record in scope-filter context -> always true (field-value.ts:2666).
      continue;
    elsif v_op = 'true' then
      if v_raw <> 'true' then return false; end if;
    elsif v_op = 'false' then
      if v_raw = 'true' then return false; end if;
    elsif v_op in ('gt', 'lt', 'eq') then
      begin
        v_num := replace(regexp_replace(v_raw, '\s+', '', 'g'), ',', '.')::numeric;
        v_op_num := replace(regexp_replace(v_scalar, '\s+', '', 'g'), ',', '.')::numeric;
      exception when others then
        return false;
      end;
      if v_num is null or v_op_num is null then return false; end if;
      if (v_op = 'gt' and not (v_num > v_op_num))
         or (v_op = 'lt' and not (v_num < v_op_num))
         or (v_op = 'eq' and not (abs(v_num - v_op_num) < 0.005)) then
        return false;
      end if;
    elsif v_op in ('on', 'before', 'after', 'withinDays', 'overdue', 'today') then
      begin
        v_date := nullif(substring(btrim(v_raw) from '^[0-9]{4}-[0-9]{2}-[0-9]{2}'), '')::date;
      exception when others then
        v_date := null;
      end;
      if v_date is null then return false; end if;
      if v_op = 'overdue' then
        if not (v_date < v_today) then return false; end if;
      elsif v_op = 'today' then
        if not (v_date = v_today) then return false; end if;
      elsif v_op = 'withinDays' then
        begin v_days := v_scalar::int; exception when others then return false; end;
        if not (v_date >= v_today and v_date <= v_today + v_days) then return false; end if;
      else
        begin
          v_op_date := nullif(substring(v_scalar from '^[0-9]{4}-[0-9]{2}-[0-9]{2}'), '')::date;
        exception when others then
          v_op_date := null;
        end;
        if v_op_date is null then return false; end if;
        if (v_op = 'on' and not (v_date = v_op_date))
           or (v_op = 'before' and not (v_date < v_op_date))
           or (v_op = 'after' and not (v_date > v_op_date)) then
          return false;
        end if;
      end if;
    elsif v_op = 'contains' then
      if v_scalar <> '' and position(public.er_lower_ru(v_scalar) in public.er_lower_ru(v_raw)) = 0 then
        return false;
      end if;
    end if;
  end loop;

  return true;
end;
$$;

-- ---- direct data scope (V5–V8) ----

create or replace function public.er_record_matches_data_scope_direct(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_access jsonb;
  v_scope text;
  v_filter jsonb;
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_access := public.er_entity_access(p_viewer, p_record.entity_id);
  v_scope := coalesce(v_access ->> 'scope', 'own');

  if v_scope = 'all' then
    return true;
  elsif v_scope = 'own' then
    return public.er_record_matches_own_scope(p_viewer, p_record);
  elsif v_scope = 'department' then
    return public.er_record_matches_department_scope(p_viewer, p_record);
  elsif v_scope = 'filter' then
    v_filter := v_access -> 'scopeFilter';
    if v_filter is null or jsonb_typeof(v_filter) <> 'array' or jsonb_array_length(v_filter) = 0 then
      return false;
    end if;
    return public.er_condition_match(
      v_filter,
      coalesce(p_record.field_values, '{}'::jsonb),
      p_viewer,
      p_record.entity_id,
      p_record.id,
      true
    );
  end if;

  return false;
end;
$$;

-- ---- V9 & V10: TKP analysis via dept calculations and via Lead chief/manager ----

create or replace function public.er_tkp_lead_relation_field(p_tkp_def jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb;
  v_target_id text;
  v_target_def jsonb;
  v_label text;
begin
  if p_tkp_def is null then
    return null;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(p_tkp_def)) as f
  loop
    if coalesce(v_field ->> 'type', '') in ('relation', 'belonging')
       and public.er_field_name_matches_ru(v_field, array['Лид', 'Лиды']) then
      return v_field;
    end if;
  end loop;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(p_tkp_def)) as f
  loop
    if coalesce(v_field ->> 'type', '') not in ('relation', 'belonging') then
      continue;
    end if;
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null or v_target_id = 'entity-system-users' then
      continue;
    end if;
    v_target_def := public.er_entity_def(v_target_id);
    if v_target_def is null then
      continue;
    end if;
    v_label := public.er_norm_name_e(
      coalesce(v_target_def ->> 'name', '') || ' ' || coalesce(v_target_def ->> 'namePlural', '')
    );
    if position('лид' in v_label) > 0 and position('инженер' in v_label) = 0 then
      return v_field;
    end if;
  end loop;

  return null;
end;
$$;

create or replace function public.er_tkp_visible_via_special_hops(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_sys jsonb := coalesce(p_viewer -> 'systemEntityIds', '{}'::jsonb);
  v_dept_calc_id text := nullif(v_sys ->> 'deptCalculations', '');
  v_dept_calc_def jsonb;
  v_tkp_def jsonb := public.er_entity_def(p_record.entity_id);
  v_child_link_fields text[] := array[]::text[];
  v_forward_ids text[] := array[]::text[];
  v_field jsonb;
  v_child public.entity_records%rowtype;
  v_id text;
  v_lead_field jsonb;
  v_lead_entity_id text;
  v_lead_def jsonb;
  v_lead_record_id text;
  v_lead_rec public.entity_records%rowtype;
  v_chief_field_id text;
  v_mgr_field_id text;
  v_fname text;
  v_viewer_ids text[] := public.er_viewer_identity_ids(p_viewer);
begin
  -- V9: TKP visible if any linked «Расчёты отделов» row passes direct scope (with read on deptCalc).
  if v_dept_calc_id is not null and public.er_entity_may(p_viewer, v_dept_calc_id, 'read') then
    v_dept_calc_def := public.er_entity_def(v_dept_calc_id);
    if v_dept_calc_def is not null then
      select coalesce(array_agg(f ->> 'id'), array[]::text[])
      into v_child_link_fields
      from jsonb_array_elements(public.er_entity_fields(v_dept_calc_def)) as f
      where public.er_field_relation_target(f) = p_record.entity_id;
    end if;

    if v_tkp_def is not null then
      for v_field in
        select f from jsonb_array_elements(public.er_entity_fields(v_tkp_def)) as f
      loop
        if coalesce(v_field ->> 'type', '') in ('relation', 'dependencies')
           and nullif(btrim(coalesce(v_field ->> 'relationEntityId', '')), '') = v_dept_calc_id then
          foreach v_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
            if v_id <> '' and not (v_id = any(v_forward_ids)) then
              v_forward_ids := v_forward_ids || v_id;
            end if;
          end loop;
        end if;
      end loop;
    end if;

    for v_child in
      select r.*
      from public.entity_records r
      where r.entity_id = v_dept_calc_id
        and (
          r.id = any(v_forward_ids)
          or exists (
            select 1
            from unnest(v_child_link_fields) as lf
            where p_record.id = any(public.er_relation_ids(r.field_values ->> lf))
          )
        )
    loop
      if public.er_record_matches_data_scope_direct(p_viewer, v_child) then
        return true;
      end if;
    end loop;
  end if;

  -- V10: TKP visible if viewer is «Главный инженер» or «Менеджер» on the linked Lead.
  if cardinality(v_viewer_ids) > 0 and v_tkp_def is not null then
    v_lead_field := public.er_tkp_lead_relation_field(v_tkp_def);
    if v_lead_field is not null then
      v_lead_entity_id := public.er_field_relation_target(v_lead_field);
      v_lead_record_id := (public.er_relation_ids(p_record.field_values ->> (v_lead_field ->> 'id')))[1];
      if v_lead_entity_id is not null and v_lead_record_id is not null then
        select r.* into v_lead_rec
        from public.entity_records r
        where r.id = v_lead_record_id and r.entity_id = v_lead_entity_id
        limit 1;
        if found then
          v_lead_def := public.er_entity_def(v_lead_entity_id);
          -- Chief engineer field on Lead
          for v_field in
            select f from jsonb_array_elements(public.er_entity_fields(v_lead_def)) as f
          loop
            if public.er_field_relation_target(v_field) <> 'entity-system-users' then
              continue;
            end if;
            if v_chief_field_id is null then
              if public.er_field_name_matches_ru(v_field, array['Главный инженер', 'Главный инженер ЦИПК']) then
                v_chief_field_id := v_field ->> 'id';
              end if;
            end if;
            if v_mgr_field_id is null then
              if public.er_field_name_matches_ru(v_field, array['Менеджер', 'Менеджеры']) then
                v_mgr_field_id := v_field ->> 'id';
              end if;
            end if;
          end loop;

          if v_chief_field_id is null then
            for v_field in
              select f from jsonb_array_elements(public.er_entity_fields(v_lead_def)) as f
            loop
              if public.er_field_relation_target(v_field) <> 'entity-system-users' then
                continue;
              end if;
              v_fname := public.er_norm_name_e(public.er_field_display_name(v_field));
              if position('главн' in v_fname) > 0 and position('инженер' in v_fname) > 0 then
                v_chief_field_id := v_field ->> 'id';
                exit;
              end if;
            end loop;
          end if;

          if v_chief_field_id is not null
             and public.er_relation_ids(v_lead_rec.field_values ->> v_chief_field_id) && v_viewer_ids then
            return true;
          end if;
          if v_mgr_field_id is not null
             and public.er_relation_ids(v_lead_rec.field_values ->> v_mgr_field_id) && v_viewer_ids then
            return true;
          end if;
        end if;
      end if;
    end if;
  end if;

  return false;
end;
$$;

-- ---- V11: parent visibility inheritance (data-scope only, no legal gate on parent) ----

create or replace function public.er_is_visibility_catalog(p_entity_id text, p_sys jsonb)
returns boolean
language sql
immutable
as $$
  select p_entity_id = 'entity-system-users'
    or (nullif(p_sys ->> 'departments', '') is not null and p_entity_id = (p_sys ->> 'departments'))
    or (nullif(p_sys ->> 'legalEntities', '') is not null and p_entity_id = (p_sys ->> 'legalEntities'));
$$;

create or replace function public.er_parent_visibility_links(
  p_child_entity_id text,
  p_sys jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_child_def jsonb := public.er_entity_def(p_child_entity_id);
  v_links jsonb := '[]'::jsonb;
  v_seen text[] := array[]::text[];
  v_table_parent_id text;
  v_table_parent_field jsonb;
  v_child_parent_entity_id text;
  v_parent_row record;
  v_tab jsonb;
  v_link_field_id text;
  v_field jsonb;
  v_target_id text;
  v_key text;
  v_is_structural boolean;
begin
  if v_child_def is null then
    return v_links;
  end if;

  -- Valid tableParentFieldId (single relation or belonging).
  v_table_parent_id := nullif(btrim(coalesce(v_child_def ->> 'tableParentFieldId', '')), '');
  if v_table_parent_id is not null then
    v_table_parent_field := public.er_field_def(v_child_def, v_table_parent_id);
    if v_table_parent_field is null
       or not (
         (v_table_parent_field ->> 'type') = 'belonging'
         or (
           (v_table_parent_field ->> 'type') = 'relation'
           and not coalesce((v_table_parent_field ->> 'relationMultiple')::boolean, false)
         )
       ) then
      v_table_parent_id := null;
    end if;
  end if;

  v_child_parent_entity_id := nullif(btrim(coalesce(v_child_def ->> 'parentEntityId', '')), '');

  -- (a) Nested table targets (parent.tableNestedEntityId = child.id), even via plain relation.
  for v_parent_row in
    select e.id, e.definition
    from public.entities e
    where nullif(btrim(coalesce(e.definition ->> 'tableNestedEntityId', '')), '') = p_child_entity_id
  loop
    if public.er_is_visibility_catalog(v_parent_row.id, p_sys) then
      continue;
    end if;
    v_link_field_id := null;
    if jsonb_typeof(v_parent_row.definition -> 'tabs') = 'array' then
      for v_tab in
        select t from jsonb_array_elements(v_parent_row.definition -> 'tabs') as t
      loop
        if (v_tab ->> 'linkedEntityId') = p_child_entity_id then
          v_link_field_id := nullif(btrim(coalesce(v_tab ->> 'parentLinkFieldId', '')), '');
          if v_link_field_id is not null then
            exit;
          end if;
        end if;
      end loop;
    end if;
    if v_link_field_id is null then
      select f ->> 'id' into v_link_field_id
      from jsonb_array_elements(public.er_entity_fields(v_child_def)) as f
      where public.er_field_relation_target(f) = v_parent_row.id
      limit 1;
    end if;
    if v_link_field_id is not null then
      v_field := public.er_field_def(v_child_def, v_link_field_id);
      if v_field is not null and public.er_field_relation_target(v_field) = v_parent_row.id then
        v_key := v_parent_row.id || ':' || v_link_field_id;
        if not (v_key = any(v_seen)) then
          v_seen := v_seen || v_key;
          v_links := v_links || jsonb_build_object('parentEntityId', v_parent_row.id, 'fieldId', v_link_field_id);
        end if;
      end if;
    end if;
  end loop;

  -- (b) Structural ownership fields: belonging, relationCascadeDelete, tableParentFieldId, or parentEntityId.
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_child_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null or public.er_is_visibility_catalog(v_target_id, p_sys) then
      continue;
    end if;
    if not exists (select 1 from public.entities e where e.id = v_target_id) then
      continue;
    end if;
    v_is_structural :=
      (v_field ->> 'type') = 'belonging'
      or coalesce((v_field ->> 'relationCascadeDelete')::boolean, false)
      or (v_table_parent_id is not null and (v_field ->> 'id') = v_table_parent_id)
      or (v_child_parent_entity_id is not null and v_child_parent_entity_id = v_target_id);
    if not v_is_structural then
      continue;
    end if;
    v_key := v_target_id || ':' || (v_field ->> 'id');
    if not (v_key = any(v_seen)) then
      v_seen := v_seen || v_key;
      v_links := v_links || jsonb_build_object('parentEntityId', v_target_id, 'fieldId', v_field ->> 'id');
    end if;
  end loop;

  return v_links;
end;
$$;

-- Internal recursive data-scope check (V1–V11, WITHOUT V12 legal-entity gate, matching permissions.ts:337-418).
create or replace function public.er_record_visible_data_scope(
  p_viewer jsonb,
  p_record public.entity_records,
  p_depth int default 0,
  p_visiting text[] default array[]::text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role jsonb := p_viewer -> 'role';
  v_sys jsonb := coalesce(p_viewer -> 'systemEntityIds', '{}'::jsonb);
  v_access jsonb;
  v_scope text;
  v_visit_key text := p_record.entity_id || ':' || p_record.id;
  v_next_visiting text[];
  v_links jsonb;
  v_link jsonb;
  v_parent_id text;
  v_parent_rec public.entity_records%rowtype;
begin
  -- V1: no role -> false
  if v_role is null or jsonb_typeof(v_role) <> 'object' then
    return false;
  end if;
  -- V2: admin -> true
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;
  -- V3: no read permission on entity -> false
  if not public.er_entity_may(p_viewer, p_record.entity_id, 'read') then
    return false;
  end if;
  -- V4–V8: direct data scope (including inherited scope from parent for unpromoted sub-entities)
  if public.er_record_matches_data_scope_direct(p_viewer, p_record) then
    return true;
  end if;

  v_access := public.er_entity_access(p_viewer, p_record.entity_id);
  v_scope := coalesce(v_access ->> 'scope', 'own');

  -- V9 & V10: TKP analysis via dept calculations or Lead chief/manager (only when scope <> 'filter')
  if nullif(v_sys ->> 'tkpAnalysis', '') = p_record.entity_id
     and v_scope <> 'filter'
     and not (v_visit_key = any(p_visiting)) then
    if public.er_tkp_visible_via_special_hops(p_viewer, p_record) then
      return true;
    end if;
    p_visiting := p_visiting || v_visit_key;
  end if;

  -- V11: parent visibility inheritance (depth < 4, cycle-guarded, data-scope only)
  if p_depth >= 4 or v_visit_key = any(p_visiting) then
    return false;
  end if;
  v_next_visiting := p_visiting || v_visit_key;

  v_links := public.er_parent_visibility_links(p_record.entity_id, v_sys);
  for v_link in
    select l from jsonb_array_elements(v_links) as l
  loop
    foreach v_parent_id in array public.er_relation_ids(p_record.field_values ->> (v_link ->> 'fieldId')) loop
      select r.* into v_parent_rec
      from public.entity_records r
      where r.id = v_parent_id and r.entity_id = (v_link ->> 'parentEntityId')
      limit 1;
      if not found then
        continue;
      end if;
      if public.er_record_visible_data_scope(p_viewer, v_parent_rec, p_depth + 1, v_next_visiting) then
        return true;
      end if;
    end loop;
  end loop;

  return false;
end;
$$;

-- ---- V12: legal entity gate (port of legal-entities.ts:65-207 + permissions.ts:247-269) ----

create or replace function public.er_entity_can_link_to_legal_entities(
  p_entity_id text,
  p_legal_entity_id text,
  p_depth int default 0,
  p_seen text[] default array[]::text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_field jsonb;
  v_target_id text;
  v_next_seen text[];
begin
  if p_entity_id = p_legal_entity_id then
    return true;
  end if;
  if p_depth > 3 or p_entity_id = any(p_seen) then
    return false;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null then
    return false;
  end if;
  v_next_seen := p_seen || p_entity_id;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if public.er_field_relation_target(v_field) = p_legal_entity_id then
      return true;
    end if;
  end loop;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null
       or v_target_id = p_legal_entity_id
       or v_target_id = 'entity-system-users' then
      continue;
    end if;
    if (v_field ->> 'type') = 'relation'
       and coalesce((v_field ->> 'relationMultiple')::boolean, false) then
      continue;
    end if;
    if public.er_entity_can_link_to_legal_entities(v_target_id, p_legal_entity_id, p_depth + 1, v_next_seen) then
      return true;
    end if;
  end loop;

  return false;
end;
$$;

create or replace function public.er_collect_record_legal_entity_ids(
  p_record public.entity_records,
  p_legal_entity_id text,
  p_depth int default 0,
  p_visited text[] default array[]::text[]
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_key text := p_record.entity_id || ':' || p_record.id;
  v_next_visited text[];
  v_def jsonb;
  v_field jsonb;
  v_has_direct boolean := false;
  v_found text[] := array[]::text[];
  v_id text;
  v_sub text[];
  v_target_id text;
  v_rel_id text;
  v_rel_rec public.entity_records%rowtype;
begin
  if p_depth > 3 or v_key = any(p_visited) then
    return v_found;
  end if;
  v_next_visited := p_visited || v_key;

  if p_record.entity_id = p_legal_entity_id then
    return array[p_record.id];
  end if;

  v_def := public.er_entity_def(p_record.entity_id);
  if v_def is null then
    return v_found;
  end if;

  -- Entities with their own Юрлицо field use ONLY that field (empty -> none).
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if public.er_field_relation_target(v_field) = p_legal_entity_id then
      v_has_direct := true;
      foreach v_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
        if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
      end loop;
    end if;
  end loop;

  if v_has_direct then
    return v_found;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_target_id := public.er_field_relation_target(v_field);
    if v_target_id is null
       or v_target_id = p_legal_entity_id
       or v_target_id = 'entity-system-users' then
      continue;
    end if;
    if (v_field ->> 'type') = 'relation'
       and coalesce((v_field ->> 'relationMultiple')::boolean, false) then
      continue;
    end if;
    if not public.er_entity_can_link_to_legal_entities(v_target_id, p_legal_entity_id, 0, array[p_record.entity_id]) then
      continue;
    end if;
    foreach v_rel_id in array public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')) loop
      select r.* into v_rel_rec
      from public.entity_records r
      where r.id = v_rel_id and r.entity_id = v_target_id
      limit 1;
      if not found then
        continue;
      end if;
      v_sub := public.er_collect_record_legal_entity_ids(v_rel_rec, p_legal_entity_id, p_depth + 1, v_next_visited);
      foreach v_id in array v_sub loop
        if v_id <> '' and not (v_id = any(v_found)) then v_found := v_found || v_id; end if;
      end loop;
    end loop;
  end loop;

  return v_found;
end;
$$;

create or replace function public.er_record_matches_legal_entities_allowing_own(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed text[];
  v_legal_id text := nullif(p_viewer -> 'systemEntityIds' ->> 'legalEntities', '');
  v_linked text[];
  v_access jsonb;
  v_scope text;
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  select coalesce(array_agg(el), array[]::text[])
  into v_allowed
  from jsonb_array_elements_text(coalesce(p_viewer -> 'legalEntityIds', '[]'::jsonb)) as el;

  if cardinality(v_allowed) = 0 or v_legal_id is null then
    return true;
  end if;

  if not public.er_entity_can_link_to_legal_entities(p_record.entity_id, v_legal_id, 0, array[]::text[]) then
    return true;
  end if;

  v_linked := public.er_collect_record_legal_entity_ids(p_record, v_legal_id, 0, array[]::text[]);
  if cardinality(v_linked) = 0 then
    return true;
  end if;
  if v_linked && v_allowed then
    return true;
  end if;

  -- Legal gate failed: allow personal own-scope bypass ONLY when entity scope = 'own'.
  if p_viewer -> 'role' is null or jsonb_typeof(p_viewer -> 'role') <> 'object' then
    return true;
  end if;
  v_access := public.er_entity_access(p_viewer, p_record.entity_id);
  v_scope := coalesce(v_access ->> 'scope', 'own');
  if v_scope <> 'own' then
    return false;
  end if;
  return public.er_record_matches_own_scope(p_viewer, p_record);
end;
$$;

-- ---- public internal API: er_record_visible & er_record_may ----

create or replace function public.er_record_visible(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.er_record_visible_data_scope(p_viewer, p_record, 0, array[]::text[])
     and public.er_record_matches_legal_entities_allowing_own(p_viewer, p_record);
$$;

-- Mirrors installRecordMutationGuard + viewerMayEditProjectTaskRecord (access-store.ts:56-149, project-task-edit-policy.ts:51-124).
create or replace function public.er_record_may(
  p_viewer jsonb,
  p_record public.entity_records,
  p_action text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_name text;
  v_plural text;
  v_is_tasks boolean;
  v_field jsonb;
  v_setter_field_id text;
  v_fname text;
  v_viewer_ids text[];
  v_setter_ids text[];
begin
  if p_action not in ('update', 'delete') then
    return false;
  end if;

  if not public.er_entity_may(p_viewer, p_record.entity_id, p_action) then
    return false;
  end if;

  if not public.er_record_visible(p_viewer, p_record) then
    return false;
  end if;

  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  -- Project task edit policy: on «Задачи», only «Постановщик» (or creator when empty) may update/delete.
  v_def := public.er_entity_def(p_record.entity_id);
  if v_def is null then
    return true;
  end if;
  v_name := public.er_norm_name_e(v_def ->> 'name');
  v_plural := public.er_norm_name_e(v_def ->> 'namePlural');
  v_is_tasks := v_name in ('задачи', 'задача', 'tasks')
    or v_plural in ('задачи', 'задача', 'tasks');
  if not v_is_tasks then
    return true;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if public.er_field_relation_target(v_field) <> 'entity-system-users' then
      continue;
    end if;
    v_fname := public.er_norm_name_e(public.er_field_display_name(v_field));
    if v_fname in ('постановщик', 'постановщик задачи')
       or position('постановщик' in v_fname) > 0 then
      v_setter_field_id := v_field ->> 'id';
      exit;
    end if;
  end loop;

  if v_setter_field_id is null then
    return true;
  end if;

  v_viewer_ids := public.er_viewer_identity_ids(p_viewer);
  if cardinality(v_viewer_ids) = 0 then
    return false;
  end if;

  v_setter_ids := public.er_relation_ids(p_record.field_values ->> v_setter_field_id);
  if cardinality(v_setter_ids) > 0 then
    return v_setter_ids && v_viewer_ids;
  end if;

  return p_record.created_by is not null and p_record.created_by = any(v_viewer_ids);
end;
$$;

notify pgrst, 'reload schema';
