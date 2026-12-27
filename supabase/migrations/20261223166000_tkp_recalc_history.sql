-- Чтение истории версий и сравнение протоколов. Открытие карточки в БД не пишет.

create or replace function public.tkp_recalc_history(p_lead_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_versions jsonb;
begin
  select coalesce(jsonb_agg(item order by version_no), '[]'::jsonb)
  into v_versions
  from (
    select
      v.version_no,
      jsonb_build_object(
        'id', v.id,
        'versionNo', v.version_no,
        'status', v.status,
        'protocolId', v.protocol_id,
        'reviewId', v.review_id,
        'gipUserId', v.gip_user_id,
        'reason', v.reason,
        'comment', v.comment,
        'startedBy', v.started_by,
        'startedAt', v.started_at,
        'frozenAt', v.frozen_at,
        'departments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'departmentId', d.department_id,
            'managerUserId', d.manager_user_id,
            'participation', d.participation,
            'calcRecordId', d.calc_record_id
          ) order by d.department_id)
          from public.tkp_calc_version_departments d
          where d.version_id = v.id
        ), '[]'::jsonb),
        'events', coalesce((
          select jsonb_agg(jsonb_build_object(
            'kind', e.kind,
            'actorId', e.actor_id,
            'payload', e.payload,
            'createdAt', e.created_at
          ) order by e.created_at)
          from public.tkp_calc_version_events e
          where e.version_id = v.id
        ), '[]'::jsonb)
      ) as item
    from public.tkp_calc_versions v
    where v.lead_id = p_lead_id
  ) s;
  return jsonb_build_object('leadId', p_lead_id, 'versions', v_versions);
end;
$$;

create or replace function public.tkp_recalc_compare_protocols(
  p_left_id text,
  p_right_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_left public.entity_records;
  v_right public.entity_records;
  v_field jsonb;
  v_rows jsonb := '[]'::jsonb;
  v_old text;
  v_new text;
  v_event record;
begin
  select * into v_left from public.entity_records where id = p_left_id;
  select * into v_right from public.entity_records where id = p_right_id;
  if v_left.id is null or v_right.id is null then
    raise exception 'Протокол не найден';
  end if;

  for v_field in
    select f
    from public.entities e
    cross join jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
    where e.id = v_cfg ->> 'protocolEntityId'
  loop
    if (v_field ->> 'id') in (
      v_cfg ->> 'protocolLeadFieldId',
      v_cfg ->> 'protocolTkpFieldId',
      v_cfg ->> 'protocolVersionNoFieldId',
      v_cfg ->> 'protocolFrozenFieldId'
    ) then
      continue;
    end if;
    v_old := coalesce(v_left.field_values ->> (v_field ->> 'id'), '');
    v_new := coalesce(v_right.field_values ->> (v_field ->> 'id'), '');
    if v_old = v_new then
      continue;
    end if;
    select ev.created_at, ev.actor_id
    into v_event
    from public.entity_record_events ev
    where ev.record_id = p_right_id
      and ev.changes ? (v_field ->> 'id')
    order by ev.created_at desc
    limit 1;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'fieldId', v_field ->> 'id',
      'fieldName', coalesce(nullif(v_field ->> 'name', ''), v_field ->> 'label'),
      'oldValue', v_old,
      'newValue', v_new,
      'changedAt', v_event.created_at,
      'actorId', v_event.actor_id
    ));
  end loop;

  return jsonb_build_object(
    'leftId', p_left_id,
    'rightId', p_right_id,
    'rows', v_rows
  );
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
  v_lead_id text;
  v_open public.tkp_calc_versions;
  v_current public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_dept text;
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
    'reason', coalesce(v_open.reason, v_current.reason)
  );
end;
$$;

grant execute on function public.tkp_recalc_history(text) to authenticated;
grant execute on function public.tkp_recalc_compare_protocols(text, text) to authenticated;
grant execute on function public.tkp_recalc_task_context(text) to authenticated;
