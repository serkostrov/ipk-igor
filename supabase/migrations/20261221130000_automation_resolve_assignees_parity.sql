-- C-11 step 2: assignee resolve parity with the client (resolve-assignee.ts).
-- Found by src/entities/automation/lib/assignee-parity.sql.test.ts:
--   1. relatedField without `fanOut` fanned out (null coalesce): now first only,
--      as the client and the builder («Через связанную запись» без «каждому»).
--   2. «ГИП» skip in fan-out applied to every cursor, so a fan-out over
--      departments dropped the «ГИП» department; now only linked-child rows
--      («Расчёты отделов» → «Заполнить разбор ТКП») are skipped, as intended
--      by 20261130120000 and done by the client.
--   3. Manager fallback: when the configured field is not on the reached
--      entity, also the client's rule (Users relation «…руководитель…», else
--      «…менеджер…»). The existing «Руководитель(и)» rule stays first.
--   4. relationFieldFanOut: duplicate ids → one task per user.
--   5. role: role stored as a list value (JSON array) matches its first option.
-- Everything else is the body of 20261130120000_skip_gip_in_dept_fill_fanout.sql.
-- `entity-system-users` / `field-system-users-role` are system ids, same as the client constants.

-- Lower-cased display name (name, else group), as getEntityFieldDisplayName + toLocaleLowerCase.
create or replace function public.automation_field_display_name_lower(p_field jsonb)
returns text
language sql
immutable
as $$
  select lower(coalesce(
    nullif(btrim(coalesce(p_field->>'name', '')), ''),
    nullif(btrim(coalesce(p_field->>'group', '')), ''),
    ''
  ));
$$;

create or replace function public.automation_resolve_assignees(
  resolver jsonb,
  p_values jsonb,
  auth_user_id text default null,
  p_record_id text default null
) returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  rtype text := coalesce(resolver->>'type', 'currentUser');
  field_id text;
  role_id text;
  relation_field_id text;
  nested_field_id text;
  raw text;
  ids text[];
  creator text;
  user_record_id text;
  auth_uuid uuid;
  branch jsonb;
  nested_resolver jsonb;
  hop_path text[];
  via_elem text;
  fan_out boolean;
  cursors jsonb[] := array[]::jsonb[];
  next_cursors jsonb[] := array[]::jsonb[];
  cursor_values jsonb;
  hop_id text;
  hop_raw text;
  hop_ids text[];
  related_id text;
  related_values jsonb;
  related_entity_id text;
  collected text[] := array[]::text[];
  user_id text;
  hop_index int;
  hop_depth int;
  depths jsonb;
  depth_elem jsonb;
  linked_child jsonb;
  child_entity_id text;
  child_parent_field_id text;
  parent_record_id text;
  child_label text;
  trigger_entity_id text;
  trigger_label text;
  cursor_ids text[] := array[]::text[];
  next_cursor_ids text[] := array[]::text[];
  cursor_id text;
  cursor_entity_id text;
  gip_ids text[];
  manager_field_id text;
  idx int;
  values_eff jsonb := coalesce(p_values, '{}'::jsonb);
