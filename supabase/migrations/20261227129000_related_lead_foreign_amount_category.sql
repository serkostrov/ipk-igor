-- Сумма ТКП связанного лида приходит типом «Сумма».
-- Категория «Трудозатраты» допустима только для типа «Часы», иначе строка
-- не проходит проверку подзадачи и в расчёте выглядит как трудозатраты.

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
  v_expense_option text;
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
  v_expense_option := public.related_leads_option_id_by_name(
    v_line_category,
    'Прочие без коэффициента'
  );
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
              v_line_category ->> 'id', v_expense_option,
              v_line_sum ->> 'id', v_amount
            )),
            v_published
          );
        else
          update public.entity_records
          set field_values = field_values || jsonb_strip_nulls(jsonb_build_object(
                v_line_sum ->> 'id', v_amount,
                v_line_category ->> 'id', v_expense_option
              )),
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

do $backfill_related_tkp_line_category$
declare
  v_line_entity text;
  v_line_name jsonb;
  v_line_category jsonb;
  v_labor_option text;
  v_expense_option text;
begin
  select e.id into v_line_entity
  from public.entities e
  where public.related_leads_norm(e.definition ->> 'name') = 'подзадача отдела'
     or public.related_leads_norm(e.definition ->> 'namePlural') = 'подзадачи отдела'
  limit 1;
  if v_line_entity is null then
    return;
  end if;
  v_line_name := public.related_leads_name_field(v_line_entity);
  v_line_category := public.related_leads_field(v_line_entity, 'Категория расходов', 'list');
  if v_line_name is null or v_line_category is null then
    return;
  end if;
  v_labor_option := public.related_leads_option_id_by_name(v_line_category, 'Трудозатраты');
  v_expense_option := public.related_leads_option_id_by_name(
    v_line_category,
    'Прочие без коэффициента'
  );
  if v_labor_option is null or v_expense_option is null then
    return;
  end if;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(
        v_line_category ->> 'id',
        v_expense_option
      ),
      updated_at = now()
  where entity_id = v_line_entity
    and field_values ->> (v_line_name ->> 'id') = 'ТКП связанного лида'
    and field_values ->> (v_line_category ->> 'id') = v_labor_option;
end;
$backfill_related_tkp_line_category$;
