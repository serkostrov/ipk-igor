-- C-09 п.2: server action value resolver = client `resolveAutomationActionValue`
-- (src/entities/automation/model/action-values.ts).
--
-- Baseline `automation_resolve_action_value(text, jsonb, text)` knew only the
-- date / user tokens; `{{created}}` became '', `__currentRecord__` and paths
-- through a relationGroups level or a linked-entity tab were unknown, and the
-- target field type was ignored (labels vs ids). The new resolver takes the
-- same context as the client: trigger entity / record, target field type,
-- created record ids. `complete_automation_task` (setField) passes it.
--
-- Not ported yet (no usage on TEST, recorded in C-09 notes):
--   * lookup → relationGroups bridge (`{{lookup@n.field}}`) → '';
--   * record names built from `nameTemplate` → «Без названия» until the kernel
--     label function (A-11 `er_labels`) replaces `automation_action_record_label`.
--
-- Depends on the kernel definition helpers (A-07 `20261218172001_er_20_viewer`).

-- ---- relationGroups values (relation-groups.ts) ----------------------------

-- normalizeId: trimmed non-empty JSON string.
create or replace function public.automation_action_json_id(p_value jsonb)
returns text
language sql
immutable
as $$
  select case
    when jsonb_typeof(p_value) = 'string'
      then nullif(btrim(p_value #>> '{}', E' \t\r\n'), '')
    else null
  end;
$$;

-- parseNode + clampRelationGroupsDepth: `{ id, children }` or legacy
-- `{ itemId, nestedIds }`; roots keep one nested level.
create or replace function public.automation_action_groups_node(p_raw jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_id text;
  v_child jsonb;
  v_child_id text;
  v_seen text[] := array[]::text[];
  v_children jsonb := '[]'::jsonb;
begin
  if p_raw is null or jsonb_typeof(p_raw) <> 'object' then
    return null;
  end if;

  v_id := public.automation_action_json_id(p_raw -> 'id');
  if v_id is not null then
    if jsonb_typeof(p_raw -> 'children') = 'array' then
      for v_child in
        select c.value
        from jsonb_array_elements(p_raw -> 'children') with ordinality as c(value, ord)
        order by c.ord
      loop
        continue when jsonb_typeof(v_child) <> 'object';
        v_child_id := coalesce(
          public.automation_action_json_id(v_child -> 'id'),
          public.automation_action_json_id(v_child -> 'itemId')
        );
        continue when v_child_id is null or v_child_id = any(v_seen);
        v_seen := v_seen || v_child_id;
        v_children := v_children
          || jsonb_build_array(jsonb_build_object('id', v_child_id, 'children', '[]'::jsonb));
      end loop;
    end if;
    return jsonb_build_object('id', v_id, 'children', v_children);
  end if;

  v_id := public.automation_action_json_id(p_raw -> 'itemId');
  if v_id is null then
    return null;
  end if;
  if jsonb_typeof(p_raw -> 'nestedIds') = 'array' then
    for v_child in
      select c.value
      from jsonb_array_elements(p_raw -> 'nestedIds') with ordinality as c(value, ord)
      order by c.ord
    loop
      v_child_id := public.automation_action_json_id(v_child);
      continue when v_child_id is null or v_child_id = any(v_seen);
      v_seen := v_seen || v_child_id;
      v_children := v_children
        || jsonb_build_array(jsonb_build_object('id', v_child_id, 'children', '[]'::jsonb));
    end loop;
  end if;
  return jsonb_build_object('id', v_id, 'children', v_children);
end;
$$;

-- parseEntityRelationGroups → jsonb array of `{ id, children }`.
create or replace function public.automation_action_groups_parse(p_value text)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_value, ''), E' \t\r\n');
  v_parsed jsonb;
  v_node jsonb;
  v_seen text[] := array[]::text[];
  v_out jsonb := '[]'::jsonb;
begin
  if v_raw = '' then
    return v_out;
  end if;
  begin
    v_parsed := v_raw::jsonb;
  exception when others then
    return v_out;
  end;
  if jsonb_typeof(v_parsed) <> 'array' then
    return v_out;
  end if;

  for v_node in
    select public.automation_action_groups_node(e.value)
    from jsonb_array_elements(v_parsed) with ordinality as e(value, ord)
    order by e.ord
  loop
    continue when v_node is null or (v_node ->> 'id') = any(v_seen);
    v_seen := v_seen || (v_node ->> 'id');
    v_out := v_out || jsonb_build_array(v_node);
  end loop;
  return v_out;
end;
$$;

-- serializeEntityRelationGroups: compact JSON like JSON.stringify, '' if empty.
create or replace function public.automation_action_groups_text(p_nodes jsonb)
returns text
language sql
immutable
as $$
  select case
    when p_nodes is null
      or jsonb_typeof(p_nodes) <> 'array'
      or jsonb_array_length(p_nodes) = 0
      then ''
    else (
      select '[' || string_agg(
        '{"id":' || to_json(n.value ->> 'id')::text || ',"children":[' || coalesce((
          select string_agg(
            '{"id":' || to_json(c.value ->> 'id')::text || ',"children":[]}',
            ',' order by c.ord
          )
          from jsonb_array_elements(n.value -> 'children') with ordinality as c(value, ord)
        ), '') || ']}',
        ',' order by n.ord
      ) || ']'
      from jsonb_array_elements(p_nodes) with ordinality as n(value, ord)
    )
  end;
$$;

-- collectRelationGroupsIdsAtDepth (depth given) / collectRelationGroupsLeafIds.
create or replace function public.automation_action_groups_ids(
  p_nodes jsonb,
  p_depth integer default null
)
returns text[]
language plpgsql
immutable
as $$
declare
  v_node jsonb;
  v_child jsonb;
  v_out text[] := array[]::text[];
begin
  if p_nodes is null or jsonb_typeof(p_nodes) <> 'array' then
    return v_out;
  end if;

  for v_node in
    select n.value
    from jsonb_array_elements(p_nodes) with ordinality as n(value, ord)
    order by n.ord
  loop
    if p_depth = 0
       or (p_depth is null and jsonb_array_length(v_node -> 'children') = 0)
    then
      if not (v_node ->> 'id') = any(v_out) then
        v_out := v_out || (v_node ->> 'id');
      end if;
    elsif p_depth is null or p_depth = 1 then
      for v_child in
        select c.value
        from jsonb_array_elements(v_node -> 'children') with ordinality as c(value, ord)
        order by c.ord
      loop
        if not (v_child ->> 'id') = any(v_out) then
          v_out := v_out || (v_child ->> 'id');
        end if;
      end loop;
    end if;
  end loop;
  return v_out;
end;
$$;

-- looksLikeEntityRecordId.
create or replace function public.automation_action_looks_like_record_id(p_id text)
returns boolean
language sql
immutable
as $$
  select v.id <> ''
    and v.id !~ '\s'
    and (
      v.id like 'record-%'
      or v.id like 'list-%'
      or v.id ~* '^[a-z][a-z0-9_-]*-[a-z0-9_-]+$'
    )
  from (select btrim(coalesce(p_id, ''), E' \t\r\n') as id) as v;
$$;

-- serializeEntityRelationGroupsFromIds: flat ids → roots without children.
create or replace function public.automation_action_groups_from_ids(p_ids text[])
returns text
language plpgsql
immutable
as $$
declare
  v_raw text;
  v_id text;
  v_nodes jsonb := '[]'::jsonb;
  v_seen text[] := array[]::text[];
begin
  foreach v_raw in array coalesce(p_ids, array[]::text[])
  loop
    v_id := btrim(coalesce(v_raw, ''), E' \t\r\n');
    continue when not public.automation_action_looks_like_record_id(v_id)
      or v_id = any(v_seen);
    v_seen := v_seen || v_id;
    v_nodes := v_nodes || jsonb_build_array(jsonb_build_object('id', v_id, 'children', '[]'::jsonb));
  end loop;
  return public.automation_action_groups_text(v_nodes);
end;
$$;

-- coerceToEntityRelationGroupsValue: groups JSON, JSON id array or CSV ids.
create or replace function public.automation_action_groups_coerce(p_value text)
returns text
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_value, ''), E' \t\r\n');
  v_nodes jsonb;
  v_parsed jsonb;
  v_ids text[];