begin
  -- Lookups (e.g. «Отдел менеджера») are not stored on the host key — resolve
  -- them so conditional branches see the same ids the UI shows.
  if nullif(trim(coalesce(p_record_id, '')), '') is not null then
    select er.entity_id into trigger_entity_id
    from public.entity_records er
    where er.id = p_record_id
    limit 1;
    if trigger_entity_id is not null then
      values_eff := public.automation_enrich_lookup_values(
        trigger_entity_id,
        values_eff
      );
    end if;
  end if;

  case rtype
    when 'none' then
      return array[]::text[];

    when 'conditional' then
      for branch in
        select value
        from jsonb_array_elements(coalesce(resolver->'branches', '[]'::jsonb)) as t(value)
      loop
        if public.automation_conditions_match(
          coalesce(
            branch->'conditions',
            '{"version":1,"match":"all","rules":[]}'::jsonb
          ),
          values_eff,
          values_eff
        ) then
          nested_resolver := coalesce(branch->'resolver', '{"type":"currentUser"}'::jsonb);
          if coalesce(nested_resolver->>'type', '') = 'conditional' then
            nested_resolver := '{"type":"currentUser"}'::jsonb;
          end if;
          return public.automation_resolve_assignees(
            nested_resolver,
            values_eff,
            auth_user_id,
            p_record_id
          );
        end if;
      end loop;

      nested_resolver := coalesce(
        resolver->'elseResolver',
        resolver->'else_resolver',
        '{"type":"currentUser"}'::jsonb
      );
      if coalesce(nested_resolver->>'type', '') = 'conditional' then
        nested_resolver := '{"type":"currentUser"}'::jsonb;
      end if;
      return public.automation_resolve_assignees(
        nested_resolver,
        values_eff,
        auth_user_id,
        p_record_id
      );

    when 'fixedUsers' then
      return coalesce(
        (select array_agg(x) from jsonb_array_elements_text(
          coalesce(resolver->'userIds', resolver->'user_ids', '[]'::jsonb)
        ) as t(x)),
        array[]::text[]
      );

    when 'field' then
      field_id := coalesce(
        nullif(trim(coalesce(resolver->>'fieldId', '')), ''),
        nullif(trim(coalesce(resolver->>'field_id', '')), '')
      );
      if field_id is null then
        return array[]::text[];
      end if;
      raw := coalesce(values_eff->>field_id, '');
      ids := public.automation_field_ids(raw);
      if cardinality(ids) > 0 then
        return array[ids[1]];
      end if;
      return array[]::text[];

    when 'relationFieldFanOut' then
      field_id := coalesce(
        nullif(trim(coalesce(resolver->>'fieldId', '')), ''),
        nullif(trim(coalesce(resolver->>'field_id', '')), '')
      );
      if field_id is null then
        return array[]::text[];
      end if;
      raw := coalesce(values_eff->>field_id, '');
      return coalesce(
        (
          select array_agg(x order by first_at)
          from (
            select x, min(i) as first_at
            from unnest(public.automation_field_ids(raw)) with ordinality as t(x, i)
            group by x
          ) as uniq
        ),
        array[]::text[]
      );

    when 'relatedField' then
      relation_field_id := coalesce(
        nullif(trim(coalesce(resolver->>'relationFieldId', '')), ''),
        nullif(trim(coalesce(resolver->>'relation_field_id', '')), '')
      );
      nested_field_id := coalesce(
        nullif(trim(coalesce(resolver->>'fieldId', '')), ''),
        nullif(trim(coalesce(resolver->>'field_id', '')), '')
      );
      linked_child := coalesce(resolver->'linkedChild', resolver->'linked_child');
      if nested_field_id is null then
        return array[]::text[];
      end if;
      if relation_field_id is null and linked_child is null then
        return array[]::text[];
      end if;

      hop_path := array[]::text[];
      if relation_field_id is not null then
        hop_path := array[relation_field_id];
      end if;
      if jsonb_typeof(resolver->'via') = 'array' then
        for via_elem in
          select nullif(trim(x), '')
          from jsonb_array_elements_text(resolver->'via') as t(x)
        loop
          if via_elem is not null then
            hop_path := hop_path || via_elem;
          end if;
        end loop;
      elsif jsonb_typeof(resolver->'relationPath') = 'array' then
        hop_path := array[]::text[];
        for via_elem in
          select nullif(trim(x), '')
          from jsonb_array_elements_text(resolver->'relationPath') as t(x)
        loop
          if via_elem is not null then
            hop_path := hop_path || via_elem;
          end if;
        end loop;
      elsif jsonb_typeof(resolver->'relation_path') = 'array' then
        hop_path := array[]::text[];
        for via_elem in
          select nullif(trim(x), '')
          from jsonb_array_elements_text(resolver->'relation_path') as t(x)
        loop
          if via_elem is not null then
            hop_path := hop_path || via_elem;
          end if;
        end loop;
      end if;

      if cardinality(hop_path) = 0 and linked_child is null then
        return array[]::text[];
      end if;

      depths := coalesce(
        resolver->'relationGroupsDepths',
        resolver->'relation_groups_depths',
        '[]'::jsonb
      );

      -- Absent fanOut = first only (client: `resolver.fanOut === true`).
      fan_out := coalesce(resolver->>'fanOut', resolver->>'fan_out', 'false') in ('true', 't', '1');

      select er.entity_id into trigger_entity_id
      from public.entity_records er
      where er.id = nullif(trim(coalesce(p_record_id, '')), '')
      limit 1;
      if trigger_entity_id is not null then
        select lower(replace(
          coalesce(e.definition->>'name', '') || ' ' || coalesce(e.definition->>'namePlural', ''),
          'ё', 'е'
        )) into trigger_label
        from public.entities e
        where e.id = trigger_entity_id
        limit 1;
      end if;

      cursors := array[values_eff];
      cursor_ids := array[nullif(trim(coalesce(p_record_id, '')), '')];

      if linked_child is not null and jsonb_typeof(linked_child) = 'object' then
        child_entity_id := nullif(trim(coalesce(
          linked_child->>'entityId',
          linked_child->>'entity_id',
          ''
        )), '');
        child_parent_field_id := nullif(trim(coalesce(
          linked_child->>'parentFieldId',
          linked_child->>'parent_field_id',
          ''
        )), '');
        parent_record_id := nullif(trim(coalesce(p_record_id, '')), '');
        if child_entity_id is null
           or child_parent_field_id is null
           or parent_record_id is null
        then
          return array[]::text[];
        end if;

        next_cursors := array[]::jsonb[];
        next_cursor_ids := array[]::text[];
        for related_id in
          select er.id
          from public.entity_records er
          where er.entity_id = child_entity_id
            and parent_record_id = any (
              public.automation_field_ids(
                coalesce(er.field_values->>child_parent_field_id, '')
              )
            )
        loop
          select er.field_values
            into related_values
          from public.entity_records er
          where er.id = related_id
          limit 1;
          if related_values is not null then
            -- Fan-out «Заполнить разбор ТКП»: rows selecting the «ГИП» department
            -- are skipped; GIP work lives on the next stage («На заполнении ГИПа»).
            if fan_out and public.automation_record_looks_like_gip(related_id, related_values) then
              continue;
            end if;
            next_cursors := next_cursors || related_values;
            next_cursor_ids := next_cursor_ids || related_id;
            if not fan_out then
              exit;
            end if;
          end if;
        end loop;
        cursors := next_cursors;
        cursor_ids := next_cursor_ids;
        if cardinality(cursors) = 0 then
          return array[]::text[];
        end if;
      end if;

      hop_index := 0;
      foreach hop_id in array hop_path
      loop
        hop_index := hop_index + 1;
        hop_depth := null;
        if jsonb_typeof(depths) = 'array' and jsonb_array_length(depths) >= hop_index then
          depth_elem := depths->(hop_index - 1);
          if jsonb_typeof(depth_elem) = 'number' then
            hop_depth := (depth_elem #>> '{}')::int;
          end if;
        end if;

        next_cursors := array[]::jsonb[];
        next_cursor_ids := array[]::text[];
        foreach cursor_values in array cursors
        loop
          hop_raw := coalesce(cursor_values->>hop_id, '');
          hop_ids := public.automation_bridge_record_ids(hop_raw, hop_depth);
          if not fan_out and cardinality(hop_ids) > 1 then
            hop_ids := array[hop_ids[1]];
          end if;
          if cardinality(hop_ids) = 0 then
            continue;
          end if;
          foreach related_id in array hop_ids
          loop
            select er.field_values
              into related_values
            from public.entity_records er
            where er.id = related_id
            limit 1;
            if related_values is not null then
              next_cursors := next_cursors || related_values;
              next_cursor_ids := next_cursor_ids || related_id;
            end if;
          end loop;
        end loop;
        cursors := next_cursors;
        cursor_ids := next_cursor_ids;
        if cardinality(cursors) = 0 then
          return array[]::text[];
        end if;
      end loop;

      collected := array[]::text[];
      idx := 0;
      foreach cursor_values in array cursors
      loop
        idx := idx + 1;
        cursor_id := null;
        if cardinality(cursor_ids) >= idx then
          cursor_id := cursor_ids[idx];
        end if;

        ids := public.automation_field_ids(coalesce(cursor_values->>nested_field_id, ''));

        if cardinality(ids) = 0 and cursor_id is not null then
          select er.entity_id into cursor_entity_id
          from public.entity_records er
          where er.id = cursor_id
          limit 1;
          if cursor_entity_id is not null then
            select nullif(trim(f->>'id'), '')
              into manager_field_id
            from public.entities e,
                 lateral jsonb_array_elements(coalesce(e.definition->'fields', '[]'::jsonb)) as f
            where e.id = cursor_entity_id
              and coalesce(f->>'type', '') in ('relation', 'belonging')
              and (
                lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) = 'руководитель'
                or lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) = 'руководители'
                or lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) like 'руководитель %'
              )
            order by case
              when lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) = 'руководитель' then 0
              when lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) = 'руководители' then 1
              else 2
            end
            limit 1;
            if manager_field_id is null or manager_field_id = nested_field_id then
              manager_field_id := null;
              -- Client findEntityManagerUserField: only when the configured field
              -- is not on this entity; Users relation named «…руководитель…»,
              -- else the first named «…менеджер…».
              if not exists (
                select 1
                from public.entities e,
                     lateral jsonb_array_elements(coalesce(e.definition->'fields', '[]'::jsonb)) as f
                where e.id = cursor_entity_id
                  and f->>'id' = nested_field_id
              ) then
                select f->>'id'
                  into manager_field_id
                from public.entities e,
                     lateral jsonb_array_elements(coalesce(e.definition->'fields', '[]'::jsonb))
                       with ordinality as t(f, n)
                where e.id = cursor_entity_id
                  and coalesce(f->>'type', '') in ('relation', 'belonging')
                  and coalesce(f->>'relationEntityId', '') = 'entity-system-users'
                  and (
                    public.automation_field_display_name_lower(f) like '%руководитель%'
                    or public.automation_field_display_name_lower(f) like '%менеджер%'
                  )
                order by
                  case when public.automation_field_display_name_lower(f) like '%руководитель%' then 0 else 1 end,
                  n
                limit 1;
              end if;
            end if;
            if manager_field_id is not null then
              ids := public.automation_field_ids(
                coalesce(cursor_values->>manager_field_id, '')
              );
            end if;
          end if;
        end if;

        if cardinality(ids) = 0 and cursor_id is not null then
          select er.entity_id into related_entity_id
          from public.entity_records er
          where er.id = cursor_id
          limit 1;
          if related_entity_id = 'entity-system-users' then
            ids := array[cursor_id];
          end if;
        end if;

        if cursor_id is not null
           and public.automation_record_looks_like_gip(cursor_id, cursor_values)
        then
          gip_ids := public.automation_trigger_gip_user_ids(
            nullif(trim(coalesce(p_record_id, '')), ''),
            values_eff
          );
          if cardinality(gip_ids) > 0 then
            ids := gip_ids;
          end if;
        end if;

        if not fan_out and cardinality(ids) > 1 then
          ids := array[ids[1]];
        end if;
        foreach user_id in array ids
        loop
          if user_id is not null
             and btrim(user_id) <> ''
             and not (user_id = any (collected))
          then
            collected := collected || user_id;
          end if;
        end loop;
      end loop;

      return collected;

    when 'role' then
      role_id := coalesce(
        nullif(trim(coalesce(resolver->>'roleId', '')), ''),
        nullif(trim(coalesce(resolver->>'role_id', '')), '')
      );
      if role_id is null then
        return array[]::text[];
      end if;
      select coalesce(array_agg(er.id order by er.id), array[]::text[])
      into ids
      from public.entity_records er
      where er.entity_id = 'entity-system-users'
        and (public.automation_field_ids(
          coalesce(er.field_values->>'field-system-users-role', '')
        ))[1] = role_id;
      if role_id = 'role-general-director' then
        if cardinality(ids) = 0 or ids is null then
          raise exception 'AUTOMATION_GENERAL_DIRECTOR: Для согласования нужен генеральный директор (роль не назначена ни одному пользователю)'
            using errcode = 'P0001';
        end if;
        if cardinality(ids) > 1 then
          ids := array[ids[1]];
        end if;
      end if;
      return ids;

    when 'recordCreator' then
      creator := coalesce(values_eff->>'__createdByUserId', values_eff->>'createdBy', '');
      if creator <> '' then
        return array[creator];
      end if;
    else
      null;
  end case;

  begin
    if auth_user_id is not null and length(trim(auth_user_id)) > 0 then
      begin
        auth_uuid := auth_user_id::uuid;
      exception when others then
        auth_uuid := null;
      end;
      if auth_uuid is not null then
        select er.id into user_record_id
        from public.entity_records er
        where er.entity_id = 'entity-system-users'
          and er.auth_user_id = auth_uuid
        limit 1;
        if user_record_id is not null then
          return array[user_record_id];
        end if;
        return array[trim(auth_user_id)];
      end if;
      return array[trim(auth_user_id)];
    end if;

    if auth.uid() is not null then
      select er.id into user_record_id
      from public.entity_records er
      where er.entity_id = 'entity-system-users'
        and er.auth_user_id = auth.uid()
      limit 1;
      if user_record_id is not null then
        return array[user_record_id];
      end if;
      return array[auth.uid()::text];
    end if;
  exception when others then
    null;
  end;

  return array[]::text[];
end;
$$;

grant execute on function public.automation_resolve_assignees(jsonb, jsonb, text, text)
  to authenticated, service_role;
