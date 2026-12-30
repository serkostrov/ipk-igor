-- Первичная отправка графика только из черновика.
-- После публикации новая ревизия начинается правкой графика: статус снова «Черновик».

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
  v_status text;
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

  v_status := public.psa_norm(public.psa_status_name(p_project_record_id));
  if public.psa_status_locked(v_status) then
    raise exception 'График уже на согласовании';
  end if;
  if p_mode = 'initial' and v_status is distinct from 'черновик' then
    if v_status = 'опубликован' then
      raise exception 'Чтобы отправить новую ревизию, сначала измените график';
    end if;
    raise exception 'Отправка доступна только из черновика';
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
  v_norm text;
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
  v_norm := public.psa_norm(v_status);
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

  v_can_submit := v_is_gip and v_ready and v_norm = 'черновик';
  if not v_can_submit and v_is_gip and v_ready and v_norm = 'опубликован' then
    v_reason := 'Чтобы отправить новую ревизию, сначала измените график';
  end if;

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
    'canResubmit', v_is_gip and v_norm = 'возвращено на доработку',
    'submitBlockedReason', case when v_can_submit then null else v_reason end,
    'rejectedDepartmentId', v_rejected,
    'rejectedDepartmentName', v_rejected_name,
    'isAssignedGip', v_user is not null and v_user = v_gip,
    'isAdmin', public.psa_is_admin(),
    'decisions', v_rows
  );
end;
$$;

grant execute on function public.psa_start_revision(text, text, text, text) to authenticated;
grant execute on function public.project_schedule_approval_slice(text, text) to authenticated;
