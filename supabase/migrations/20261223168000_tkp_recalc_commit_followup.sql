-- Доводка выбора отделов новой версии: поля расчёта, повторный коммит,
-- дубль задания выбора и контекст прошлой версии.

create or replace function public.tkp_recalc_stamp_review_calcs(
  p_review_id text,
  p_version_no integer,
  p_lead_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_calc public.entity_records;
begin
  if p_review_id is null or p_version_no is null then
    return;
  end if;
  for v_calc in
    select r.*
    from public.entity_records r
    where r.entity_id = v_cfg ->> 'deptCalcEntityId'
      and p_review_id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
      )
  loop
    perform public.tkp_recalc_patch_record(
      v_calc.id,
      jsonb_strip_nulls(jsonb_build_object(
        v_cfg ->> 'deptCalcVersionNoFieldId', p_version_no::text,
        v_cfg ->> 'deptCalcFrozenFieldId', 'false',
        v_cfg ->> 'deptCalcLeadFieldId', p_lead_id
      ))
    );
  end loop;
end;
$$;

create or replace function public.tkp_recalc_create_review(p_lead_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_open public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_prev_review public.entity_records;
  v_protocol public.entity_records;
  v_new_id text;
  v_values jsonb;
  v_gip text;
  v_task_id text;
begin
  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId'
  for update;
  if v_lead.id is null then
    raise exception 'Лид не найден';
  end if;
  v_open := public.tkp_recalc_open_version(p_lead_id);
  if v_open.id is null then
    raise exception 'Нет открытого пересчета';
  end if;
  if v_open.protocol_id is null then
    raise exception 'Сначала создайте протокол новой версии';
  end if;
  if v_open.review_id is not null then
    return jsonb_build_object(
      'leadId', p_lead_id,
      'versionNo', v_open.version_no,
      'reviewId', v_open.review_id,
      'reused', true
    );
  end if;

  select * into v_protocol
  from public.entity_records
  where id = v_open.protocol_id;
  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = p_lead_id and version_no = v_open.version_no - 1;
  if v_prev.review_id is not null then
    select * into v_prev_review
    from public.entity_records
    where id = v_prev.review_id;
  end if;

  v_gip := coalesce(
    v_open.gip_user_id,
    (public.tkp_recalc_ids(v_lead.field_values ->> (v_cfg ->> 'leadGipFieldId')))[1]
  );
  v_values := jsonb_strip_nulls(jsonb_build_object(
    v_cfg ->> 'tkpNameFieldId',
      coalesce(v_lead.field_values ->> (v_cfg ->> 'leadNameFieldId'), 'Разбор ТКП')
      || ' — версия ' || v_open.version_no::text,
    v_cfg ->> 'tkpLeadFieldId', p_lead_id,
    v_cfg ->> 'tkpGipFieldId', v_gip,
    v_cfg ->> 'tkpStageFieldId', v_cfg ->> 'tkpSelectDepartmentsOptionId',
    v_cfg ->> 'tkpVersionNoFieldId', v_open.version_no::text,
    v_cfg ->> 'tkpFrozenFieldId', 'false',
    v_cfg ->> 'tkpGroupsFieldId', ''
  ));
  if v_prev_review.id is not null then
    v_values := jsonb_strip_nulls(jsonb_build_object(
      public.tkp_recalc_field_id(v_cfg ->> 'tkpEntityId', 'Менеджер'),
      v_prev_review.field_values ->> public.tkp_recalc_field_id(v_cfg ->> 'tkpEntityId', 'Менеджер')
    )) || v_values;
  end if;

  v_new_id := 'record-' || gen_random_uuid()::text;
  perform set_config('tkp_recalc.bypass_freeze', '1', true);
  insert into public.entity_records (id, entity_id, field_values)
  values (v_new_id, v_cfg ->> 'tkpEntityId', v_values);

  if v_protocol.id is not null then
    perform public.tkp_recalc_patch_record(
      v_protocol.id,
      jsonb_build_object(v_cfg ->> 'protocolTkpFieldId', v_new_id)
    );
  end if;

  update public.tkp_calc_versions
  set review_id = v_new_id, updated_at = now()
  where id = v_open.id;

  perform public.tkp_recalc_patch_record(
    p_lead_id,
    jsonb_strip_nulls(jsonb_build_object(
      v_cfg ->> 'leadStageFieldId', v_cfg ->> 'calcLeadStageOptionId',
      v_cfg ->> 'recalcVersionFieldId', v_open.version_no::text,
      v_cfg ->> 'protocolVersionFieldId', v_open.version_no::text
    ))
  );

  perform public.tkp_recalc_add_event(
    v_open.id,
    p_lead_id,
    'create_review',
    jsonb_build_object('reviewId', v_new_id, 'protocolId', v_open.protocol_id)
  );

  v_task_id := public.tkp_recalc_spawn_named_task(
    'Разбор ТКП · автоматизация',
    'Выбрать руководителей отделов для расчета трудозатрат по лиду',
    v_cfg ->> 'tkpEntityId',
    v_new_id,
    v_gip,
    'Выбрать руководителей отделов для расчета — версия ' || v_open.version_no::text,
    'Выберите отделы заново. Состав версии '
      || (v_open.version_no - 1)::text || ' показан только для сравнения.'
  );

  return jsonb_build_object(
    'leadId', p_lead_id,
    'versionId', v_open.id,
    'versionNo', v_open.version_no,
    'reviewId', v_new_id,
    'taskId', v_task_id
  );
end;
$$;

create or replace function public.tkp_recalc_commit_departments(p_review_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_review public.entity_records;
  v_lead_id text;
  v_version public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_groups text;
  v_parsed jsonb;
  v_root jsonb;
  v_child jsonb;
  v_stage text;
  v_dept text;
  v_head text;
  v_prev_dept public.tkp_calc_version_departments;
  v_calc_id text;
  v_name text;
  v_dept_name text;
  v_selected text[] := array[]::text[];
  v_added text[] := array[]::text[];
  v_excluded text[] := array[]::text[];
  v_created text[] := array[]::text[];
  v_task_id text;
  v_existing text;
  v_gip_dept text;
  v_task_name text;
begin
  select * into v_review
  from public.entity_records
  where id = p_review_id
    and entity_id = v_cfg ->> 'tkpEntityId'
  for update;
  if v_review.id is null then
    raise exception 'Разбор ТКП не найден';
  end if;
  if public.tkp_recalc_record_frozen(v_review.entity_id, v_review.field_values) then
    raise exception 'Замороженный разбор нельзя менять';
  end if;
  v_lead_id := (public.tkp_recalc_ids(
    v_review.field_values ->> (v_cfg ->> 'tkpLeadFieldId')
  ))[1];

  select * into v_version
  from public.tkp_calc_versions
  where review_id = p_review_id
    and status in ('in_progress', 'current')
  order by version_no desc
  limit 1;
  if v_version.id is null then
    raise exception 'Разбор не относится к открытому пересчету';
  end if;

  v_groups := coalesce(v_review.field_values ->> (v_cfg ->> 'tkpGroupsFieldId'), '');
  if not public.tkp_recalc_groups_filled(v_groups) then
    raise exception 'Выберите отделы для расчета';
  end if;

  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = v_lead_id and version_no = v_version.version_no - 1;

  begin
    v_parsed := v_groups::jsonb;
  exception when others then
    v_parsed := '[]'::jsonb;
  end;

  v_task_name := 'Заполнить расчет отдела — версия ' || v_version.version_no::text;

  for v_root in select value from jsonb_array_elements(v_parsed)
  loop
    v_stage := btrim(coalesce(v_root ->> 'id', ''));
    if v_stage = '' or jsonb_typeof(v_root -> 'children') <> 'array' then
      continue;
    end if;
    for v_child in select value from jsonb_array_elements(v_root -> 'children')
    loop
      v_dept := btrim(coalesce(v_child ->> 'id', ''));
      if v_dept = '' then
        continue;
      end if;
      if not (v_dept = any (v_selected)) then
        v_selected := v_selected || v_dept;
      end if;

      select (public.tkp_recalc_ids(
        d.field_values ->> (v_cfg ->> 'departmentHeadFieldId')
      ))[1],
      d.field_values ->> (v_cfg ->> 'departmentNameFieldId')
      into v_head, v_dept_name
      from public.entity_records d
      where d.id = v_dept;

      select r.id into v_existing
      from public.entity_records r
      where r.entity_id = v_cfg ->> 'deptCalcEntityId'
        and p_review_id = any (
          public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
        )
        and v_dept = any (
          public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId'))
        )
      limit 1;

      if v_existing is null then
        v_calc_id := 'record-' || gen_random_uuid()::text;
        v_name := coalesce(v_dept_name, 'Отдел') || ' — версия ' || v_version.version_no::text;
        perform set_config('tkp_recalc.bypass_freeze', '1', true);
        insert into public.entity_records (id, entity_id, field_values)
        values (
          v_calc_id,
          v_cfg ->> 'deptCalcEntityId',
          jsonb_strip_nulls(jsonb_build_object(
            v_cfg ->> 'deptCalcNameFieldId', v_name,
            v_cfg ->> 'deptCalcParentFieldId', p_review_id,
            v_cfg ->> 'deptCalcDepartmentFieldId', v_dept,
            v_cfg ->> 'deptCalcManagerFieldId', v_head,
            v_cfg ->> 'deptCalcGroupsFieldId', public.tkp_recalc_pair_value(v_stage, v_dept),
            v_cfg ->> 'deptCalcStatusFieldId', v_cfg ->> 'deptCalcNewStatusOptionId',
            v_cfg ->> 'deptCalcVersionNoFieldId', v_version.version_no::text,
            v_cfg ->> 'deptCalcLeadFieldId', v_lead_id,
            v_cfg ->> 'deptCalcFrozenFieldId', 'false'
          ))
        );
        v_created := v_created || v_calc_id;
      else
        v_calc_id := v_existing;
        perform public.tkp_recalc_patch_record(
          v_calc_id,
          jsonb_strip_nulls(jsonb_build_object(
            v_cfg ->> 'deptCalcVersionNoFieldId', v_version.version_no::text,
            v_cfg ->> 'deptCalcFrozenFieldId', 'false',
            v_cfg ->> 'deptCalcLeadFieldId', v_lead_id,
            v_cfg ->> 'deptCalcManagerFieldId', v_head
          ))
        );
      end if;

      select * into v_prev_dept
      from public.tkp_calc_version_departments
      where version_id = v_prev.id and department_id = v_dept;

      insert into public.tkp_calc_version_departments (
        id, version_id, department_id, manager_user_id, participation, calc_record_id
      ) values (
        'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
        v_version.id,
        v_dept,
        v_head,
        case when v_prev_dept.id is null then 'добавлен' else 'пересчет' end,
        v_calc_id
      )
      on conflict (version_id, department_id) do update
      set manager_user_id = excluded.manager_user_id,
          participation = excluded.participation,
          calc_record_id = excluded.calc_record_id;

      if v_prev_dept.id is null then
        v_added := v_added || v_dept;
      end if;

      if to_regclass('public.automation_tasks') is not null
        and not exists (
          select 1
          from public.automation_tasks t
          where t.record_id = v_calc_id
            and t.name = v_task_name
            and t.status in ('pending', 'completed', 'returned')
        )
      then
        v_task_id := public.tkp_recalc_spawn_named_task(
          'Разбор ТКП · автоматизация',
          'Заполнить разбор ТКП',
          v_cfg ->> 'deptCalcEntityId',
          v_calc_id,
          v_head,
          v_task_name,
          'Версия расчета ' || v_version.version_no::text
        );
      end if;
    end loop;
  end loop;

  for v_prev_dept in
    select *
    from public.tkp_calc_version_departments
    where version_id = v_prev.id
  loop
    if v_prev_dept.department_id = any (v_selected) then
      continue;
    end if;
    insert into public.tkp_calc_version_departments (
      id, version_id, department_id, manager_user_id, participation, calc_record_id
    ) values (
      'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
      v_version.id,
      v_prev_dept.department_id,
      v_prev_dept.manager_user_id,
      'исключен',
      null
    )
    on conflict (version_id, department_id) do update
    set participation = 'исключен',
        calc_record_id = null;
    v_excluded := v_excluded || v_prev_dept.department_id;
  end loop;

  select d.id into v_gip_dept
  from public.entity_records d
  where d.entity_id = v_cfg ->> 'departmentsEntityId'
    and public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId')) = 'гип'
  limit 1;

  -- Строка текущей версии, которой больше нет в выборе, убирается,
  -- если расчёт ещё не начинали. Строка ГИПа остаётся частью процесса.
  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set status = 'cancelled',
        updated_at = now()
    where t.status = 'pending'
      and t.record_id in (
        select r.id
        from public.entity_records r
        where r.entity_id = v_cfg ->> 'deptCalcEntityId'
          and p_review_id = any (
            public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
          )
          and not (
            (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')))[1]
              = any (v_selected)
          )
          and (
            v_gip_dept is null
            or (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')))[1]
              is distinct from v_gip_dept
          )
          and coalesce(r.field_values ->> (v_cfg ->> 'deptCalcStatusFieldId'), '')
            in ('', v_cfg ->> 'deptCalcNewStatusOptionId')
      );
  end if;

  perform public.tkp_recalc_stamp_review_calcs(
    p_review_id,
    v_version.version_no,
    v_lead_id
  );

  update public.tkp_calc_versions
  set status = 'current', updated_at = now()
  where id = v_version.id;

  perform public.tkp_recalc_add_event(
    v_version.id,
    v_lead_id,
    'commit_departments',
    jsonb_build_object(
      'added', to_jsonb(v_added),
      'excluded', to_jsonb(v_excluded),
      'createdCalcIds', to_jsonb(v_created)
    )
  );

  if to_regprocedure('public.related_leads_sync(text)') is not null then
    perform public.related_leads_sync(p_review_id);
  end if;

  return jsonb_build_object(
    'reviewId', p_review_id,
    'versionId', v_version.id,
    'versionNo', v_version.version_no,
    'createdCalcIds', to_jsonb(v_created),
    'added', to_jsonb(v_added),
    'excluded', to_jsonb(v_excluded)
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
        'managerName', usr.field_values ->> public.tkp_recalc_field_id(
          v_cfg ->> 'usersEntityId',
          'Название'
        ),
        'participation', d.participation,
        'calcRecordId', d.calc_record_id
      ) order by d.department_id)
      from public.tkp_calc_version_departments d
      left join public.entity_records dept on dept.id = d.department_id
      left join public.entity_records usr on usr.id = d.manager_user_id
      where d.version_id = v_prev.id
    ), '[]'::jsonb),
    'reason', coalesce(v_open.reason, v_current.reason)
  );
