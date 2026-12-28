-- Смежный лид: ГИ сам вносит трудозатраты, повторно утверждать свой расчёт не нужно.
-- Общий срок выполнения работ проверяется на задании «Заполнить разбор ТКП».
-- Сущности и поля ищутся по именам, без литералов id стенда.

create or replace function public.related_leads_record_lead(p_record_id text)
returns public.entity_records
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_record public.entity_records%rowtype;
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_link jsonb;
  v_lead_id text;
  v_lead public.entity_records%rowtype;
begin
  if coalesce(p_record_id, '') = '' or v_lead_entity is null then
    return v_lead;
  end if;

  select * into v_record
  from public.entity_records
  where id = p_record_id;
  if not found then
    return v_lead;
  end if;
  if v_record.entity_id = v_lead_entity then
    return v_record;
  end if;
  if v_tkp_entity is null or v_record.entity_id is distinct from v_tkp_entity then
    return v_lead;
  end if;

  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_lead_link is null then
    return v_lead;
  end if;
  v_lead_id := (public.er_relation_ids(v_record.field_values ->> (v_lead_link ->> 'id')))[1];
  if coalesce(v_lead_id, '') = '' then
    return v_lead;
  end if;
  select * into v_lead
  from public.entity_records
  where id = v_lead_id and entity_id = v_lead_entity;
  return v_lead;
end;
$$;

create or replace function public.related_leads_tkp_is_related(p_record_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead public.entity_records%rowtype;
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
begin
  if v_tkp_entity is null or coalesce(p_record_id, '') = '' then
    return false;
  end if;
  if not exists (
    select 1 from public.entity_records
    where id = p_record_id and entity_id = v_tkp_entity
  ) then
    return false;
  end if;
  v_lead := public.related_leads_record_lead(p_record_id);
  return v_lead.id is not null and public.related_leads_lead_is_related(v_lead);
end;
$$;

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
    or v_name like '%согласовать итоговый расчет%'
    or v_name like '%сформировать ткп%'
    or v_name like '%согласовать ткп%'
    or v_name like '%зафиксировать отправку%'
    or v_name like '%решение заказчика%';
end;
$$;

create or replace function public.related_leads_cancel_self_approval(p_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.automation_tasks t
  set status = 'cancelled',
      updated_at = now()
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and public.related_leads_task_is_self_approval(t.record_id, t.name);

  delete from public.notifications n
  where n.task_id in (
    select t.id
    from public.automation_tasks t
    where t.record_id = p_record_id
      and t.status = 'cancelled'
      and public.related_leads_task_is_self_approval(t.record_id, t.name)
  );
end;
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
  if not public.related_leads_child_departments_calculated(v_lead.id)
     or exists (
       select 1
       from public.automation_tasks t
       where t.record_id = p_tkp_id
         and t.status in ('pending', 'returned')
         and (
           public.related_leads_norm(t.name) like '%заполнить разбор ткп%'
           or public.related_leads_norm(t.name) like '%согласовать расчет отдела%'
         )
         and public.related_leads_norm(t.name) not like '%гипа%'
     ) then
    perform public.related_leads_cancel_self_approval(p_tkp_id);
    return;
  end if;

  perform set_config('related_leads.finishing', '1', true);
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
  return new;
end;
$$;

create or replace function public.related_leads_on_related_tkp_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
begin
  if current_setting('related_leads.finishing', true) = '1' then
    return new;
  end if;
  if v_tkp_entity is null or new.entity_id is distinct from v_tkp_entity then
    return new;
  end if;
  perform public.related_leads_finish_after_labor(new.id);
  return new;
end;
$$;

drop trigger if exists trg_related_leads_on_self_approval_task on public.automation_tasks;
create trigger trg_related_leads_on_self_approval_task
  after insert on public.automation_tasks
  for each row
  execute function public.related_leads_on_self_approval_task();

drop trigger if exists trg_related_leads_on_self_approval_notification on public.notifications;
create trigger trg_related_leads_on_self_approval_notification
  before insert on public.notifications
  for each row
  execute function public.related_leads_on_self_approval_notification();

drop trigger if exists trg_related_leads_on_related_tkp_change on public.entity_records;
create trigger trg_related_leads_on_related_tkp_change
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_on_related_tkp_change();

create or replace function public.tkp_validate_rules(p_task public.automation_tasks)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_def jsonb;
  v_option text := btrim(coalesce(p_task.trigger_option_id, ''));
  v_name text := public.er_norm_name_e(coalesce(p_task.name, ''));
  v_gip boolean;
  v_price boolean;
  v_related_labor boolean := false;
  v_rules text[] := array[]::text[];
begin
  if v_entity_id is null or p_task.entity_id is distinct from v_entity_id then
    return v_rules;
  end if;
  v_def := public.er_entity_def(v_entity_id);

  if v_option <> '' then
    v_gip := exists (
        select 1
        from jsonb_array_elements(public.er_entity_fields(v_def)) as f
        where f ->> 'type' = 'list'
          and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%гип%'
          and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%заполн%'
      )
      or (public.er_norm_name_e(v_option) like '%гип%' and public.er_norm_name_e(v_option) like '%заполн%');
  else
    v_gip := v_name <> '' and v_name not like '%переход%' and v_name like '%гип%'
      and (v_name like '%заполн%' or v_name like '%разбор%');
  end if;

  v_price := v_option <> '' and (
    exists (
      select 1
      from jsonb_array_elements(public.er_entity_fields(v_def)) as f
      where f ->> 'type' = 'list'
        and (
          public.er_norm_name_e(public.er_field_display_name(f)) = 'статус'
          or public.er_norm_name_e(public.er_field_display_name(f)) like 'статус %'
        )
        and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%цена%'
    )
    or public.er_norm_name_e(v_option) like '%цена%'
  );
  if not v_price then
    v_price := v_name <> '' and v_name not like '%переход%'
      and v_name like '%сформировать%' and v_name like '%ткп%';
  end if;

  v_related_labor := public.related_leads_tkp_is_related(p_task.record_id)
    and v_name like '%заполнить разбор ткп%'
    and v_name not like '%гипа%'
    and v_name not like '%переход%';

  if v_gip or v_related_labor then
    v_rules := array_append(v_rules, 'gip_execution_duration');
  end if;
  v_rules := array_append(v_rules, 'calc_deadline');
  if v_price then
    v_rules := array_append(v_rules, 'revision_files');
  end if;
  return v_rules;
end;
$$;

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

grant execute on function public.related_leads_record_lead(text) to authenticated, service_role;
grant execute on function public.related_leads_tkp_is_related(text) to authenticated, service_role;
grant execute on function public.related_leads_task_is_self_approval(text, text) to authenticated, service_role;
grant execute on function public.related_leads_finish_after_labor(text) to authenticated, service_role;
