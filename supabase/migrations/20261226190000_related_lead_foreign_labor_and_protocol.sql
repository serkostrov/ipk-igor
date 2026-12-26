-- Отдел другого юрлица на основном лиде не получает задание на трудозатраты.
-- Сумма без НДС приходит из связанного лида после формирования ТКП менеджером.
-- Протокол запуска основного лида копируется на созданный связанный лид.

create or replace function public.related_leads_department_legal_id(p_department_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(value ->> 'legalEntityId', '')
  from jsonb_array_elements(coalesce(public.related_leads_config() -> 'departments', '[]'::jsonb))
  where value ->> 'departmentId' = p_department_id
  limit 1;
$$;

create or replace function public.related_leads_lead_is_related(p_lead public.entity_records)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_parent jsonb := public.related_leads_field(p_lead.entity_id, 'Основной лид', 'relation');
begin
  if v_parent is null then
    return false;
  end if;
  return coalesce((public.er_relation_ids(p_lead.field_values ->> (v_parent ->> 'id')))[1], '') <> '';
end;
$$;

create or replace function public.related_leads_foreign_department_ids(p_tkp_record_id text)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_tkp public.entity_records%rowtype;
  v_lead public.entity_records%rowtype;
  v_lead_link jsonb;
  v_groups jsonb;
  v_legal text;
  v_dept_id text;
  v_dept_legal text;
  v_ids text[] := array[]::text[];
begin
  if v_tkp_entity is null or v_lead_entity is null then
    return v_ids;
  end if;
  select * into v_tkp
  from public.entity_records
  where id = p_tkp_record_id and entity_id = v_tkp_entity;
  if not found then
    return v_ids;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  if v_lead_link is null then
    return v_ids;
  end if;
  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1]
    and entity_id = v_lead_entity;
  if not found or public.related_leads_lead_is_related(v_lead) then
    return v_ids;
  end if;
  v_legal := public.related_leads_lead_legal_id(v_lead);
  if v_groups is null or coalesce(v_legal, '') = '' then
    return v_ids;
  end if;
  foreach v_dept_id in array coalesce(
    public.automation_relation_groups_leaf_ids(v_tkp.field_values ->> (v_groups ->> 'id')),
    array[]::text[]
  )
  loop
    v_dept_legal := public.related_leads_department_legal_id(v_dept_id);
    if v_dept_legal is not null and v_dept_legal <> v_legal and not (v_dept_id = any (v_ids)) then
      v_ids := v_ids || v_dept_id;
    end if;
  end loop;
  return v_ids;
end;
$$;

create or replace function public.related_leads_calc_is_foreign_on_parent(p_calc_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc public.entity_records%rowtype;
  v_dept_field jsonb;
  v_parent_ids text[];
  v_tkp_id text;
  v_dept_id text;
  v_foreign text[];
begin
  if nullif(v_bind ->> 'entityId', '') is null then
    return false;
  end if;
  select * into v_calc
  from public.entity_records
  where id = p_calc_id and entity_id = v_bind ->> 'entityId';
  if not found then
    return false;
  end if;
  select coalesce(array_agg(value), array[]::text[])
    into v_parent_ids
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb));
  v_tkp_id := null;
  if cardinality(v_parent_ids) > 0 then
    v_tkp_id := (public.er_relation_ids(v_calc.field_values ->> v_parent_ids[1]))[1];
  end if;
  if coalesce(v_tkp_id, '') = '' then
    return false;
  end if;
  v_dept_field := public.related_leads_field(v_calc.entity_id, 'Отдел', 'relation');
  v_dept_id := null;
  if v_dept_field is not null then
    v_dept_id := (public.er_relation_ids(v_calc.field_values ->> (v_dept_field ->> 'id')))[1];
  end if;
  if coalesce(v_dept_id, '') = '' and nullif(v_bind ->> 'groupsFieldId', '') is not null then
    v_dept_id := (public.automation_relation_groups_leaf_ids(
      v_calc.field_values ->> (v_bind ->> 'groupsFieldId')
    ))[1];
  end if;
  if coalesce(v_dept_id, '') = '' then
    return false;
  end if;
  v_foreign := public.related_leads_foreign_department_ids(v_tkp_id);
  return v_dept_id = any (v_foreign);
