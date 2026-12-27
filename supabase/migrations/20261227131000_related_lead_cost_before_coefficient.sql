-- На стадию расчёта ГИПа основного лида приходит расчёт смежного лида
-- (ОСК, ЦАИ, риски): трудозатраты + фиксированные расходы до коэффициента.
-- Задание ГИПу не выпускается, пока смежные отделы не сдали расчёт.

create or replace function public.related_leads_num(p_value text)
returns numeric
language plpgsql
immutable
as $$
declare
  v_text text := replace(replace(btrim(coalesce(p_value, '')), ' ', ''), ',', '.');
begin
  if v_text = '' or v_text !~ '^-?[0-9]+(\.[0-9]+)?$' then
    return 0;
  end if;
  return v_text::numeric;
end;
$$;

create or replace function public.related_leads_list_label(p_field jsonb, p_value text)
returns text
language sql
immutable
as $$
  select coalesce(
    (
      select o ->> 'name'
      from jsonb_array_elements(coalesce(p_field -> 'listOptions', '[]'::jsonb)) o
      where o ->> 'id' = nullif(btrim(coalesce(p_value, '')), '')
      limit 1
    ),
    ''
  );
$$;

create or replace function public.related_leads_groups_json(p_value text)
returns jsonb
language sql
immutable
as $$
  select case
    when coalesce(p_value, '') like '[%' then p_value::jsonb
    else '[]'::jsonb
  end;
$$;

create or replace function public.related_leads_calc_stage_id(p_calc public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_groups text := public.deptcalc_resolve_bindings() ->> 'groupsFieldId';
begin
  if coalesce(v_groups, '') = '' then
    return null;
  end if;
  return public.related_leads_groups_json(p_calc.field_values ->> v_groups) -> 0 ->> 'id';
end;
$$;

create or replace function public.related_leads_latest_tkp_id(p_lead_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_id text;
begin
  if v_tkp_entity is null or coalesce(p_lead_id, '') = '' then
    return null;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_lead_link is null then
    return null;
  end if;
  select r.id into v_id
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and p_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))
  order by r.created_at desc
  limit 1;
  return v_id;
end;
$$;

