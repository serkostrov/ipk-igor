-- Atomic transactional RPCs for importing roles and entity definitions.
-- Guarantees:
--  1) Single Postgres transaction with row-level locking (`for update`) — no partial writes.
--  2) Strictly `text` IDs (never uuid) and zero reads of `public.entity_records`.
--  3) `apply_roles_import`: never removes system roles (`role-system-admin` / `isSystem = true`).
--  4) `apply_entities_import`: never deletes existing entities (records stay untouched) and
--     records a published snapshot in `public.entity_schema_versions` whenever an entity
--     definition changes so historical records keep their schema version and formulas.

create or replace function public.apply_roles_import(
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_sync_mode text := coalesce(nullif(btrim(p_payload ->> 'syncMode'), ''), 'merge');
  v_incoming jsonb := coalesce(p_payload -> 'roles', '[]'::jsonb);
  v_removed_ids jsonb := coalesce(p_payload -> 'removedRoleIds', '[]'::jsonb);

  v_existing_doc jsonb;
  v_existing_roles jsonb := '[]'::jsonb;
  v_removed_set text[] := array[]::text[];
  v_incoming_by_id jsonb := '{}'::jsonb;
  v_seen_ids text[] := array[]::text[];
  v_result jsonb := '[]'::jsonb;

  v_item jsonb;
  v_id text;
  v_is_system boolean;
  v_applied_count int := 0;
  v_deleted_count int := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'apply_roles_import: payload must be a JSON object';
  end if;

  if jsonb_typeof(v_incoming) <> 'array' then
    raise exception 'apply_roles_import: roles must be a JSON array';
  end if;

  -- Lock current roles document row if present.
  select value
  into v_existing_doc
  from public.app_documents
  where key = 'roles'
  for update;

  if v_existing_doc is not null
     and jsonb_typeof(v_existing_doc) = 'object'
     and jsonb_typeof(v_existing_doc -> 'roles') = 'array'
  then
    v_existing_roles := v_existing_doc -> 'roles';
  end if;

  if v_sync_mode = 'replace' and jsonb_typeof(v_removed_ids) = 'array' then
    select coalesce(array_agg(distinct nullif(btrim(x), '')), array[]::text[])
    into v_removed_set
    from jsonb_array_elements_text(v_removed_ids) as t(x)
    where nullif(btrim(x), '') is not null
      and btrim(x) <> 'role-system-admin';
  end if;

  -- Index incoming roles by id.
  for v_item in select value from jsonb_array_elements(v_incoming)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;
    v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
    if v_id is null then
      continue;
    end if;
    if v_id = 'role-system-admin' then
      v_item := jsonb_set(v_item, '{isSystem}', 'true'::jsonb, true);
    end if;
    v_incoming_by_id := jsonb_set(v_incoming_by_id, array[v_id], v_item, true);
  end loop;

  -- 1) Keep existing order: replace matched roles, drop eligible removed roles in replace mode.
  for v_item in select value from jsonb_array_elements(v_existing_roles)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;
    v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
    if v_id is null or v_id = any (v_seen_ids) then
      continue;
    end if;

    if v_incoming_by_id ? v_id then
      v_result := v_result || jsonb_build_array(v_incoming_by_id -> v_id);
      v_seen_ids := array_append(v_seen_ids, v_id);
      v_applied_count := v_applied_count + 1;
      continue;
    end if;

    v_is_system := (v_id = 'role-system-admin')
      or coalesce((v_item ->> 'isSystem')::boolean, false);

    if v_sync_mode = 'replace' and not v_is_system and v_id = any (v_removed_set) then
      v_deleted_count := v_deleted_count + 1;
      continue;
    end if;

    v_result := v_result || jsonb_build_array(v_item);
    v_seen_ids := array_append(v_seen_ids, v_id);
  end loop;

  -- 2) Append brand-new roles in bundle order.
  for v_item in select value from jsonb_array_elements(v_incoming)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;
    v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
    if v_id is null or v_id = any (v_seen_ids) then
      continue;
    end if;
    if v_id = 'role-system-admin' then
      v_item := jsonb_set(v_item, '{isSystem}', 'true'::jsonb, true);
    end if;
    v_result := v_result || jsonb_build_array(v_item);
    v_seen_ids := array_append(v_seen_ids, v_id);
    v_applied_count := v_applied_count + 1;
  end loop;

  insert into public.app_documents (key, value, updated_at)
  values ('roles', jsonb_build_object('roles', v_result), v_now)
  on conflict (key) do update set
    value = excluded.value,
    updated_at = v_now;

  return jsonb_build_object(
    'appliedRoles', v_applied_count,
    'deletedRoles', v_deleted_count,
    'totalRoles', jsonb_array_length(v_result),
    'roles', v_result
  );
