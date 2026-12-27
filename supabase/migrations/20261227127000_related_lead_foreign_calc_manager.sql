-- Заготовка расчёта отдела другого юрлица на основном разборе ТКП
-- получает руководителя из справочника отделов. Иначе проверка «Готово»
-- на выборе отделов считает, что руководителю некому выдать задание,
-- хотя трудозатраты этого отдела считаются в связанном лиде.

create or replace function public.related_leads_ensure_foreign_calc(p_parent_lead_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_calc_entity text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp public.entity_records%rowtype;
  v_lead_link jsonb;
  v_groups jsonb;
  v_foreign text[];
  v_dept_id text;
  v_stage_id text;
  v_pair jsonb;
  v_root jsonb;
  v_child jsonb;
  v_calc_id text;
  v_parent_field text;
  v_dept_field jsonb;
  v_status_field jsonb;
  v_approved text;
  v_name_field jsonb;
  v_groups_field text := v_bind ->> 'groupsFieldId';
  v_published int;
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_head_field jsonb;
  v_manager_field text := nullif(v_bind ->> 'managerFieldId', '');
  v_manager_id text;
  v_existing_manager text;
begin
  v_calc_entity := v_bind ->> 'entityId';
  if v_tkp_entity is null or v_calc_entity is null then
    return;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  if v_lead_link is null or v_groups is null then
    return;
  end if;
  select * into v_tkp
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and p_parent_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
  order by r.created_at desc
  limit 1;
  if not found then
    return;
  end if;
  v_foreign := public.related_leads_foreign_department_ids(v_tkp.id);
  if cardinality(v_foreign) = 0 then
    return;
  end if;

  select value into v_parent_field
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_dept_field := public.related_leads_field(v_calc_entity, 'Отдел', 'relation');
  v_status_field := public.related_leads_field(v_calc_entity, 'Статус', 'list');
  v_name_field := public.related_leads_name_field(v_calc_entity);
  v_approved := public.related_leads_option_id_by_name(v_status_field, 'утвержден');
  v_head_field := public.related_leads_field(v_dept_entity, 'Руководитель', 'relation');
  v_published := coalesce((select published_version from public.entities where id = v_calc_entity), 1);

  for v_root in
    select value from jsonb_array_elements(coalesce((v_tkp.field_values ->> (v_groups ->> 'id'))::jsonb, '[]'::jsonb))
  loop
    v_stage_id := v_root ->> 'id';
    for v_child in
      select value from jsonb_array_elements(coalesce(v_root -> 'children', '[]'::jsonb))
    loop
      v_dept_id := v_child ->> 'id';
      if v_dept_id is null or not (v_dept_id = any (v_foreign)) then
        continue;
      end if;

      v_manager_id := null;
      if v_head_field is not null and v_dept_entity is not null then
        select (public.er_relation_ids(r.field_values ->> (v_head_field ->> 'id')))[1]
          into v_manager_id
        from public.entity_records r
        where r.id = v_dept_id
          and r.entity_id = v_dept_entity;
      end if;

      v_calc_id := null;
      select r.id into v_calc_id
      from public.entity_records r
      where r.entity_id = v_calc_entity
        and v_tkp.id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_field, '')))
        and exists (
          select 1
          from jsonb_array_elements(
            case
              when coalesce(r.field_values ->> v_groups_field, '') like '[%'
                then (r.field_values ->> v_groups_field)::jsonb
              else '[]'::jsonb
            end
          ) root
          where root ->> 'id' = v_stage_id
            and exists (
              select 1
              from jsonb_array_elements(coalesce(root -> 'children', '[]'::jsonb)) dep
              where dep ->> 'id' = v_dept_id
            )
        )
      limit 1;

      v_pair := jsonb_build_array(jsonb_build_object(
        'id', v_stage_id,
        'children', jsonb_build_array(jsonb_build_object('id', v_dept_id, 'children', '[]'::jsonb))
      ));

      if v_calc_id is null then
        v_calc_id := 'record-' || gen_random_uuid()::text;
        insert into public.entity_records (id, entity_id, field_values, schema_version)
        values (
          v_calc_id,
          v_calc_entity,
          jsonb_strip_nulls(jsonb_build_object(
            v_name_field ->> 'id', 'Расчёт отдела',
            v_parent_field, v_tkp.id,
            v_groups_field, v_pair::text,
            v_dept_field ->> 'id', v_dept_id,
            v_status_field ->> 'id', v_approved,
            v_manager_field, v_manager_id
          )),
          v_published
        );
      else
        if v_approved is not null and v_status_field is not null then
          update public.entity_records
          set field_values = field_values || jsonb_build_object(v_status_field ->> 'id', v_approved),
              updated_at = now()
          where id = v_calc_id
            and coalesce(field_values ->> (v_status_field ->> 'id'), '') is distinct from v_approved;
        end if;
        if v_manager_field is not null and coalesce(v_manager_id, '') <> '' then
          select coalesce(field_values ->> v_manager_field, '')
            into v_existing_manager
          from public.entity_records
          where id = v_calc_id;
          if cardinality(public.er_relation_ids(v_existing_manager)) = 0 then
            update public.entity_records
            set field_values = field_values || jsonb_build_object(v_manager_field, v_manager_id),
                updated_at = now()
            where id = v_calc_id;
          end if;
        end if;
      end if;
    end loop;
  end loop;
end;
$$;

do $backfill_foreign_calc_heads$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent_field jsonb;
  v_parent_id text;
  v_seen text[] := array[]::text[];
  v_lead public.entity_records%rowtype;
begin
  if v_lead_entity is null then
    return;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  if v_parent_field is null then
    return;
  end if;
  for v_lead in
    select *
    from public.entity_records
    where entity_id = v_lead_entity
  loop
    v_parent_id := (public.er_relation_ids(v_lead.field_values ->> (v_parent_field ->> 'id')))[1];
    if coalesce(v_parent_id, '') = '' or v_parent_id = any (v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_parent_id;
    perform public.related_leads_ensure_foreign_calc(v_parent_id);
  end loop;
end;
$backfill_foreign_calc_heads$;