create or replace function public.related_leads_child_lead_for_department(
  p_parent_lead_id text,
  p_department_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent_field jsonb;
  v_directions jsonb;
  v_id text;
begin
  if v_lead_entity is null
     or coalesce(p_parent_lead_id, '') = ''
     or coalesce(p_department_id, '') = '' then
    return null;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_directions := public.related_leads_field(v_lead_entity, 'Направления связанного лида', 'relation');
  if v_parent_field is null then
    return null;
  end if;

  select r.id into v_id
  from public.entity_records r
  where r.entity_id = v_lead_entity
    and p_parent_lead_id = any (public.er_relation_ids(r.field_values ->> (v_parent_field ->> 'id')))
    and (
      v_directions is null
      or p_department_id = any (public.er_relation_ids(r.field_values ->> (v_directions ->> 'id')))
      or cardinality(public.er_relation_ids(r.field_values ->> (v_directions ->> 'id'))) = 0
    )
  order by
    case
      when v_directions is not null
       and p_department_id = any (public.er_relation_ids(r.field_values ->> (v_directions ->> 'id')))
      then 0 else 1
    end,
    r.created_at desc
  limit 1;
  return v_id;
end;
$$;

create or replace function public.related_leads_calc_status_calculated(p_calc public.entity_records)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_status_field jsonb;
  v_label text;
begin
  v_status_field := public.related_leads_field(p_calc.entity_id, 'Статус', 'list');
  if v_status_field is null then
    return false;
  end if;
  v_label := public.related_leads_norm(
    public.related_leads_list_label(
      v_status_field,
      p_calc.field_values ->> (v_status_field ->> 'id')
    )
  );
  return v_label in (
    'на утверждении гипом',
    'на утверждении ги',
    'утвержден'
  );
end;
$$;

create or replace function public.related_leads_child_departments_calculated(p_child_lead_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_child public.entity_records%rowtype;
  v_tkp_id text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_parent_link text;
  v_row public.entity_records%rowtype;
  v_seen boolean := false;
begin
  if v_lead_entity is null or v_calc_entity is null or coalesce(p_child_lead_id, '') = '' then
    return false;
  end if;
  select * into v_child
  from public.entity_records
  where id = p_child_lead_id and entity_id = v_lead_entity;
  if not found or not public.related_leads_lead_is_related(v_child) then
    return false;
  end if;

  v_tkp_id := public.related_leads_latest_tkp_id(p_child_lead_id);
  if v_tkp_id is null then
    return false;
  end if;

  if exists (
    select 1
    from public.automation_tasks t
    where t.record_id = v_tkp_id
      and t.status = 'pending'
      and public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
      and public.related_leads_norm(t.name) not like '%гипа%'
  ) then
    return false;
  end if;

  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  if v_parent_link is null then
    return false;
  end if;

  for v_row in
    select *
    from public.entity_records r
    where r.entity_id = v_calc_entity
      and v_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
  loop
    if public.deptcalc_calc_is_gip(v_row) then
      continue;
    end if;
    v_seen := true;
    if not public.related_leads_calc_status_calculated(v_row) then
      return false;
    end if;
  end loop;

  return v_seen;
end;
$$;

create or replace function public.related_leads_tkp_foreign_calculated(p_tkp_record_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_parent_lead_id text;
  v_dept_id text;
  v_child_id text;
  v_foreign text[];
begin
  v_foreign := public.related_leads_foreign_department_ids(p_tkp_record_id);
  if cardinality(v_foreign) = 0 then
    return true;
  end if;
  if v_tkp_entity is null then
    return false;
  end if;
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  select (public.er_relation_ids(r.field_values ->> (v_lead_link ->> 'id')))[1]
    into v_parent_lead_id
  from public.entity_records r
  where r.id = p_tkp_record_id and r.entity_id = v_tkp_entity;
  if coalesce(v_parent_lead_id, '') = '' then
    return false;
  end if;

  foreach v_dept_id in array v_foreign
  loop
    v_child_id := public.related_leads_child_lead_for_department(v_parent_lead_id, v_dept_id);
    if v_child_id is null
       or not public.related_leads_child_departments_calculated(v_child_id) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function public.related_leads_department_rate(p_department_id text)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_rate_field jsonb;
  v_rate text;
begin
  if v_dept_entity is null or coalesce(p_department_id, '') = '' then
    return 0;
  end if;
  v_rate_field := public.related_leads_field(v_dept_entity, 'Ставка', null);
  if v_rate_field is null then
    return 0;
  end if;
  select r.field_values ->> (v_rate_field ->> 'id') into v_rate
  from public.entity_records r
  where r.id = p_department_id and r.entity_id = v_dept_entity;
  return public.related_leads_num(v_rate);
end;
$$;

create or replace function public.related_leads_calc_before_coefficient(
  p_calc_id text,
  out hours numeric,
  out amount numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc public.entity_records%rowtype;
  v_dept_field jsonb;
  v_dept_id text;
  v_rate numeric;
  v_line_entity text;
  v_line_parent jsonb;
  v_line_type jsonb;
  v_line_hours jsonb;
  v_line_sum jsonb;
  v_line_tax jsonb;
  v_line public.entity_records%rowtype;
  v_type text;
  v_hours numeric;
  v_sum numeric;
  v_tax numeric;
  v_line_amount numeric;
begin
  hours := 0;
  amount := 0;
  select * into v_calc
  from public.entity_records
  where id = p_calc_id and entity_id = v_bind ->> 'entityId';
  if not found then
    return;
  end if;

  v_dept_field := public.related_leads_field(v_calc.entity_id, 'Отдел', 'relation');
  v_dept_id := (public.er_relation_ids(v_calc.field_values ->> (v_dept_field ->> 'id')))[1];
  v_rate := public.related_leads_department_rate(v_dept_id);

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
  v_line_type := public.related_leads_field(v_line_entity, 'Тип расчёта', 'list');
  if v_line_type is null then
    v_line_type := public.related_leads_field(v_line_entity, 'Тип расчета', 'list');
  end if;
  v_line_hours := public.related_leads_field(v_line_entity, 'Часы', null);
  v_line_sum := public.related_leads_field(v_line_entity, 'Сумма', null);
  v_line_tax := public.related_leads_field(v_line_entity, 'Налог', null);
  if v_line_parent is null then
    return;
  end if;

  for v_line in
    select *
    from public.entity_records l
    where l.entity_id = v_line_entity
      and p_calc_id = any (public.er_relation_ids(coalesce(l.field_values ->> (v_line_parent ->> 'id'), '')))
  loop
    v_type := public.related_leads_norm(
      public.related_leads_list_label(
        v_line_type,
        v_line.field_values ->> (v_line_type ->> 'id')
      )
    );
    if v_type = 'часы' or v_type = '' then
      v_hours := public.related_leads_num(v_line.field_values ->> (v_line_hours ->> 'id'));
      hours := hours + v_hours;
      amount := amount + round(v_hours * v_rate, 2);
    else
      v_sum := public.related_leads_num(v_line.field_values ->> (v_line_sum ->> 'id'));
      v_tax := public.related_leads_num(v_line.field_values ->> (v_line_tax ->> 'id'));
      v_line_amount := case
        when v_tax > 0 then round(v_sum * (1 + v_tax / 100), 2)
        else v_sum
      end;
      amount := amount + v_line_amount;
    end if;
  end loop;

  hours := round(hours, 2);
  amount := round(amount, 2);
end;
$$;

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
  v_new_status text;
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
  v_new_status := public.related_leads_option_id_by_name(v_status_field, 'новый');
  v_head_field := public.related_leads_field(v_dept_entity, 'Руководитель', 'relation');
  v_published := coalesce((select published_version from public.entities where id = v_calc_entity), 1);

  for v_root in
    select value from jsonb_array_elements(
      public.related_leads_groups_json(v_tkp.field_values ->> (v_groups ->> 'id'))
    )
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
            public.related_leads_groups_json(r.field_values ->> v_groups_field)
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
            v_status_field ->> 'id', v_new_status,
            v_manager_field, v_manager_id
          )),
          v_published
        );
      elsif v_manager_field is not null and coalesce(v_manager_id, '') <> '' then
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
    end loop;
  end loop;
end;
$$;

create or replace function public.related_leads_write_foreign_line(
  p_calc_id text,
  p_department_id text,
  p_hours numeric,
  p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line_entity text;
  v_line_parent jsonb;
  v_line_name jsonb;
  v_line_sum jsonb;
  v_line_hours jsonb;
  v_line_type jsonb;
  v_line_category jsonb;
  v_line_dept jsonb;
  v_line_coeff jsonb;
  v_line_tax jsonb;
  v_sum_option text;
  v_expense_option text;
  v_line_id text;
  v_published int;
  v_hours text := trim(to_char(round(coalesce(p_hours, 0), 2), 'FM999999990.00'));
  v_amount text := trim(to_char(round(coalesce(p_amount, 0), 2), 'FM999999990.00'));
begin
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
  v_line_hours := public.related_leads_field(v_line_entity, 'Часы', null);
  v_line_type := public.related_leads_field(v_line_entity, 'Тип расчёта', 'list');
  if v_line_type is null then
    v_line_type := public.related_leads_field(v_line_entity, 'Тип расчета', 'list');
  end if;
  v_line_category := public.related_leads_field(v_line_entity, 'Категория расходов', 'list');
  v_line_dept := public.related_leads_field(v_line_entity, 'Отдел', 'relation');
  v_line_coeff := public.related_leads_field(v_line_entity, 'Коэффициент', null);
  v_line_tax := public.related_leads_field(v_line_entity, 'Налог', null);
  v_sum_option := public.related_leads_option_id_by_name(v_line_type, 'Сумма');
  v_expense_option := public.related_leads_option_id_by_name(
    v_line_category,
    'Прочие без коэффициента'
  );
  v_published := coalesce((select published_version from public.entities where id = v_line_entity), 1);

  select l.id into v_line_id
  from public.entity_records l
  where l.entity_id = v_line_entity
    and p_calc_id = any (public.er_relation_ids(coalesce(l.field_values ->> (v_line_parent ->> 'id'), '')))
    and public.related_leads_norm(l.field_values ->> (v_line_name ->> 'id')) in (
      'ткп связанного лида',
      'расчет связанного лида'
    )
  limit 1;

  if v_line_id is null then
    insert into public.entity_records (id, entity_id, field_values, schema_version)
    values (
      'record-' || gen_random_uuid()::text,
      v_line_entity,
      jsonb_strip_nulls(jsonb_build_object(
        v_line_name ->> 'id', 'Расчёт связанного лида',
        v_line_parent ->> 'id', p_calc_id,
        v_line_dept ->> 'id', p_department_id,
        v_line_type ->> 'id', v_sum_option,
        v_line_category ->> 'id', v_expense_option,
        v_line_sum ->> 'id', v_amount,
        v_line_hours ->> 'id', v_hours,
        v_line_coeff ->> 'id', '1',
        v_line_tax ->> 'id', '0'
      )),
      v_published
    );
  else
    update public.entity_records
    set field_values = field_values || jsonb_strip_nulls(jsonb_build_object(
          v_line_name ->> 'id', 'Расчёт связанного лида',
          v_line_sum ->> 'id', v_amount,
          v_line_hours ->> 'id', v_hours,
          v_line_category ->> 'id', v_expense_option,
          v_line_type ->> 'id', v_sum_option,
          v_line_coeff ->> 'id', '1',
          v_line_tax ->> 'id', '0'
        )),
        updated_at = now()
    where id = v_line_id;
  end if;
end;
$$;

create or replace function public.related_leads_set_foreign_calc_status(
  p_parent_tkp_id text,
  p_department_id text,
  p_label text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_parent_link text;
  v_dept_field jsonb;
  v_status_field jsonb;
  v_status text;
begin
  if v_calc_entity is null then
    return;
  end if;
  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_dept_field := public.related_leads_field(v_calc_entity, 'Отдел', 'relation');
  v_status_field := public.related_leads_field(v_calc_entity, 'Статус', 'list');
  v_status := public.related_leads_option_id_by_name(v_status_field, p_label);
  if v_parent_link is null or v_dept_field is null or v_status is null then
    return;
  end if;

  update public.entity_records r
  set field_values = r.field_values || jsonb_build_object(v_status_field ->> 'id', v_status),
      updated_at = now()
  where r.entity_id = v_calc_entity
    and p_parent_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
    and p_department_id = any (public.er_relation_ids(coalesce(r.field_values ->> (v_dept_field ->> 'id'), '')))
    and coalesce(r.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_status;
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
  v_directions jsonb;
  v_parent_id text;
  v_dept_ids text[];
  v_dept_id text;
  v_parent_tkp_id text;
  v_child_tkp_id text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc_entity text := v_bind ->> 'entityId';
  v_parent_link text;
  v_dept_field jsonb;
  v_parent_calc public.entity_records%rowtype;
  v_child_calc public.entity_records%rowtype;
  v_stage_id text;
  v_hours numeric;
  v_amount numeric;
  v_part_hours numeric;
  v_part_amount numeric;
  v_matched boolean;
  v_parent_stage text;
  v_stage_field text := public.tkp_resolve_bindings() ->> 'stageFieldId';
  v_stage_name text;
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
  v_directions := public.related_leads_field(v_lead_entity, 'Направления связанного лида', 'relation');
  v_parent_id := (public.er_relation_ids(v_child.field_values ->> (v_parent_field ->> 'id')))[1];
  if v_parent_id is null or v_calc_entity is null then
    return;
  end if;

  perform set_config('related_leads.pulling', '1', true);
  perform public.related_leads_ensure_foreign_calc(v_parent_id);

  v_parent_tkp_id := public.related_leads_latest_tkp_id(v_parent_id);
  v_child_tkp_id := public.related_leads_latest_tkp_id(p_child_lead_id);
  if v_parent_tkp_id is null then
    perform set_config('related_leads.pulling', '0', true);
    return;
  end if;

  select coalesce(array_agg(id), array[]::text[])
    into v_dept_ids
  from unnest(public.er_relation_ids(v_child.field_values ->> (v_directions ->> 'id'))) as id;
  if cardinality(v_dept_ids) = 0 then
    v_dept_ids := public.related_leads_foreign_department_ids(v_parent_tkp_id);
  end if;

  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_dept_field := public.related_leads_field(v_calc_entity, 'Отдел', 'relation');

  if not public.related_leads_child_departments_calculated(p_child_lead_id) then
    select o ->> 'name' into v_stage_name
    from public.entity_records r,
      public.entities e,
      jsonb_array_elements(e.definition -> 'fields') f,
      jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
    where r.id = v_parent_tkp_id
      and e.id = r.entity_id
      and f ->> 'id' = v_stage_field
      and o ->> 'id' = coalesce(
        (public.automation_field_ids(r.field_values ->> v_stage_field))[1],
        nullif(r.field_values ->> v_stage_field, '')
      )
    limit 1;
    if public.related_leads_norm(coalesce(v_stage_name, '')) like '%заполнении отделами%' then
      foreach v_dept_id in array v_dept_ids
      loop
        perform public.related_leads_set_foreign_calc_status(
          v_parent_tkp_id,
          v_dept_id,
          'новый'
        );
      end loop;
    end if;
    perform set_config('related_leads.pulling', '0', true);
    return;
  end if;

  foreach v_dept_id in array v_dept_ids
  loop
    if not (v_dept_id = any (public.related_leads_foreign_department_ids(v_parent_tkp_id))) then
      continue;
    end if;

    for v_parent_calc in
      select r.*
      from public.entity_records r
      where r.entity_id = v_calc_entity
        and v_parent_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
        and v_dept_id = any (public.er_relation_ids(coalesce(r.field_values ->> (v_dept_field ->> 'id'), '')))
      order by r.created_at, r.id
    loop
      v_stage_id := public.related_leads_calc_stage_id(v_parent_calc);
      v_hours := 0;
      v_amount := 0;
      v_matched := false;

      if v_child_tkp_id is not null then
        for v_child_calc in
          select r.*
          from public.entity_records r
          where r.entity_id = v_calc_entity
            and v_child_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
            and v_dept_id = any (public.er_relation_ids(coalesce(r.field_values ->> (v_dept_field ->> 'id'), '')))
            and not public.deptcalc_calc_is_gip(r)
        loop
          if v_stage_id is not null
             and public.related_leads_calc_stage_id(v_child_calc) is distinct from v_stage_id then
            continue;
          end if;
          select c.hours, c.amount
            into v_part_hours, v_part_amount
          from public.related_leads_calc_before_coefficient(v_child_calc.id) c;
          v_hours := v_hours + coalesce(v_part_hours, 0);
          v_amount := v_amount + coalesce(v_part_amount, 0);
          v_matched := true;
        end loop;
      end if;

      if not v_matched and v_child_tkp_id is not null then
        for v_child_calc in
          select r.*
          from public.entity_records r
          where r.entity_id = v_calc_entity
            and v_child_tkp_id = any (public.er_relation_ids(coalesce(r.field_values ->> v_parent_link, '')))
            and not public.deptcalc_calc_is_gip(r)
        loop
          select c.hours, c.amount
            into v_part_hours, v_part_amount
          from public.related_leads_calc_before_coefficient(v_child_calc.id) c;
          v_hours := v_hours + coalesce(v_part_hours, 0);
          v_amount := v_amount + coalesce(v_part_amount, 0);
        end loop;
      end if;

      perform public.related_leads_write_foreign_line(
        v_parent_calc.id,
        v_dept_id,
        v_hours,
        v_amount
      );
    end loop;

    perform public.related_leads_set_foreign_calc_status(
      v_parent_tkp_id,
      v_dept_id,
      'утвержден'
    );
  end loop;

  perform public.deptcalc_try_advance_after_approvals(v_parent_tkp_id);
  perform set_config('related_leads.pulling', '0', true);
end;
$$;

create or replace function public.deptcalc_tkp_departments_approved(p_tkp_record_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_status_field jsonb;
  v_approved text;
  v_link text;
  v_row public.entity_records%rowtype;
begin
  if p_tkp_record_id is null or v_bind ->> 'entityId' is null then
    return true;
  end if;
  if not public.related_leads_tkp_foreign_calculated(p_tkp_record_id) then
    return false;
  end if;
  v_status_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Статус', 'list');
  v_approved := public.deptcalc_status_option_id('утвержден');
  if v_status_field is null or v_approved is null then
    return false;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    for v_row in
      select *
      from public.entity_records r
      where r.entity_id = v_bind ->> 'entityId'
        and p_tkp_record_id = any (public.er_relation_ids(r.field_values ->> v_link))
    loop
      if public.deptcalc_calc_is_gip(v_row) then
        continue;
      end if;
      if coalesce(v_row.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_approved then
        return false;
      end if;
    end loop;
  end loop;

  return true;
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

create or replace function public.related_leads_on_child_calc()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_parent_link text;
  v_tkp_id text;
  v_tkp public.entity_records%rowtype;
  v_lead_link jsonb;
  v_lead public.entity_records%rowtype;
begin
  if new.entity_id is distinct from v_bind ->> 'entityId' then
    return new;
  end if;
  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_tkp_id := (public.er_relation_ids(coalesce(new.field_values ->> v_parent_link, '')))[1];
  if coalesce(v_tkp_id, '') = '' then
    return new;
  end if;
  select * into v_tkp from public.entity_records where id = v_tkp_id;
  if not found then
    return new;
  end if;
  v_lead_link := public.related_leads_field(v_tkp.entity_id, 'Лид', 'relation');
  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1];
  if found and public.related_leads_lead_is_related(v_lead) then
    perform public.related_leads_pull_foreign_labor(v_lead.id);
  end if;
  return new;
end;
$$;

create or replace function public.related_leads_on_child_line()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line_entity text;
  v_line_parent jsonb;
  v_calc_id text;
begin
  select e.id into v_line_entity
  from public.entities e
  where public.related_leads_norm(e.definition ->> 'name') = 'подзадача отдела'
     or public.related_leads_norm(e.definition ->> 'namePlural') = 'подзадачи отдела'
  limit 1;
  if v_line_entity is null or new.entity_id is distinct from v_line_entity then
    return new;
  end if;
  v_line_parent := public.related_leads_field(v_line_entity, 'Расчёты отделов', 'relation');
  if v_line_parent is null then
    v_line_parent := public.related_leads_field(v_line_entity, 'Расчет отдела', 'relation');
  end if;
  v_calc_id := (public.er_relation_ids(coalesce(new.field_values ->> (v_line_parent ->> 'id'), '')))[1];
  if coalesce(v_calc_id, '') = '' then
    return new;
  end if;
  perform public.related_leads_on_child_calc_by_id(v_calc_id);
  return new;
end;
$$;

create or replace function public.related_leads_on_child_calc_by_id(p_calc_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_calc public.entity_records%rowtype;
begin
  select * into v_calc from public.entity_records where id = p_calc_id;
  if not found then
    return;
  end if;
  perform public.related_leads_on_child_calc_row(v_calc);
end;
$$;

create or replace function public.related_leads_on_child_calc_row(p_calc public.entity_records)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_parent_link text;
  v_tkp_id text;
  v_tkp public.entity_records%rowtype;
  v_lead_link jsonb;
  v_lead public.entity_records%rowtype;
begin
  if p_calc.entity_id is distinct from v_bind ->> 'entityId' then
    return;
  end if;
  select value into v_parent_link
  from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  limit 1;
  v_tkp_id := (public.er_relation_ids(coalesce(p_calc.field_values ->> v_parent_link, '')))[1];
  if coalesce(v_tkp_id, '') = '' then
    return;
  end if;
  select * into v_tkp from public.entity_records where id = v_tkp_id;
  if not found then
    return;
  end if;
  v_lead_link := public.related_leads_field(v_tkp.entity_id, 'Лид', 'relation');
  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1];
  if found and public.related_leads_lead_is_related(v_lead) then
    perform public.related_leads_pull_foreign_labor(v_lead.id);
  end if;
end;
$$;

drop trigger if exists trg_related_leads_on_child_calc on public.entity_records;
create trigger trg_related_leads_on_child_calc
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_on_child_calc();

drop trigger if exists trg_related_leads_on_child_line on public.entity_records;
create trigger trg_related_leads_on_child_line
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_on_child_line();

revoke all on function public.related_leads_tkp_foreign_calculated(text) from public;
grant execute on function public.related_leads_tkp_foreign_calculated(text) to authenticated;

do $heal_related_foreign_before_gip$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent_field jsonb;
  v_child public.entity_records%rowtype;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_stage_field text := public.tkp_resolve_bindings() ->> 'stageFieldId';
  v_dept_stage text;
  v_tkp public.entity_records%rowtype;
  v_stage_name text;
  v_parent_lead_id text;
begin
  if v_lead_entity is null or v_tkp_entity is null or v_stage_field is null then
    return;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_parent_field is null or v_lead_link is null then
    return;
  end if;

  select o ->> 'id' into v_dept_stage
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f,
    jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = v_tkp_entity
    and f ->> 'id' = v_stage_field
    and public.related_leads_norm(o ->> 'name') like '%заполнении отделами%'
  limit 1;

  for v_child in
    select *
    from public.entity_records
    where entity_id = v_lead_entity
      and coalesce((public.er_relation_ids(field_values ->> (v_parent_field ->> 'id')))[1], '') <> ''
  loop
    perform public.related_leads_pull_foreign_labor(v_child.id);
  end loop;

  for v_tkp in
    select *
    from public.entity_records
    where entity_id = v_tkp_entity
  loop
    if cardinality(public.related_leads_foreign_department_ids(v_tkp.id)) = 0 then
      continue;
    end if;
    if public.related_leads_tkp_foreign_calculated(v_tkp.id) then
      continue;
    end if;

    select o ->> 'name' into v_stage_name
    from public.entities e,
      jsonb_array_elements(e.definition -> 'fields') f,
      jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
    where e.id = v_tkp_entity
      and f ->> 'id' = v_stage_field
      and o ->> 'id' = coalesce(
        (public.automation_field_ids(v_tkp.field_values ->> v_stage_field))[1],
        nullif(v_tkp.field_values ->> v_stage_field, '')
      )
    limit 1;
    if public.related_leads_norm(coalesce(v_stage_name, '')) not like '%заполнении гипа%' then
      continue;
    end if;
    if not exists (
      select 1
      from public.automation_tasks t
      where t.record_id = v_tkp.id
        and t.status = 'pending'
        and public.related_leads_norm(t.name) like '%итоговый расчет%'
    ) then
      continue;
    end if;

    update public.automation_tasks
    set status = 'cancelled',
        updated_at = now()
    where record_id = v_tkp.id
      and status = 'pending'
      and public.related_leads_norm(name) like '%итоговый расчет%';

    update public.automation_tasks t
    set status = 'cancelled',
        updated_at = now()
    where t.record_id = v_tkp.id
      and t.status = 'completed'
      and public.related_leads_norm(t.name) like '%переход к расчету гипа%';

    if v_dept_stage is not null then
      update public.entity_records
      set field_values = field_values || jsonb_build_object(v_stage_field, v_dept_stage),
          updated_at = now()
      where id = v_tkp.id;
    end if;

    v_parent_lead_id := (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1];
    if coalesce(v_parent_lead_id, '') <> '' then
      perform public.related_leads_ensure_foreign_calc(v_parent_lead_id);
      for v_child in
        select *
        from public.entity_records
        where entity_id = v_lead_entity
          and v_parent_lead_id = any (
            public.er_relation_ids(field_values ->> (v_parent_field ->> 'id'))
          )
      loop
        perform public.related_leads_pull_foreign_labor(v_child.id);
      end loop;
    end if;
  end loop;
end;
$heal_related_foreign_before_gip$;
