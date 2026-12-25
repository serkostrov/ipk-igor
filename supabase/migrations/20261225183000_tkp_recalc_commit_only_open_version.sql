-- Обычный выбор отделов не относится к пересчёту.
-- Триггер завершения задания вызывал tkp_recalc_commit_departments
-- для любого разбора с заполненным «Стадия/отделы» и падал,
-- если у разбора нет открытой версии расчёта.

create or replace function public.tkp_recalc_on_task_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_name text;
  v_lead_id text;
  v_gip text;
  v_groups text;
begin
  if new.status is distinct from 'completed' or old.status = 'completed' then
    return new;
  end if;
  if to_regclass('public.tkp_calc_versions') is null then
    return new;
  end if;
  v_name := public.tkp_recalc_norm(new.name);

  if new.entity_id = (v_cfg ->> 'leadEntityId')
    and v_name like '%назначить гипа на пересчет%'
  then
    select (public.tkp_recalc_ids(
      r.field_values ->> (v_cfg ->> 'leadGipFieldId')
    ))[1]
    into v_gip
    from public.entity_records r
    where r.id = new.record_id;
    if v_gip is not null then
      perform public.tkp_recalc_assign_gip(new.record_id, v_gip);
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'protocolEntityId')
    and v_name like '%протокол%'
    and v_name like '%версия%'
  then
    select (public.tkp_recalc_ids(
      r.field_values ->> (v_cfg ->> 'protocolLeadFieldId')
    ))[1]
    into v_lead_id
    from public.entity_records r
    where r.id = new.record_id;
    if v_lead_id is not null
      and exists (
        select 1
        from public.tkp_calc_versions v
        where v.lead_id = v_lead_id
          and v.status = 'in_progress'
          and v.protocol_id = new.record_id
      )
    then
      perform public.tkp_recalc_create_review(v_lead_id);
      perform public.tkp_recalc_cancel_standard_recalc_tasks(
        (select review_id from public.tkp_calc_versions
         where lead_id = v_lead_id and protocol_id = new.record_id
         limit 1)
      );
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'tkpEntityId')
    and v_name like '%выбрать%'
    and v_name like '%отдел%'
  then
    select r.field_values ->> (v_cfg ->> 'tkpGroupsFieldId')
    into v_groups
    from public.entity_records r
    where r.id = new.record_id;
    if public.tkp_recalc_groups_filled(v_groups)
      and exists (
        select 1
        from public.tkp_calc_versions v
        where v.review_id = new.record_id
          and v.status in ('in_progress', 'current')
      )
    then
      perform public.tkp_recalc_commit_departments(new.record_id);
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'deptCalcEntityId')
    and (
      v_name like '%версия%'
      or v_name = public.tkp_recalc_norm('Заполнить разбор ТКП')
    )
  then
    select v.id, v.lead_id
    into v_gip, v_lead_id
    from public.entity_records r
    join public.tkp_calc_versions v
      on v.review_id = (public.tkp_recalc_ids(
        r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId')
      ))[1]
    where r.id = new.record_id
    limit 1;
    if v_gip is not null then
      perform public.tkp_recalc_add_event(
        v_gip,
        v_lead_id,
        'calc_completed',
        jsonb_build_object(
          'taskId', new.id,
          'calcId', new.record_id,
          'assigneeUserId', new.assignee_user_id
        )
      );
    end if;
  end if;

  return new;
end;
$$;