begin
  if v_raw = '' then
    return '';
  end if;

  v_nodes := public.automation_action_groups_parse(v_raw);
  if jsonb_array_length(v_nodes) > 0 then
    return public.automation_action_groups_text(v_nodes);
  end if;

  if left(v_raw, 1) = '[' then
    begin
      v_parsed := v_raw::jsonb;
    exception when others then
      v_parsed := null;
    end;
    if jsonb_typeof(v_parsed) = 'array'
       and not exists (
         select 1
         from jsonb_array_elements(v_parsed) as e(value)
         where jsonb_typeof(e.value) not in ('string', 'number')
       )
    then
      return public.automation_action_groups_from_ids(array(
        select e.value #>> '{}'
        from jsonb_array_elements(v_parsed) with ordinality as e(value, ord)
        order by e.ord
      ));
    end if;
  end if;

  v_ids := array(
    select btrim(s.part, E' \t\r\n')
    from unnest(string_to_array(v_raw, ',')) with ordinality as s(part, ord)
    where public.automation_action_looks_like_record_id(s.part)
    order by s.ord
  );
  if cardinality(v_ids) > 0 then
    return public.automation_action_groups_from_ids(v_ids);
  end if;
  return '';
end;
$$;

-- mergeRelationGroupsTrees: union roots and their children by id, first wins.
create or replace function public.automation_action_groups_merge(p_trees jsonb[])
returns jsonb
language plpgsql
immutable
as $$
declare
  v_tree jsonb;
  v_node jsonb;
  v_child jsonb;
  v_roots jsonb := '[]'::jsonb;
  v_index integer;