end;
$$;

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
  v_tkp_field jsonb;
  v_name_field jsonb;
  v_child_name_field jsonb;
  v_parent public.entity_records%rowtype;
  v_child public.entity_records%rowtype;
  v_source public.entity_records%rowtype;
  v_existing text;
  v_values jsonb;
  v_child_name text;
  v_id text;
begin
  if v_protocol is null or v_lead_entity is null then
    return null;
  end if;
  v_lead_field := public.related_leads_field(v_protocol, 'Лид', 'relation');
  v_tkp_field := public.related_leads_field(v_protocol, 'Разбор ТКП', 'relation');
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

  select * into v_source
  from public.entity_records r
  where r.entity_id = v_protocol
    and p_parent_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
  order by r.created_at desc
  limit 1;
  if not found then
    return null;
  end if;

  select * into v_child from public.entity_records where id = p_child_lead_id;
  v_child_name := coalesce(v_child.field_values ->> (v_child_name_field ->> 'id'), 'Протокол запуска');
  v_values := coalesce(v_source.field_values, '{}'::jsonb)
    || jsonb_build_object(v_lead_field ->> 'id', p_child_lead_id);
  if v_tkp_field is not null then
    v_values := v_values || jsonb_build_object(v_tkp_field ->> 'id', '');
  end if;
  if v_name_field is not null then
    v_values := v_values || jsonb_build_object(v_name_field ->> 'id', v_child_name);
  end if;

  v_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by, auth_user_id
  ) values (
    v_id,
    v_protocol,
    v_values,
    coalesce(v_source.schema_version, 1),
    v_source.created_by,
    v_source.auth_user_id
  );
  return v_id;
end;
$$;

create or replace function public.related_leads_link_child_protocol()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_protocol text := public.related_leads_entity_id(array['Протокол запуска']);
  v_lead_link jsonb;
  v_proto_lead jsonb;
  v_proto_tkp jsonb;
  v_lead public.entity_records%rowtype;
  v_parent_id text;
  v_parent_field jsonb;
begin
  if v_tkp_entity is null or new.entity_id is distinct from v_tkp_entity then
    return new;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  v_proto_lead := public.related_leads_field(v_protocol, 'Лид', 'relation');
  v_proto_tkp := public.related_leads_field(v_protocol, 'Разбор ТКП', 'relation');
  if v_lead_link is null or v_proto_lead is null or v_proto_tkp is null then
    return new;
  end if;
  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(new.field_values ->> (v_lead_link ->> 'id')))[1]
    and entity_id = v_lead_entity;
  if not found or not public.related_leads_lead_is_related(v_lead) then
    return new;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_parent_id := (public.er_relation_ids(v_lead.field_values ->> (v_parent_field ->> 'id')))[1];
  perform public.related_leads_copy_protocol(v_parent_id, v_lead.id);
  update public.entity_records r
  set field_values = r.field_values || jsonb_build_object(v_proto_tkp ->> 'id', new.id),
      updated_at = now()
  where r.entity_id = v_protocol
    and v_lead.id = any (public.er_relation_ids(r.field_values ->> (v_proto_lead ->> 'id')))
    and coalesce(r.field_values ->> (v_proto_tkp ->> 'id'), '') = '';
  return new;
end;
$$;

drop trigger if exists trg_related_leads_link_child_protocol on public.entity_records;
create trigger trg_related_leads_link_child_protocol
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_link_child_protocol();

create or replace function public.related_leads_after_link_protocol()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.child_lead_id is not null then
    perform public.related_leads_copy_protocol(new.parent_lead_id, new.child_lead_id);
    perform public.related_leads_ensure_foreign_calc(new.parent_lead_id);
  end if;
  return new;
end;
$$;

create or replace function public.related_leads_option_id_by_name(p_field jsonb, p_name text)
returns text
language sql
immutable
as $$
  select o ->> 'id'
  from jsonb_array_elements(coalesce(p_field -> 'listOptions', '[]'::jsonb)) o
  where public.related_leads_norm(o ->> 'name') = public.related_leads_norm(p_name)
  limit 1;
$$;

