-- Смежный расчёт на основном разборе показывается двумя строками:
-- часы отдела и фиксированные расходы до коэффициента.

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
  v_hours_option text;
  v_sum_option text;
  v_labor_option text;
  v_expense_option text;
  v_hours_line_id text;
  v_sum_line_id text;
  v_published int;
  v_rate numeric := public.related_leads_department_rate(p_department_id);
  v_labor numeric := round(coalesce(p_hours, 0) * v_rate, 2);
  v_fixed numeric := round(greatest(coalesce(p_amount, 0) - v_labor, 0), 2);
  v_hours text := trim(to_char(round(coalesce(p_hours, 0), 2), 'FM999999990.00'));
  v_fixed_text text := trim(to_char(v_fixed, 'FM999999990.00'));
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
  v_hours_option := public.related_leads_option_id_by_name(v_line_type, 'Часы');
  v_sum_option := public.related_leads_option_id_by_name(v_line_type, 'Сумма');
  v_labor_option := public.related_leads_option_id_by_name(v_line_category, 'Трудозатраты');
  v_expense_option := public.related_leads_option_id_by_name(
    v_line_category,
    'Прочие без коэффициента'
  );
  v_published := coalesce((select published_version from public.entities where id = v_line_entity), 1);

  select l.id into v_hours_line_id
  from public.entity_records l
  where l.entity_id = v_line_entity
    and p_calc_id = any (public.er_relation_ids(coalesce(l.field_values ->> (v_line_parent ->> 'id'), '')))
    and public.related_leads_norm(l.field_values ->> (v_line_name ->> 'id')) = 'трудозатраты связанного лида'
  limit 1;

  select l.id into v_sum_line_id
  from public.entity_records l
  where l.entity_id = v_line_entity
    and p_calc_id = any (public.er_relation_ids(coalesce(l.field_values ->> (v_line_parent ->> 'id'), '')))
    and public.related_leads_norm(l.field_values ->> (v_line_name ->> 'id')) in (
      'ткп связанного лида',
      'расчет связанного лида'
    )
  limit 1;

  if coalesce(p_hours, 0) > 0 then
    if v_hours_line_id is null then
      insert into public.entity_records (id, entity_id, field_values, schema_version)
      values (
        'record-' || gen_random_uuid()::text,
        v_line_entity,
        jsonb_strip_nulls(jsonb_build_object(
          v_line_name ->> 'id', 'Трудозатраты связанного лида',
          v_line_parent ->> 'id', p_calc_id,
          v_line_dept ->> 'id', p_department_id,
          v_line_type ->> 'id', v_hours_option,
          v_line_category ->> 'id', v_labor_option,
          v_line_hours ->> 'id', v_hours,
          v_line_coeff ->> 'id', '1',
          v_line_tax ->> 'id', '0'
        )),
        v_published
      );
    else
      update public.entity_records
      set field_values = field_values || jsonb_strip_nulls(jsonb_build_object(
            v_line_hours ->> 'id', v_hours,
            v_line_type ->> 'id', v_hours_option,
            v_line_category ->> 'id', v_labor_option,
            v_line_coeff ->> 'id', '1'
          )),
          updated_at = now()
      where id = v_hours_line_id;
    end if;
  elsif v_hours_line_id is not null then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(v_line_hours ->> 'id', '0'),
        updated_at = now()
    where id = v_hours_line_id;
  end if;

  if v_sum_line_id is null then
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
        v_line_sum ->> 'id', v_fixed_text,
        v_line_coeff ->> 'id', '1',
        v_line_tax ->> 'id', '0'
      )),
      v_published
    );
  else
    update public.entity_records
    set field_values = field_values || jsonb_strip_nulls(jsonb_build_object(
          v_line_name ->> 'id', 'Расчёт связанного лида',
          v_line_sum ->> 'id', v_fixed_text,
          v_line_hours ->> 'id', '0',
          v_line_category ->> 'id', v_expense_option,
          v_line_type ->> 'id', v_sum_option,
          v_line_coeff ->> 'id', '1',
          v_line_tax ->> 'id', '0'
        )),
        updated_at = now()
    where id = v_sum_line_id;
  end if;
end;
$$;

do $repull_related_foreign_lines$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent_field jsonb;
  v_child_id text;
begin
  if v_lead_entity is null then
    return;
  end if;
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  if v_parent_field is null then
    return;
  end if;
  for v_child_id in
    select id
    from public.entity_records
    where entity_id = v_lead_entity
      and coalesce((public.er_relation_ids(field_values ->> (v_parent_field ->> 'id')))[1], '') <> ''
  loop
    perform public.related_leads_pull_foreign_labor(v_child_id);
  end loop;
end;
$repull_related_foreign_lines$;