begin
  foreach v_tree in array coalesce(p_trees, array[]::jsonb[])
  loop
    for v_node in
      select n.value
      from jsonb_array_elements(v_tree) with ordinality as n(value, ord)
      order by n.ord
    loop
      select (r.ord - 1)::integer
      into v_index
      from jsonb_array_elements(v_roots) with ordinality as r(value, ord)
      where r.value ->> 'id' = v_node ->> 'id';

      if v_index is null then
        v_roots := v_roots || jsonb_build_array(v_node);
        continue;
      end if;

      for v_child in
        select c.value
        from jsonb_array_elements(v_node -> 'children') with ordinality as c(value, ord)
        order by c.ord
      loop
        continue when exists (
          select 1
          from jsonb_array_elements(v_roots -> v_index -> 'children') as x(value)
          where x.value ->> 'id' = v_child ->> 'id'
        );
        v_roots := jsonb_set(
          v_roots,
          array[v_index::text, 'children'],
          (v_roots -> v_index -> 'children') || jsonb_build_array(v_child)
        );
      end loop;
    end loop;
  end loop;
  return v_roots;
end;
$$;

-- ---- labels (resolveRelationRecordLabel) -----------------------------------

-- One record of `p_entity_id`: name field value, else «Без названия».
-- TODO(A-11): switch to `er_labels` — it also expands `nameTemplate`.
create or replace function public.automation_action_record_label(
  p_entity_id text,
  p_record_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_values jsonb;
  v_name_field_id text;
  v_name text;
begin
  select er.field_values
  into v_values
  from public.entity_records er
  where er.id = p_record_id
    and er.entity_id = p_entity_id;
  if not found then
    return 'Без названия';
  end if;

  select f ->> 'id'
  into v_name_field_id
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as x(f, ord)
  where jsonb_typeof(f -> 'locked') = 'boolean' and (f -> 'locked')::boolean
  order by x.ord
  limit 1;
  if v_name_field_id is null then
    return 'Без названия';
  end if;

  v_name := coalesce(
    nullif(btrim(coalesce(v_values ->> v_name_field_id, ''), E' \t\r\n'), ''),
    nullif(btrim(coalesce(v_def ->> 'nameTemplate', ''), E' \t\r\n'), '')
  );
  if v_name is null or v_name ~ '\{\{[^}]+\}\}' then
    return 'Без названия';
  end if;
  return v_name;
end;
$$;

-- resolveRelationRecordLabel(target, value): labels of every id, ', '-joined.
create or replace function public.automation_action_relation_label(
  p_entity_id text,
  p_value text
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.er_entity_def(p_entity_id) is null then ''
    else coalesce((
      select btrim(
        string_agg(public.automation_action_record_label(p_entity_id, i.id), ', ' order by i.ord),
        E' \t\r\n'
      )
      from unnest(public.er_relation_ids(p_value)) with ordinality as i(id, ord)
    ), '')
  end;
$$;

-- ---- bridges (automationBridgeTargetEntityId / automationBridgeRelatedIds) --

-- Entity at a relationGroups level (depth given) or the leaf level.
create or replace function public.automation_action_groups_level_entity(
  p_field jsonb,
  p_depth integer default null
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_levels jsonb := p_field -> 'relationGroups' -> 'levels';
  v_level jsonb;
  v_previous text;
  v_at text;
  v_result text;
  v_last integer;
begin
  if v_levels is null
     or jsonb_typeof(v_levels) <> 'array'
     or jsonb_array_length(v_levels) = 0
  then
    return null;
  end if;
  v_last := coalesce(p_depth, jsonb_array_length(v_levels) - 1);

  for i in 0..v_last loop
    v_level := v_levels -> i;
    if v_level is null then
      exit when p_depth is null;
      return null;
    end if;
    if v_level -> 'source' ->> 'kind' = 'entity' then
      v_at := public.automation_action_json_id(v_level -> 'source' -> 'entityId');
    elsif v_previous is null
       or public.automation_action_json_id(v_level -> 'source' -> 'fieldId') is null
    then
      v_at := null;
    else
      v_at := public.er_field_relation_target(public.er_field_def(
        public.er_entity_def(v_previous),
        v_level -> 'source' ->> 'fieldId'
      ));
    end if;
    if v_at is null then
      exit when p_depth is null;
      return null;
    end if;
    v_result := v_at;
    v_previous := v_at;
  end loop;
  return v_result;
end;
$$;

-- collectLinkedTabRecordIds: children of a linked-entity tab for one record.
create or replace function public.automation_action_tab_record_ids(
  p_parent_entity_id text,
  p_tab jsonb,
  p_record_id text
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_linked_id text := public.automation_action_json_id(p_tab -> 'linkedEntityId');
  v_linked_def jsonb := public.er_entity_def(v_linked_id);
  v_targeting jsonb;
  v_configured text := public.automation_action_json_id(p_tab -> 'parentLinkFieldId');
  v_preferred text;
  v_link_ids text[];
  v_link_id text;
  v_id text;
  v_out text[] := array[]::text[];
begin
  -- listChildLinkFieldsToParent, in definition order.
  select coalesce(jsonb_agg(f order by x.ord), '[]'::jsonb)
  into v_targeting
  from jsonb_array_elements(public.er_entity_fields(v_linked_def)) with ordinality as x(f, ord)
  where f ->> 'type' in ('relation', 'belonging')
    and public.er_field_relation_target(f) = p_parent_entity_id;
  if jsonb_array_length(v_targeting) = 0 then
    return v_out;
  end if;

  -- resolveEntityTabParentLinkFieldId: configured visible > visible >
  -- configured > first. User-facing = shown on the record or on create.
  select coalesce(
    (select f ->> 'id' from jsonb_array_elements(v_targeting) as t(f)
      where f ->> 'id' = v_configured
        and (coalesce(f -> 'showOnRecord', 'true') <> 'false'
          or coalesce(f -> 'showOnCreate', 'true') <> 'false')),
    (select f ->> 'id' from jsonb_array_elements(v_targeting) with ordinality as t(f, ord)
      where coalesce(f -> 'showOnRecord', 'true') <> 'false'
         or coalesce(f -> 'showOnCreate', 'true') <> 'false'
      order by t.ord limit 1),
    (select f ->> 'id' from jsonb_array_elements(v_targeting) as t(f)
      where f ->> 'id' = v_configured),
    v_targeting -> 0 ->> 'id'
  )
  into v_preferred;

  v_link_ids := array[v_preferred] || array(
    select f ->> 'id'
    from jsonb_array_elements(v_targeting) with ordinality as t(f, ord)
    where f ->> 'id' <> v_preferred
    order by t.ord
  );

  foreach v_link_id in array v_link_ids
  loop
    for v_id in
      select er.id
      from public.entity_records er
      where er.entity_id = v_linked_id
        and strpos(coalesce(er.field_values ->> v_link_id, ''), p_record_id) > 0
        and p_record_id = any(public.er_relation_ids(er.field_values ->> v_link_id))
      order by er.created_at, er.id
    loop
      continue when v_id = p_record_id or v_id = any(v_out);
      v_out := v_out || v_id;
    end loop;
  end loop;

  -- Self-referencing tab: also the record's own outgoing links.
  if v_linked_id = p_parent_entity_id then
    for v_id in
      select i.id
      from public.entity_records er,
        unnest(public.er_relation_ids(er.field_values ->> v_preferred)) with ordinality as i(id, ord)
      where er.id = p_record_id
        and er.entity_id = v_linked_id
      order by i.ord
    loop
      continue when v_id = p_record_id or v_id = any(v_out);
      v_out := v_out || v_id;
    end loop;
  end if;
  return v_out;
end;
$$;

-- ---- field values (resolveCopiedFieldValue / resolveNestedFieldDisplayValue)

-- `{{fieldId}}` copied from the trigger record into a field of `p_field_type`.
create or replace function public.automation_action_copied_value(
  p_entity_id text,
  p_field_id text,
  p_raw text,
  p_field_type text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_source jsonb;
  v_label text;
begin
  if coalesce(p_raw, '') = '' then
    return coalesce(p_raw, '');
  end if;
  if p_field_type in ('relation', 'belonging', 'dependencies') then
    return p_raw;
  end if;
  if p_field_type = 'relationGroups' then
    return public.automation_action_groups_coerce(p_raw);
  end if;

  v_source := public.er_field_def(public.er_entity_def(p_entity_id), p_field_id);
  if v_source is null or v_source ->> 'type' not in ('relation', 'belonging') then
    return p_raw;
  end if;
  v_label := public.automation_action_relation_label(
    public.er_field_relation_target(v_source),
    p_raw
  );
  if v_label = '' or v_label = 'Без названия' then
    return '';
  end if;
  return v_label;
end;
$$;

-- Nested field of a related record, as display text unless ids are wanted.
create or replace function public.automation_action_nested_value(
  p_entity_id text,
  p_field_id text,
  p_raw text,
  p_field_type text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb;
  v_label text;
begin
  if coalesce(p_raw, '') = ''
     or p_field_type in ('relation', 'belonging', 'dependencies', 'relationGroups')
  then
    return coalesce(p_raw, '');
  end if;

  v_field := public.er_field_def(public.er_entity_def(p_entity_id), p_field_id);
  if v_field ->> 'type' in ('relation', 'belonging') then
    v_label := public.automation_action_relation_label(
      public.er_field_relation_target(v_field),
      p_raw
    );
    if v_label = '' or v_label = 'Без названия' then
      return '';
    end if;
    return v_label;
  end if;
  if jsonb_typeof(v_field -> 'locked') = 'boolean'
     and (v_field -> 'locked')::boolean
     and btrim(p_raw, E' \t\r\n') like 'record-%'
  then
    return '';
  end if;
  return p_raw;
end;
$$;

-- ---- paths (resolveRelatedFieldValue) --------------------------------------

-- `{{bridge.nested}}`, `{{groups@n.nested}}`, `{{tab:tabId.nested}}`;
-- nested `__record__` = the related records themselves.
create or replace function public.automation_action_path_value(
  p_bridge_id text,
  p_nested_field_id text,
  p_depth integer,
  p_field_values jsonb,
  p_entity_id text,
  p_record_id text,
  p_field_type text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trigger_def jsonb := public.er_entity_def(p_entity_id);
  v_wants_ids boolean := p_field_type in ('relation', 'belonging', 'dependencies');
  v_wants_groups boolean := p_field_type = 'relationGroups';
  v_tab_id text;
  v_tab jsonb;
  v_bridge jsonb;
  v_related_entity_id text;
  v_related_ids text[];
  v_id text;
  v_raw text;
  v_part text;
  v_parts text[] := array[]::text[];
  v_trees jsonb[] := array[]::jsonb[];
  v_tree jsonb;
begin
  if v_trigger_def is null then
    return '';
  end if;

  if p_bridge_id like 'tab:%' then
    v_tab_id := nullif(btrim(substr(p_bridge_id, 5), E' \t\r\n'), '');
  end if;

  if v_tab_id is not null then
    select t
    into v_tab
    from jsonb_array_elements(
      case when jsonb_typeof(v_trigger_def -> 'tabs') = 'array'
        then v_trigger_def -> 'tabs' else '[]'::jsonb end
    ) as x(t)
    where t ->> 'id' = v_tab_id
    limit 1;
    v_related_entity_id := public.automation_action_json_id(v_tab -> 'linkedEntityId');
    if v_tab ->> 'kind' is distinct from 'entity'
       or v_related_entity_id is null
       or public.er_entity_def(v_related_entity_id) is null
    then
      return '';
    end if;
    v_related_ids := case
      when coalesce(btrim(p_record_id), '') = '' then array[]::text[]
      else public.automation_action_tab_record_ids(p_entity_id, v_tab, btrim(p_record_id))
    end;
  else
    v_bridge := public.er_field_def(v_trigger_def, p_bridge_id);
    if v_bridge is null then
      return '';
    end if;
    if v_bridge ->> 'type' in ('relation', 'belonging') then
      v_related_ids := public.er_relation_ids(p_field_values ->> p_bridge_id);
      v_related_entity_id := public.er_field_relation_target(v_bridge);
    elsif v_bridge ->> 'type' = 'relationGroups' then
      v_related_ids := public.automation_action_groups_ids(
        public.automation_action_groups_parse(p_field_values ->> p_bridge_id),
        p_depth
      );
      if jsonb_typeof(v_bridge -> 'relationGroups') = 'object' then
        v_related_entity_id := public.automation_action_groups_level_entity(v_bridge, p_depth);
      end if;
    else
      -- lookup → relationGroups bridge: not ported (see header).
      v_related_ids := array[]::text[];
    end if;
    if public.er_entity_def(v_related_entity_id) is null then
      v_related_entity_id := null;
    end if;
    if v_related_entity_id is null and cardinality(v_related_ids) > 0 then
      select er.entity_id
      into v_related_entity_id
      from public.entity_records er
      join public.entities e on e.id = er.entity_id
      where er.id = v_related_ids[1];
    end if;
  end if;

  if coalesce(cardinality(v_related_ids), 0) = 0 then
    return '';
  end if;

  if p_nested_field_id = '__record__' then
    if v_wants_ids then
      return array_to_string(v_related_ids, ',');
    end if;
    if v_wants_groups then
      return public.automation_action_groups_from_ids(v_related_ids);
    end if;
    if v_related_entity_id is null then
      return array_to_string(v_related_ids, ', ');
    end if;
    foreach v_id in array v_related_ids
    loop
      v_part := coalesce(
        nullif(btrim(public.automation_action_record_label(v_related_entity_id, v_id), E' \t\r\n'), ''),
        v_id
      );
      if not v_part = any(v_parts) then
        v_parts := v_parts || v_part;
      end if;
    end loop;
    return array_to_string(v_parts, ', ');
  end if;

  if v_related_entity_id is null then
    return '';
  end if;

  -- Union nested values across every related record (multi / groups).
  foreach v_id in array v_related_ids
  loop
    select coalesce(er.field_values ->> p_nested_field_id, '')
    into v_raw
    from public.entity_records er
    where er.id = v_id
      and er.entity_id = v_related_entity_id;
    v_part := public.automation_action_nested_value(
      v_related_entity_id,
      p_nested_field_id,
      coalesce(v_raw, ''),
      p_field_type
    );
    continue when v_part = '';
    if v_wants_ids then
      foreach v_raw in array public.er_relation_ids(v_part)
      loop
        if not v_raw = any(v_parts) then
          v_parts := v_parts || v_raw;
        end if;
      end loop;
    elsif v_wants_groups then
      v_parts := v_parts || v_part;
    elsif not v_part = any(v_parts) then
      v_parts := v_parts || v_part;
    end if;
  end loop;

  if cardinality(v_parts) = 0 then
    return '';
  end if;
  if v_wants_ids then
    return array_to_string(v_parts, ',');
  end if;
  if v_wants_groups then
    foreach v_part in array v_parts
    loop
      v_tree := public.automation_action_groups_parse(
        public.automation_action_groups_coerce(v_part)
      );
      if jsonb_array_length(v_tree) > 0 then
        v_trees := v_trees || v_tree;
      end if;
    end loop;
    if cardinality(v_trees) = 0 then
      return '';
    end if;
    return public.automation_action_groups_text(public.automation_action_groups_merge(v_trees));
  end if;
  return array_to_string(v_parts, ', ');
end;
$$;

-- ---- resolver --------------------------------------------------------------

-- Old 3-arg signature: replaced by the one below (same positional prefix, so
-- existing 3-arg calls bind to it; two overloads would be ambiguous).
drop function if exists public.automation_resolve_action_value(text, jsonb, text);

create or replace function public.automation_resolve_action_value(
  p_value text,
  p_field_values jsonb,
  p_actor_user_id text default null,
  p_entity_id text default null,
  p_record_id text default null,
  p_field_type text default null,
  p_created_ids text[] default null,
  p_datetime_with_time boolean default null
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := btrim(coalesce(p_value, ''), E' \t\r\n');
  v_values jsonb := coalesce(p_field_values, '{}'::jsonb);
  v_wants_ids boolean := p_field_type in ('relation', 'belonging', 'dependencies');
  v_now timestamp := clock_timestamp() at time zone 'Europe/Moscow';
  v_created text := coalesce(p_created_ids[cardinality(p_created_ids)], '');
  v_record_id text := coalesce(btrim(p_record_id, E' \t\r\n'), '');
  v_user_id text;
  v_label text;
  v_path text[];
  v_result text;
  v_rest text;
  v_match text[];
  v_key text;
  v_pos integer;
begin
  if v_raw = '' then
    return '';
  end if;

  if v_raw = '__today__' then
    return to_char(v_now, 'YYYY-MM-DD');
  end if;
  if v_raw = '__tomorrow__' then
    return to_char(v_now::date + 1, 'YYYY-MM-DD');
  end if;
  if v_raw = '__timeNow__' then
    return to_char(v_now, 'HH24:MI');
  end if;
  if v_raw = '__now__' then
    if p_field_type = 'time' then
      return to_char(v_now, 'HH24:MI');
    end if;
    if p_field_type = 'datetime' and p_datetime_with_time = false then
      return to_char(v_now, 'YYYY-MM-DD');
    end if;
    return to_char(v_now, 'YYYY-MM-DD"T"HH24:MI');
  end if;

  if v_raw = '__currentUser__' then
    if nullif(btrim(coalesce(p_actor_user_id, '')), '') is not null then
      return btrim(p_actor_user_id);
    end if;
    select er.id into v_user_id
    from public.entity_records er
    where er.entity_id = 'entity-system-users'
      and er.auth_user_id = auth.uid()
    limit 1;
    return coalesce(v_user_id, '');
  end if;

  if v_raw = '__currentRecord__' then
    if v_record_id = '' then
      return '';
    end if;
    if v_wants_ids then
      return v_record_id;
    end if;
    if public.er_entity_def(p_entity_id) is null then
      return '';
    end if;
    v_label := public.automation_action_relation_label(p_entity_id, v_record_id);
    if v_label in ('', 'Без названия', v_record_id) then
      return '';
    end if;
    return v_label;
  end if;

  if v_raw = '{{created}}' or v_raw = 'created' then
    return v_created;
  end if;

  v_path := regexp_match(v_raw, '^\{\{([^.@}]+)(?:@([0-9]+))?\.([^}]+)\}\}$');
  if v_path is not null
     and btrim(v_path[1], E' \t\r\n') <> ''
     and btrim(v_path[3], E' \t\r\n') <> ''
  then
    if p_entity_id is null then
      return '';
    end if;
    return public.automation_action_path_value(
      btrim(v_path[1], E' \t\r\n'),
      btrim(v_path[3], E' \t\r\n'),
      -- No `@n` = leaf level; depths past the two stored levels give nothing.
      case
        when v_path[2] is null then null
        when length(v_path[2]) <= 6 then v_path[2]::integer
        else 999999
      end,
      v_values,
      p_entity_id,
      p_record_id,
      p_field_type
    );
  end if;

  v_match := regexp_match(v_raw, '^\{\{([^}]+)\}\}$');
  if v_match is not null then
    v_key := btrim(v_match[1], E' \t\r\n');
    return public.automation_action_copied_value(
      p_entity_id,
      v_key,
      coalesce(v_values ->> v_key, ''),
      p_field_type
    );
  end if;

  -- Partial template: every `{{fieldId}}` (not dotted paths), left to right.
  if strpos(v_raw, '{{') > 0 then
    v_result := '';
    v_rest := v_raw;
    loop
      v_match := regexp_match(v_rest, '\{\{([^.}]+)\}\}');
      exit when v_match is null;
      v_pos := strpos(v_rest, '{{' || v_match[1] || '}}');
      v_key := btrim(v_match[1], E' \t\r\n');
      v_result := v_result || left(v_rest, v_pos - 1) || case
        when v_key = 'created' then v_created
        else public.automation_action_copied_value(
          p_entity_id,
          v_key,
          coalesce(v_values ->> v_key, ''),
          p_field_type
        )
      end;
      v_rest := substr(v_rest, v_pos + length(v_match[1]) + 4);
    end loop;
    return v_result || v_rest;
  end if;

  return p_value;
end;
$$;

-- ---- complete_automation_task: setField passes the record context ---------

do $$
declare
  def text;
  old_snip text := $old$
      field_value := public.automation_resolve_action_value(
        coalesce(action->>'value', ''),
        coalesce(rec.field_values, '{}'::jsonb),
        p_actor_user_id
      );
$old$;
  new_snip text := $new$
      -- Same context as the client resolver: record, target field type.
      field_value := public.automation_resolve_action_value(
        coalesce(action->>'value', ''),
        coalesce(rec.field_values, '{}'::jsonb),
        p_actor_user_id,
        rec.entity_id,
        rec.id,
        public.er_field_def(public.er_entity_def(rec.entity_id), field_id) ->> 'type',
        null,
        coalesce(
          public.er_field_def(public.er_entity_def(rec.entity_id), field_id) -> 'datetimeWithTime'
            <> 'false'::jsonb,
          true
        )
      );
$new$;
begin
  -- Line endings depend on the machine that applied the baseline: compare LF.
  def := replace(
    pg_get_functiondef('public.complete_automation_task(text, text, text)'::regprocedure),
    E'\r\n',
    E'\n'
  );
  old_snip := replace(old_snip, E'\r\n', E'\n');
  new_snip := replace(new_snip, E'\r\n', E'\n');
  if def like '%Same context as the client resolver: record, target field type.%' then
    return;
  end if;
  if strpos(def, old_snip) = 0 then
    raise exception
      'complete_automation_task: expected setField resolver call not found';
  end if;
  execute replace(def, old_snip, new_snip);
end;
$$;

-- Server-internal (called by security definer functions): the resolver and
-- its record readers see any record, so no direct RPC for clients.
revoke all on function public.automation_resolve_action_value(
  text, jsonb, text, text, text, text, text[], boolean
) from public, anon, authenticated;
revoke all on function public.automation_action_record_label(text, text)
  from public, anon, authenticated;
revoke all on function public.automation_action_relation_label(text, text)
  from public, anon, authenticated;
revoke all on function public.automation_action_groups_level_entity(jsonb, integer)
  from public, anon, authenticated;
revoke all on function public.automation_action_tab_record_ids(text, jsonb, text)
  from public, anon, authenticated;
revoke all on function public.automation_action_copied_value(text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.automation_action_nested_value(text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.automation_action_path_value(
  text, text, integer, jsonb, text, text, text
) from public, anon, authenticated;
grant execute on function public.automation_resolve_action_value(
  text, jsonb, text, text, text, text, text[], boolean
) to service_role;

notify pgrst, 'reload schema';
