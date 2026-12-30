-- RPC согласования графика: снимок, очереди отделов, решение, публикация задач.

create or replace function public.psa_parse_ids(p_raw text)
returns text[]
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_raw, ''));
  v_json jsonb;
begin
  if v_raw = '' then
    return array[]::text[];
  end if;
  if left(v_raw, 1) = '[' then
    begin
      v_json := v_raw::jsonb;
      if jsonb_typeof(v_json) = 'array' then
        return array(
          select distinct btrim(value)
          from jsonb_array_elements_text(v_json) value
          where btrim(value) <> ''
        );
      end if;
    exception when others then
      null;
    end;
  end if;
  return array(
    select distinct btrim(part)
    from unnest(string_to_array(v_raw, ',')) part
    where btrim(part) <> ''
  );
end;
$$;

create or replace function public.psa_first_id(p_raw text)
returns text
language sql
immutable
as $$
  select (public.psa_parse_ids(p_raw))[1];
$$;

create or replace function public.psa_ids_json(p_ids text[])
returns text
language sql
immutable
as $$
  select coalesce(to_jsonb(array(
    select distinct btrim(id) from unnest(coalesce(p_ids, array[]::text[])) id
    where btrim(id) <> ''
  )), '[]'::jsonb)::text;
$$;

create or replace function public.psa_option_name(p_entity_id text, p_field_id text, p_raw text)
returns text
language sql
stable
as $$
  select coalesce(
    (
      select o ->> 'name'
      from public.entities e,
           jsonb_array_elements(e.definition -> 'fields') f,
           jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
      where e.id = p_entity_id
        and f ->> 'id' = p_field_id
        and o ->> 'id' = p_raw
      limit 1
    ),
    p_raw
  );
$$;

create or replace function public.psa_department_aliases(p_code text)
returns text[]
language sql
immutable
as $$
  select case public.psa_norm(p_code)
    when 'гип' then array['гип']
    when 'тхо' then array['тхо']
    when 'мро' then array['мро']
    when 'оаис' then array['оаис']
    when 'это' then array['это']
    when 'асо' then array['асо']
    when 'овк' then array['овк', 'овик']
    when 'оовик' then array['оовик']
    when 'гп' then array['гп', 'огп', 'отдел генеральных планов']
    when 'смо' then array['смо']
    when 'то(нк)' then array['то(нк)', 'то (нк)', 'нк', 'то']
    else array[public.psa_norm(p_code)]
  end;
$$;

