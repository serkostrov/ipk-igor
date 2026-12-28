-- Один проход завершения смежного разбора: параллельные вызовы не должны
-- повторно ставить уже отменённые задания утверждения.

create or replace function public.related_leads_finish_after_labor(p_tkp_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_status jsonb;
  v_price text;
  v_status_now text;
begin
  if coalesce(p_tkp_id, '') = '' then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('related_leads_finish:' || p_tkp_id));

  if current_setting('related_leads.finishing', true) = '1' then
    return;
  end if;
  if not public.related_leads_tkp_is_related(p_tkp_id) then
    return;
  end if;

  v_lead := public.related_leads_record_lead(p_tkp_id);
  if v_lead.id is null then
    return;
  end if;

  perform public.related_leads_cancel_self_approval(p_tkp_id);

  if not public.related_leads_labor_fill_done(p_tkp_id) then
    return;
  end if;

  perform set_config('related_leads.finishing', '1', true);
  perform public.related_leads_approve_own_calculations(p_tkp_id);
  perform public.related_leads_cancel_dept_self_approval(p_tkp_id);
  perform public.deptcalc_try_advance_after_approvals(p_tkp_id);
  perform public.related_leads_cancel_self_approval(p_tkp_id);

  v_status := public.related_leads_field(v_tkp_entity, 'Статус', 'list');
  v_price := public.related_leads_option_id(v_status, 'Цена ТКП');
  select coalesce(field_values ->> (v_status ->> 'id'), '')
    into v_status_now
  from public.entity_records
  where id = p_tkp_id;

  if v_price is not null
     and v_status_now in (
       public.related_leads_option_id(v_status, 'На заполнении ГИПа'),
       public.related_leads_option_id(v_status, 'На согласовании ГИ')
     ) then
    update public.entity_records
    set field_values = field_values || jsonb_build_object(v_status ->> 'id', v_price),
        updated_at = now()
    where id = p_tkp_id;
  end if;

  perform public.related_leads_cancel_self_approval(p_tkp_id);
  perform set_config('related_leads.finishing', '0', true);
exception when others then
  perform set_config('related_leads.finishing', '0', true);
  raise;
end;
$$;

grant execute on function public.related_leads_finish_after_labor(text) to authenticated, service_role;