create or replace function public.related_leads_ensure_foreign_calc(p_parent_lead_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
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
begin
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
            v_status_field ->> 'id', v_approved
          )),
          v_published
        );
      elsif v_approved is not null and v_status_field is not null then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_status_field ->> 'id', v_approved),
            updated_at = now()
        where id = v_calc_id
          and coalesce(field_values ->> (v_status_field ->> 'id'), '') is distinct from v_approved;
      end if;
    end loop;
  end loop;
end;
$$;

create or replace function public.related_leads_pull_foreign_labor(p_child_lead_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_child public.entity_records%rowtype;
  v_parent_field jsonb;
  v_amount_field jsonb;
  v_directions jsonb;
  v_parent_id text;
  v_amount text;
  v_dept_ids text[];
  v_dept_id text;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_tkp_id text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_parent_link text;
  v_dept_field jsonb;
  v_calc_id text;
  v_line_entity text;
  v_line_parent jsonb;
  v_line_name jsonb;
  v_line_sum jsonb;
  v_line_type jsonb;
  v_line_category jsonb;
  v_line_dept jsonb;
  v_sum_option text;
  v_labor_option text;
  v_line_id text;
  v_first boolean := true;
  v_published int;
begin
  if current_setting('related_leads.pulling', true) = '1' then
    return;
  end if;
  select * into v_child
  from public.entity_records
  where id = p_child_lead_id and entity_id = v_lead_entity;
  if not found or not public.related_leads_lead_is_related(v_child) then
    return;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_amount_field := public.related_leads_field(v_lead_entity, 'Сумма (без НДС)', null);
  if v_amount_field is null then
    v_amount_field := public.related_leads_field(v_lead_entity, 'Сумма без НДС', null);
  end if;
  v_directions := public.related_leads_field(v_lead_entity, 'Направления связанного лида', 'relation');
  v_parent_id := (public.er_relation_ids(v_child.field_values ->> (v_parent_field ->> 'id')))[1];
  v_amount := nullif(btrim(coalesce(v_child.field_values ->> (v_amount_field ->> 'id'), '')), '');
  if v_parent_id is null or v_amount is null then
    return;
  end if;

  perform set_config('related_leads.pulling', '1', true);
  perform public.related_leads_ensure_foreign_calc(v_parent_id);

  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  select r.id into v_tkp_id
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and v_parent_id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
  order by r.created_at desc
  limit 1;
  if v_tkp_id is null or v_calc_entity is null then
    return;
  end if;

  select coalesce(array_agg(id), array[]::text[])
    into v_dept_ids
  from unnest(public.er_relation_ids(v_child.field_values ->> (v_directions ->> 'id'))) as id;
  if cardinality(v_dept_ids) = 0 then
    v_dept_ids := public.related_leads_foreign_department_ids(v_tkp_id);
  end if;

  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_dept_field := public.related_leads_field(v_calc_entity, 'Отдел', 'relation');

  select e.id into v_line_entity
  from public.entities e
  where public.related_leads_norm(e.definition ->> 'name') = 'подзадача отдела'
     or public.related_leads_norm(e.definition ->> 'namePlural') = 'подзадачи отдела'
  limit 1;
  if v_line_entity is null then
    return;
  end if;
  v_line_parent := public.related_leads_field(v_line_entity, 'Расчёты отделов', 'relation');
  if v_line_parent is null then
    v_line_parent := public.related_leads_field(v_line_entity, 'Расчет отдела', 'relation');
  end if;
  v_line_name := public.related_leads_name_field(v_line_entity);
  v_line_sum := public.related_leads_field(v_line_entity, 'Сумма', null);
  v_line_type := public.related_leads_field(v_line_entity, 'Тип расчёта', 'list');
  if v_line_type is null then
    v_line_type := public.related_leads_field(v_line_entity, 'Тип расчета', 'list');
  end if;
  v_line_category := public.related_leads_field(v_line_entity, 'Категория расходов', 'list');
  v_line_dept := public.related_leads_field(v_line_entity, 'Отдел', 'relation');
  v_sum_option := public.related_leads_option_id_by_name(v_line_type, 'Сумма');
  v_labor_option := public.related_leads_option_id_by_name(v_line_category, 'Трудозатраты');
  v_published := coalesce((select published_version from public.entities where id = v_line_entity), 1);

  foreach v_dept_id in array v_dept_ids
  loop
    if not (v_dept_id = any (public.related_leads_foreign_department_ids(v_tkp_id))) then
      continue;
    end if;
    for v_calc_id in
      select r.id
      from public.entity_records r
      where r.entity_id = v_calc_entity
        and v_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
        and v_dept_id = any (public.er_relation_ids(coalesce(r.field_values ->> (v_dept_field ->> 'id'), '')))
      order by r.created_at, r.id
    loop
      select l.id into v_line_id
      from public.entity_records l
      where l.entity_id = v_line_entity
        and v_calc_id = any (public.er_relation_ids(coalesce(l.field_values ->> (v_line_parent ->> 'id'), '')))
        and l.field_values ->> (v_line_name ->> 'id') = 'ТКП связанного лида'
      limit 1;

      if v_first then
        if v_line_id is null then
          insert into public.entity_records (id, entity_id, field_values, schema_version)
          values (
            'record-' || gen_random_uuid()::text,
            v_line_entity,
            jsonb_strip_nulls(jsonb_build_object(
              v_line_name ->> 'id', 'ТКП связанного лида',
              v_line_parent ->> 'id', v_calc_id,
              v_line_dept ->> 'id', v_dept_id,
              v_line_type ->> 'id', v_sum_option,
              v_line_category ->> 'id', v_labor_option,
              v_line_sum ->> 'id', v_amount
            )),
            v_published
          );
        else
          update public.entity_records
          set field_values = field_values || jsonb_build_object(v_line_sum ->> 'id', v_amount),
              updated_at = now()
          where id = v_line_id;
        end if;
        v_first := false;
      elsif v_line_id is not null then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_line_sum ->> 'id', '0'),
            updated_at = now()
        where id = v_line_id;
      end if;
    end loop;
  end loop;