end;
$$;

create or replace function public.tkp_recalc_cancel_duplicate_selection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_name text;
begin
  if to_regclass('public.tkp_calc_versions') is null then
    return new;
  end if;
  v_cfg := public.tkp_recalc_config();
  if new.entity_id is distinct from (v_cfg ->> 'tkpEntityId') then
    return new;
  end if;
  if new.status is distinct from 'pending' then
    return new;
  end if;
  if not exists (
    select 1
    from public.tkp_calc_versions v
    where v.review_id = new.record_id
      and v.status in ('in_progress', 'current')
  ) then
    return new;
  end if;
  v_name := public.tkp_recalc_norm(new.name);
  if v_name not like '%выбрать%' or v_name not like '%отдел%' then
    return new;
  end if;

  if v_name like '%версия%' then
    update public.automation_tasks t
    set status = 'cancelled',
        updated_at = now()
    where t.record_id = new.record_id
      and t.id is distinct from new.id
      and t.status = 'pending'
      and public.tkp_recalc_norm(t.name) like '%выбрать%'
      and public.tkp_recalc_norm(t.name) like '%отдел%'
      and public.tkp_recalc_norm(t.name) not like '%версия%';
    return new;
  end if;

  if exists (
    select 1
    from public.automation_tasks t
    where t.record_id = new.record_id
      and t.id is distinct from new.id
      and t.status = 'pending'
      and public.tkp_recalc_norm(t.name) like '%выбрать%'
      and public.tkp_recalc_norm(t.name) like '%отдел%'
      and public.tkp_recalc_norm(t.name) like '%версия%'
  ) then
    new.status := 'cancelled';
  end if;
  return new;
