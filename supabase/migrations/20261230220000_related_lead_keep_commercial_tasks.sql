-- Смежный лид пропускает только самоутверждение расчёта: ГИП и главный инженер
-- не утверждают повторно расчёт, который ГИ заполнил сам.
-- После стадии «Цена ТКП» менеджер получает «Сформировать ТКП»: сумма без НДС
-- уходит в основной лид после формирования ТКП. Согласование, отправка
-- и решение заказчика тоже остаются обычными заданиями смежного разбора.
-- Сущности, поля и стадии ищутся по именам, без литералов id стенда.

create or replace function public.related_leads_task_is_self_approval(
  p_record_id text,
  p_task_name text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_name text := public.related_leads_norm(p_task_name);
begin
  if not public.related_leads_tkp_is_related(p_record_id) then
    return false;
  end if;
  if v_name like '%переход%' then
    return false;
  end if;
  return v_name like '%проверить и утвердить итоговый расчет%'
    or v_name like '%согласовать итоговый расчет%';
end;
$$;

grant execute on function public.related_leads_task_is_self_approval(text, text) to authenticated, service_role;

do $spawn_price_tasks$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_status jsonb;
  v_price text;
  v_tmpl public.automation_task_templates%rowtype;
  v_process_id text;
  v_trigger_field text;
  v_tkp public.entity_records%rowtype;
begin
  if v_tkp_entity is null then
    return;
  end if;

  v_status := public.related_leads_field(v_tkp_entity, 'Статус', 'list');
  v_price := public.related_leads_option_id(v_status, 'Цена ТКП');
  if v_status is null or v_price is null then
    return;
  end if;

  select t.*
    into v_tmpl
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp_entity
    and coalesce(p.enabled, true)
    and coalesce(t.enabled, true)
    and public.related_leads_norm(t.name) = public.related_leads_norm('Сформировать ТКП')
    and t.trigger_option_id = v_price
  order by t.updated_at desc nulls last, t.id
  limit 1;

  if v_tmpl.id is null then
    return;
  end if;

  select s.process_id, p.trigger_field_id
    into v_process_id, v_trigger_field
  from public.automation_scenarios s
  join public.automation_processes p on p.id = s.process_id
  where s.id = v_tmpl.scenario_id;

  if v_process_id is null or coalesce(v_trigger_field, '') = '' then
    return;
  end if;

  for v_tkp in
    select r.*
    from public.entity_records r
    where r.entity_id = v_tkp_entity
      and public.related_leads_tkp_is_related(r.id)
      and coalesce(r.field_values ->> (v_status ->> 'id'), '') = v_price
      and public.related_leads_labor_fill_done(r.id)
  loop
    if exists (
      select 1
      from public.automation_tasks t
      where t.record_id = v_tkp.id
        and t.template_id = v_tmpl.id
        and t.status in ('pending', 'returned', 'completed')
    ) then
      continue;
    end if;

    perform public.automation_spawn_template_for_record(
      v_tmpl,
      v_process_id,
      v_tkp_entity,
      v_tkp.id,
      v_trigger_field,
      v_price,
      v_tkp.field_values,
      v_tkp.field_values,
      null
    );
  end loop;
end;
$spawn_price_tasks$;
