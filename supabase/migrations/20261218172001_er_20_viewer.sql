-- Record kernel viewer context, system entity discovery, and entity/field ACL (Stream A, A-07).
-- Mirrors:
--   - src/entities/access/model/permissions.ts (isAdminRole, getEntityAccess, canEntity, canField, roleLegalEntityIds)
--   - src/entities/access/model/types.ts (normalizeEntityAccess)
--   - src/entities/access/store/access-store.ts (resolveCurrentRole)
--   - src/entities/entity/model/departments.ts (findDepartmentsEntity, collectViewerDepartmentIds)
--   - src/entities/entity/model/legal-entities.ts (findLegalEntitiesEntity)
--   - src/entities/entity/lib/hardcode-tkp-gip.ts (isTkpAnalysisEntity, isDeptCalculationsEntity)
--   - src/entities/menu/model/types.ts (getEntityLinkedMenuItemIds)

-- ---- text & relation helpers (self-contained, collation-independent) ----

create or replace function public.er_lower_ru(p_text text)
returns text
language sql
immutable
as $$
  select lower(translate(
    coalesce(p_text, ''),
    'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
    'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'
  ));
$$;

create or replace function public.er_norm_name(p_text text)
returns text
language sql
immutable
as $$
  select btrim(public.er_lower_ru(p_text));
$$;

create or replace function public.er_norm_name_e(p_text text)
returns text
language sql
immutable
as $$
  select replace(public.er_norm_name(p_text), 'ё', 'е');
$$;

-- Parse relation / multi-select field value: single id, CSV, or JSON string array.
-- Deduplicates while preserving first-occurrence order (mirrors parseEntityRelationIds).
create or replace function public.er_relation_ids(p_value text)
returns text[]
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_value, ''));
  v_out text[] := array[]::text[];
  v_item text;
  v_parsed jsonb;
begin
  if v_raw = '' then
    return v_out;
  end if;

  if left(v_raw, 1) = '[' then
    begin
      v_parsed := v_raw::jsonb;
      if jsonb_typeof(v_parsed) = 'array' then
        for v_item in
          select btrim(coalesce(el, ''))
          from jsonb_array_elements_text(v_parsed) as el
        loop
          if v_item <> '' and not (v_item = any(v_out)) then
            v_out := v_out || v_item;
          end if;
        end loop;
        return v_out;
      end if;
    exception when others then
      -- Invalid JSON falls through to comma-separated parsing (same as TS).
    end;
  end if;

  for v_item in
    select btrim(part)
    from regexp_split_to_table(v_raw, ',') as part
  loop
    if v_item <> '' and not (v_item = any(v_out)) then
      v_out := v_out || v_item;
    end if;
  end loop;
  return v_out;
end;
$$;

-- ---- entity definition helpers ----