create or replace function public.psa_match_department(p_code text, p_name text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_entity text := v_cfg ->> 'departmentEntityId';
  v_name_field text := v_cfg ->> 'departmentNameFieldId';
  v_needles text[];
  v_id text;
begin
  if v_entity is null or v_name_field is null then
    return null;
  end if;
  if p_code like 'record-%' then
    return p_code;
  end if;
  v_needles := public.psa_department_aliases(coalesce(nullif(p_code, ''), p_name));
  if p_name is not null and btrim(p_name) <> '' then
    v_needles := v_needles || public.psa_norm(p_name);
  end if;

  select r.id into v_id
  from public.entity_records r
  where r.entity_id = v_entity
    and public.psa_norm(r.field_values ->> v_name_field) = any (v_needles)
  order by r.id
  limit 1;
  if v_id is not null then
    return v_id;
  end if;

  if public.psa_norm(coalesce(p_code, p_name)) in ('гп', 'огп')
     or public.psa_norm(p_name) like '%генеральн%план%'
  then
    select r.id into v_id
    from public.entity_records r
    where r.entity_id = v_entity
      and public.psa_norm(r.field_values ->> v_name_field) like '%генеральн%план%'
    order by r.id
    limit 1;
  end if;
  return v_id;
end;
$$;

create or replace function public.psa_department_name(p_department_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.field_values ->> (public.psa_config() ->> 'departmentNameFieldId')
  from public.entity_records r
  where r.id = p_department_id
  limit 1;
$$;

create or replace function public.psa_department_head(p_department_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.psa_first_id(
    r.field_values ->> (public.psa_config() ->> 'departmentHeadFieldId')
  )
  from public.entity_records r
  where r.id = p_department_id
  limit 1;
$$;

create or replace function public.psa_user_department(p_user_record_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_users text := public.psa_config() ->> 'usersEntityId';
  v_field text;
begin
  if p_user_record_id is null or v_users is null then
    return null;
  end if;
  v_field := public.psa_field_id(v_users, 'Отдел');
  if v_field is null then
    return null;
  end if;
  return public.psa_first_id(public.psa_record_values(p_user_record_id) ->> v_field);
end;
$$;

create or replace function public.psa_project_gip_id(p_project_record_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.psa_first_id(
    public.psa_record_values(p_project_record_id) ->> (public.psa_config() ->> 'gipFieldId')
  );
$$;

create or replace function public.psa_assert_gip_or_admin(p_project_record_id text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;
  if public.psa_is_admin() then
    return;
  end if;
  if public.psa_current_user_record_id() is distinct from public.psa_project_gip_id(p_project_record_id) then
    raise exception 'Отправить график может только назначенный ГИП проекта';
  end if;
end;
$$;

create or replace function public.psa_leading_department_id(p_project_record_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_lead text;
  v_protocol text;
begin
  v_lead := public.psa_first_id(
    public.psa_record_values(p_project_record_id) ->> (v_cfg ->> 'leadingDepartmentFieldId')
  );
  if v_lead is not null then
    return v_lead;
  end if;
  if v_cfg ->> 'protocolEntityId' is null
     or v_cfg ->> 'protocolProjectFieldId' is null
     or v_cfg ->> 'protocolLeadingFieldId' is null
  then
    return null;
  end if;
  select public.psa_first_id(r.field_values ->> (v_cfg ->> 'protocolLeadingFieldId'))
    into v_protocol
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'protocolEntityId'
    and public.psa_first_id(r.field_values ->> (v_cfg ->> 'protocolProjectFieldId'))
      = p_project_record_id
  order by r.updated_at desc
  limit 1;
  return v_protocol;
end;
$$;

create or replace function public.psa_current_revision(p_project_entity_id text, p_project_record_id text)
returns public.project_gantt_revisions
language sql
stable
as $$
  select r.*
  from public.project_gantt_revisions r
  where r.project_entity_id = p_project_entity_id
    and r.project_record_id = p_project_record_id
    and r.status <> 'superseded'
  order by r.revision_number desc
  limit 1;
$$;

create or replace function public.psa_snapshot(p_project_entity_id text, p_project_record_id text)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'workItems', coalesce((
      select jsonb_agg(to_jsonb(w) order by w.row_order, w.id)
      from public.project_work_items w
      where w.project_entity_id = p_project_entity_id
        and w.project_record_id = p_project_record_id
    ), '[]'::jsonb),
    'stages', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.sort_order, s.id)
      from public.project_stages s
      where s.project_entity_id = p_project_entity_id
        and s.project_record_id = p_project_record_id
    ), '[]'::jsonb),
    'dependencies', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.id)
      from public.project_work_item_dependencies d
      where d.project_entity_id = p_project_entity_id
        and d.project_record_id = p_project_record_id
    ), '[]'::jsonb)
  );
$$;

create or replace function public.psa_assert_schedule_ready(
  p_project_entity_id text,
  p_project_record_id text
)
returns void
language plpgsql
stable
as $$
begin
  if not exists (
    select 1 from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) then
    raise exception 'Сначала соберите график';
  end if;
  if exists (
    select 1 from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and (task_start_date is null or task_due_date is null)
  ) then
    raise exception 'У всех строк графика должны быть даты';
  end if;
end;
$$;

create or replace function public.psa_process_id()
returns text
language sql
stable
as $$
  select p.id
  from public.automation_processes p
  where public.psa_norm(p.name) = public.psa_norm('Проект · график')
    and p.entity_id = public.psa_config() ->> 'projectEntityId'
  order by p.created_at, p.id
  limit 1;
$$;

