-- Convert Users.«Город» from free text to a fixed list.
-- Options = distinct non-empty values already stored on user cards;
-- each card keeps the same city as a list option id.

do $migration$
declare
  v_users_id constant text := 'entity-system-users';
  v_field_id text;
  v_field jsonb;
  v_def jsonb;
  v_colors text[] := array[
    '#3b82f6', '#f59e0b', '#22c55e', '#06b6d4',
    '#a855f7', '#ef4444', '#14b8a6', '#6366f1',
    '#84cc16', '#ec4899', '#f97316', '#64748b'
  ];
  v_labels text[];
  v_label text;
  v_options jsonb := '[]'::jsonb;
  v_existing jsonb;
  v_seen text[] := array[]::text[];
  v_option_id text;
  v_color text;
  v_idx int := 0;
  v_map jsonb := '{}'::jsonb;
  v_next int;
  v_raw text;
  v_trimmed text;
  v_new_value text;
  v_values jsonb;
  r record;
begin
  select e.definition
  into v_def
  from public.entities e
  where e.id = v_users_id
  for update;

  if v_def is null then
    raise notice 'Users entity missing — skip city→list migration';
    return;
  end if;

  select f->>'id', f
  into v_field_id, v_field
  from jsonb_array_elements(coalesce(v_def->'fields', '[]'::jsonb)) as f
  where lower(btrim(coalesce(f->>'name', ''))) in ('город', 'city')
     or lower(btrim(coalesce(f->>'name', ''))) like '%город%'
     or lower(btrim(coalesce(f->>'name', ''))) like '%city%'
  order by
    case
      when lower(btrim(coalesce(f->>'name', ''))) in ('город', 'city') then 0
      else 1
    end,
    f->>'id'
  limit 1;

  if v_field_id is null then
    raise notice 'Users city field not found — skip city→list migration';
    return;
  end if;

  -- Keep existing list options (idempotent re-run).
  v_existing := coalesce(v_field->'listOptions', '[]'::jsonb);
  if jsonb_typeof(v_existing) = 'array' then
    for r in
      select elem
      from jsonb_array_elements(v_existing) as elem
    loop
      v_label := nullif(btrim(coalesce(r.elem->>'name', '')), '');
      v_option_id := nullif(btrim(coalesce(r.elem->>'id', '')), '');
      if v_label is null or v_option_id is null then
        continue;
      end if;
      if lower(v_label) = any (v_seen) then
        continue;
      end if;
      v_seen := array_append(v_seen, lower(v_label));
      v_options := v_options || jsonb_build_array(r.elem);
      v_map := v_map
        || jsonb_build_object(lower(v_label), v_option_id)
        || jsonb_build_object(v_option_id, v_option_id);
    end loop;
  end if;

  select coalesce(array_agg(distinct btrim(x) order by btrim(x)), array[]::text[])
  into v_labels
  from (
    select rec.field_values ->> v_field_id as x
    from public.entity_records rec
    where rec.entity_id = v_users_id
  ) s
  where nullif(btrim(coalesce(x, '')), '') is not null;

  foreach v_label in array coalesce(v_labels, array[]::text[])
  loop
    if v_map ? v_label or lower(v_label) = any (v_seen) then
      continue;
    end if;
    v_option_id := 'list-city-' || md5(lower(v_label));
    v_color := v_colors[(v_idx % cardinality(v_colors)) + 1];
    v_idx := v_idx + 1;
    v_seen := array_append(v_seen, lower(v_label));
    v_options := v_options || jsonb_build_array(
      jsonb_build_object(
        'id', v_option_id,
        'name', v_label,
        'color', v_color,
        'parentOptionId', null
      )
    );
    v_map := v_map
      || jsonb_build_object(lower(v_label), v_option_id)
      || jsonb_build_object(v_option_id, v_option_id);
  end loop;

  v_field := v_field || jsonb_build_object(
    'type', 'list',
    'listFixed', true,
    'listMultiple', false,
    'listAllowOther', false,
    'listUseColors', false,
    'listShowEmptyValue', true,
    'listOptions', v_options,
    'listSourceFieldId', null,
    'listDependsOnFieldId', null,
    'relationEntityId', null,
    'relationMultiple', false,
    'showInFilters', true
  );

  select jsonb_set(
    definition,
    '{fields}',
    coalesce(
      (
        select jsonb_agg(
          case
            when f->>'id' = v_field_id then v_field
            else f
          end
          order by ord
        )
        from jsonb_array_elements(coalesce(definition->'fields', '[]'::jsonb))
          with ordinality as t(f, ord)
      ),
      '[]'::jsonb
    ),
    true
  )
  into v_def
  from public.entities
  where id = v_users_id;

  update public.entities
  set definition = v_def, updated_at = now()
  where id = v_users_id;

  for r in
    select id, field_values
    from public.entity_records
    where entity_id = v_users_id
    for update
  loop
    v_raw := r.field_values ->> v_field_id;
    v_trimmed := nullif(btrim(coalesce(v_raw, '')), '');
    if v_trimmed is null then
      continue;
    end if;

    v_new_value := coalesce(
      v_map ->> v_trimmed,
      v_map ->> lower(v_trimmed)
    );

    if v_new_value is null then
      v_option_id := 'list-city-' || md5(lower(v_trimmed));
      if not (lower(v_trimmed) = any (v_seen)) then
        v_color := v_colors[(v_idx % cardinality(v_colors)) + 1];
        v_idx := v_idx + 1;
        v_seen := array_append(v_seen, lower(v_trimmed));
        v_options := v_options || jsonb_build_array(
          jsonb_build_object(
            'id', v_option_id,
            'name', v_trimmed,
            'color', v_color,
            'parentOptionId', null
          )
        );
        v_map := v_map
          || jsonb_build_object(lower(v_trimmed), v_option_id)
          || jsonb_build_object(v_option_id, v_option_id);
      end if;
      v_new_value := coalesce(v_map ->> lower(v_trimmed), v_option_id);
    end if;

    if v_new_value is distinct from v_trimmed then
      v_values := jsonb_set(
        coalesce(r.field_values, '{}'::jsonb),
        array[v_field_id],
        to_jsonb(v_new_value),
        true
      );
      update public.entity_records
      set field_values = v_values, updated_at = now()
      where id = r.id;
    end if;
  end loop;

  -- Persist options created during remap (if any).
  v_field := v_field || jsonb_build_object('listOptions', v_options);
  select jsonb_set(
    definition,
    '{fields}',
    coalesce(
      (
        select jsonb_agg(
          case
            when f->>'id' = v_field_id then v_field
            else f
          end
          order by ord
        )
        from jsonb_array_elements(coalesce(definition->'fields', '[]'::jsonb))
          with ordinality as t(f, ord)
      ),
      '[]'::jsonb
    ),
    true
  )
  into v_def
  from public.entities
  where id = v_users_id;

  update public.entities
  set definition = v_def, updated_at = now()
  where id = v_users_id;

  if to_regclass('public.feed_post_cities') is not null then
    update public.feed_post_cities fpc
    set city_id = mapped.new_id
    from (
      select
        city_id as old_id,
        coalesce(v_map ->> city_id, v_map ->> lower(city_id)) as new_id
      from public.feed_post_cities
    ) mapped
    where fpc.city_id = mapped.old_id
      and mapped.new_id is not null
      and mapped.new_id is distinct from mapped.old_id;
  end if;

  select greatest(
           coalesce(e.published_version, 1),
           coalesce(
             (
               select max(v.version)
               from public.entity_schema_versions v
               where v.entity_id = v_users_id
             ),
             0
           )
         ) + 1
  into v_next
  from public.entities e
  where e.id = v_users_id;

  insert into public.entity_schema_versions (
    entity_id, version, definition, message
  )
  select
    id,
    v_next,
    definition,
    'Поле «Город» → список (опции из значений пользователей)'
  from public.entities
  where id = v_users_id;

  update public.entities
  set published_version = v_next
  where id = v_users_id;

  update public.entity_records
  set schema_version = v_next
  where entity_id = v_users_id;
end;
$migration$;
