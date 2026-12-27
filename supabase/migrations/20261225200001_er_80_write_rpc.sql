-- SQL kernel write commands (Stream A, A-19, Gate G2):
--   - er_record_apply_create_defaults (internal, exposed to B & C per 02-contracts.md §4)
--   - er_record_create   (p_entity_id, p_values, p_options)
--   - er_record_patch    (p_record_id, p_patch, p_options)
--   - er_record_delete   (p_record_id)
--   - er_records_delete  (p_ids)
--   - er_record_patch_relation   (p_record_id, p_field_id, p_add_ids, p_remove_ids)
--   - er_record_array_item_apply (p_record_id, p_field_id, p_op)
--
-- Mirrors:
--   - 02-contracts.md §3–§4, 03-kernel-spec.md §9
--   - field-value.ts (applyEntityFieldDefaults, resolveEntityFieldDefaultValue,
--     applyEntityFilesTabDefaults, collectLookupSoftFillPatchesFromRelated,
--     syncRelationsFromLookups, softFillRelationFromIds, softFillRelationGroupsFromRaw)
--   - entity-store.ts (applyKanbanListDefault, insertRecord, saveRecord)
--   - access-store.ts (installRecordMutationGuard, frozen guard, tab content edit)
--   - tab-records-mutation.ts (isOwnTabRecordsOnlyPatch)
--   - tab-content-mutation.ts (tabContentEditTabIds)
--
-- Depends on: er_10_formula, er_20_viewer, er_30_visibility, er_40_conditions,
--             er_50_cells, er_50b_cells, er_60_labels, er_70_read_rpc, er_70c_by_ids_get.

-- ---- 1. Shared serialization & permission helpers ----

-- Port of serializeEntityRelationIds (types.ts):
-- [] -> '', [a] -> a, [a, b] -> '["a","b"]'.
create or replace function public.er_serialize_relation_ids(p_ids text[])
returns text
language plpgsql
immutable
as $$
declare
  v_clean text[] := array[]::text[];
  v_id text;
  v_trim text;
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return '';
  end if;
  foreach v_id in array p_ids loop
    v_trim := btrim(coalesce(v_id, ''));
    if v_trim <> '' and not (v_trim = any(v_clean)) then
      v_clean := v_clean || v_trim;
    end if;
  end loop;
  if cardinality(v_clean) = 0 then
    return '';
  end if;
  if cardinality(v_clean) = 1 then
    return v_clean[1];
  end if;
  return to_json(v_clean)::text;
end;
$$;

