-- Ставка ТКП считается при пустой премии; оклад виден в таблице тарифа.

do $tariff$
declare
  v_tariff text := public.payroll_config() ->> 'tariffEntityId';
  v_salary text;
  v_premium text;
  v_def jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_i int;
  v_changed boolean := false;
begin
  if v_tariff is null then
    return;
  end if;
  v_salary := public.payroll_field_id(v_tariff, 'Оклад');
  v_premium := public.payroll_field_id(v_tariff, 'Премия');
  select definition into v_def from public.entities where id = v_tariff;
  v_fields := coalesce(v_def -> 'fields', '[]'::jsonb);
  for v_i in 0 .. jsonb_array_length(v_fields) - 1 loop
    v_field := v_fields -> v_i;
    if v_salary is not null and v_field ->> 'id' = v_salary then
      v_fields := jsonb_set(v_fields, array[v_i::text], v_field || jsonb_build_object('showInTable', true));
      v_changed := true;
    elsif v_field ->> 'name' = 'Средняя ставка для ТКП' and v_salary is not null and v_premium is not null then
      v_fields := jsonb_set(
        v_fields,
        array[v_i::text],
        jsonb_set(
          v_field,
          '{formula,expression}',
          to_jsonb(
            '({{' || v_salary || '}}+COALESCE({{' || v_premium || '}};0))*(1.302)/21'
          )
        )
      );
      v_changed := true;
    end if;
  end loop;
  if not v_changed then
    return;
  end if;
  update public.entities
  set definition = jsonb_set(v_def, '{fields}', v_fields),
      updated_at = now()
  where id = v_tariff;
  perform public.payroll_publish_entity(v_tariff, 'Тариф: оклад в таблице и ставка ТКП при пустой премии');
end;
$tariff$;
