-- После «Заполнить разбор ТКП» ГИП должен получить согласование расчёта.
-- Клиентский хук искал строки отдела в браузере и при пустом списке
-- молча выходил: статус оставался пустым, «Переход к расчёту ГИПа»
-- не стартовал, активных заданий не оставалось.
-- Выпуск идёт на сервере в момент закрытия задания отдела и забирает
-- все уже сданные расчёты, в том числе отделы, которые завершили работу
-- до появления согласования. Уже закрытые разборы эта миграция не трогает.
-- Сущности, поля и шаблоны ищутся по именам, без литералов id стенда.

create or replace function public.deptcalc_fill_template()
returns public.automation_task_templates
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tmpl public.automation_task_templates%rowtype;
  v_tkp text := public.tkp_resolve_bindings() ->> 'entityId';
begin
  select t.* into v_tmpl
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_tkp
    and public.deptcalc_norm(t.name) like '%заполнить разбор ткп%'
    and public.deptcalc_norm(t.name) not like '%гипа%'
  order by t.created_at
  limit 1;
  return v_tmpl;
end;
$$;

create or replace function public.deptcalc_calc_department_id(p_calc public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_dept_field jsonb;
begin
  v_dept_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Отдел', 'relation');
  if v_dept_field is null then
    return null;
  end if;
  return (public.er_relation_ids(p_calc.field_values ->> (v_dept_field ->> 'id')))[1];
end;
$$;

create or replace function public.deptcalc_calc_department_title(p_calc public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_name_field jsonb;
  v_dept_id text := public.deptcalc_calc_department_id(p_calc);
  v_title text;
begin
  if v_dept_id is null then
    return null;
  end if;
  v_name_field := public.deptcalc_field_by_name(v_bind ->> 'departmentsEntityId', 'Название', 'text');
  if v_name_field is null then
    return null;
  end if;
  select nullif(btrim(d.field_values ->> (v_name_field ->> 'id')), '')
    into v_title
  from public.entity_records d
  where d.id = v_dept_id
    and d.entity_id = v_bind ->> 'departmentsEntityId';
  return v_title;
end;
$$;

create or replace function public.deptcalc_calc_assignee_ids(p_calc public.entity_records)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_ids text[];
  v_dept_id text;
  v_manager_field jsonb;
begin
  v_ids := public.er_relation_ids(
    p_calc.field_values ->> (v_bind ->> 'managerFieldId')
  );
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    v_ids := public.er_relation_ids(
      p_calc.field_values ->> (v_bind ->> 'performerFieldId')
    );
  end if;
  if coalesce(array_length(v_ids, 1), 0) > 0 then
    return v_ids;
  end if;

  v_dept_id := public.deptcalc_calc_department_id(p_calc);
  v_manager_field := public.deptcalc_field_by_name(
    v_bind ->> 'departmentsEntityId',
    'Руководитель',
    'relation'
  );
  if v_dept_id is null or v_manager_field is null then
    return array[]::text[];
  end if;
  select public.er_relation_ids(d.field_values ->> (v_manager_field ->> 'id'))
    into v_ids
  from public.entity_records d
  where d.id = v_dept_id
    and d.entity_id = v_bind ->> 'departmentsEntityId';
  return coalesce(v_ids, array[]::text[]);
end;
$$;

create or replace function public.deptcalc_user_fill_submitted(
  p_tkp_record_id text,
  p_user_ids text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fill public.automation_task_templates%rowtype;
begin
  if p_tkp_record_id is null or coalesce(array_length(p_user_ids, 1), 0) = 0 then
    return false;
  end if;
  v_fill := public.deptcalc_fill_template();
  if v_fill.id is null then
    return false;
  end if;
  if exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.template_id = v_fill.id
      and t.status = 'pending'
      and t.assignee_user_id = any (p_user_ids)
  ) then
    return false;
  end if;
  return exists (
    select 1
    from public.automation_tasks t
    where t.record_id = p_tkp_record_id
      and t.template_id = v_fill.id
      and t.status = 'completed'
      and t.assignee_user_id = any (p_user_ids)
  );
end;
$$;

create or replace function public.deptcalc_release_gip_after_dept_fill(p_tkp_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_tkp jsonb := public.tkp_resolve_bindings();
  v_rec public.entity_records%rowtype;
  v_stage_field text := v_tkp ->> 'stageFieldId';
  v_stage text;
  v_stage_name text;
  v_status_field jsonb;
  v_awaiting text;
  v_approved text;
  v_gip text;
  v_link text;
  v_row public.entity_records%rowtype;
  v_users text[];
  v_status text;
  v_dept_id text;
  v_foreign text[] := array[]::text[];
  v_related boolean := false;
  v_seen text[] := array[]::text[];
  v_approval public.automation_task_templates%rowtype;
begin
  if nullif(btrim(coalesce(p_tkp_record_id, '')), '') is null then
    return;
  end if;
  if v_bind ->> 'entityId' is null or v_tkp ->> 'entityId' is null then
    return;
  end if;

  select * into v_rec
  from public.entity_records
  where id = p_tkp_record_id
    and entity_id = v_tkp ->> 'entityId';
  if v_rec.id is null then
    return;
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
    return;
  end if;

  begin
    v_related := public.related_leads_tkp_is_related(p_tkp_record_id);
  exception
    when undefined_function then
      v_related := false;
  end;

  begin
    v_foreign := coalesce(
      public.related_leads_foreign_department_ids(p_tkp_record_id),
      array[]::text[]
    );
  exception
    when undefined_function then
      v_foreign := array[]::text[];
  end;

  v_status_field := public.deptcalc_field_by_name(v_bind ->> 'entityId', 'Статус', 'list');
  v_awaiting := public.deptcalc_status_option_id('на утверждении ГИПом');
  v_approved := public.deptcalc_status_option_id('утвержден');
  if v_status_field is null or v_awaiting is null or v_approved is null then
    raise exception 'На расчёте отдела нет статуса согласования';
  end if;

  if not v_related then
    v_gip := (public.automation_trigger_gip_user_ids(p_tkp_record_id, '{}'::jsonb))[1];
    if nullif(btrim(coalesce(v_gip, '')), '') is null then
      raise exception 'Не найден ГИП лида — некому отправить расчёт на утверждение';
    end if;
    v_approval := public.deptcalc_approval_template();
    if v_approval.id is null then
      raise exception 'Не найден шаблон «Согласовать расчет отдела»';
    end if;
  end if;

  for v_link in
    select jsonb_array_elements_text(coalesce(v_bind -> 'parentLinkFieldIds', '[]'::jsonb))
  loop
    for v_row in
      select *
      from public.entity_records r
      where r.entity_id = v_bind ->> 'entityId'
        and p_tkp_record_id = any (public.er_relation_ids(r.field_values ->> v_link))
    loop
      if v_row.id = any (v_seen) then
        continue;
      end if;
      v_seen := array_append(v_seen, v_row.id);

      if public.deptcalc_calc_is_gip(v_row) then
        continue;
      end if;

      v_dept_id := public.deptcalc_calc_department_id(v_row);
      if v_dept_id is not null and v_dept_id = any (v_foreign) then
        continue;
      end if;

      v_users := public.deptcalc_calc_assignee_ids(v_row);
      if not public.deptcalc_user_fill_submitted(p_tkp_record_id, v_users) then
        continue;
      end if;

      v_status := coalesce(
        v_row.field_values ->> (v_status_field ->> 'id'),
        ''
      );
      if v_status = v_approved then
        continue;
      end if;

      if not v_related and v_status is distinct from v_awaiting then
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_status_field ->> 'id', v_awaiting),
            updated_at = now()
        where id = v_row.id;
      end if;

      perform public.deptcalc_spawn_gip_approval(
        p_tkp_record_id,
        v_row.id,
        v_gip,
        public.deptcalc_calc_department_title(v_row)
      );
    end loop;
  end loop;

  perform public.deptcalc_try_advance_after_approvals(p_tkp_record_id);
end;
$$;

create or replace function public.deptcalc_on_dept_fill_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fill public.automation_task_templates%rowtype;
  v_name text := public.deptcalc_norm(coalesce(new.name, ''));
  v_tkp text := public.tkp_resolve_bindings() ->> 'entityId';
begin
  if new.status is distinct from 'completed' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status is not distinct from 'completed' then
    return new;
  end if;
  if v_tkp is null or new.entity_id is distinct from v_tkp then
    return new;
  end if;

  v_fill := public.deptcalc_fill_template();
  if v_fill.id is not null and new.template_id is not distinct from v_fill.id then
    perform public.deptcalc_release_gip_after_dept_fill(new.record_id);
    return new;
  end if;
  if v_name like '%заполнить разбор ткп%' and v_name not like '%гипа%' then
    perform public.deptcalc_release_gip_after_dept_fill(new.record_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_deptcalc_on_dept_fill_completed on public.automation_tasks;
create trigger trg_deptcalc_on_dept_fill_completed
  after update of status on public.automation_tasks
  for each row
  execute function public.deptcalc_on_dept_fill_completed();

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.deptcalc_fill_template()',
    'public.deptcalc_calc_department_id(public.entity_records)',
    'public.deptcalc_calc_department_title(public.entity_records)',
    'public.deptcalc_calc_assignee_ids(public.entity_records)',
    'public.deptcalc_user_fill_submitted(text, text[])',
    'public.deptcalc_release_gip_after_dept_fill(text)',
    'public.deptcalc_on_dept_fill_completed()'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.deptcalc_release_gip_after_dept_fill(text) to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.deptcalc_release_gip_after_dept_fill(text) to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';
