-- Смежный лид заполняет свой протокол запуска в собственных заданиях.
-- Копия ответов основного лида подставляла чужой ведущий отдел и уже
-- заполненные поля при первом открытии задания.
-- Протокол смежного лида создаётся пустым: название, лид и позже разбор ТКП.
-- Сущности и поля ищутся по именам, без литералов id стенда.

create or replace function public.related_leads_copy_protocol(p_parent_lead_id text, p_child_lead_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_protocol text := public.related_leads_entity_id(array['Протокол запуска']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_lead_field jsonb;
  v_name_field jsonb;
  v_child_name_field jsonb;
  v_child public.entity_records%rowtype;
  v_existing text;
  v_child_name text;
  v_id text;
begin
  if v_protocol is null or v_lead_entity is null or coalesce(p_child_lead_id, '') = '' then
    return null;
  end if;
  v_lead_field := public.related_leads_field(v_protocol, 'Лид', 'relation');
  v_name_field := public.related_leads_name_field(v_protocol);
  v_child_name_field := public.related_leads_name_field(v_lead_entity);
  if v_lead_field is null then
    return null;
  end if;

  select r.id into v_existing
  from public.entity_records r
  where r.entity_id = v_protocol
    and p_child_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
  order by r.created_at desc
  limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  select * into v_child
  from public.entity_records
  where id = p_child_lead_id and entity_id = v_lead_entity;
  if not found then
    return null;
  end if;

  v_child_name := coalesce(
    nullif(btrim(coalesce(v_child.field_values ->> (v_child_name_field ->> 'id'), '')), ''),
    'Протокол запуска'
  );
  v_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by, auth_user_id
  ) values (
    v_id,
    v_protocol,
    jsonb_strip_nulls(jsonb_build_object(
      v_lead_field ->> 'id', p_child_lead_id,
      v_name_field ->> 'id', v_child_name
    )),
    coalesce(v_child.schema_version, 1),
    v_child.created_by,
    v_child.auth_user_id
  );
  return v_id;
end;
$$;

grant execute on function public.related_leads_copy_protocol(text, text) to authenticated, service_role;

do $clear_copied_protocol$
declare
  v_protocol text := public.related_leads_entity_id(array['Протокол запуска']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_lead_field jsonb;
  v_name_field jsonb;
  v_tkp_field jsonb;
  v_parent_field jsonb;
  v_dept_field jsonb;
  v_keep text[];
  v_child public.entity_records%rowtype;
  v_child_protocol public.entity_records%rowtype;
  v_parent_protocol public.entity_records%rowtype;
  v_parent_id text;
  v_key text;
  v_patch jsonb;
  v_dept_id text;
begin
  if v_protocol is null or v_lead_entity is null then
    return;
  end if;

  v_lead_field := public.related_leads_field(v_protocol, 'Лид', 'relation');
  v_name_field := public.related_leads_name_field(v_protocol);
  v_tkp_field := public.related_leads_field(v_protocol, 'Разбор ТКП', 'relation');
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_dept_field := public.related_leads_field(v_protocol, 'Ведущий отдел', 'relation');
  if v_lead_field is null or v_parent_field is null then
    return;
  end if;

  v_keep := array_remove(array[
    v_lead_field ->> 'id',
    v_name_field ->> 'id',
    v_tkp_field ->> 'id'
  ], null);

  for v_child in
    select r.*
    from public.entity_records r
    where r.entity_id = v_lead_entity
      and public.related_leads_lead_is_related(r)
  loop
    if exists (
      select 1
      from public.automation_tasks t
      where t.record_id = v_child.id
        and t.status = 'completed'
        and (
          public.related_leads_norm(t.name) like '%выбрать ведущий отдел%'
          or public.related_leads_norm(t.name) like '%ознакомиться с тз%'
        )
    ) then
      continue;
    end if;

    v_parent_id := (public.er_relation_ids(v_child.field_values ->> (v_parent_field ->> 'id')))[1];
    if coalesce(v_parent_id, '') = '' then
      continue;
    end if;

    select * into v_child_protocol
    from public.entity_records r
    where r.entity_id = v_protocol
      and v_child.id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
    order by r.created_at desc
    limit 1;
    if not found then
      continue;
    end if;

    select * into v_parent_protocol
    from public.entity_records r
    where r.entity_id = v_protocol
      and v_parent_id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
    order by r.created_at desc
    limit 1;
    if not found then
      continue;
    end if;

    v_patch := '{}'::jsonb;
    for v_key in
      select key from jsonb_object_keys(coalesce(v_child_protocol.field_values, '{}'::jsonb)) as key
    loop
      if v_key = any (v_keep) then
        continue;
      end if;
      if coalesce(v_child_protocol.field_values ->> v_key, '') = '' then
        continue;
      end if;
      if coalesce(v_child_protocol.field_values -> v_key, 'null'::jsonb)
         is not distinct from coalesce(v_parent_protocol.field_values -> v_key, 'null'::jsonb) then
        v_patch := v_patch || jsonb_build_object(v_key, '');
      end if;
    end loop;

    if v_patch <> '{}'::jsonb then
      update public.entity_records
      set field_values = field_values || v_patch,
          updated_at = now()
      where id = v_child_protocol.id;
    end if;

    if public.short_cycle_lead_is(v_child) and v_dept_field is not null then
      v_dept_id := (public.short_cycle_department_ids(v_child))[1];
      if coalesce(v_dept_id, '') <> '' then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_dept_field ->> 'id', v_dept_id),
            updated_at = now()
        where entity_id = v_protocol
          and v_child.id = any (public.er_relation_ids(field_values ->> (v_lead_field ->> 'id')))
          and coalesce(field_values ->> (v_dept_field ->> 'id'), '') = '';
      end if;
    end if;
  end loop;
end;
$clear_copied_protocol$;
