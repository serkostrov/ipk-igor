-- Задание, к которому уже приступили, при пересчёте снимается с цикла
-- с понятным статусом ТЗ, даже если у него уже было описание.

create or replace function public.tkp_recalc_cancel_cycle_tasks(
  p_lead_id text,
  p_review_id text,
  p_protocol_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_task public.automation_tasks;
  v_annulled text[] := array[]::text[];
  v_released text[] := array[]::text[];
  v_started boolean;
  v_ids text[];
begin
  select coalesce(array_agg(r.id), array[]::text[]) into v_ids
  from public.entity_records r
  where r.id in (p_lead_id, p_review_id, p_protocol_id)
     or (
       r.entity_id = v_cfg ->> 'deptCalcEntityId'
       and p_review_id = any (
         public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
       )
     );

  for v_task in
    select t.*
    from public.automation_tasks t
    where t.status in ('pending', 'returned')
      and t.record_id = any (v_ids)
  loop
    v_started := public.tkp_recalc_task_started(v_task);
    update public.automation_tasks
    set status = 'cancelled',
        description = case
          when v_started then 'Снято с текущего цикла в связи с пересчетом'
          else 'Аннулировано в связи с пересчетом'
        end,
        updated_at = now()
    where id = v_task.id;
    if v_started then
      v_released := v_released || v_task.id;
    else
      v_annulled := v_annulled || v_task.id;
    end if;
  end loop;

  return jsonb_build_object(
    'annulledTaskIds', to_jsonb(v_annulled),
    'releasedTaskIds', to_jsonb(v_released)
  );
end;
$$;

revoke all on function public.tkp_recalc_cancel_cycle_tasks(text, text, text) from public;
grant execute on function public.tkp_recalc_cancel_cycle_tasks(text, text, text) to authenticated;
