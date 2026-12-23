-- ФИО руководителя прошлой версии в контексте задания пересчёта.

create or replace function public.tkp_recalc_user_display_name(p_user_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_name text;
begin
  if p_user_id is null or btrim(p_user_id) = '' then
    return null;
  end if;
  select coalesce(
    nullif(btrim(u.field_values ->> public.tkp_recalc_field_id(v_cfg ->> 'usersEntityId', 'ФИО')), ''),
    nullif(btrim(u.field_values ->> public.tkp_recalc_field_id(v_cfg ->> 'usersEntityId', 'Название')), '')
  )
  into v_name
  from public.entity_records u
  where u.id = p_user_id;
  return v_name;
end;
$$;

create or replace function public.tkp_recalc_task_context(p_record_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_rec public.entity_records;
  v_parent public.entity_records;
  v_lead_id text;
  v_open public.tkp_calc_versions;
  v_current public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_dept text;
  v_parent_id text;
begin
  select * into v_rec from public.entity_records where id = p_record_id;
  if v_rec.id is null then
    return null;
  end if;
  if v_rec.entity_id = v_cfg ->> 'leadEntityId' then
    v_lead_id := v_rec.id;
  elsif v_rec.entity_id = v_cfg ->> 'tkpEntityId' then
    v_lead_id := (public.tkp_recalc_ids(
      v_rec.field_values ->> (v_cfg ->> 'tkpLeadFieldId')
    ))[1];
  elsif v_rec.entity_id = v_cfg ->> 'protocolEntityId' then
    v_lead_id := (public.tkp_recalc_ids(
      v_rec.field_values ->> (v_cfg ->> 'protocolLeadFieldId')
    ))[1];
  elsif v_rec.entity_id = v_cfg ->> 'deptCalcEntityId' then
    v_lead_id := (public.tkp_recalc_ids(
      v_rec.field_values ->> (v_cfg ->> 'deptCalcLeadFieldId')
    ))[1];
    v_dept := (public.tkp_recalc_ids(
      v_rec.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')
    ))[1];
    if v_lead_id is null then
      v_parent_id := (public.tkp_recalc_ids(
        v_rec.field_values ->> (v_cfg ->> 'deptCalcParentFieldId')
      ))[1];
      if v_parent_id is not null then
        select * into v_parent from public.entity_records where id = v_parent_id;
        v_lead_id := (public.tkp_recalc_ids(
          v_parent.field_values ->> (v_cfg ->> 'tkpLeadFieldId')
        ))[1];
      end if;
    end if;
  else
    return null;
  end if;
  if v_lead_id is null then
    return null;
  end if;

  v_open := public.tkp_recalc_open_version(v_lead_id);
  select * into v_current
  from public.tkp_calc_versions
  where lead_id = v_lead_id and status in ('current', 'in_progress')
  order by version_no desc
  limit 1;
  if v_current.id is null then
    return jsonb_build_object('leadId', v_lead_id, 'versionNo', null);
  end if;
  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = v_lead_id and version_no = v_current.version_no - 1;

  return jsonb_build_object(
    'leadId', v_lead_id,
    'versionNo', v_current.version_no,
    'status', v_current.status,
    'protocolId', v_current.protocol_id,
    'previousProtocolId', v_prev.protocol_id,
    'reviewId', v_current.review_id,
    'previousReviewId', v_prev.review_id,
    'previousCalcId', (
      select d.calc_record_id
      from public.tkp_calc_version_departments d
      where d.version_id = v_prev.id
        and (v_dept is null or d.department_id = v_dept)
      order by d.department_id
      limit 1
    ),
    'previousDepartments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'departmentId', d.department_id,
        'departmentName', dept.field_values ->> (v_cfg ->> 'departmentNameFieldId'),
        'managerUserId', d.manager_user_id,
        'managerName', public.tkp_recalc_user_display_name(d.manager_user_id),
        'participation', d.participation,
        'calcRecordId', d.calc_record_id
      ) order by d.department_id)
      from public.tkp_calc_version_departments d
      left join public.entity_records dept on dept.id = d.department_id
      where d.version_id = v_prev.id
    ), '[]'::jsonb),
    'reason', coalesce(v_open.reason, v_current.reason)
  );
end;
$$;

grant execute on function public.tkp_recalc_task_context(text) to authenticated;