end;
$$;

create or replace function public.related_leads_on_child_amount()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
begin
  if v_lead_entity is null or new.entity_id is distinct from v_lead_entity then
    return new;
  end if;
  if public.related_leads_lead_is_related(new) then
    perform public.related_leads_pull_foreign_labor(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_related_leads_on_child_amount on public.entity_records;
create trigger trg_related_leads_on_child_amount
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_on_child_amount();

drop trigger if exists trg_related_leads_after_link_protocol on public.related_lead_links;
create trigger trg_related_leads_after_link_protocol
  after insert or update of child_lead_id, parent_lead_id on public.related_lead_links
  for each row
  execute function public.related_leads_after_link_protocol();

-- Задание «Заполнить разбор ТКП» не выпускается на строку отдела другого юрлица.
do $patch_assignees$
declare
  v_def text;
  v_old text := $old$if fan_out and public.automation_record_looks_like_gip(related_id, related_values) then
              continue;
            end if;$old$;
  v_new text := $new$if fan_out and (
                public.automation_record_looks_like_gip(related_id, related_values)
                or public.related_leads_calc_is_foreign_on_parent(related_id)
              ) then
              continue;
            end if;$new$;
begin
  v_def := pg_get_functiondef('public.automation_resolve_assignees(jsonb,jsonb,text,text)'::regprocedure);
  if position('related_leads_calc_is_foreign_on_parent' in v_def) = 0 then
    if position(v_old in v_def) = 0 then
      raise exception 'Не найден пропуск строк ГИП в automation_resolve_assignees';
    end if;
    execute replace(v_def, v_old, v_new);
  end if;
end;
$patch_assignees$;

-- Уже созданные связанные лиды получают протокол основного лида.
do $backfill_protocol$
declare
  v_row record;
begin
  for v_row in
    select parent_lead_id, child_lead_id
    from public.related_lead_links
    where child_lead_id is not null
  loop
    perform public.related_leads_copy_protocol(v_row.parent_lead_id, v_row.child_lead_id);
  end loop;
end;
$backfill_protocol$;

grant execute on function public.related_leads_foreign_department_ids(text) to authenticated, service_role;
grant execute on function public.related_leads_calc_is_foreign_on_parent(text) to authenticated, service_role;
grant execute on function public.related_leads_copy_protocol(text, text) to authenticated, service_role;