end;
$$;

grant execute on function public.apply_roles_import(jsonb)
  to anon, authenticated, service_role;

create or replace function public.apply_entities_import(
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_entities jsonb := coalesce(p_payload -> 'entities', '[]'::jsonb);
  v_actor_raw text := nullif(btrim(coalesce(p_payload ->> 'actorId', '')), '');
  v_actor_id uuid := null;

  v_item jsonb;
  v_id text;
  v_definition jsonb;
  v_message text;

  v_existing_def jsonb;
  v_existing_ver int;
  v_max_ver int;
  v_next_ver int;
  v_found boolean;

  v_created int := 0;
  v_updated int := 0;
  v_unchanged int := 0;
  v_applied jsonb := '[]'::jsonb;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'apply_entities_import: payload must be a JSON object';
  end if;

  if jsonb_typeof(v_entities) <> 'array' then
    raise exception 'apply_entities_import: entities must be a JSON array';
  end if;

  if v_actor_raw is not null then
    begin
      v_actor_id := v_actor_raw::uuid;
    exception when invalid_text_representation then
      v_actor_id := null;
    end;
  end if;
  if v_actor_id is null then
    v_actor_id := auth.uid();
  end if;

  for v_item in select value from jsonb_array_elements(v_entities)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;

    v_id := nullif(btrim(coalesce(v_item ->> 'id', '')), '');
    v_definition := v_item -> 'definition';
    if v_id is null or v_definition is null or jsonb_typeof(v_definition) <> 'object' then
      continue;
    end if;
    v_definition := jsonb_set(v_definition, '{id}', to_jsonb(v_id), true);
    v_message := coalesce(
      nullif(btrim(coalesce(v_item ->> 'publishMessage', '')), ''),
      'Импорт настроек сущности'
    );

    select e.definition, e.published_version
    into v_existing_def, v_existing_ver
    from public.entities e
    where e.id = v_id
    for update;

    v_found := found;

    if not v_found then
      insert into public.entities (id, definition, published_version, updated_at)
      values (v_id, v_definition, 1, v_now);

      insert into public.entity_schema_versions (
        entity_id,
        version,
        definition,
        message,
        actor_id
      ) values (
        v_id,
        1,
        v_definition,
        'Импорт сущности',
        v_actor_id
      )
      on conflict (entity_id, version) do nothing;

      v_created := v_created + 1;
      v_applied := v_applied || jsonb_build_array(
        jsonb_build_object('id', v_id, 'publishedVersion', 1, 'kind', 'create')
      );
    else
      if v_existing_def is not distinct from v_definition then
        v_unchanged := v_unchanged + 1;
        v_applied := v_applied || jsonb_build_array(
          jsonb_build_object(
            'id', v_id,
            'publishedVersion', coalesce(v_existing_ver, 1),
            'kind', 'unchanged'
          )
        );
        continue;
      end if;

      -- Preserve pre-import schema snapshot if not yet recorded so existing
      -- records pinned to v_existing_ver keep their historical formulas/layout.
      if v_existing_def is not null and jsonb_typeof(v_existing_def) = 'object' then
        insert into public.entity_schema_versions (
          entity_id,
          version,
          definition,
          message,
          actor_id
        ) values (
          v_id,
          greatest(1, coalesce(v_existing_ver, 1)),
          v_existing_def,
          'Снимок до импорта',
          v_actor_id
        )
        on conflict (entity_id, version) do nothing;
      end if;

      select coalesce(max(version), 0)
      into v_max_ver
      from public.entity_schema_versions
      where entity_id = v_id;

      v_next_ver := greatest(coalesce(v_existing_ver, 1), v_max_ver) + 1;

      update public.entities
      set definition = v_definition,
          published_version = v_next_ver,
          updated_at = v_now
      where id = v_id;

      insert into public.entity_schema_versions (
        entity_id,
        version,
        definition,
        message,
        actor_id
      ) values (
        v_id,
        v_next_ver,
        v_definition,
        v_message,
        v_actor_id
      )
      on conflict (entity_id, version) do nothing;

      v_updated := v_updated + 1;
      v_applied := v_applied || jsonb_build_array(
        jsonb_build_object('id', v_id, 'publishedVersion', v_next_ver, 'kind', 'update')
      );
    end if;
  end loop;

  return jsonb_build_object(
    'createdEntities', v_created,
    'updatedEntities', v_updated,
    'unchangedEntities', v_unchanged,
    'totalApplied', v_created + v_updated,
    'entities', v_applied
  );
end;
$$;

grant execute on function public.apply_entities_import(jsonb)
  to anon, authenticated, service_role;
