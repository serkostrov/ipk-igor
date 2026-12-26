-- Уже выпущенные задания на трудозатраты отдела другого юрлица
-- на основном лиде снимаются: сумма придёт из связанного лида.

do $cancel_foreign_fill$
declare
  v_task record;
  v_tkp_id text;
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_calc record;
  v_status jsonb;
  v_approved text;
  v_seen text[] := array[]::text[];
begin
  v_status := public.related_leads_field(v_bind ->> 'entityId', 'Статус', 'list');
  v_approved := public.related_leads_option_id_by_name(v_status, 'утвержден');

  for v_calc in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_bind ->> 'entityId'
  loop
    if public.related_leads_calc_is_foreign_on_parent(v_calc.id) then
      if v_approved is not null and v_status is not null then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_status ->> 'id', v_approved),
            updated_at = now()
        where id = v_calc.id
          and coalesce(field_values ->> (v_status ->> 'id'), '') is distinct from v_approved;
      end if;
    end if;
  end loop;

  for v_task in
    select t.id, t.record_id, t.assignee_user_id, t.template_id, t.name
    from public.automation_tasks t
    where t.status in ('pending', 'returned')
      and public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
      and public.related_leads_norm(t.name) not like '%гипа%'
  loop
    if not exists (
      select 1
      from public.entity_records c
      where c.entity_id = v_bind ->> 'entityId'
        and v_task.record_id = any (
          public.er_relation_ids(coalesce(c.field_values ->> (
            select value
            from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
            limit 1
          ), ''))
        )
        and public.related_leads_calc_is_foreign_on_parent(c.id)
        and v_task.assignee_user_id = any (
          public.er_relation_ids(coalesce(c.field_values ->> (v_bind ->> 'managerFieldId'), ''))
        )
    ) then
      continue;
    end if;

    -- Тот же человек ещё заполняет свой отдел на этом разборе — задание оставляем.
    if exists (
      select 1
      from public.entity_records c
      where c.entity_id = v_bind ->> 'entityId'
        and v_task.record_id = any (
          public.er_relation_ids(coalesce(c.field_values ->> (
            select value
            from jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
            limit 1
          ), ''))
        )
        and not public.related_leads_calc_is_foreign_on_parent(c.id)
        and not public.automation_record_looks_like_gip(c.id, c.field_values)
        and v_task.assignee_user_id = any (
          public.er_relation_ids(coalesce(c.field_values ->> (v_bind ->> 'managerFieldId'), ''))
        )
    ) then
      continue;
    end if;

    update public.automation_tasks
    set status = 'cancelled',
        updated_at = now()
    where id = v_task.id;

    if not (v_task.record_id = any (v_seen)) then
      v_seen := v_seen || v_task.record_id;
    end if;
  end loop;

  foreach v_tkp_id in array v_seen
  loop
    perform public.deptcalc_try_advance_after_approvals(v_tkp_id);
  end loop;
end;
$cancel_foreign_fill$;
