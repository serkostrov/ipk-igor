-- Уточнения согласования графика: решение только по исполнителю задания,
-- автосогласование отдела ГИПа, защита служебных полей и уведомление о публикации.
-- Сущности и поля по-прежнему берутся из project_schedule_approval_settings.

create or replace function public.psa_user_record_id(p_raw text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := nullif(btrim(coalesce(p_raw, '')), '');
  v_id text;
begin
  if v_raw is null then
    return null;
  end if;
  select r.id into v_id
  from public.entity_records r
  where r.entity_id = public.psa_users_entity_id()
    and (r.id = v_raw or r.auth_user_id::text = v_raw)
  order by case when r.id = v_raw then 0 else 1 end, r.id
  limit 1;
  return coalesce(v_id, v_raw);
end;
$$;

create or replace function public.psa_gip_department_id(p_project_record_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gip text := public.psa_project_gip_id(p_project_record_id);
  v_dept text;
begin
  v_dept := public.psa_user_department(v_gip);
  if v_dept is not null then
    return v_dept;
  end if;
  -- Если у ГИПа не заполнен отдел, берём справочный отдел «ГИП».
  return public.psa_match_department('ГИП', 'ГИП');
end;
$$;

create or replace function public.psa_set_record_fields(p_record_id text, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('project_schedule.allow_status_write', '1', true);
  update public.entity_records
  set field_values = coalesce(field_values, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb),
      updated_at = now()
  where id = p_record_id;
end;
$$;

create or replace function public.psa_guard_project_schedule_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_status_field text := v_cfg ->> 'statusFieldId';
  v_rev_field text := v_cfg ->> 'revisionFieldId';
  v_approvers_field text := v_cfg ->> 'approversFieldId';
  v_lead_field text := v_cfg ->> 'leadingDepartmentFieldId';
  v_old_status text;
begin
  if v_cfg ->> 'projectEntityId' is null
     or new.entity_id is distinct from v_cfg ->> 'projectEntityId'
  then
    return new;
  end if;
  if current_setting('project_schedule.allow_status_write', true) = '1' then
    return new;
  end if;

  if v_status_field is not null
     and (new.field_values ->> v_status_field)
       is distinct from (old.field_values ->> v_status_field)
  then
    raise exception 'Статус графика меняется только процессом согласования';
  end if;
  if v_rev_field is not null
     and (new.field_values ->> v_rev_field)
       is distinct from (old.field_values ->> v_rev_field)
  then
    raise exception 'Ревизия графика меняется только процессом согласования';
  end if;
  if v_approvers_field is not null
     and (new.field_values ->> v_approvers_field)
       is distinct from (old.field_values ->> v_approvers_field)
  then
    raise exception 'Текущие согласующие графика меняются только процессом согласования';
  end if;

  v_old_status := public.psa_status_name(old.id);
  if v_lead_field is not null
     and public.psa_status_locked(v_old_status)
     and (new.field_values ->> v_lead_field)
       is distinct from (old.field_values ->> v_lead_field)
  then
    raise exception 'Ведущий отдел нельзя менять, пока график на согласовании';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_psa_guard_project_schedule_fields on public.entity_records;
create trigger trg_psa_guard_project_schedule_fields
  before update of field_values on public.entity_records
  for each row execute function public.psa_guard_project_schedule_fields();

create or replace function public.psa_patch_project_field(
  p_field_id text,
  p_patch jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity text := public.psa_config() ->> 'projectEntityId';
  v_def jsonb;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
begin
  if v_entity is null or p_field_id is null then
    return;
  end if;
  select definition into v_def from public.entities where id = v_entity;
  if v_def is null then
    return;
  end if;
  for v_field in
    select value from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb))
  loop
    if v_field ->> 'id' = p_field_id then
      v_fields := v_fields || jsonb_build_array(v_field || coalesce(p_patch, '{}'::jsonb));
    else
      v_fields := v_fields || jsonb_build_array(v_field);
    end if;
  end loop;
  update public.entities
  set definition = jsonb_set(v_def, '{fields}', v_fields),
      published_version = coalesce(published_version, 1) + 1,
      updated_at = now()
  where id = v_entity;
end;
$$;

select public.psa_patch_project_field(
  public.psa_config() ->> 'revisionFieldId',
  jsonb_build_object('locked', false, 'showOnCreate', false, 'showInTable', false)
);
select public.psa_patch_project_field(
  public.psa_config() ->> 'commentFieldId',
  jsonb_build_object('showOnRecord', false, 'showInTable', false, 'showOnCreate', false)
);
select public.psa_patch_project_field(
  public.psa_config() ->> 'statusFieldId',
  jsonb_build_object('showOnCreate', false)
);
select public.psa_patch_project_field(
  public.psa_config() ->> 'leadingDepartmentFieldId',
  jsonb_build_object('showOnCreate', false)
);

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
  v_gip_dept := public.psa_gip_department_id(p_project_record_id);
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

drop function if exists public.project_schedule_approval_decide(text, text, text, text);

create or replace function public.project_schedule_approval_decide(
  p_project_entity_id text,
  p_project_record_id text,
  p_decision text,
  p_comment text default null,
  p_head_id text default null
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
  v_head text := coalesce(
    public.psa_user_record_id(p_head_id),
    v_user
  );
  v_row record;
  v_comment text;
  v_decision_id text;
  v_norm text := public.psa_norm(p_decision);
  v_touched integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;
  if v_head is null then
    raise exception 'Не удалось определить согласующего';
  end if;
  if not public.psa_is_admin() and v_user is distinct from v_head then
    raise exception 'Согласовать график может только назначенный руководитель отдела';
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
      and head_id = v_head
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
    v_task.entity_id,
    v_task.record_id,
    v_decision,
    v_comment,
    v_task.assignee_user_id
  );
end;
$$;

create or replace function public.psa_notify_schedule_published(
  p_project_entity_id text,
  p_project_record_id text,
  p_revision text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user text;
  v_seen text[] := array[]::text[];
  v_gip text := public.psa_project_gip_id(p_project_record_id);
begin
  if to_regprocedure('public.create_notification(text,text,text,text,text,text,text,text,boolean,text,text)') is null then
    return;
  end if;

  for v_user in
    select distinct head_id
    from public.psa_approval_rows(p_project_record_id, p_revision)
    where head_id is not null
    union
    select v_gip
    where v_gip is not null
  loop
    if v_user = any (v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_user);
    perform public.create_notification(
      v_user,
      'График опубликован',
      'График проекта согласован и опубликован. Задачи отделов готовы к работе.',
      'automation',
      null,
      p_project_entity_id,
      p_project_record_id,
      null,
      true,
      'hardcode-project-gantt',
      null
    );
  end loop;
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

  perform public.psa_notify_schedule_published(
    p_project_entity_id,
    p_project_record_id,
    v_rev.revision_number::text
  );
end;
$$;

grant execute on function public.project_schedule_approval_decide(text, text, text, text, text) to authenticated;
grant execute on function public.project_schedule_approval_decide_from_task(text) to authenticated;
