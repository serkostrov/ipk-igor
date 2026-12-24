-- Repair «Время до публикации» on «Разработчикам».
-- The live formula was rebound to a leftover duplicate of
-- «Дата публикации на рабочую базу», and resultType «text» was dropped,
-- so the card showed «—» even when both dates were filled.

do $$
declare
  v_entity public.entities%rowtype;
  v_def jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_assigned_id text;
  v_published_id text;
  v_duration_id text;
  v_assigned_count int := 0;
  v_published_count int := 0;
  v_expr text;
  v_current_expr text;
  v_current_type text;
  v_next int;
  v_snapshot jsonb;
begin
  select * into v_entity
  from public.entities
  where coalesce(definition ->> 'name', '') = 'Разработчикам'
  order by id
  limit 1;

  if v_entity.id is null then
    return;
  end if;

  v_def := v_entity.definition;
  v_fields := coalesce(v_def -> 'fields', '[]'::jsonb);

  for v_field in select value from jsonb_array_elements(v_fields)
  loop
    if v_field ->> 'name' = 'Время до публикации'
       and v_field ->> 'type' = 'formula' then
      v_duration_id := v_field ->> 'id';
      v_current_expr := coalesce(v_field -> 'formula' ->> 'expression', '');
      v_current_type := coalesce(v_field -> 'formula' ->> 'resultType', '');
    end if;

    if v_field ->> 'type' is distinct from 'datetime' then
      continue;
    end if;
    if v_field ->> 'name' = 'Дата назначения ответственного'
       and coalesce(v_field ->> 'group', '') = 'Основное' then
      v_assigned_count := v_assigned_count + 1;
      v_assigned_id := v_field ->> 'id';
    elsif v_field ->> 'name' = 'Дата публикации на рабочую базу'
       and coalesce(v_field ->> 'group', '') = 'Основное' then
      v_published_count := v_published_count + 1;
      v_published_id := v_field ->> 'id';
    end if;
  end loop;

  if v_duration_id is null then
    return;
  end if;

  if v_assigned_count <> 1 or v_published_count <> 1
     or v_assigned_id is null or v_published_id is null then
    raise exception 'Не найдены поля дат заявки «Разработчикам»';
  end if;

  v_expr := 'IF({{' || v_published_id || '}}; IF({{' || v_assigned_id
    || '}}; DURATION({{' || v_assigned_id || '}}; {{' || v_published_id
    || '}}); "Нет даты назначения"); "Не опубликовано")';

  if v_current_expr = v_expr and v_current_type = 'text' then
    return;
  end if;

  v_fields := (
    select jsonb_agg(
      case
        when f ->> 'id' = v_duration_id then
          f || jsonb_build_object(
            'hint', 'Считается от назначения ответственного до публикации на рабочую базу',
            'formula', coalesce(f -> 'formula', '{}'::jsonb) || jsonb_build_object(
              'expression', v_expr,
              'decimals', 0,
              'resultType', 'text'
            )
          )
        else f
      end
      order by ordinality
    )
    from jsonb_array_elements(v_fields) with ordinality as t(f, ordinality)
  );

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce(v_entity.published_version, 1) + 1;
  v_snapshot := v_def;

  update public.entities
  set definition = v_def,
      published_version = v_next,
      updated_at = now()
  where id = v_entity.id;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_entity.id, v_next, v_snapshot, 'Исправлено поле «Время до публикации»')
  on conflict (entity_id, version) do nothing;
end $$;

notify pgrst, 'reload schema';
