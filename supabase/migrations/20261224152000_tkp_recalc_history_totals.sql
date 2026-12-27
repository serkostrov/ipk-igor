-- Итоги истории расчёта ТКП: часы и стоимость из вычисляемых полей строк.

create or replace function public.tkp_recalc_line_values(
  p_line public.entity_records
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_line.id is null then
    return '{}'::jsonb;
  end if;
  if to_regprocedure(
    'public.er_record_values_jsonb(jsonb, public.entity_records, jsonb)'
  ) is not null then
    return public.er_record_values_jsonb('{}'::jsonb, p_line, null);
  end if;
  return coalesce(p_line.field_values, '{}'::jsonb);
end;
$$;

create or replace function public.tkp_recalc_calc_totals(p_calc_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_line_entity text := v_cfg ->> 'deptCalcLineEntityId';
  v_parent_field text := v_cfg ->> 'lineParentFieldId';
  v_hours_field text;
  v_labor_field text;
  v_cost_field text;
  v_fallback_cost_field text;
  v_hours numeric := 0;
  v_labor numeric := 0;
  v_cost numeric := 0;
  v_line public.entity_records;
  v_values jsonb;
  v_line_labor numeric;
  v_line_cost numeric;
begin
  if p_calc_id is null or v_line_entity is null or v_parent_field is null then
    return jsonb_build_object('hours', 0, 'labor', 0, 'cost', 0);
  end if;
  v_hours_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Часы'),
    public.tkp_recalc_field_id(v_line_entity, 'Общие часы')
  );
  v_labor_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость'),
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость трудозатрат'),
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость труда')
  );
  v_cost_field := public.tkp_recalc_field_id(v_line_entity, 'Стоимость с налогом');
  v_fallback_cost_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Сумма с коэффициентом'),
    v_labor_field
  );

  for v_line in
    select r.*
    from public.entity_records r
    where r.entity_id = v_line_entity
      and p_calc_id = any (
        public.tkp_recalc_ids(r.field_values ->> v_parent_field)
      )
  loop
    v_values := public.tkp_recalc_line_values(v_line);
    if v_hours_field is not null then
      v_hours := v_hours + public.tkp_recalc_to_numeric(
        v_values ->> v_hours_field
      );
    end if;
    v_line_labor := 0;
    if v_labor_field is not null then
      v_line_labor := public.tkp_recalc_to_numeric(v_values ->> v_labor_field);
    end if;
    v_labor := v_labor + v_line_labor;

    v_line_cost := 0;
    if v_cost_field is not null then
      v_line_cost := public.tkp_recalc_to_numeric(v_values ->> v_cost_field);
    end if;
    if v_line_cost = 0 and v_fallback_cost_field is not null then
      v_line_cost := public.tkp_recalc_to_numeric(
        v_values ->> v_fallback_cost_field
      );
    end if;
    if v_line_cost = 0 then
      v_line_cost := v_line_labor;
    end if;
    v_cost := v_cost + v_line_cost;
  end loop;
  return jsonb_build_object('hours', v_hours, 'labor', v_labor, 'cost', v_cost);
end;
$$;
