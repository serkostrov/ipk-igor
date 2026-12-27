-- После возврата исходное «Заполнить разбор ТКП» остаётся returned,
-- а отдел сдаёт расчёт повторно новым заданием. Returned не должен
-- держать переход к расчёту ГИПа: открытым считается только pending.

create or replace function public.deptcalc_try_advance_after_approvals(
  p_tkp_record_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_rec public.entity_records%rowtype;
  v_stage_field text := v_tkp ->> 'stageFieldId';
  v_stage text;
  v_stage_name text;
  v_fill public.automation_task_templates%rowtype;
  v_approval public.automation_task_templates%rowtype;
  v_silent public.automation_task_templates%rowtype;
  v_process public.automation_processes%rowtype;
  v_pending boolean;
begin
  if not public.deptcalc_tkp_departments_approved(p_tkp_record_id) then
    return null;
  end if;

  select * into v_rec from public.entity_records where id = p_tkp_record_id;
  if v_rec.id is null then
    return null;
  end if;

  v_stage := coalesce(
    (public.automation_field_ids(v_rec.field_values ->> v_stage_field))[1],
    nullif(v_rec.field_values ->> v_stage_field, ''),
    ''
  );
  select o ->> 'name' into v_stage_name
  from public.entities e,
    jsonb_array_elements(e.definition -> 'fields') f,
    jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = v_tkp ->> 'entityId'
    and f ->> 'id' = v_stage_field
    and o ->> 'id' = v_stage
  limit 1;
  if public.deptcalc_norm(coalesce(v_stage_name, '')) not like '%заполнении отделами%' then
    return null;
  end if;

  v_approval := public.deptcalc_approval_template();
  v_silent := public.deptcalc_silent_gip_template();
  if v_silent.id is null then
    return null;
  end if;

  select t.* into v_fill
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp ->> 'entityId'
    and public.deptcalc_norm(t.name) like '%заполнить разбор ткп%'
  order by t.created_at
  limit 1;

  select exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.status = 'pending'
      and (
        (v_fill.id is not null and t.template_id = v_fill.id)
        or (v_approval.id is not null and t.template_id = v_approval.id)
      )
  ) into v_pending;
  if v_pending then
    return null;
  end if;

  select exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.template_id = v_silent.id
      and t.status in ('pending', 'returned', 'completed')
  ) into v_pending;
  if v_pending then
    return null;
  end if;

  select p.* into v_process
  from public.automation_processes p
  where p.id = (
    select s.process_id from public.automation_scenarios s where s.id = v_silent.scenario_id
  );

  return public.automation_spawn_template_for_record(
    v_silent,
    v_process.id,
    v_tkp ->> 'entityId',
    p_tkp_record_id,
    v_process.trigger_field_id,
    v_silent.trigger_option_id,
    coalesce(v_rec.field_values, '{}'::jsonb),
    coalesce(v_rec.field_values, '{}'::jsonb),
    null
  );
end;
$$;

revoke all on function public.deptcalc_try_advance_after_approvals(text) from public;
grant execute on function public.deptcalc_try_advance_after_approvals(text) to authenticated;