-- Port of canTab (permissions.ts): admin -> true; no entity read -> false;
-- tabs omitted or "*" -> true; otherwise explicit tab matrix.
create or replace function public.er_tab_may(
  p_viewer jsonb,
  p_entity_id text,
  p_tab_id text,
  p_mode text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_access jsonb;
  v_tabs jsonb;
  v_entry jsonb;
begin
  if p_mode not in ('view', 'edit') then
    return false;
  end if;
  if p_viewer is null or jsonb_typeof(p_viewer -> 'role') <> 'object' then
    return false;
  end if;
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;
  if not public.er_entity_may(p_viewer, p_entity_id, 'read') then
    return false;
  end if;

  v_access := public.er_entity_access(p_viewer, p_entity_id);
  if v_access is null then
    return false;
  end if;

  if not (v_access ? 'tabs') or jsonb_typeof(v_access -> 'tabs') = 'null' then
    return true;
  end if;
  v_tabs := v_access -> 'tabs';
  if jsonb_typeof(v_tabs) = 'string' and (v_tabs #>> '{}') = '*' then
    return true;
  end if;
  if jsonb_typeof(v_tabs) <> 'object' then
    return false;
  end if;
  v_entry := v_tabs -> p_tab_id;
  if v_entry is null or jsonb_typeof(v_entry) <> 'object' then
    return false;
  end if;
  return coalesce((v_entry ->> p_mode)::boolean, false);
end;
$$;

-- Port of frozen-record check (access-store.ts:103-120):
-- boolean field named «Заморожено» = 'true' | '1' | 'да'.
create or replace function public.er_is_record_frozen(
  p_entity_def jsonb,
  p_values jsonb
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_f jsonb;
  v_val text;
begin
  if p_entity_def is null then
    return false;
  end if;
  for v_f in select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f loop
    if coalesce(v_f ->> 'type', '') = 'boolean'
       and public.er_norm_name_e(coalesce(v_f ->> 'name', '')) = 'заморожено' then
      v_val := lower(btrim(coalesce(p_values ->> (v_f ->> 'id'), '')));
      if v_val in ('true', '1', 'да') then
        return true;
      end if;
    end if;
  end loop;
  return false;
end;
$$;

-- Port of isOwnTabRecordsOnlyPatch (tab-records-mutation.ts:38-79):
-- true when every changed key is `__tab_records__:*` and every added/edited/removed
-- entry belongs to p_author_id.
create or replace function public.er_is_own_tab_records_only_patch(
  p_before_values jsonb,
  p_patch jsonb,
  p_author_id text
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_author text := btrim(coalesce(p_author_id, ''));
  v_k text;
  v_v jsonb;
  v_prev_str text;
  v_next_str text;
  v_changed_keys text[] := array[]::text[];
  v_before_arr jsonb;
  v_after_arr jsonb;
  v_entry jsonb;
  v_prev_entry jsonb;
  v_eid text;
  v_after_match jsonb;
begin
  if v_author = '' or p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    return false;
  end if;

  for v_k, v_v in select key, value from jsonb_each(p_patch) loop
    v_prev_str := coalesce(p_before_values ->> v_k, '');
    v_next_str := case when jsonb_typeof(v_v) = 'null' then '' else coalesce(v_v #>> '{}', '') end;
    if v_prev_str = v_next_str then
      continue;
    end if;
    if left(v_k, 16) <> '__tab_records__:' then
      return false;
    end if;
    v_changed_keys := v_changed_keys || v_k;
  end loop;

  if cardinality(v_changed_keys) = 0 then
    return false;
  end if;

  foreach v_k in array v_changed_keys loop
    v_prev_str := btrim(coalesce(p_before_values ->> v_k, ''));
    v_next_str := case
      when jsonb_typeof(p_patch -> v_k) = 'null' then ''
      else btrim(coalesce(p_patch ->> v_k, ''))
    end;

    begin
      v_before_arr := case when v_prev_str = '' then '[]'::jsonb else v_prev_str::jsonb end;
      if jsonb_typeof(v_before_arr) <> 'array' then v_before_arr := '[]'::jsonb; end if;
    exception when others then
      v_before_arr := '[]'::jsonb;
    end;

    begin
      v_after_arr := case when v_next_str = '' then '[]'::jsonb else v_next_str::jsonb end;
      if jsonb_typeof(v_after_arr) <> 'array' then v_after_arr := '[]'::jsonb; end if;
    exception when others then
      v_after_arr := '[]'::jsonb;
    end;

    -- Removed entries must belong to author
    for v_entry in select el from jsonb_array_elements(v_before_arr) as el loop
      if jsonb_typeof(v_entry) <> 'object' then continue; end if;
      v_eid := btrim(coalesce(v_entry ->> 'id', ''));
      if v_eid = '' then continue; end if;
      select a into v_after_match
      from jsonb_array_elements(v_after_arr) as a
      where jsonb_typeof(a) = 'object' and btrim(coalesce(a ->> 'id', '')) = v_eid
      limit 1;
      if v_after_match is null then
        if btrim(coalesce(v_entry ->> 'authorId', '')) <> v_author then
          return false;
        end if;
      end if;
    end loop;

    -- Added / modified entries must belong to author (both before and after)
    for v_entry in select el from jsonb_array_elements(v_after_arr) as el loop
      if jsonb_typeof(v_entry) <> 'object' then continue; end if;
      v_eid := btrim(coalesce(v_entry ->> 'id', ''));
      if v_eid = '' then continue; end if;
      select b into v_prev_entry
      from jsonb_array_elements(v_before_arr) as b
      where jsonb_typeof(b) = 'object' and btrim(coalesce(b ->> 'id', '')) = v_eid
      limit 1;
      if v_prev_entry is null then
        if btrim(coalesce(v_entry ->> 'authorId', '')) <> v_author then
          return false;
        end if;
      elsif v_prev_entry <> v_entry then
        if btrim(coalesce(v_prev_entry ->> 'authorId', '')) <> v_author
           or btrim(coalesce(v_entry ->> 'authorId', '')) <> v_author then
          return false;
        end if;
      end if;
    end loop;
  end loop;

  return true;
end;
$$;

-- Port of tabContentEditTabIds + canTab (tab-content-mutation.ts + access-store.ts:154-166):
-- true when every changed key is `__tab_checklist__:<id>` or `__tab_files__:<id>`
-- and the viewer has `edit` on every referenced tab.
create or replace function public.er_tab_content_edit_allowed(
  p_viewer jsonb,
  p_entity_def jsonb,
  p_before_values jsonb,
  p_patch jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_id text := p_entity_def ->> 'id';
  v_tabs jsonb := coalesce(p_entity_def -> 'tabs', '[]'::jsonb);
  v_k text;
  v_v jsonb;
  v_prev_str text;
  v_next_str text;
  v_tab_id text;
  v_kind text;
  v_tab_ids text[] := array[]::text[];
begin
  if p_entity_def is null or p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    return false;
  end if;

  for v_k, v_v in select key, value from jsonb_each(p_patch) loop
    v_prev_str := coalesce(p_before_values ->> v_k, '');
    v_next_str := case when jsonb_typeof(v_v) = 'null' then '' else coalesce(v_v #>> '{}', '') end;
    if v_prev_str = v_next_str then
      continue;
    end if;

    if left(v_k, 18) = '__tab_checklist__:' then
      v_tab_id := substr(v_k, 19);
      v_kind := 'checklist';
    elsif left(v_k, 14) = '__tab_files__:' then
      v_tab_id := substr(v_k, 15);
      v_kind := 'files';
    else
      return false;
    end if;

    if not exists (
      select 1
      from jsonb_array_elements(v_tabs) as t
      where (t ->> 'id') = v_tab_id
        and (t ->> 'kind') = v_kind
    ) then
      return false;
    end if;

    if not (v_tab_id = any(v_tab_ids)) then
      v_tab_ids := v_tab_ids || v_tab_id;
    end if;
  end loop;

  if cardinality(v_tab_ids) = 0 then
    return false;
  end if;

  foreach v_tab_id in array v_tab_ids loop
    if not public.er_tab_may(p_viewer, v_entity_id, v_tab_id, 'edit') then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

-- Server-side task-form write allowance (C-13 / runAsTaskFormWrite):
-- allowed when p_options carries `taskId` (or `taskFormWrite: true`) and the viewer
-- holds an active `pending` automation_task assigned to them (or is admin).
create or replace function public.er_is_task_form_write_allowed(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_options jsonb
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_task_id text := nullif(btrim(coalesce(p_options ->> 'taskId', '')), '');
  v_flag boolean := coalesce((p_options ->> 'taskFormWrite')::boolean, false);
  v_ids text[];
begin
  if v_task_id is null and not v_flag then
    return false;
  end if;
  if p_viewer is null or jsonb_typeof(p_viewer -> 'role') <> 'object' then
    return false;
  end if;
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_ids := public.er_viewer_identity_ids(p_viewer);
  if cardinality(v_ids) = 0 then
    return false;
  end if;

  if v_task_id is not null then
    return exists (
      select 1
      from public.automation_tasks t
      where t.id = v_task_id
        and t.status = 'pending'
        and (t.assignee_user_id is null or t.assignee_user_id = any(v_ids))
    );
  end if;

  return exists (
    select 1
    from public.automation_tasks t
    where t.status = 'pending'
      and t.assignee_user_id = any(v_ids)
      and (
        (p_record_id is not null and t.record_id = p_record_id and t.entity_id = p_entity_id)
        or t.entity_id = p_entity_id
        or coalesce(t.config::text, '') like '%' || p_entity_id || '%'
      )
  );
end;
$$;

-- ---- 2. Create defaults (contract §4: er_record_apply_create_defaults) ----
-- Port of applyEntityFieldDefaults + resolveEntityFieldDefaultValue +
-- applyEntityFilesTabDefaults + applyKanbanListDefault.
-- Never overwrites keys already present in p_values (even empty strings).

create or replace function public.er_record_apply_create_defaults(
  p_viewer jsonb,
  p_entity_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_out jsonb := coalesce(p_values, '{}'::jsonb);
  v_today text := coalesce(
    nullif(btrim(coalesce(p_viewer ->> 'today', '')), ''),
    to_char((now() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD')
  );
  v_now_hhmm text := to_char(now() at time zone 'Europe/Moscow', 'HH24:MI');
  v_created_at_iso text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_user_id text := nullif(btrim(coalesce(p_viewer -> 'profile' ->> 'id', '')), '');
  v_field jsonb;
  v_fid text;
  v_type text;
  v_dv jsonb;
  v_kind text;
  v_dv_val text;
  v_formula_date boolean;
  v_resolved text;
  v_period jsonb;
  v_days int;
  v_days_mode text;
  v_tab jsonb;
  v_tab_key text;
  v_folders jsonb;
  v_folder jsonb;
  v_entries jsonb;
  v_color text;
  v_kanban_fid text;
  v_kanban_field jsonb;
  v_kanban_opts jsonb;
  v_first_opt_id text;
begin
  if v_def is null then
    return v_out;
  end if;
  if jsonb_typeof(v_out) <> 'object' then
    v_out := '{}'::jsonb;
  end if;

  -- Step A: applyEntityFieldDefaults / resolveEntityFieldDefaultValue
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    v_fid := v_field ->> 'id';
    if v_fid is null or v_fid = '' then
      continue;
    end if;
    -- Key already present in input (even "") is never overwritten
    if v_out ? v_fid then
      continue;
    end if;

    v_dv := v_field -> 'defaultValue';
    if v_dv is null or jsonb_typeof(v_dv) <> 'object' then
      continue;
    end if;

    v_type := coalesce(v_field ->> 'type', '');
    if public.er_is_computed_field_type(v_type)
       and not public.er_is_manual_input_enabled(v_field) then
      continue;
    end if;

    v_kind := coalesce(v_dv ->> 'kind', '');
    v_formula_date := (v_type = 'formula' and public.er_is_formula_date_field(v_field));
    v_resolved := null;

    if v_kind = 'today' then
      if v_type in ('datetime', 'lookup') or v_formula_date then
        v_resolved := v_today;
      end if;
    elsif v_kind = 'now' then
      if v_type = 'time' then
        v_resolved := v_now_hhmm;
      elsif v_type in ('datetime', 'lookup') or v_formula_date then
        v_resolved := v_today || 'T' || v_now_hhmm;
      end if;
    elsif v_kind = 'currentUser' then
      if v_type in ('relation', 'lookup') and v_user_id is not null then
        v_resolved := public.er_serialize_relation_ids(array[v_user_id]);
      end if;
    elsif v_kind = 'value' then
      v_dv_val := coalesce(v_dv ->> 'value', '');
      if v_type = 'period' then
        v_period := public.er_parse_period(v_dv_val);
        if v_period is not null then
          v_resolved := '{"start":"' || (v_period ->> 'start') || '","end":"' || (v_period ->> 'end') || '"}';
        end if;
      elsif v_type = 'daysCount' then
        v_days := public.er_parse_days_count(v_dv_val);
        if v_days is not null and left(btrim(v_dv_val), 1) = '{' then
          v_days_mode := null;
          begin
            v_days_mode := case lower(btrim(coalesce((v_dv_val::jsonb) ->> 'kind', '')))
              when 'calendar' then 'calendar'
              when 'work' then 'work'
              when 'business' then 'work'
              else null
            end;
          exception when others then
            v_days_mode := null;
          end;
          if v_days_mode is not null then
            v_resolved := '{"days":' || v_days::text || ',"kind":"' || v_days_mode || '"}';
          end if;
        end if;
      else
        v_resolved := v_dv_val;
      end if;
    end if;

    if v_resolved is not null then
      v_out := v_out || jsonb_build_object(v_fid, to_jsonb(v_resolved));
    end if;
  end loop;

  -- Step B: applyEntityFilesTabDefaults
  for v_tab in
    select t from jsonb_array_elements(coalesce(v_def -> 'tabs', '[]'::jsonb)) as t
  loop
    if coalesce(v_tab ->> 'kind', '') <> 'files' then
      continue;
    end if;
    v_folders := v_tab -> 'defaultFolders';
    if v_folders is null or jsonb_typeof(v_folders) <> 'array' or jsonb_array_length(v_folders) = 0 then
      continue;
    end if;
    v_tab_key := '__tab_files__:' || (v_tab ->> 'id');
    if v_out ? v_tab_key then
      continue;
    end if;

    v_entries := '[]'::jsonb;
    for v_folder in select fld from jsonb_array_elements(v_folders) as fld loop
      if jsonb_typeof(v_folder) <> 'object' then continue; end if;
      if btrim(coalesce(v_folder ->> 'name', '')) = '' then continue; end if;
      v_color := coalesce(nullif(btrim(coalesce(v_folder ->> 'color', '')), ''), '#6b7280');
      v_entries := v_entries || jsonb_build_array(
        jsonb_build_object(
          'id', gen_random_uuid()::text,
          'name', v_folder ->> 'name',
          'kind', 'folder',
          'parentId', null,
          'createdAt', v_created_at_iso,
          'color', v_color
        )
      );
    end loop;

    if jsonb_array_length(v_entries) > 0 then
      v_out := v_out || jsonb_build_object(v_tab_key, to_jsonb(v_entries::text));
    end if;
  end loop;

  -- Step C: applyKanbanListDefault (resolveEntityKanbanFieldId + first list option)
  v_kanban_fid := nullif(btrim(coalesce(v_def ->> 'kanbanFieldId', '')), '');
  v_kanban_field := null;
  if v_kanban_fid is not null then
    v_kanban_field := public.er_field_def(v_def, v_kanban_fid);
    if v_kanban_field is not null and not (
      (v_kanban_field ->> 'type') = 'relation'
      or ((v_kanban_field ->> 'type') = 'list' and not coalesce((v_kanban_field ->> 'listMultiple')::boolean, false))
    ) then
      v_kanban_field := null;
    end if;
  end if;
  if v_kanban_field is null then
    select f into v_kanban_field
    from jsonb_array_elements(public.er_entity_fields(v_def)) as f
    where (f ->> 'type') = 'relation'
       or ((f ->> 'type') = 'list' and not coalesce((f ->> 'listMultiple')::boolean, false))
    limit 1;
  end if;

  if v_kanban_field is not null and (v_kanban_field ->> 'type') = 'list' then
    v_kanban_fid := v_kanban_field ->> 'id';
    if cardinality(public.er_relation_ids(v_out ->> v_kanban_fid)) = 0 then
      v_kanban_opts := public.er_resolve_list_options(v_kanban_field);
      v_first_opt_id := nullif(btrim(coalesce(v_kanban_opts -> 0 ->> 'id', '')), '');
      if v_first_opt_id is not null then
        v_out := v_out || jsonb_build_object(v_kanban_fid, to_jsonb(v_first_opt_id));
      end if;
    end if;
  end if;

  return v_out;
end;
$$;

-- ---- 3. Lookup mirrors on related dependents (port of collectLookupSoftFillPatchesFromRelated) ----

-- Helper: resolve deepest entity id of a relationGroups field.
create or replace function public.er_rg_leaf_entity_id(p_field jsonb)
returns text
language plpgsql
immutable
as $$
declare
  v_levels jsonb;
  v_len int;
begin
  if p_field is null or coalesce(p_field ->> 'type', '') <> 'relationGroups' then
    return null;
  end if;
  v_levels := p_field -> 'relationGroups' -> 'levels';
  if v_levels is null or jsonb_typeof(v_levels) <> 'array' then
    return null;
  end if;
  v_len := jsonb_array_length(v_levels);
  if v_len = 0 then
    return null;
  end if;
  return nullif(btrim(coalesce(v_levels -> (v_len - 1) -> 'source' ->> 'entityId', '')), '');
end;
$$;

-- Port of softFillRelationFromIds (field-value.ts:3368-3427).
create or replace function public.er_soft_fill_relation_from_ids(
  p_entity_def jsonb,
  p_next jsonb,
  p_bridge_id text,
  p_related_target_id text,
  p_from_ids text[]
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_field jsonb;
  v_dest jsonb := null;
  v_match_count int := 0;
  v_filter jsonb;
  v_linked_to_bridge boolean;
  v_existing text[];
  v_merged text[];
  v_id text;
  v_serialized text;
  v_dest_id text;
begin
  if p_bridge_id is null or p_bridge_id = ''
     or p_related_target_id is null or p_related_target_id = ''
     or p_from_ids is null or cardinality(p_from_ids) = 0 then
    return p_next;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
  loop
    if coalesce(v_field ->> 'type', '') <> 'relation' then
      continue;
    end if;
    if (v_field ->> 'id') = p_bridge_id then
      continue;
    end if;
    if public.er_field_relation_target(v_field) <> p_related_target_id then
      continue;
    end if;

    v_filter := v_field -> 'relationFilter';
    if v_filter is null or jsonb_typeof(v_filter) <> 'object' then
      continue;
    end if;

    v_linked_to_bridge :=
      exists (
        select 1
        from jsonb_array_elements(coalesce(v_filter -> 'matches', '[]'::jsonb)) as m
        where (m ->> 'sourceFieldId') = p_bridge_id
      )
      or exists (
        select 1
        from jsonb_array_elements(coalesce(v_filter -> 'conditions', '[]'::jsonb)) as c
        where (c ->> 'operator') = 'equalsRecordField'
          and (c ->> 'value') = p_bridge_id
      );

    if v_linked_to_bridge then
      v_match_count := v_match_count + 1;
      v_dest := v_field;
    end if;
  end loop;

  if v_match_count <> 1 or v_dest is null then
    return p_next;
  end if;

  v_dest_id := v_dest ->> 'id';
  v_existing := public.er_relation_ids(p_next ->> v_dest_id);

  if not coalesce((v_dest ->> 'relationMultiple')::boolean, false) then
    if cardinality(v_existing) > 0 then
      return p_next;
    end if;
    v_merged := array[p_from_ids[1]];
  else
    v_merged := v_existing;
    foreach v_id in array p_from_ids loop
      if v_id <> '' and not (v_id = any(v_merged)) then
        v_merged := v_merged || v_id;
      end if;
    end loop;
  end if;

  v_serialized := public.er_serialize_relation_ids(v_merged);
  if coalesce(p_next ->> v_dest_id, '') = v_serialized then
    return p_next;
  end if;

  return p_next || jsonb_build_object(v_dest_id, to_jsonb(v_serialized));
end;
$$;

-- Port of softFillRelationGroupsFromRaw (field-value.ts:3433-3474).
create or replace function public.er_soft_fill_rg_from_raw(
  p_entity_def jsonb,
  p_orig_values jsonb,
  p_next jsonb,
  p_bridge_id text,
  p_source_rg_field jsonb,
  p_raw_value text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_nodes jsonb;
  v_source_leaf text;
  v_field jsonb;
  v_all_cands jsonb[] := array[]::jsonb[];
  v_on_form jsonb[] := array[]::jsonb[];
  v_dest jsonb := null;
  v_dest_id text;
  v_existing_nodes jsonb;
begin
  if btrim(coalesce(p_raw_value, '')) = '' then
    return p_next;
  end if;
  begin
    v_nodes := btrim(p_raw_value)::jsonb;
  exception when others then
    return p_next;
  end;
  if jsonb_typeof(v_nodes) <> 'array' or jsonb_array_length(v_nodes) = 0 then
    return p_next;
  end if;

  v_source_leaf := public.er_rg_leaf_entity_id(p_source_rg_field);
  if v_source_leaf is null then
    return p_next;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(p_entity_def)) as f
  loop
    if coalesce(v_field ->> 'type', '') <> 'relationGroups' then continue; end if;
    if p_bridge_id is not null and (v_field ->> 'id') = p_bridge_id then continue; end if;
    if public.er_rg_leaf_entity_id(v_field) <> v_source_leaf then continue; end if;
    v_all_cands := v_all_cands || v_field;
    if p_orig_values ? (v_field ->> 'id') then
      v_on_form := v_on_form || v_field;
    end if;
  end loop;

  if cardinality(v_on_form) = 1 then
    v_dest := v_on_form[1];
  elsif cardinality(v_all_cands) = 1 then
    v_dest := v_all_cands[1];
  else
    return p_next;
  end if;

  v_dest_id := v_dest ->> 'id';
  begin
    v_existing_nodes := case
      when btrim(coalesce(p_next ->> v_dest_id, '')) = '' then '[]'::jsonb
      else btrim(p_next ->> v_dest_id)::jsonb
    end;
    if jsonb_typeof(v_existing_nodes) = 'array' and jsonb_array_length(v_existing_nodes) > 0 then
      return p_next;
    end if;
  exception when others then
    null;
  end;

  if coalesce(p_next ->> v_dest_id, '') = p_raw_value then
    return p_next;
  end if;
  return p_next || jsonb_build_object(v_dest_id, to_jsonb(p_raw_value));
end;
$$;

-- Port of collectLookupSoftFillPatchesFromRelated + syncRelationsFromLookups
-- (field-value.ts:3484-3669). Runs inside the same transaction as er_record_patch.
create or replace function public.er_sync_lookup_mirrors_for_related(
  p_source_entity_id text,
  p_source_record_id text,
  p_changed_field_ids text[]
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_host record;
  v_lookup jsonb;
  v_via_id text;
  v_target_fid text;
  v_target jsonb;
  v_tfield jsonb;
  v_ttype text;
  v_bridge_id text;
  v_bridge jsonb;
  v_dep public.entity_records;
  v_next jsonb;
  v_lkp jsonb;
  v_ltgt jsonb;
  v_ltfield jsonb;
  v_cells jsonb;
  v_cell jsonb;
  v_crec public.entity_records;
  v_raw text;
  v_best_raw text;
  v_leaf_entity_id text;
  v_leaf_ids text[];
  v_cell_ids text[];
  v_id text;
  v_rel_target_id text;
  v_delta jsonb;
  v_k text;
  v_v jsonb;
  v_has_delta boolean;
begin
  if p_changed_field_ids is null or cardinality(p_changed_field_ids) = 0 then
    return;
  end if;

  for v_host in select id, definition from public.entities loop
    for v_lookup in
      select f from jsonb_array_elements(public.er_entity_fields(v_host.definition)) as f
      where coalesce(f ->> 'type', '') = 'lookup'
        and jsonb_typeof(f -> 'lookup') = 'object'
    loop
      v_target_fid := nullif(btrim(coalesce(v_lookup -> 'lookup' ->> 'targetFieldId', '')), '');
      v_via_id := nullif(btrim(coalesce(v_lookup -> 'lookup' ->> 'viaFieldId', '')), '');
      if not (
        (v_target_fid is not null and v_target_fid = any(p_changed_field_ids))
        or (v_via_id is not null and v_via_id = any(p_changed_field_ids))
      ) then
        continue;
      end if;

      v_target := public.er_lookup_target(v_host.id, v_lookup, 0);
      if v_target is null or (v_target ->> 'entityId') <> p_source_entity_id then
        continue;
      end if;
      v_tfield := v_target -> 'field';
      v_ttype := coalesce(v_tfield ->> 'type', '');
      if v_ttype not in ('relation', 'relationGroups') then
        continue;
      end if;

      v_bridge_id := nullif(btrim(coalesce(v_lookup -> 'lookup' ->> 'relationFieldId', '')), '');
      v_bridge := case when v_bridge_id is not null then public.er_field_def(v_host.definition, v_bridge_id) else null end;
      if v_bridge is null or coalesce(v_bridge ->> 'type', '') <> 'relation' then
        continue;
      end if;
      if public.er_field_relation_target(v_bridge) <> p_source_entity_id then
        continue;
      end if;

      -- Find dependent records linked to p_source_record_id via v_bridge_id
      for v_dep in
        select r.*
        from public.entity_records r
        where r.entity_id = v_host.id
          and strpos(coalesce(r.field_values ->> v_bridge_id, ''), p_source_record_id) > 0
          and p_source_record_id = any(public.er_relation_ids(r.field_values ->> v_bridge_id))
      loop
        v_next := coalesce(v_dep.field_values, '{}'::jsonb);

        -- syncRelationsFromLookups scoped to changedFieldId = v_bridge_id
        for v_lkp in
          select f from jsonb_array_elements(public.er_entity_fields(v_host.definition)) as f
          where coalesce(f ->> 'type', '') = 'lookup'
            and (f -> 'lookup' ->> 'relationFieldId') = v_bridge_id
        loop
          v_ltgt := public.er_lookup_target(v_host.id, v_lkp, 0);
          if v_ltgt is null then continue; end if;
          v_ltfield := v_ltgt -> 'field';

          if coalesce(v_ltfield ->> 'type', '') = 'relationGroups' then
            v_cells := public.er_lookup_resolve_cells(v_host.id, v_dep.id, v_next, v_lkp, 0);
            v_best_raw := '';
            v_leaf_ids := array[]::text[];
            for v_cell in select c from jsonb_array_elements(v_cells) as c loop
              select * into v_crec
              from public.entity_records r
              where r.id = (v_cell ->> 'recordId') and r.entity_id = (v_cell ->> 'entityId')
              limit 1;
              if not found then continue; end if;
              v_raw := coalesce(v_crec.field_values ->> (v_cell ->> 'fieldId'), '');
              if v_best_raw = '' and cardinality(public.er_extract_rg_ids(v_raw, null)) > 0 then
                v_best_raw := v_raw;
              end if;
              foreach v_id in array public.er_extract_rg_ids(v_raw, null) loop
                if v_id <> '' and not (v_id = any(v_leaf_ids)) then
                  v_leaf_ids := v_leaf_ids || v_id;
                end if;
              end loop;
            end loop;

            if v_best_raw <> '' then
              v_next := public.er_soft_fill_rg_from_raw(
                v_host.definition, coalesce(v_dep.field_values, '{}'::jsonb), v_next, v_bridge_id, v_ltfield, v_best_raw
              );
            end if;
            v_leaf_entity_id := public.er_rg_leaf_entity_id(v_ltfield);
            if v_leaf_entity_id is not null and cardinality(v_leaf_ids) > 0 then
              v_next := public.er_soft_fill_relation_from_ids(
                v_host.definition, v_next, v_bridge_id, v_leaf_entity_id, v_leaf_ids
              );
            end if;
          elsif coalesce(v_ltfield ->> 'type', '') = 'relation' then
            v_rel_target_id := public.er_field_relation_target(v_ltfield);
            if v_rel_target_id is not null then
              v_cell_ids := public.er_lookup_cell_ids(null, v_dep, v_lkp);
              v_next := public.er_soft_fill_relation_from_ids(
                v_host.definition, v_next, v_bridge_id, v_rel_target_id, v_cell_ids
              );
            end if;
          end if;
        end loop;

        -- Compute delta and persist only if something actually changed
        v_delta := '{}'::jsonb;
        v_has_delta := false;
        for v_k, v_v in select key, value from jsonb_each(v_next) loop
          if coalesce(v_dep.field_values ->> v_k, '') <> coalesce(v_v #>> '{}', '') then
            v_delta := v_delta || jsonb_build_object(v_k, v_v);
            v_has_delta := true;
          end if;
        end loop;

        if v_has_delta then
          update public.entity_records
          set field_values = coalesce(field_values, '{}'::jsonb) || v_delta,
              updated_at = now()
          where id = v_dep.id;
        end if;
      end loop;
    end loop;
  end loop;
end;
$$;

-- ---- 4. Self-contained cascade collector (uses er_relation_ids, works in PGlite & prod) ----

create or replace function public.er_cascade_collect_ids(
  p_record_id text,
  p_depth int default 0,
  p_visited text[] default array[]::text[]
)
returns table (record_id text, entity_id text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_root_entity_id text;
  v_host record;
  v_field jsonb;
  v_fid text;
  v_ftype text;
  v_target_id text;
  v_cascade boolean;
  v_child record;
begin
  if p_record_id is null or btrim(p_record_id) = '' or p_depth > 32 or p_record_id = any(p_visited) then
    return;
  end if;

  select r.entity_id into v_root_entity_id
  from public.entity_records r
  where r.id = p_record_id
  limit 1;
  if v_root_entity_id is null then
    return;
  end if;

  for v_host in select id, definition from public.entities loop
    for v_field in
      select f from jsonb_array_elements(public.er_entity_fields(v_host.definition)) as f
      where coalesce(f ->> 'type', '') in ('relation', 'belonging')
    loop
      v_cascade := coalesce(
        (v_field ->> 'relationCascadeDelete')::boolean,
        (v_field ->> 'relation_cascade_delete')::boolean,
        false
      );
      if not v_cascade then
        continue;
      end if;

      v_fid := nullif(btrim(coalesce(v_field ->> 'id', '')), '');
      v_ftype := coalesce(v_field ->> 'type', '');
      if v_fid is null then continue; end if;

      if v_ftype = 'belonging' then
        if v_host.id is distinct from v_root_entity_id then continue; end if;
      else
        v_target_id := public.er_field_relation_target(v_field);
        if v_target_id is distinct from v_root_entity_id then continue; end if;
      end if;

      for v_child in
        select r.id, r.entity_id
        from public.entity_records r
        where r.entity_id = v_host.id
          and r.id is distinct from p_record_id
          and not (r.id = any(p_visited))
          and strpos(coalesce(r.field_values ->> v_fid, ''), p_record_id) > 0
          and p_record_id = any(public.er_relation_ids(r.field_values ->> v_fid))
      loop
        return query
          select * from public.er_cascade_collect_ids(v_child.id, p_depth + 1, p_visited || p_record_id);
      end loop;
    end loop;
  end loop;

  record_id := p_record_id;
  entity_id := v_root_entity_id;
  return next;
end;
$$;

-- ---- 5. er_record_create_internal & er_record_create ----

create or replace function public.er_record_create_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_values jsonb,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opts jsonb := coalesce(p_options, '{}'::jsonb);
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_def jsonb;
  v_pub_ver int := 1;
  v_is_admin boolean := coalesce((p_viewer ->> 'isAdmin')::boolean, false);
  v_task_allowed boolean;
  v_k text;
  v_v jsonb;
  v_field jsonb;
  v_ftype text;
  v_clean jsonb := '{}'::jsonb;
  v_final jsonb;
  v_id text;
  v_created_by text;
begin
  if p_entity_id is null or btrim(p_entity_id) = '' then
    raise exception 'p_entity_id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if jsonb_typeof(v_vals) <> 'object' then
    raise exception 'p_values must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if jsonb_typeof(v_opts) <> 'object' then
    raise exception 'p_options must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  select e.definition, coalesce(e.published_version, 1)
  into v_def, v_pub_ver
  from public.entities e
  where e.id = p_entity_id
  limit 1;

  if v_def is null then
    raise exception 'Entity not found: %', p_entity_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  v_task_allowed := public.er_is_task_form_write_allowed(p_viewer, p_entity_id, null, v_opts);

  if not v_task_allowed and not public.er_entity_may(p_viewer, p_entity_id, 'create') then
    raise exception 'Insufficient permissions to create record'
      using errcode = 'P0001', detail = 'er_forbidden';
  end if;

  for v_k, v_v in select key, value from jsonb_each(v_vals) loop
    if jsonb_typeof(v_v) = 'null' then
      continue;
    end if;

    if left(v_k, 2) <> '__' then
      v_field := public.er_field_def(v_def, v_k);
      if v_field is not null then
        v_ftype := coalesce(v_field ->> 'type', '');
        if public.er_is_computed_field_type(v_ftype)
           and not public.er_is_manual_input_enabled(v_field)
           and btrim(coalesce(v_v #>> '{}', '')) <> '' then
          raise exception 'Cannot write computed field: %', v_k
            using errcode = 'P0001', detail = 'er_validation';
        end if;
        if not v_is_admin and not v_task_allowed
           and btrim(coalesce(v_v #>> '{}', '')) <> ''
           and not public.er_field_may(p_viewer, p_entity_id, v_k, 'edit') then
          raise exception 'Insufficient permissions to edit field: %', v_k
            using errcode = 'P0001', detail = 'er_forbidden';
        end if;
      end if;
    end if;

    v_clean := v_clean || jsonb_build_object(v_k, to_jsonb(coalesce(v_v #>> '{}', '')));
  end loop;

  v_final := public.er_record_apply_create_defaults(p_viewer, p_entity_id, v_clean);
  v_id := coalesce(nullif(btrim(coalesce(v_opts ->> 'id', '')), ''), 'record-' || gen_random_uuid()::text);
  v_created_by := nullif(btrim(coalesce(p_viewer ->> 'authUserId', '')), '');

  insert into public.entity_records (
    id, entity_id, field_values, auth_user_id, created_by, schema_version, created_at, updated_at
  )
  values (
    v_id, p_entity_id, v_final, null, v_created_by, v_pub_ver, now(), now()
  );

  return public.er_record_get_internal(p_viewer, v_id, '{}'::jsonb);
end;
$$;

create or replace function public.er_record_create(
  p_entity_id text,
  p_values jsonb,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_record_create_internal(v_viewer, p_entity_id, p_values, p_options);
end;
$$;

-- ---- 6. er_record_patch_internal & er_record_patch ----

create or replace function public.er_record_patch_internal(
  p_viewer jsonb,
  p_record_id text,
  p_patch jsonb,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opts jsonb := coalesce(p_options, '{}'::jsonb);
  v_rec public.entity_records;
  v_def jsonb;
  v_is_admin boolean := coalesce((p_viewer ->> 'isAdmin')::boolean, false);
  v_expected_str text;
  v_expected_ts timestamptz;
  v_task_allowed boolean;
  v_own_notes_only boolean;
  v_tab_content_only boolean;
  v_author_id text := nullif(btrim(coalesce(p_viewer -> 'profile' ->> 'id', '')), '');
  v_merged jsonb;
  v_k text;
  v_v jsonb;
  v_prev_str text;
  v_next_str text;
  v_field jsonb;
  v_ftype text;
  v_changed_rel_ids text[] := array[]::text[];
begin
  if p_record_id is null or btrim(p_record_id) = '' then
    raise exception 'p_record_id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'p_patch must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  if jsonb_typeof(v_opts) <> 'object' then
    raise exception 'p_options must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  -- Step 1: lock the row FOR UPDATE to serialize concurrent writes
  select * into v_rec
  from public.entity_records r
  where r.id = p_record_id
  for update;

  if not found then
    raise exception 'Record not found: %', p_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  -- Step 2: optional optimistic concurrency check (expectedUpdatedAt)
  v_expected_str := nullif(btrim(coalesce(v_opts ->> 'expectedUpdatedAt', '')), '');
  if v_expected_str is not null then
    begin
      v_expected_ts := v_expected_str::timestamptz;
    exception when others then
      raise exception 'Invalid expectedUpdatedAt: %', v_expected_str
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_rec.updated_at is null
       or date_trunc('milliseconds', v_rec.updated_at) <> date_trunc('milliseconds', v_expected_ts) then
      raise exception 'Record was modified concurrently'
        using errcode = 'P0001', detail = 'er_conflict';
    end if;
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  if v_def is null then
    raise exception 'Entity not found: %', v_rec.entity_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  -- Step 3: permissions & field ACL
  v_task_allowed := public.er_is_task_form_write_allowed(p_viewer, v_rec.entity_id, v_rec.id, v_opts);

  if not v_is_admin and not v_task_allowed then
    if public.er_is_record_frozen(v_def, coalesce(v_rec.field_values, '{}'::jsonb)) then
      raise exception 'Record is frozen'
        using errcode = 'P0001', detail = 'er_forbidden';
    end if;

    v_own_notes_only := public.er_is_own_tab_records_only_patch(
      coalesce(v_rec.field_values, '{}'::jsonb), p_patch, v_author_id
    );
    v_tab_content_only := public.er_tab_content_edit_allowed(
      p_viewer, v_def, coalesce(v_rec.field_values, '{}'::jsonb), p_patch
    );

    if v_own_notes_only or v_tab_content_only then
      -- Author changing own comments or role editing allowed files/checklist tab:
      -- record must still be visible to the viewer.
      if not public.er_record_visible(p_viewer, v_rec) then
        raise exception 'Record is not visible'
          using errcode = 'P0001', detail = 'er_forbidden';
      end if;
    else
      if not public.er_record_may(p_viewer, v_rec, 'update') then
        raise exception 'Insufficient permissions to update record'
          using errcode = 'P0001', detail = 'er_forbidden';
      end if;
    end if;
  end if;

  -- Validate every key in p_patch (computed fields, field edit ACL) and build merged field_values
  v_merged := coalesce(v_rec.field_values, '{}'::jsonb);

  for v_k, v_v in select key, value from jsonb_each(p_patch) loop
    v_prev_str := coalesce(v_rec.field_values ->> v_k, '');
    v_next_str := case when jsonb_typeof(v_v) = 'null' then '' else coalesce(v_v #>> '{}', '') end;

    if left(v_k, 2) <> '__' then
      v_field := public.er_field_def(v_def, v_k);
      if v_field is not null then
        v_ftype := coalesce(v_field ->> 'type', '');
        if public.er_is_computed_field_type(v_ftype)
           and not public.er_is_manual_input_enabled(v_field) then
          raise exception 'Cannot write computed field: %', v_k
            using errcode = 'P0001', detail = 'er_validation';
        end if;
        if not v_is_admin and not v_task_allowed
           and (v_prev_str <> v_next_str or (jsonb_typeof(v_v) = 'null' and (v_rec.field_values ? v_k)))
           and not public.er_field_may(p_viewer, v_rec.entity_id, v_k, 'edit') then
          raise exception 'Insufficient permissions to edit field: %', v_k
            using errcode = 'P0001', detail = 'er_forbidden';
        end if;
        if v_ftype in ('relation', 'relationGroups') and v_prev_str <> v_next_str then
          v_changed_rel_ids := v_changed_rel_ids || v_k;
        end if;
      end if;
    end if;

    -- JSON null deletes key; "" sets empty string; missing keys stay untouched
    if jsonb_typeof(v_v) = 'null' then
      v_merged := v_merged - v_k;
    else
      v_merged := v_merged || jsonb_build_object(v_k, to_jsonb(coalesce(v_v #>> '{}', '')));
    end if;
  end loop;

  -- Step 4: persist update (triggers run here)
  update public.entity_records
  set field_values = v_merged,
      updated_at = now()
  where id = p_record_id;

  -- Step 5: lookup mirrors on dependent records in the same transaction
  if cardinality(v_changed_rel_ids) > 0 then
    perform public.er_sync_lookup_mirrors_for_related(v_rec.entity_id, v_rec.id, v_changed_rel_ids);
  end if;

  -- Step 6: re-read fresh ErRecordGetResult after triggers
  return public.er_record_get_internal(p_viewer, p_record_id, '{}'::jsonb);
end;
$$;

create or replace function public.er_record_patch(
  p_record_id text,
  p_patch jsonb,
  p_options jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_record_patch_internal(v_viewer, p_record_id, p_patch, p_options);
end;
$$;

-- ---- 7. er_record_delete_internal & er_record_delete ----

create or replace function public.er_record_delete_internal(
  p_viewer jsonb,
  p_record_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.entity_records;
  v_dep public.entity_records;
  v_def jsonb;
  v_is_admin boolean := coalesce((p_viewer ->> 'isAdmin')::boolean, false);
  v_item record;
  v_ids text[] := array[]::text[];
  v_deleted jsonb := '[]'::jsonb;
begin
  if p_record_id is null or btrim(p_record_id) = '' then
    raise exception 'p_record_id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  select * into v_rec
  from public.entity_records r
  where r.id = p_record_id
  for update;

  if not found then
    raise exception 'Record not found: %', p_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  if not v_is_admin then
    if public.er_is_record_frozen(v_def, coalesce(v_rec.field_values, '{}'::jsonb))
       or not public.er_record_may(p_viewer, v_rec, 'delete') then
      raise exception 'Insufficient permissions to delete record'
        using errcode = 'P0001', detail = 'er_forbidden';
    end if;
  end if;

  for v_item in
    select c.record_id, c.entity_id
    from public.er_cascade_collect_ids(p_record_id) as c
  loop
    if v_item.record_id = any(v_ids) then
      continue;
    end if;
    if v_item.record_id <> p_record_id and not v_is_admin then
      select * into v_dep
      from public.entity_records r
      where r.id = v_item.record_id
      for update;
      if found then
        if public.er_is_record_frozen(public.er_entity_def(v_dep.entity_id), coalesce(v_dep.field_values, '{}'::jsonb))
           or not public.er_record_may(p_viewer, v_dep, 'delete') then
          raise exception 'Insufficient permissions to delete dependent record: %', v_dep.id
            using errcode = 'P0001', detail = 'er_forbidden';
        end if;
      end if;
    end if;
    v_ids := v_ids || v_item.record_id;
    v_deleted := v_deleted || jsonb_build_array(
      jsonb_build_object('id', v_item.record_id, 'entityId', v_item.entity_id)
    );
  end loop;

  -- Best-effort cleanup of automation tasks & notifications tied to deleted records
  begin
    delete from public.automation_tasks where record_id = any(v_ids);
  exception when undefined_table then null; when others then null;
  end;

  begin
    delete from public.notifications where record_id = any(v_ids);
  exception when undefined_table then null; when others then null;
  end;

  delete from public.entity_records where id = any(v_ids);

  return jsonb_build_object('deleted', v_deleted);
end;
$$;

create or replace function public.er_record_delete(
  p_record_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_record_delete_internal(v_viewer, p_record_id);
end;
$$;

-- ---- 8. er_records_delete_internal & er_records_delete ----

create or replace function public.er_records_delete_internal(
  p_viewer jsonb,
  p_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_trim text;
  v_seen text[] := array[]::text[];
  v_deleted jsonb := '[]'::jsonb;
  v_failed jsonb := '[]'::jsonb;
  v_res jsonb;
  v_err_detail text;
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return jsonb_build_object('deleted', v_deleted, 'failed', v_failed);
  end if;
  if cardinality(p_ids) > 1000 then
    raise exception 'Too many ids for bulk delete (max 1000)'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  foreach v_id in array p_ids loop
    v_trim := btrim(coalesce(v_id, ''));
    if v_trim = '' or v_trim = any(v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_trim;

    begin
      v_res := public.er_record_delete_internal(p_viewer, v_trim);
      v_deleted := v_deleted || coalesce(v_res -> 'deleted', '[]'::jsonb);
    exception when others then
      get stacked diagnostics v_err_detail = pg_exception_detail;
      v_failed := v_failed || jsonb_build_array(
        jsonb_build_object(
          'id', v_trim,
          'detail', coalesce(nullif(btrim(v_err_detail), ''), sqlstate)
        )
      );
    end;
  end loop;

  return jsonb_build_object('deleted', v_deleted, 'failed', v_failed);
end;
$$;

create or replace function public.er_records_delete(
  p_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_records_delete_internal(v_viewer, p_ids);
end;
$$;

-- ---- 9. er_record_patch_relation_internal & er_record_patch_relation ----

create or replace function public.er_record_patch_relation_internal(
  p_viewer jsonb,
  p_record_id text,
  p_field_id text,
  p_add_ids text[] default array[]::text[],
  p_remove_ids text[] default array[]::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.entity_records;
  v_def jsonb;
  v_field jsonb;
  v_current text[];
  v_next text[] := array[]::text[];
  v_id text;
  v_trim text;
  v_remove text[] := array[]::text[];
  v_serialized text;
begin
  if p_record_id is null or btrim(p_record_id) = ''
     or p_field_id is null or btrim(p_field_id) = '' then
    raise exception 'p_record_id and p_field_id are required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  select * into v_rec
  from public.entity_records r
  where r.id = p_record_id
  for update;

  if not found then
    raise exception 'Record not found: %', p_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  v_field := case when v_def is not null then public.er_field_def(v_def, p_field_id) else null end;
  if v_field is null or coalesce(v_field ->> 'type', '') not in ('relation', 'belonging') then
    raise exception 'Field is not a relation/belonging field: %', p_field_id
      using errcode = 'P0001', detail = 'er_validation';
  end if;

  if p_remove_ids is not null then
    foreach v_id in array p_remove_ids loop
      v_trim := btrim(coalesce(v_id, ''));
      if v_trim <> '' then v_remove := v_remove || v_trim; end if;
    end loop;
  end if;

  v_current := public.er_relation_ids(coalesce(v_rec.field_values, '{}'::jsonb) ->> p_field_id);
  foreach v_id in array v_current loop
    if v_id <> '' and not (v_id = any(v_remove)) and not (v_id = any(v_next)) then
      v_next := v_next || v_id;
    end if;
  end loop;

  if p_add_ids is not null then
    foreach v_id in array p_add_ids loop
      v_trim := btrim(coalesce(v_id, ''));
      if v_trim <> '' and not (v_trim = any(v_next)) then
        v_next := v_next || v_trim;
      end if;
    end loop;
  end if;

  if not coalesce((v_field ->> 'relationMultiple')::boolean, false) and cardinality(v_next) > 1 then
    v_next := array[v_next[cardinality(v_next)]];
  end if;

  v_serialized := public.er_serialize_relation_ids(v_next);

  return public.er_record_patch_internal(
    p_viewer,
    p_record_id,
    jsonb_build_object(p_field_id, to_jsonb(v_serialized)),
    '{}'::jsonb
  );
end;
$$;

create or replace function public.er_record_patch_relation(
  p_record_id text,
  p_field_id text,
  p_add_ids text[] default array[]::text[],
  p_remove_ids text[] default array[]::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_record_patch_relation_internal(
    v_viewer, p_record_id, p_field_id, p_add_ids, p_remove_ids
  );
end;
$$;

-- ---- 10. er_record_array_item_apply_internal & er_record_array_item_apply ----

create or replace function public.er_record_array_item_apply_internal(
  p_viewer jsonb,
  p_record_id text,
  p_field_id text,
  p_op jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rec public.entity_records;
  v_op_name text;
  v_item jsonb;
  v_item_id text;
  v_pos text;
  v_expected text;
  v_raw text;
  v_arr jsonb;
  v_next jsonb := '[]'::jsonb;
  v_el jsonb;
  v_found boolean := false;
  v_patch_opts jsonb := '{}'::jsonb;
begin
  if p_record_id is null or btrim(p_record_id) = ''
     or p_field_id is null or btrim(p_field_id) = ''
     or p_op is null or jsonb_typeof(p_op) <> 'object' then
    raise exception 'p_record_id, p_field_id, and p_op object are required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  v_op_name := coalesce(p_op ->> 'op', '');
  if v_op_name not in ('upsert', 'remove') then
    raise exception 'p_op.op must be upsert or remove'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  v_item := p_op -> 'item';
  if v_item is null or jsonb_typeof(v_item) <> 'object' then
    raise exception 'p_op.item must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  v_item_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
  if v_item_id is null then
    raise exception 'p_op.item.id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  v_pos := coalesce(nullif(btrim(coalesce(p_op ->> 'position', '')), ''), 'end');
  if v_pos not in ('start', 'end') then
    raise exception 'p_op.position must be start or end'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  -- Lock row FOR UPDATE so concurrent tabs serialize cleanly
  select * into v_rec
  from public.entity_records r
  where r.id = p_record_id
  for update;

  if not found then
    raise exception 'Record not found: %', p_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  v_expected := nullif(btrim(coalesce(p_op ->> 'expectedUpdatedAt', '')), '');
  if v_expected is not null then
    v_patch_opts := v_patch_opts || jsonb_build_object('expectedUpdatedAt', v_expected);
  end if;
  if p_op ? 'taskId' then
    v_patch_opts := v_patch_opts || jsonb_build_object('taskId', p_op -> 'taskId');
  end if;
  if p_op ? 'taskFormWrite' then
    v_patch_opts := v_patch_opts || jsonb_build_object('taskFormWrite', p_op -> 'taskFormWrite');
  end if;

  v_raw := btrim(coalesce(v_rec.field_values ->> p_field_id, ''));
  begin
    v_arr := case when v_raw = '' then '[]'::jsonb else v_raw::jsonb end;
    if jsonb_typeof(v_arr) <> 'array' then
      v_arr := '[]'::jsonb;
    end if;
  exception when others then
    v_arr := '[]'::jsonb;
  end;

  if v_op_name = 'remove' then
    for v_el in select el from jsonb_array_elements(v_arr) as el loop
      if jsonb_typeof(v_el) = 'object' and btrim(coalesce(v_el ->> 'id', '')) = v_item_id then
        continue;
      end if;
      v_next := v_next || jsonb_build_array(v_el);
    end loop;
  else
    -- upsert: replace in-place keeping order, or insert at start/end
    for v_el in select el from jsonb_array_elements(v_arr) as el loop
      if not v_found and jsonb_typeof(v_el) = 'object' and btrim(coalesce(v_el ->> 'id', '')) = v_item_id then
        v_next := v_next || jsonb_build_array(v_item);
        v_found := true;
      else
        v_next := v_next || jsonb_build_array(v_el);
      end if;
    end loop;
    if not v_found then
      if v_pos = 'start' then
        v_next := jsonb_build_array(v_item) || v_next;
      else
        v_next := v_next || jsonb_build_array(v_item);
      end if;
    end if;
  end if;

  return public.er_record_patch_internal(
    p_viewer,
    p_record_id,
    jsonb_build_object(p_field_id, to_jsonb(v_next::text)),
    v_patch_opts
  );
end;
$$;

create or replace function public.er_record_array_item_apply(
  p_record_id text,
  p_field_id text,
  p_op jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  return public.er_record_array_item_apply_internal(v_viewer, p_record_id, p_field_id, p_op);
end;
$$;

-- ---- 11. Grants ----

revoke all on function public.er_record_create(text, jsonb, jsonb) from public;
revoke all on function public.er_record_patch(text, jsonb, jsonb) from public;
revoke all on function public.er_record_delete(text) from public;
revoke all on function public.er_records_delete(text[]) from public;
revoke all on function public.er_record_patch_relation(text, text, text[], text[]) from public;
revoke all on function public.er_record_array_item_apply(text, text, jsonb) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_record_create(text, jsonb, jsonb) from anon';
    execute 'revoke all on function public.er_record_patch(text, jsonb, jsonb) from anon';
    execute 'revoke all on function public.er_record_delete(text) from anon';
    execute 'revoke all on function public.er_records_delete(text[]) from anon';
    execute 'revoke all on function public.er_record_patch_relation(text, text, text[], text[]) from anon';
    execute 'revoke all on function public.er_record_array_item_apply(text, text, jsonb) from anon';
  end if;
end $$;

grant execute on function public.er_record_create(text, jsonb, jsonb) to authenticated;
grant execute on function public.er_record_patch(text, jsonb, jsonb) to authenticated;
grant execute on function public.er_record_delete(text) to authenticated;
grant execute on function public.er_records_delete(text[]) to authenticated;
grant execute on function public.er_record_patch_relation(text, text, text[], text[]) to authenticated;
grant execute on function public.er_record_array_item_apply(text, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
