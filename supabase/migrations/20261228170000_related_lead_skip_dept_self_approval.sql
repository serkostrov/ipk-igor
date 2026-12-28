-- Смежный лид: ГИ сам заполняет расчёт отдела и не утверждает его себе повторно.
-- Общий срок выполнения работ остаётся на задании «Заполнить разбор ТКП».
-- Сущности и поля ищутся по именам, без литералов id стенда.

create or replace function public.related_leads_approve_own_calculations(p_tkp_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_status_field jsonb;
  v_approved text;
  v_link text;
  v_row public.entity_records%rowtype;
  v_label text;
begin
  if not public.related_leads_tkp_is_related(p_tkp_id) then
    return;
  end if;
  if v_bind ->> 'entityId' is null then
    return;
  end if;
  v_status_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Статус', 'list');
  v_approved := public.deptcalc_status_option_id('утвержден');
  if v_status_field is null or v_approved is null then
    return;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    for v_row in
      select *
      from public.entity_records r
      where r.entity_id = v_bind ->> 'entityId'
        and p_tkp_id = any (public.er_relation_ids(r.field_values ->> v_link))
    loop
      if public.deptcalc_calc_is_gip(v_row) then
        continue;
      end if;
      v_label := public.related_leads_norm(
        public.related_leads_list_label(
          v_status_field,
          v_row.field_values ->> (v_status_field ->> 'id')
        )
      );
      if v_label in ('', 'новый', 'на утверждении гипом', 'на утверждении ги', 'утвержден') then
        if coalesce(v_row.field_values ->> (v_status_field ->> 'id'), '') is distinct from v_approved then
          update public.entity_records
          set field_values = field_values || jsonb_build_object(v_status_field ->> 'id', v_approved),
              updated_at = now()
          where id = v_row.id;
        end if;
      end if;
    end loop;
  end loop;
end;
$$;

create or replace function public.related_leads_cancel_dept_self_approval(p_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.related_leads_tkp_is_related(p_record_id) then
    return;
  end if;

  update public.automation_tasks t
  set status = 'cancelled',
      updated_at = now()
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and public.related_leads_norm(t.name) like '%согласовать расчет отдела%';

  delete from public.notifications n
  where n.task_id in (
    select t.id
    from public.automation_tasks t
    where t.record_id = p_record_id
      and t.status = 'cancelled'
      and public.related_leads_norm(t.name) like '%согласовать расчет отдела%'
  );
end;
$$;

create or replace function public.related_leads_labor_fill_done(p_tkp_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_id
      and t.status in ('pending', 'returned')
      and public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
      and public.related_leads_norm(t.name) not like '%гипа%'
  )
  and exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_id
      and t.status = 'completed'
      and public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
      and public.related_leads_norm(t.name) not like '%гипа%'
  );
$$;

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

create or replace function public.deptcalc_spawn_gip_approval(
  p_tkp_record_id text,
  p_calc_record_id text,
  p_gip_user_id text,
  p_title text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_calc public.entity_records%rowtype;
  v_rec public.entity_records%rowtype;
  v_tmpl public.automation_task_templates%rowtype;
  v_process public.automation_processes%rowtype;
  v_marker text;
  v_existing text;
  v_task_id text;
  v_name text;
  v_snapshot jsonb;
  v_link text;
  v_linked boolean := false;
  v_status_field jsonb;
  v_approved text;
begin
  if nullif(btrim(coalesce(p_tkp_record_id, '')), '') is null
     or nullif(btrim(coalesce(p_calc_record_id, '')), '') is null then
    raise exception 'Не заданы запись разбора, расчёт отдела или ГИП';
  end if;
  if not public.related_leads_tkp_is_related(p_tkp_record_id)
     and nullif(btrim(coalesce(p_gip_user_id, '')), '') is null then
    raise exception 'Не заданы запись разбора, расчёт отдела или ГИП';
  end if;

  select * into v_calc
  from public.entity_records
  where id = p_calc_record_id
    and entity_id = v_bind ->> 'entityId';
  if v_calc.id is null then
    raise exception 'Расчёт отдела не найден';
  end if;
  if public.deptcalc_calc_is_gip(v_calc) then
    return null;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    if p_tkp_record_id = any (public.er_relation_ids(v_calc.field_values ->> v_link)) then
      v_linked := true;
    end if;
  end loop;
  if not v_linked then
    raise exception 'Расчёт отдела не относится к этому разбору ТКП';
  end if;

  if public.related_leads_tkp_is_related(p_tkp_record_id) then
    v_status_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Статус', 'list');
    v_approved := public.deptcalc_status_option_id('утвержден');
    if v_status_field is not null and v_approved is not null then
      update public.entity_records
      set field_values = field_values || jsonb_build_object(v_status_field ->> 'id', v_approved),
          updated_at = now()
      where id = p_calc_record_id;
    end if;
    perform public.related_leads_cancel_dept_self_approval(p_tkp_record_id);
    perform public.deptcalc_try_advance_after_approvals(p_tkp_record_id);
    perform public.related_leads_finish_after_labor(p_tkp_record_id);
    return null;
  end if;

  v_tmpl := public.deptcalc_approval_template();
  if v_tmpl.id is null then
    raise exception 'Не найден шаблон «Согласовать расчет отдела»';
  end if;

  v_marker := '[dept-calc:' || p_calc_record_id || ']';
  select t.id into v_existing
  from public.automation_tasks t
  where t.record_id = p_tkp_record_id
    and t.template_id = v_tmpl.id
    and t.status in ('pending', 'returned')
    and position(v_marker in coalesce(t.description, '')) > 0
  limit 1;
  if v_existing is not null then
    return v_existing;
  end if;

  select * into v_rec from public.entity_records where id = p_tkp_record_id;
  if v_rec.id is null then
    raise exception 'Разбор ТКП не найден';
  end if;

  select p.* into v_process
  from public.automation_processes p
  join public.automation_scenarios s on s.process_id = p.id
  where s.id = v_tmpl.scenario_id
  limit 1;

  v_name := v_tmpl.name;
  if nullif(btrim(coalesce(p_title, '')), '') is not null then
    v_name := v_tmpl.name || ': ' || btrim(p_title);
  end if;

  v_snapshot := jsonb_build_object(
    'id', v_tmpl.id,
    'scenarioId', v_tmpl.scenario_id,
    'name', v_tmpl.name,
    'nameTemplate', v_tmpl.name_template,
    'description', v_marker,
    'triggerOptionId', v_tmpl.trigger_option_id,
    'stepOrder', v_tmpl.step_order,
    'isBlocking', v_tmpl.is_blocking,
    'enabled', coalesce(v_tmpl.enabled, true),
    'kind', v_tmpl.kind,
    'launchPhase', coalesce(nullif(v_tmpl.launch_phase, ''), 'onEnter'),
    'launchConditions', v_tmpl.launch_conditions,
    'assignee', v_tmpl.assignee,
    'watchers', v_tmpl.watchers,
    'outcomes', v_tmpl.outcomes,
    'sla', v_tmpl.sla,
    'materials', v_tmpl.materials,
    'fieldAccess', coalesce(v_tmpl.field_access, '{}'::jsonb),
    'actions', coalesce(v_tmpl.actions, '[]'::jsonb),
    'viewFieldsPlacement', coalesce(nullif(v_tmpl.view_fields_placement, ''), 'afterSelect')
  );

  v_task_id := 'atask-' || gen_random_uuid()::text;
  insert into public.automation_tasks (
    id, process_id, scenario_id, template_id,
    entity_id, record_id, trigger_field_id, trigger_option_id,
    assignee_user_id, status, is_blocking, step_order,
    name, description, config, due_at, outcome_id
  ) values (
    v_task_id,
    v_process.id,
    v_tmpl.scenario_id,
    v_tmpl.id,
    v_tkp ->> 'entityId',
    p_tkp_record_id,
    v_process.trigger_field_id,
    v_tmpl.trigger_option_id,
    p_gip_user_id,
    'pending',
    false,
    v_tmpl.step_order,
    v_name,
    v_marker,
    v_snapshot,
    null,
    null
  );

  begin
    perform public.automation_notify_from_rules(
      v_tmpl.id,
      'assigned',
      coalesce(v_rec.field_values, '{}'::jsonb),
      coalesce(v_rec.field_values, '{}'::jsonb),
      p_gip_user_id,
      'Назначена задача',
      'Назначена задача: ' || v_name,
      v_tkp ->> 'entityId',
      p_tkp_record_id,
      v_task_id,
      p_gip_user_id
    );
  exception when others then
    raise warning 'deptcalc approval notify failed: %', sqlerrm;
  end;

  return v_task_id;
end;
$$;

create or replace function public.related_leads_on_self_approval_task()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status not in ('pending', 'returned') then
    return new;
  end if;

  if public.related_leads_tkp_is_related(new.record_id)
     and public.related_leads_norm(new.name) like '%согласовать расчет отдела%' then
    update public.automation_tasks
    set status = 'cancelled',
        updated_at = now()
    where id = new.id
      and status in ('pending', 'returned');
    delete from public.notifications
    where task_id = new.id;
    perform public.related_leads_finish_after_labor(new.record_id);
    return new;
  end if;

  if not public.related_leads_task_is_self_approval(new.record_id, new.name) then
    if public.related_leads_tkp_is_related(new.record_id) then
      perform public.related_leads_finish_after_labor(new.record_id);
    end if;
    return new;
  end if;

  update public.automation_tasks
  set status = 'cancelled',
      updated_at = now()
  where id = new.id
    and status in ('pending', 'returned');
  delete from public.notifications
  where task_id = new.id;
  perform public.related_leads_finish_after_labor(new.record_id);
  return new;
end;
$$;

create or replace function public.related_leads_on_self_approval_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.automation_tasks%rowtype;
begin
  if new.task_id is null then
    return new;
  end if;
  select * into v_task
  from public.automation_tasks
  where id = new.task_id;
  if not found then
    return new;
  end if;
  if public.related_leads_task_is_self_approval(v_task.record_id, v_task.name) then
    return null;
  end if;
  if public.related_leads_tkp_is_related(v_task.record_id)
     and public.related_leads_norm(v_task.name) like '%согласовать расчет отдела%' then
    return null;
  end if;
  return new;
end;
$$;

create or replace function public.related_leads_on_labor_task_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from 'completed' then
    return new;
  end if;
  if public.related_leads_norm(new.name) not like '%заполнить разбор ткп%'
     or public.related_leads_norm(new.name) like '%гипа%' then
    return new;
  end if;
  if public.related_leads_tkp_is_related(new.record_id) then
    perform public.related_leads_finish_after_labor(new.record_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_related_leads_on_labor_task_update on public.automation_tasks;
create trigger trg_related_leads_on_labor_task_update
  after update of status on public.automation_tasks
  for each row
  execute function public.related_leads_on_labor_task_update();

do $backfill$
declare
  v_tkp record;
begin
  for v_tkp in
    select r.id
    from public.entity_records r
    where r.entity_id = public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП'])
      and public.related_leads_tkp_is_related(r.id)
  loop
    perform public.related_leads_finish_after_labor(v_tkp.id);
  end loop;
end;
$backfill$;

grant execute on function public.related_leads_approve_own_calculations(text) to authenticated, service_role;
grant execute on function public.related_leads_cancel_dept_self_approval(text) to authenticated, service_role;
grant execute on function public.related_leads_labor_fill_done(text) to authenticated, service_role;
grant execute on function public.related_leads_finish_after_labor(text) to authenticated, service_role;
grant execute on function public.deptcalc_spawn_gip_approval(text, text, text, text) to authenticated, service_role;