create or replace function public.psa_cancel_process_tasks(p_project_record_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_process text := public.psa_process_id();
begin
  if v_process is null then
    return;
  end if;
  update public.automation_tasks
  set status = 'cancelled',
      updated_at = now()
  where process_id = v_process
    and record_id = p_project_record_id
    and status in ('pending', 'returned', 'in_progress');
end;
$$;

create or replace function public.psa_approval_rows(
  p_project_record_id text,
  p_revision text
)
returns table (
  record_id text,
  department_id text,
  department_name text,
  head_id text,
  role_name text,
  queue integer,
  required boolean,
  decision_name text,
  comment text,
  source_name text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
begin
  return query
  select
    r.id,
    public.psa_first_id(r.field_values ->> (v_cfg ->> 'approvalDepartmentFieldId')),
    public.psa_department_name(
      public.psa_first_id(r.field_values ->> (v_cfg ->> 'approvalDepartmentFieldId'))
    ),
    public.psa_first_id(r.field_values ->> (v_cfg ->> 'approvalHeadFieldId')),
    public.psa_option_name(
      v_cfg ->> 'approvalEntityId',
      v_cfg ->> 'approvalRoleFieldId',
      r.field_values ->> (v_cfg ->> 'approvalRoleFieldId')
    ),
    coalesce((r.field_values ->> (v_cfg ->> 'approvalQueueFieldId'))::integer, 2),
    coalesce((r.field_values ->> (v_cfg ->> 'approvalRequiredFieldId')) in ('true', 't', '1', 'да'), false)
      or (r.field_values -> (v_cfg ->> 'approvalRequiredFieldId')) = 'true'::jsonb,
    public.psa_option_name(
      v_cfg ->> 'approvalEntityId',
      v_cfg ->> 'approvalDecisionFieldId',
      r.field_values ->> (v_cfg ->> 'approvalDecisionFieldId')
    ),
    r.field_values ->> (v_cfg ->> 'approvalCommentFieldId'),
    public.psa_option_name(
      v_cfg ->> 'approvalEntityId',
      v_cfg ->> 'approvalSourceFieldId',
      r.field_values ->> (v_cfg ->> 'approvalSourceFieldId')
    )
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'approvalEntityId'
    and public.psa_first_id(r.field_values ->> (v_cfg ->> 'approvalProjectFieldId'))
      = p_project_record_id
    and (
      p_revision is null
      or r.field_values ->> (v_cfg ->> 'approvalRevisionFieldId') = p_revision
    );
end;
$$;

create or replace function public.psa_open_queue(p_project_record_id text, p_revision text)
returns integer
language sql
stable
as $$
  select min(queue)
  from public.psa_approval_rows(p_project_record_id, p_revision)
  where required
    and public.psa_norm(decision_name) in ('ожидает', '');
$$;

create or replace function public.psa_status_id_for_queue(p_queue integer)
returns text
language sql
stable
as $$
  select case p_queue
    when 1 then public.psa_config() ->> 'statusLeadingId'
    when 2 then public.psa_config() ->> 'statusDepartmentsId'
    when 3 then public.psa_config() ->> 'statusSmoId'
    else public.psa_config() ->> 'statusPublishedId'
  end;
$$;

create or replace function public.psa_set_approvers(p_project_record_id text, p_revision text, p_queue integer)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_ids text[];
begin
  select coalesce(array_agg(distinct head_id), array[]::text[])
    into v_ids
  from public.psa_approval_rows(p_project_record_id, p_revision)
  where required
    and queue = p_queue
    and public.psa_norm(decision_name) in ('ожидает', '')
    and head_id is not null;
  perform public.psa_set_record_fields(
    p_project_record_id,
    jsonb_build_object(v_cfg ->> 'approversFieldId', public.psa_ids_json(v_ids))
  );
end;
$$;

create or replace function public.psa_publish_revision(
  p_project_entity_id text,
  p_project_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_rev public.project_gantt_revisions%rowtype;
  v_item public.project_work_items%rowtype;
  v_task_entity text := v_cfg ->> 'taskEntityId';
  v_stage_entity text;
  v_stage_name_field text;
  v_stage_project_field text;
  v_stage_record text;
  v_stage_name text;
  v_dept_id text;
  v_head text;
  v_title text;
  v_existing text;
  v_schema integer;
  v_task_stage_field text;
  v_task_hours text;
  v_task_assignee text;
  v_task_posted text;
begin
  v_rev := public.psa_current_revision(p_project_entity_id, p_project_record_id);
  if v_rev.id is null then
    raise exception 'Нет ревизии для публикации';
  end if;

  perform set_config('project_schedule.allow_locked_write', '1', true);

  update public.project_gantt_revisions
  set status = 'published',
      approved_at = coalesce(approved_at, now()),
      published_at = now(),
      published_by = auth.uid(),
      updated_at = now()
  where id = v_rev.id;

  update public.project_work_items
  set is_operationally_published = true,
      published_gantt_revision_id = v_rev.id,
      updated_at = now()
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  insert into public.project_gantt_project_state (
    project_entity_id, project_record_id, project_title
  ) values (
    p_project_entity_id, p_project_record_id, ''
  )
  on conflict (project_entity_id, project_record_id) do nothing;

  update public.project_gantt_project_state
  set published_gantt_revision_id = v_rev.id,
      operational_plan_state = 'published',
      baseline_gantt_revision_id = coalesce(baseline_gantt_revision_id, v_rev.id),
      baseline_gantt_fixed_at = coalesce(baseline_gantt_fixed_at, now()),
      baseline_gantt_fixed_by = coalesce(baseline_gantt_fixed_by, auth.uid()),
      updated_at = now()
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  if v_task_entity is not null then
    select published_version into v_schema from public.entities where id = v_task_entity;
    v_task_stage_field := public.psa_field_id(v_task_entity, 'Этап');
    v_task_hours := public.psa_field_id(v_task_entity, 'Часы (план)');
    v_task_assignee := public.psa_field_id(v_task_entity, 'Исполнитель');
    v_task_posted := public.psa_field_id(v_task_entity, 'Дата постановки');
    select f ->> 'relationEntityId' into v_stage_entity
    from public.entities e,
         jsonb_array_elements(e.definition -> 'fields') f
    where e.id = v_task_entity
      and f ->> 'id' = v_task_stage_field
    limit 1;
    if v_stage_entity is not null then
      v_stage_name_field := public.psa_field_id(v_stage_entity, 'Название');
      v_stage_project_field := public.psa_field_id(v_stage_entity, 'Проект');
    end if;

    for v_item in
      select * from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
      order by row_order, id
    loop
      v_dept_id := public.psa_match_department(v_item.department_id, v_item.department_name);
      v_head := public.psa_department_head(v_dept_id);
      v_title := v_item.name || case
        when coalesce(v_item.department_name, '') <> '' then ' — ' || v_item.department_name
        else ''
      end;
      v_stage_record := null;
      if v_item.stage_id is not null then
        select name into v_stage_name from public.project_stages where id = v_item.stage_id;
        if v_stage_entity is not null and v_stage_name is not null then
          select r.id into v_stage_record
          from public.entity_records r
          where r.entity_id = v_stage_entity
            and public.psa_first_id(r.field_values ->> v_stage_project_field) = p_project_record_id
            and public.psa_norm(r.field_values ->> v_stage_name_field) = public.psa_norm(v_stage_name)
          limit 1;
        end if;
      end if;
      if v_stage_record is null and v_stage_entity is not null then
        select r.id into v_stage_record
        from public.entity_records r
        where r.entity_id = v_stage_entity
          and public.psa_first_id(r.field_values ->> v_stage_project_field) = p_project_record_id
        order by r.created_at, r.id
        limit 1;
      end if;

      select r.id into v_existing
      from public.entity_records r
      where r.entity_id = v_task_entity
        and public.psa_first_id(r.field_values ->> (v_cfg ->> 'taskProjectFieldId')) = p_project_record_id
        and r.field_values ->> (v_cfg ->> 'taskNameFieldId') = v_title
      limit 1;

      if v_existing is null then
        insert into public.entity_records (id, entity_id, field_values, schema_version, created_by)
        values (
          'record-' || gen_random_uuid()::text,
          v_task_entity,
          jsonb_strip_nulls(jsonb_build_object(
            v_cfg ->> 'taskNameFieldId', v_title,
            v_cfg ->> 'taskProjectFieldId', p_project_record_id,
            v_cfg ->> 'taskStatusFieldId', v_cfg ->> 'taskReadyStatusId',
            v_task_stage_field, v_stage_record,
            v_task_hours, v_item.planned_hours,
            v_task_assignee, v_head,
            v_task_posted, current_date::text
          )),
          coalesce(v_schema, 1),
          auth.uid()
        );
      else
        update public.entity_records
        set field_values = field_values || jsonb_strip_nulls(jsonb_build_object(
              v_cfg ->> 'taskStatusFieldId', v_cfg ->> 'taskReadyStatusId',
              v_task_stage_field, v_stage_record,
              v_task_hours, v_item.planned_hours,
              v_task_assignee, coalesce(v_head, field_values ->> v_task_assignee)
            )),
            updated_at = now()
        where id = v_existing;
      end if;
    end loop;
  end if;

  perform public.psa_set_record_fields(
    p_project_record_id,
    jsonb_build_object(
      v_cfg ->> 'statusFieldId', v_cfg ->> 'statusPublishedId',
      v_cfg ->> 'approversFieldId', '[]',
      v_cfg ->> 'commentFieldId', ''
    )
  );
end;
$$;

create or replace function public.psa_advance_after_decisions(
  p_project_entity_id text,
  p_project_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_rev public.project_gantt_revisions%rowtype;
  v_revision text;
  v_queue integer;
  v_status_id text;
  v_current text;
begin
  v_rev := public.psa_current_revision(p_project_entity_id, p_project_record_id);
  if v_rev.id is null then
    return;
  end if;
  v_revision := v_rev.revision_number::text;

  if exists (
    select 1 from public.psa_approval_rows(p_project_record_id, v_revision)
    where required and public.psa_norm(decision_name) = 'возвращено'
  ) then
    perform public.psa_cancel_process_tasks(p_project_record_id);
    update public.project_gantt_revisions
    set status = 'rework', returned_at = now(), updated_at = now()
    where id = v_rev.id;
    perform public.psa_set_record_fields(
      p_project_record_id,
      jsonb_build_object(
        v_cfg ->> 'statusFieldId', v_cfg ->> 'statusReworkId',
        v_cfg ->> 'approversFieldId', '[]'
      )
    );
    return;
  end if;

  v_queue := public.psa_open_queue(p_project_record_id, v_revision);
  if v_queue is null then
    perform public.psa_cancel_process_tasks(p_project_record_id);
    perform public.psa_publish_revision(p_project_entity_id, p_project_record_id);
    return;
  end if;

  v_status_id := public.psa_status_id_for_queue(v_queue);
  v_current := public.psa_record_values(p_project_record_id) ->> (v_cfg ->> 'statusFieldId');
  perform public.psa_set_approvers(p_project_record_id, v_revision, v_queue);

  update public.project_gantt_revisions
  set status = case v_queue when 1 then 'leading_review' else 'department_review' end,
      updated_at = now()
  where id = v_rev.id;

  if v_current is distinct from v_status_id then
    perform public.psa_cancel_process_tasks(p_project_record_id);
    perform public.psa_set_record_fields(
      p_project_record_id,
      jsonb_build_object(v_cfg ->> 'statusFieldId', v_status_id)
    );
  end if;
end;
$$;

create or replace function public.psa_collect_department_ids(
  p_project_entity_id text,
  p_project_record_id text,
  p_leading_id text
)
returns text[]
language plpgsql
stable
as $$
declare
  v_ids text[] := array[]::text[];
  v_item record;
  v_mapped text;
begin
  if p_leading_id is not null then
    v_ids := array_append(v_ids, p_leading_id);
  end if;
  for v_item in
    select distinct department_id, department_name
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  loop
    v_mapped := public.psa_match_department(v_item.department_id, v_item.department_name);
    if v_mapped is null then
      raise exception 'Не найден отдел справочника для «%»',
        coalesce(v_item.department_name, v_item.department_id, 'без отдела');
    end if;
    if not v_mapped = any (v_ids) then
      v_ids := array_append(v_ids, v_mapped);
    end if;
  end loop;
  return v_ids;
end;
$$;

create or replace function public.psa_write_approval_rows(
  p_project_record_id text,
  p_revision integer,
  p_leading_id text,
  p_department_ids text[],
  p_mode text,
  p_target_department_id text,
  p_previous_revision text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_dept text;
  v_head text;
  v_name text;
  v_is_gip boolean;
  v_gip_dept text;
  v_smo text;
  v_role text;
  v_queue integer;
  v_required boolean;
  v_decision text;
  v_source text;
  v_prev record;
  v_schema integer;
  v_prev_ids text[];
begin
  v_gip_dept := public.psa_user_department(public.psa_project_gip_id(p_project_record_id));
  v_smo := public.psa_match_department('СМО', 'СМО');
  select published_version into v_schema
  from public.entities
  where id = v_cfg ->> 'approvalEntityId';

  if p_mode = 'targeted' then
    select coalesce(array_agg(department_id), array[]::text[])
      into v_prev_ids
    from public.psa_approval_rows(p_project_record_id, p_previous_revision);
    if p_target_department_id is null
       or not exists (
         select 1 from public.psa_approval_rows(p_project_record_id, p_previous_revision)
         where department_id = p_target_department_id
           and required
           and public.psa_norm(decision_name) = 'возвращено'
       )
    then
      raise exception 'Адресная отправка доступна только вернувшему отделу';
    end if;
    if coalesce(array_length(p_department_ids, 1), 0) <> coalesce(array_length(v_prev_ids, 1), 0)
       or exists (
         select 1 from unnest(p_department_ids) id where not id = any (v_prev_ids)
       )
    then
      raise exception 'Состав отделов изменился, нужна отправка всем';
    end if;
  end if;

  foreach v_dept in array p_department_ids
  loop
    v_head := public.psa_department_head(v_dept);
    v_name := coalesce(public.psa_department_name(v_dept), v_dept);
    v_is_gip := v_gip_dept is not null and v_dept = v_gip_dept;
    v_role := case when v_dept = p_leading_id
      then v_cfg ->> 'roleLeadingId' else v_cfg ->> 'roleParticipantId' end;
    v_required := not v_is_gip;
    v_queue := case
      when v_dept = p_leading_id then 1
      when v_required and v_smo is not null and v_dept = v_smo then 3
      else 2
    end;
    v_decision := case when v_is_gip
      then v_cfg ->> 'decisionApprovedId' else v_cfg ->> 'decisionPendingId' end;
    v_source := case when v_is_gip
      then v_cfg ->> 'sourceAutoId' else v_cfg ->> 'sourceDirectId' end;

    if p_mode = 'targeted' and v_dept is distinct from p_target_department_id then
      select * into v_prev
      from public.psa_approval_rows(p_project_record_id, p_previous_revision)
      where department_id = v_dept
      limit 1;
      if v_prev.decision_name is not null
         and public.psa_norm(v_prev.decision_name) = 'согласовано'
      then
        v_decision := v_cfg ->> 'decisionApprovedId';
        v_source := v_cfg ->> 'sourceCarriedId';
      end if;
    end if;

    if v_required and v_head is null and public.psa_norm(
      case when v_decision = v_cfg ->> 'decisionApprovedId' then 'согласовано' else 'ожидает' end
    ) = 'ожидает' then
      raise exception 'У отдела «%» не указан руководитель', v_name;
    end if;

    insert into public.entity_records (id, entity_id, field_values, schema_version, created_by)
    values (
      'record-' || gen_random_uuid()::text,
      v_cfg ->> 'approvalEntityId',
      jsonb_build_object(
        v_cfg ->> 'approvalNameFieldId', 'Ревизия ' || p_revision || ' · ' || v_name,
        v_cfg ->> 'approvalProjectFieldId', p_project_record_id,
        v_cfg ->> 'approvalDepartmentFieldId', v_dept,
        v_cfg ->> 'approvalHeadFieldId', v_head,
        v_cfg ->> 'approvalRoleFieldId', v_role,
        v_cfg ->> 'approvalQueueFieldId', v_queue::text,
        v_cfg ->> 'approvalRequiredFieldId', case when v_required then 'true' else 'false' end,
        v_cfg ->> 'approvalDecisionFieldId', v_decision,
        v_cfg ->> 'approvalSourceFieldId', v_source,
        v_cfg ->> 'approvalRevisionFieldId', p_revision::text,
        v_cfg ->> 'approvalCommentFieldId', ''
      ),
      coalesce(v_schema, 1),
      auth.uid()
    );
  end loop;
end;
$$;

create or replace function public.psa_start_revision(
  p_project_entity_id text,
  p_project_record_id text,
  p_mode text,
  p_target_department_id text
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_leading text;
  v_prev public.project_gantt_revisions%rowtype;
  v_next integer;
  v_cycle integer;
  v_snapshot jsonb;
  v_id uuid;
  v_depts text[];
  v_user_name text;
begin
  perform public.psa_assert_gip_or_admin(p_project_record_id);
  perform public.psa_assert_schedule_ready(p_project_entity_id, p_project_record_id);

  v_leading := public.psa_leading_department_id(p_project_record_id);
  if v_leading is null then
    raise exception 'Укажите ведущий отдел';
  end if;
  if public.psa_first_id(
       public.psa_record_values(p_project_record_id) ->> (v_cfg ->> 'leadingDepartmentFieldId')
     ) is null
  then
    perform public.psa_set_record_fields(
      p_project_record_id,
      jsonb_build_object(v_cfg ->> 'leadingDepartmentFieldId', v_leading)
    );
  end if;

  if public.psa_status_locked(public.psa_status_name(p_project_record_id)) then
    raise exception 'График уже на согласовании';
  end if;

  v_prev := public.psa_current_revision(p_project_entity_id, p_project_record_id);
  if p_mode = 'initial' and v_prev.id is not null
     and v_prev.status in ('leading_review', 'department_review', 'approved')
  then
    raise exception 'График уже на согласовании';
  end if;
  if p_mode <> 'initial' and (v_prev.id is null or v_prev.status <> 'rework') then
    raise exception 'Повторная отправка доступна после возврата';
  end if;

  v_depts := public.psa_collect_department_ids(
    p_project_entity_id, p_project_record_id, v_leading
  );
  v_snapshot := public.psa_snapshot(p_project_entity_id, p_project_record_id);

  select coalesce(max(revision_number), 0) + 1,
         coalesce(max(cycle_number), 0)
    into v_next, v_cycle
  from public.project_gantt_revisions
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;
  if p_mode = 'initial' then
    v_cycle := v_cycle + 1;
  else
    v_cycle := greatest(v_cycle, 1);
  end if;

  if v_prev.id is not null then
    update public.project_gantt_revisions
    set status = case when status = 'published' then 'superseded' else status end,
        updated_at = now()
    where id = v_prev.id
      and status in ('published', 'rework', 'draft');
    if v_prev.status = 'rework' then
      update public.project_gantt_revisions
      set status = 'superseded', updated_at = now()
      where id = v_prev.id;
    end if;
  end if;

  select field_values ->> public.psa_field_id(public.psa_users_entity_id(), 'ФИО')
    into v_user_name
  from public.entity_records
  where id = public.psa_current_user_record_id();

  insert into public.project_gantt_revisions (
    project_entity_id, project_record_id, revision_number, cycle_number,
    status, resubmission_mode, target_department_id, target_department_name,
    leading_department_id, leading_department_name, content_hash, snapshot,
    created_by, created_by_name, submitted_by, submitted_by_name, submitted_at
  ) values (
    p_project_entity_id, p_project_record_id, v_next, v_cycle,
    'leading_review', p_mode, p_target_department_id,
    public.psa_department_name(p_target_department_id),
    v_leading, public.psa_department_name(v_leading),
    md5(v_snapshot::text), v_snapshot,
    auth.uid(), v_user_name, auth.uid(), v_user_name, now()
  )
  returning id into v_id;

  update public.project_gantt_project_state
  set leading_department_id = v_leading,
      leading_department_name = public.psa_department_name(v_leading),
      updated_at = now()
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  perform public.psa_write_approval_rows(
    p_project_record_id,
    v_next,
    v_leading,
    v_depts,
    p_mode,
    p_target_department_id,
    case when v_prev.id is null then null else v_prev.revision_number::text end
  );

  perform public.psa_set_record_fields(
    p_project_record_id,
    jsonb_build_object(
      v_cfg ->> 'revisionFieldId', v_next::text,
      v_cfg ->> 'commentFieldId', ''
    )
  );

  perform public.psa_cancel_process_tasks(p_project_record_id);
  perform public.psa_advance_after_decisions(p_project_entity_id, p_project_record_id);
  return v_next;
end;
$$;

create or replace function public.project_schedule_approval_submit(
  p_project_entity_id text,
  p_project_record_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := public.psa_norm(public.psa_status_name(p_project_record_id));
  v_mode text := 'initial';
  v_rev integer;
begin
  if v_status = 'возвращено на доработку' then
    raise exception 'После возврата выберите повторную отправку';
  end if;
  v_rev := public.psa_start_revision(
    p_project_entity_id, p_project_record_id, v_mode, null
  );
  return public.project_schedule_approval_slice(p_project_entity_id, p_project_record_id);
end;
$$;

create or replace function public.project_schedule_approval_resubmit(
  p_project_entity_id text,
  p_project_record_id text,
  p_mode text,
  p_target_department_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := case when p_mode = 'targeted' then 'targeted' else 'all' end;
begin
  perform public.psa_start_revision(
    p_project_entity_id, p_project_record_id, v_mode, p_target_department_id
  );
  return public.project_schedule_approval_slice(p_project_entity_id, p_project_record_id);
end;
$$;

create or replace function public.project_schedule_approval_decide(
  p_project_entity_id text,
  p_project_record_id text,
  p_decision text,
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_rev public.project_gantt_revisions%rowtype;
  v_user text := public.psa_current_user_record_id();
  v_row record;
  v_comment text;
  v_decision_id text;
  v_norm text := public.psa_norm(p_decision);
  v_touched integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;
  v_rev := public.psa_current_revision(p_project_entity_id, p_project_record_id);
  if v_rev.id is null or v_rev.status not in ('leading_review', 'department_review') then
    return public.project_schedule_approval_slice(p_project_entity_id, p_project_record_id);
  end if;

  v_comment := nullif(btrim(coalesce(
    p_comment,
    public.psa_record_values(p_project_record_id) ->> (v_cfg ->> 'commentFieldId'),
    ''
  )), '');

  if v_norm in ('reject', 'rejected', 'return', 'возвращено', 'вернуть') then
    if v_comment is null then
      raise exception 'Для возврата нужен комментарий';
    end if;
    v_decision_id := v_cfg ->> 'decisionRejectedId';
  else
    v_decision_id := v_cfg ->> 'decisionApprovedId';
  end if;

  for v_row in
    select * from public.psa_approval_rows(p_project_record_id, v_rev.revision_number::text)
    where required
      and public.psa_norm(decision_name) in ('ожидает', '')
      and queue = public.psa_open_queue(p_project_record_id, v_rev.revision_number::text)
      and (public.psa_is_admin() or head_id = v_user)
  loop
    update public.entity_records
    set field_values = field_values || jsonb_build_object(
          v_cfg ->> 'approvalDecisionFieldId', v_decision_id,
          v_cfg ->> 'approvalCommentFieldId', coalesce(v_comment, ''),
          v_cfg ->> 'approvalSourceFieldId', v_cfg ->> 'sourceDirectId'
        ),
        updated_at = now()
    where id = v_row.record_id;
    v_touched := v_touched + 1;
  end loop;

  if v_touched = 0 then
    return public.project_schedule_approval_slice(p_project_entity_id, p_project_record_id);
  end if;

  perform public.psa_set_record_fields(
    p_project_record_id,
    jsonb_build_object(v_cfg ->> 'commentFieldId', '')
  );
  perform public.psa_advance_after_decisions(p_project_entity_id, p_project_record_id);
  return public.project_schedule_approval_slice(p_project_entity_id, p_project_record_id);
end;
$$;

create or replace function public.project_schedule_approval_decide_from_task(p_task_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task public.automation_tasks%rowtype;
  v_label text;
  v_decision text;
  v_comment text;
begin
  select * into v_task from public.automation_tasks where id = p_task_id;
  if not found then
    raise exception 'Задание не найдено';
  end if;
  if v_task.process_id is distinct from public.psa_process_id() then
    return null;
  end if;
  if public.psa_norm(v_task.name) like '%доработать график%' then
    return public.project_schedule_approval_slice(v_task.entity_id, v_task.record_id);
  end if;

  select o ->> 'label' into v_label
  from public.automation_task_templates t,
       jsonb_array_elements(coalesce(t.outcomes, '[]'::jsonb)) o
  where t.id = v_task.template_id
    and o ->> 'id' = v_task.outcome_id
  limit 1;

  if public.psa_norm(v_label) like '%вернуть%'
     or public.psa_norm(v_label) like '%доработ%'
  then
    v_decision := 'reject';
  else
    v_decision := 'approve';
  end if;

  v_comment := public.psa_record_values(v_task.record_id)
    ->> (public.psa_config() ->> 'commentFieldId');

  return public.project_schedule_approval_decide(
    v_task.entity_id, v_task.record_id, v_decision, v_comment
  );
end;
$$;

create or replace function public.psa_on_approval_task_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'completed'
     and old.status is distinct from new.status
     and new.process_id is not distinct from public.psa_process_id()
  then
    perform public.project_schedule_approval_decide_from_task(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_psa_approval_task_completed on public.automation_tasks;
create trigger trg_psa_approval_task_completed
  after update of status on public.automation_tasks
  for each row execute function public.psa_on_approval_task_completed();

create or replace function public.project_schedule_approval_slice(
  p_project_entity_id text,
  p_project_record_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_rev public.project_gantt_revisions%rowtype;
  v_status text;
  v_leading text;
  v_gip text;
  v_user text := public.psa_current_user_record_id();
  v_is_gip boolean;
  v_locked boolean;
  v_rows jsonb;
  v_rejected text;
  v_rejected_name text;
  v_can_submit boolean;
  v_ready boolean := true;
  v_reason text := null;
begin
  if v_cfg ->> 'statusFieldId' is null then
    return jsonb_build_object('configured', false);
  end if;

  v_status := public.psa_status_name(p_project_record_id);
  v_rev := public.psa_current_revision(p_project_entity_id, p_project_record_id);
  v_leading := public.psa_leading_department_id(p_project_record_id);
  v_gip := public.psa_project_gip_id(p_project_record_id);
  v_is_gip := public.psa_is_admin() or (v_user is not null and v_user = v_gip);
  v_locked := public.psa_status_locked(v_status);

  begin
    perform public.psa_assert_schedule_ready(p_project_entity_id, p_project_record_id);
  exception when others then
    v_ready := false;
    v_reason := SQLERRM;
  end;
  if v_leading is null then
    v_ready := false;
    v_reason := coalesce(v_reason, 'Укажите ведущий отдел');
  end if;

  v_can_submit := v_is_gip and v_ready and not v_locked
    and public.psa_norm(v_status) is distinct from 'возвращено на доработку';

  select coalesce(jsonb_agg(jsonb_build_object(
      'recordId', record_id,
      'departmentId', department_id,
      'departmentName', department_name,
      'role', role_name,
      'queue', queue,
      'required', required,
      'decision', decision_name,
      'comment', comment,
      'source', source_name
    ) order by queue, department_name), '[]'::jsonb)
    into v_rows
  from public.psa_approval_rows(
    p_project_record_id,
    case when v_rev.id is null then null else v_rev.revision_number::text end
  );

  select department_id, department_name
    into v_rejected, v_rejected_name
  from public.psa_approval_rows(
    p_project_record_id,
    case when v_rev.id is null then null else v_rev.revision_number::text end
  )
  where public.psa_norm(decision_name) = 'возвращено'
  order by queue
  limit 1;

  return jsonb_build_object(
    'configured', true,
    'status', v_status,
    'revisionNumber', v_rev.revision_number,
    'leadingDepartmentId', v_leading,
    'leadingDepartmentName', public.psa_department_name(v_leading),
    'locked', v_locked,
    'canEditSchedule', not v_locked,
    'canSubmit', v_can_submit,
    'canResubmit', v_is_gip and public.psa_norm(v_status) = 'возвращено на доработку',
    'submitBlockedReason', case when v_can_submit then null else v_reason end,
    'rejectedDepartmentId', v_rejected,
    'rejectedDepartmentName', v_rejected_name,
    'isAssignedGip', v_user is not null and v_user = v_gip,
    'isAdmin', public.psa_is_admin(),
    'decisions', v_rows
  );
end;
$$;

grant execute on function public.project_schedule_approval_slice(text, text) to authenticated;
grant execute on function public.project_schedule_approval_submit(text, text) to authenticated;
grant execute on function public.project_schedule_approval_resubmit(text, text, text, text) to authenticated;
grant execute on function public.project_schedule_approval_decide(text, text, text, text) to authenticated;
grant execute on function public.project_schedule_approval_decide_from_task(text) to authenticated;
