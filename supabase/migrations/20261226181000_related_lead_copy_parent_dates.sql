-- Сроки и комментарии уже созданных связанных лидов совпадают с основным лидом.

do $backfill$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_names text[] := array[
    'Желаемый срок предоставления ТКП заказчику',
    'Дата старта проекта',
    'Срок выдачи документации',
    'Комментарий менеджера',
    'Комментарий ГИПу',
    'Категория запроса',
    'Наблюдатели'
  ];
  v_field_ids text[] := array[]::text[];
  v_name text;
  v_field jsonb;
  v_link record;
  v_parent public.entity_records%rowtype;
  v_child public.entity_records%rowtype;
  v_patch jsonb;
  v_field_id text;
begin
  if v_lead_entity is null then
    return;
  end if;

  foreach v_name in array v_names
  loop
    v_field := public.related_leads_field(v_lead_entity, v_name, null);
    if v_field is not null then
      v_field_ids := array_append(v_field_ids, v_field ->> 'id');
    end if;
  end loop;

  for v_link in
    select parent_lead_id, child_lead_id
    from public.related_lead_links
    where child_lead_id is not null
  loop
    select * into v_parent from public.entity_records where id = v_link.parent_lead_id;
    select * into v_child from public.entity_records where id = v_link.child_lead_id;
    if v_parent.id is null or v_child.id is null then
      continue;
    end if;

    v_patch := '{}'::jsonb;
    foreach v_field_id in array v_field_ids
    loop
      v_patch := v_patch || jsonb_build_object(
        v_field_id,
        coalesce(v_parent.field_values ->> v_field_id, '')
      );
    end loop;

    if v_patch <> '{}'::jsonb then
      update public.entity_records
      set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
          updated_at = now()
      where id = v_child.id;
      update public.related_lead_links
      set last_synced = coalesce(last_synced, '{}'::jsonb) || v_patch,
          updated_at = now()
      where child_lead_id = v_child.id;
    end if;
  end loop;
end;
$backfill$;