end;
$$;

do $$
begin
  if to_regclass('public.automation_tasks') is null then
    return;
  end if;
  drop trigger if exists trg_tkp_recalc_cancel_duplicate_selection on public.automation_tasks;
  create trigger trg_tkp_recalc_cancel_duplicate_selection
    before insert on public.automation_tasks
    for each row
    execute function public.tkp_recalc_cancel_duplicate_selection();
exception
  when undefined_function then
    drop trigger if exists trg_tkp_recalc_cancel_duplicate_selection on public.automation_tasks;
    create trigger trg_tkp_recalc_cancel_duplicate_selection
      before insert on public.automation_tasks
      for each row
      execute procedure public.tkp_recalc_cancel_duplicate_selection();
end;
$$;

-- Уже созданные строки текущей версии получают номер, лид и признак правки.
do $$
declare
  v_version public.tkp_calc_versions;
begin
  if to_regclass('public.tkp_calc_versions') is null then
    return;
  end if;
  for v_version in
    select * from public.tkp_calc_versions
    where status = 'current' and review_id is not null
  loop
    perform public.tkp_recalc_stamp_review_calcs(
      v_version.review_id,
      v_version.version_no,
      v_version.lead_id
    );
  end loop;
end;
$$;

grant execute on function public.tkp_recalc_create_review(text) to authenticated;
grant execute on function public.tkp_recalc_commit_departments(text) to authenticated;
grant execute on function public.tkp_recalc_task_context(text) to authenticated;