create or replace function public.er_entity_def(p_entity_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select e.definition
  from public.entities e
  where e.id = p_entity_id
  limit 1;
$$;

create or replace function public.er_entity_fields(p_def jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_def is not null and jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields'
    else '[]'::jsonb
  end;
$$;

create or replace function public.er_field_def(p_def jsonb, p_field_id text)
returns jsonb
language sql
immutable
as $$
  select f
  from jsonb_array_elements(public.er_entity_fields(p_def)) as f
  where f ->> 'id' = p_field_id
  limit 1;
$$;

-- Mirrors getEntityFieldDisplayName (field.ts:464-474).
create or replace function public.er_field_display_name(p_field jsonb)
returns text
language sql
immutable
as $$
  select coalesce(
    nullif(btrim(coalesce(p_field ->> 'name', '')), ''),
    nullif(btrim(coalesce(p_field ->> 'group', '')), ''),
    ''
  );
$$;

-- Mirrors getEntityRelationTargetId (field.ts:496-506).
create or replace function public.er_field_relation_target(p_field jsonb)
returns text
language sql
immutable
as $$
  select case
    when coalesce(p_field ->> 'type', '') in ('relation', 'belonging')
      then nullif(btrim(coalesce(p_field ->> 'relationEntityId', '')), '')
    else null
  end;
$$;

-- Mirrors getEntityLinkedMenuItemIds (menu/model/types.ts:225-241).
create or replace function public.er_menu_entity_ids()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive menu_doc as (
    select d.value -> 'entries' as entries
    from public.app_documents d
    where d.key = 'menu'
    limit 1
  ),
  walk as (
    select el as node
    from menu_doc,
         jsonb_array_elements(
           case when jsonb_typeof(menu_doc.entries) = 'array' then menu_doc.entries else '[]'::jsonb end
         ) as el
    union all
    select child as node
    from walk,
         jsonb_array_elements(
           case when jsonb_typeof(walk.node -> 'entries') = 'array' then walk.node -> 'entries' else '[]'::jsonb end
         ) as child
  )
  select coalesce(
    array_agg(distinct (node ->> 'id'))
      filter (where node ->> 'type' = 'item' and coalesce(node ->> 'id', '') like 'entity-%'),
    array[]::text[]
  )
  from walk;
$$;

-- ---- system entity discovery (by name, matching TS literally) ----

create or replace function public.er_system_entities()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept_names constant text[] := array['отделы', 'отдел', 'departments', 'department'];
  v_dept_field_keys constant text[] := array[
    'отдел', 'отделы', 'отдел менеджера', 'department', 'departments', 'manager department'
  ];
  v_cg_names constant text[] := array[
    'коммерческая группа', 'коммерческие группы', 'commercial group', 'commercial groups'
  ];
  v_legal_names constant text[] := array['юрлица', 'юрлицо', 'юридические лица'];
  v_tkp_keys constant text[] := array['разбор ткп', 'разборы ткп'];
  v_dept_calc_keys constant text[] := array[
    'расчеты отделов', 'расчет отделов', 'расчет отдела', 'расчеты отдела'
  ];

  v_departments text := null;
  v_legal text := null;
  v_tkp text := null;
  v_dept_calc text := null;
  v_comm_groups text[] := array[]::text[];

  v_row record;
  v_id_norm text;
  v_name_norm text;
  v_plural_norm text;
  v_id_e text;
  v_name_e text;
  v_plural_e text;
  v_combined_e text;
  v_users_def jsonb;
  v_field jsonb;
  v_fname text;
  v_target text;
  v_k text;
begin
  for v_row in
    select e.id, e.definition
    from public.entities e
    order by e.created_at asc, e.id asc
  loop
    v_id_norm := public.er_norm_name(v_row.id);
    v_name_norm := public.er_norm_name(v_row.definition ->> 'name');
    v_plural_norm := public.er_norm_name(v_row.definition ->> 'namePlural');

    v_id_e := replace(v_id_norm, 'ё', 'е');
    v_name_e := replace(v_name_norm, 'ё', 'е');
    v_plural_e := replace(v_plural_norm, 'ё', 'е');
    v_combined_e := public.er_norm_name_e(
      coalesce(v_row.definition ->> 'name', '') || ' ' || coalesce(v_row.definition ->> 'namePlural', '')
    );

    -- Departments (exact match on id / name / namePlural).
    if v_departments is null and (
      v_id_norm = any(v_dept_names)
      or v_name_norm = any(v_dept_names)
      or v_plural_norm = any(v_dept_names)
    ) then
      v_departments := v_row.id;
    end if;

    -- Legal entities (exact match on id / name / namePlural).
    if v_legal is null and (
      v_id_norm = any(v_legal_names)
      or v_name_norm = any(v_legal_names)
      or v_plural_norm = any(v_legal_names)
    ) then
      v_legal := v_row.id;
    end if;

    -- Commercial groups (all matches).
    if v_id_norm = any(v_cg_names)
       or v_name_norm = any(v_cg_names)
       or v_plural_norm = any(v_cg_names) then
      v_comm_groups := v_comm_groups || v_row.id;
    end if;

    -- TKP analysis (isTkpAnalysisEntity: loose match or both "разбор" and "ткп").
    if v_tkp is null then
      if v_id_e = any(v_tkp_keys)
         or v_name_e = any(v_tkp_keys)
         or v_plural_e = any(v_tkp_keys)
         or (position('разбор' in v_combined_e) > 0 and position('ткп' in v_combined_e) > 0) then
        v_tkp := v_row.id;
      else
        foreach v_k in array v_tkp_keys loop
          if (v_name_e <> '' and position(v_k in v_name_e) > 0)
             or (v_plural_e <> '' and position(v_k in v_plural_e) > 0) then
            v_tkp := v_row.id;
            exit;
          end if;
        end loop;
      end if;
    end if;

    -- Department calculations (isDeptCalculationsEntity: loose match or both "отдел" and "расчет").
    if v_dept_calc is null then
      if v_id_e = any(v_dept_calc_keys)
         or v_name_e = any(v_dept_calc_keys)
         or v_plural_e = any(v_dept_calc_keys)
         or (position('отдел' in v_combined_e) > 0 and position('расчет' in v_combined_e) > 0) then
        v_dept_calc := v_row.id;
      else
        foreach v_k in array v_dept_calc_keys loop
          if (v_name_e <> '' and position(v_k in v_name_e) > 0)
             or (v_plural_e <> '' and position(v_k in v_plural_e) > 0) then
            v_dept_calc := v_row.id;
            exit;
          end if;
        end loop;
      end if;
    end if;
  end loop;

  -- Fallback for departments: Users.«Отдел» relation target (departments.ts:85-94).
  if v_departments is null then
    v_users_def := public.er_entity_def('entity-system-users');
    if v_users_def is not null then
      for v_field in
        select f from jsonb_array_elements(public.er_entity_fields(v_users_def)) as f
      loop
        v_fname := public.er_norm_name(public.er_field_display_name(v_field));
        v_target := public.er_field_relation_target(v_field);
        if v_target is null then
          continue;
        end if;
        foreach v_k in array v_dept_field_keys loop
          if v_fname = v_k or position(v_k in v_fname) > 0 then
            if exists (select 1 from public.entities e where e.id = v_target) then
              v_departments := v_target;
            end if;
            exit;
          end if;
        end loop;
        if v_departments is not null then
          exit;
        end if;
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'users', 'entity-system-users',
    'departments', v_departments,
    'legalEntities', v_legal,
    'tkpAnalysis', v_tkp,
    'deptCalculations', v_dept_calc,
    'commercialGroups', to_jsonb(v_comm_groups)
  );
end;
$$;

-- ---- entity & field ACL (ports of normalizeEntityAccess, getEntityAccess, canEntity, canField) ----

create or replace function public.er_normalize_entity_access(p_access jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_read boolean;
  v_create boolean;
  v_update boolean;
  v_delete boolean;
  v_fields jsonb;
  v_next jsonb;
  v_has_field_entries boolean;
begin
  if p_access is null or jsonb_typeof(p_access) <> 'object' then
    return null;
  end if;

  v_read := coalesce((p_access ->> 'read')::boolean, false);
  if v_read then
    v_create := coalesce((p_access ->> 'create')::boolean, false);
    v_update := coalesce((p_access ->> 'update')::boolean, false);
    v_delete := coalesce((p_access ->> 'delete')::boolean, false);
  else
    v_create := false;
    v_update := false;
    v_delete := false;
  end if;

  v_next := p_access || jsonb_build_object(
    'read', v_read,
    'create', v_create,
    'update', v_update,
    'delete', v_delete
  );

  v_fields := v_next -> 'fields';
  if v_fields = '"*"'::jsonb then
    return v_next;
  end if;

  v_has_field_entries :=
    v_fields is not null
    and jsonb_typeof(v_fields) = 'object'
    and exists (select 1 from jsonb_object_keys(v_fields) limit 1);

  if v_has_field_entries then
    return v_next;
  end if;

  if not (v_create or v_read or v_update or v_delete) then
    return v_next;
  end if;

  return jsonb_set(v_next, '{fields}', '"*"'::jsonb, true);
end;
$$;

-- Mirrors getEntityAccess (permissions.ts:89-141) including sub-entity inheritance (V4 / PR #147).
create or replace function public.er_entity_access(
  p_viewer jsonb,
  p_entity_id text,
  p_depth int default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role jsonb;
  v_entities_perm jsonb;
  v_def jsonb;
  v_parent_id text;
  v_menu_ids text[];
  v_parent_access jsonb;
  v_child_direct jsonb;
  v_direct jsonb;
  v_merged jsonb;
begin
  if p_depth > 8 or p_entity_id is null or btrim(p_entity_id) = '' then
    return null;
  end if;

  v_role := p_viewer -> 'role';
  if v_role is null or jsonb_typeof(v_role) <> 'object' then
    return null;
  end if;

  v_entities_perm := v_role -> 'permissions' -> 'entities';
  if v_entities_perm = '"*"'::jsonb then
    return jsonb_build_object(
      'entityId', p_entity_id,
      'create', true,
      'read', true,
      'update', true,
      'delete', true,
      'scope', 'all',
      'fields', '"*"'::jsonb,
      'tabs', '"*"'::jsonb
    );
  end if;

  if v_entities_perm is null or jsonb_typeof(v_entities_perm) <> 'array' then
    return null;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  v_parent_id := nullif(btrim(coalesce(v_def ->> 'parentEntityId', '')), '');

  if v_parent_id is not null then
    v_menu_ids := public.er_menu_entity_ids();
    if not (p_entity_id = any(v_menu_ids)) then
      v_parent_access := public.er_entity_access(p_viewer, v_parent_id, p_depth + 1);
      if v_parent_access is null then
        return null;
      end if;

      select item
      into v_child_direct
      from jsonb_array_elements(v_entities_perm) as item
      where item ->> 'entityId' = p_entity_id
      limit 1;

      v_merged := v_parent_access || jsonb_build_object(
        'entityId', p_entity_id,
        'fields', coalesce(v_child_direct -> 'fields', '"*"'::jsonb),
        'tabs', coalesce(v_child_direct -> 'tabs', '"*"'::jsonb)
      );
      return public.er_normalize_entity_access(v_merged);
    end if;
  end if;

  select item
  into v_direct
  from jsonb_array_elements(v_entities_perm) as item
  where item ->> 'entityId' = p_entity_id
  limit 1;

  if v_direct is null then
    return null;
  end if;

  return public.er_normalize_entity_access(v_direct);
end;
$$;

-- Mirrors canEntity (permissions.ts:155-170).
create or replace function public.er_entity_may(
  p_viewer jsonb,
  p_entity_id text,
  p_action text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role jsonb;
  v_access jsonb;
begin
  if p_action not in ('create', 'read', 'update', 'delete') then
    return false;
  end if;

  v_role := p_viewer -> 'role';
  if v_role is null or jsonb_typeof(v_role) <> 'object' then
    return false;
  end if;

  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_access := public.er_entity_access(p_viewer, p_entity_id);
  if v_access is null or coalesce((v_access ->> 'read')::boolean, false) is not true then
    return false;
  end if;

  return coalesce((v_access ->> p_action)::boolean, false);
end;
$$;

-- Mirrors canField (permissions.ts:420-457), including create-only stale matrix fallback.
create or replace function public.er_field_may(
  p_viewer jsonb,
  p_entity_id text,
  p_field_id text,
  p_mode text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role jsonb;
  v_access jsonb;
  v_read boolean;
  v_create boolean;
  v_update boolean;
  v_fields jsonb;
  v_field jsonb;
  v_has_peers boolean;
  v_any_peer_edit boolean;
begin
  if p_mode not in ('view', 'edit') then
    return false;
  end if;

  v_role := p_viewer -> 'role';
  if v_role is null or jsonb_typeof(v_role) <> 'object' then
    return false;
  end if;

  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_access := public.er_entity_access(p_viewer, p_entity_id);
  if v_access is null then
    return false;
  end if;

  v_read := coalesce((v_access ->> 'read')::boolean, false);
  v_create := coalesce((v_access ->> 'create')::boolean, false);
  v_update := coalesce((v_access ->> 'update')::boolean, false);

  if p_mode = 'edit' and not v_update and not v_create then
    return false;
  end if;
  if p_mode = 'view' and not v_read then
    return false;
  end if;

  v_fields := v_access -> 'fields';
  if v_fields = '"*"'::jsonb then
    return true;
  end if;
  if v_fields is null or jsonb_typeof(v_fields) <> 'object' then
    return false;
  end if;

  v_field := v_fields -> p_field_id;
  if v_field is not null and jsonb_typeof(v_field) = 'object' then
    if coalesce((v_field ->> 'view')::boolean, false) is not true then
      return false;
    end if;
    if p_mode = 'edit' then
      return coalesce((v_field ->> 'edit')::boolean, false);
    end if;
    return true;
  end if;

  if p_mode = 'edit' and v_create and not v_update then
    select
      count(*) > 0,
      coalesce(bool_or(coalesce((kv.value ->> 'edit')::boolean, false)), false)
    into v_has_peers, v_any_peer_edit
    from jsonb_each(v_fields) as kv;

    if v_has_peers and not v_any_peer_edit then
      return true;
    end if;
  end if;

  return false;
end;
$$;

-- ---- viewer department collection (port of collectViewerDepartmentIds, departments.ts:207-360) ----

create or replace function public.er_find_department_head_field(p_def jsonb)
returns text
language sql
immutable
as $$
  select f ->> 'id'
  from jsonb_array_elements(public.er_entity_fields(p_def)) as f
  where coalesce(f ->> 'type', '') in ('relation', 'belonging')
    and public.er_field_relation_target(f) = 'entity-system-users'
    and position('руководитель' in public.er_norm_name(public.er_field_display_name(f))) > 0
  limit 1;
$$;

create or replace function public.er_collect_viewer_department_ids(
  p_profile_id text,
  p_profile_values jsonb,
  p_sys jsonb
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept_field_keys constant text[] := array[
    'отдел', 'отделы', 'отдел менеджера', 'department', 'departments', 'manager department'
  ];
  v_dept_entity_id text := nullif(p_sys ->> 'departments', '');
  v_users_def jsonb;
  v_dept_def jsonb;
  v_cg_def jsonb;
  v_all_links text[] := array[]::text[];
  v_named_links text[] := array[]::text[];
  v_target_links text[];
  v_head_field text;
  v_cg_id text;
  v_cg_dept_fields text[];
  v_field jsonb;
  v_fname text;
  v_k text;
  v_is_named boolean;
  v_fid text;
  v_rec record;
  v_val text;
  v_found text[] := array[]::text[];
begin
  if p_profile_id is null or v_dept_entity_id is null then
    return v_found;
  end if;

  v_users_def := public.er_entity_def('entity-system-users');
  v_dept_def := public.er_entity_def(v_dept_entity_id);
  if v_users_def is null or v_dept_def is null then
    return v_found;
  end if;

  -- (a) Direct department fields on the viewer's Users record (prefer named like «Отдел», else all).
  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_users_def)) as f
  loop
    if public.er_field_relation_target(v_field) <> v_dept_entity_id then
      continue;
    end if;
    v_fid := v_field ->> 'id';
    if v_fid is null then
      continue;
    end if;
    v_all_links := v_all_links || v_fid;
    v_fname := public.er_norm_name(public.er_field_display_name(v_field));
    v_is_named := false;
    foreach v_k in array v_dept_field_keys loop
      if v_fname = v_k or position(v_k in v_fname) > 0 then
        v_is_named := true;
        exit;
      end if;
    end loop;
    if v_is_named then
      v_named_links := v_named_links || v_fid;
    end if;
  end loop;

  v_target_links := case
    when cardinality(v_named_links) > 0 then v_named_links
    else v_all_links
  end;

  foreach v_fid in array v_target_links loop
    foreach v_val in array public.er_relation_ids(p_profile_values ->> v_fid) loop
      if v_val <> '' and not (v_val = any(v_found)) then
        v_found := v_found || v_val;
      end if;
    end loop;
  end loop;

  -- (b) Departments where the viewer is listed in the «Руководитель» field.
  v_head_field := public.er_find_department_head_field(v_dept_def);
  if v_head_field is not null then
    for v_rec in
      select r.id, r.field_values
      from public.entity_records r
      where r.entity_id = v_dept_entity_id
      order by r.created_at desc nulls last, r.id desc
    loop
      if p_profile_id = any(public.er_relation_ids(v_rec.field_values ->> v_head_field)) then
        if not (v_rec.id = any(v_found)) then
          v_found := v_found || v_rec.id;
        end if;
      end if;
    end loop;
  end if;

  -- (c) Departments of commercial groups headed by the viewer.
  for v_cg_id in
    select el
    from jsonb_array_elements_text(coalesce(p_sys -> 'commercialGroups', '[]'::jsonb)) as el
  loop
    v_cg_def := public.er_entity_def(v_cg_id);
    if v_cg_def is null then
      continue;
    end if;
    v_head_field := public.er_find_department_head_field(v_cg_def);
    if v_head_field is null then
      continue;
    end if;
    select coalesce(array_agg(f ->> 'id'), array[]::text[])
    into v_cg_dept_fields
    from jsonb_array_elements(public.er_entity_fields(v_cg_def)) as f
    where public.er_field_relation_target(f) = v_dept_entity_id;

    if cardinality(v_cg_dept_fields) = 0 then
      continue;
    end if;

    for v_rec in
      select r.id, r.field_values
      from public.entity_records r
      where r.entity_id = v_cg_id
      order by r.created_at desc nulls last, r.id desc
    loop
      if not (p_profile_id = any(public.er_relation_ids(v_rec.field_values ->> v_head_field))) then
        continue;
      end if;
      foreach v_fid in array v_cg_dept_fields loop
        foreach v_val in array public.er_relation_ids(v_rec.field_values ->> v_fid) loop
          if v_val <> '' and not (v_val = any(v_found)) then
            v_found := v_found || v_val;
          end if;
        end loop;
      end loop;
    end loop;
  end loop;

  return v_found;
end;
$$;

-- ---- public RPC: er_viewer_context() -> ErViewerContext ----

create or replace function public.er_viewer_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_sys jsonb := public.er_system_entities();
  v_today text := to_char((now() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD');
  v_profile public.entity_records%rowtype;
  v_has_profile boolean := false;
  v_profile_view jsonb := null;
  v_role_raw_val jsonb;
  v_role_ids text[];
  v_candidate_role_id text;
  v_role_id text := null;
  v_role jsonb := null;
  v_is_admin boolean := false;
  v_legal_ids jsonb := '[]'::jsonb;
  v_dept_ids text[] := array[]::text[];
begin
  if v_auth_uid is not null then
    -- Match browser order (entity-records-api.ts:138-139): newest record first (D-6).
    select r.*
    into v_profile
    from public.entity_records r
    where r.entity_id = 'entity-system-users'
      and r.auth_user_id = v_auth_uid
    order by r.created_at desc nulls last, r.id desc
    limit 1;

    v_has_profile := found;
  end if;

  if v_has_profile then
    v_profile_view := jsonb_build_object(
      'id', v_profile.id,
      'entityId', v_profile.entity_id,
      'values', coalesce(v_profile.field_values, '{}'::jsonb),
      'cells', '{}'::jsonb,
      'cellIds', '{}'::jsonb,
      'cellErrors', '{}'::jsonb,
      'schemaVersion', coalesce(v_profile.schema_version, 1),
      'createdAt', case
        when v_profile.created_at is not null
          then to_char(v_profile.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end,
      'updatedAt', case
        when v_profile.updated_at is not null
          then to_char(v_profile.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        else null
      end,
      'createdBy', v_profile.created_by,
      'authUserId', case when v_profile.auth_user_id is not null then v_profile.auth_user_id::text else null end
    );

    -- Resolve roleId: first id from field-system-users-role; empty -> role-system-employee;
    -- unknown id -> null (do not silently elevate, matches resolveCurrentRole).
    v_role_raw_val := v_profile.field_values -> 'field-system-users-role';
    if v_role_raw_val is not null and jsonb_typeof(v_role_raw_val) = 'array' then
      v_candidate_role_id := nullif(btrim(coalesce(v_role_raw_val ->> 0, '')), '');
    else
      v_role_ids := public.er_relation_ids(v_profile.field_values ->> 'field-system-users-role');
      v_candidate_role_id := v_role_ids[1];
    end if;

    if v_candidate_role_id is null then
      v_candidate_role_id := 'role-system-employee';
    end if;

    select r_item
    into v_role
    from public.app_documents d,
         jsonb_array_elements(
           case when jsonb_typeof(d.value -> 'roles') = 'array' then d.value -> 'roles' else '[]'::jsonb end
         ) as r_item
    where d.key = 'roles'
      and r_item ->> 'id' = v_candidate_role_id
    limit 1;

    if v_role is not null then
      v_role_id := v_candidate_role_id;
    else
      v_role_id := null;
      v_role := null;
    end if;

    v_is_admin := (v_role_id = 'role-system-admin');

    if not v_is_admin and v_role is not null
       and jsonb_typeof(v_role -> 'permissions' -> 'legalEntityIds') = 'array' then
      v_legal_ids := v_role -> 'permissions' -> 'legalEntityIds';
    end if;

    v_dept_ids := public.er_collect_viewer_department_ids(
      v_profile.id,
      coalesce(v_profile.field_values, '{}'::jsonb),
      v_sys
    );
  end if;

  return jsonb_build_object(
    'authUserId', case when v_auth_uid is not null then v_auth_uid::text else null end,
    'profile', v_profile_view,
    'roleId', v_role_id,
    'isAdmin', v_is_admin,
    'role', v_role,
    'departmentIds', to_jsonb(v_dept_ids),
    'legalEntityIds', v_legal_ids,
    'today', v_today,
    'systemEntityIds', v_sys
  );
end;
$$;

revoke all on function public.er_viewer_context() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.er_viewer_context() from anon';
  end if;
end $$;
grant execute on function public.er_viewer_context() to authenticated;

notify pgrst, 'reload schema';
