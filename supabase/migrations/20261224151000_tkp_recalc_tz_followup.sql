-- Доводка ТЗ: имя задания отдела, одно заполнение разбора на версию,
-- расчёт ГИПа в журнале текущей версии.

create or replace function public.tkp_recalc_is_version_dept_task(
  p_name text,
  p_version_no integer
)
returns boolean
language sql
immutable
as $$
  select public.tkp_recalc_norm(p_name) in (
    public.tkp_recalc_norm(
      'Сформировать трудозатраты для расчета ТКП — версия ' || p_version_no::text
    ),
    public.tkp_recalc_norm(
      'Заполнить расчет отдела — версия ' || p_version_no::text
    )
  );
$$;

create or replace function public.tkp_recalc_is_review_fill_task(p_name text)
returns boolean
language sql
immutable
as $$
  select public.tkp_recalc_norm(p_name) like '%заполнить разбор ткп%'
    and public.tkp_recalc_norm(p_name) not like '%сформировать трудозатраты%';
$$;

create or replace function public.tkp_recalc_is_dedicated_selection_task(p_name text)
returns boolean
language sql
immutable
as $$
  select public.tkp_recalc_norm(p_name) like 'выбрать отделы для расчета — версия%';
$$;

create or replace function public.tkp_recalc_cancel_standard_recalc_tasks(
  p_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_entity text;
begin
  if p_record_id is null or to_regclass('public.automation_tasks') is null then
    return;
  end if;

  select entity_id into v_entity
  from public.entity_records
  where id = p_record_id;

  update public.automation_tasks t
  set status = 'cancelled',
      description = case
        when coalesce(t.description, '') = '' then 'Снято: для версии расчета создано отдельное задание'
        else t.description
      end,
      updated_at = now()
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and (
      (
        v_entity = v_cfg ->> 'tkpEntityId'
        and public.tkp_recalc_norm(t.name) like '%выбрать%'
        and public.tkp_recalc_norm(t.name) like '%отдел%'
        and not public.tkp_recalc_is_dedicated_selection_task(t.name)
      )
      or (
        v_entity = v_cfg ->> 'deptCalcEntityId'
        and public.tkp_recalc_is_review_fill_task(t.name)
      )
    );
end;
$$;

create or replace function public.tkp_recalc_rename_legacy_dept_tasks(
  p_calc_id text,
  p_version_no integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_calc_id is null
    or p_version_no is null
    or to_regclass('public.automation_tasks') is null
  then
    return;
  end if;
  update public.automation_tasks t
  set name = 'Сформировать трудозатраты для расчета ТКП — версия ' || p_version_no::text,
      updated_at = now()
  where t.record_id = p_calc_id
    and t.name = 'Заполнить расчет отдела — версия ' || p_version_no::text;
end;
$$;

create or replace function public.tkp_recalc_dedupe_review_fill_tasks(
  p_review_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_keep text;
begin
  if p_review_id is null or to_regclass('public.automation_tasks') is null then
    return;
  end if;

  select t.id into v_keep
  from public.automation_tasks t
  where t.record_id = p_review_id
    and t.status in ('pending', 'returned')
    and public.tkp_recalc_is_review_fill_task(t.name)
  order by t.created_at, t.id
  limit 1;

  if v_keep is null then
    return;
  end if;

  update public.automation_tasks t
  set status = 'cancelled',
      description = case
        when coalesce(t.description, '') = '' then 'Снято: для версии расчета оставлено одно задание'
        else t.description
      end,
      updated_at = now()
  where t.record_id = p_review_id
    and t.status in ('pending', 'returned')
    and public.tkp_recalc_is_review_fill_task(t.name)
    and t.id <> v_keep;
end;
$$;

create or replace function public.tkp_recalc_attach_gip_calc(
  p_version_id text,
  p_review_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_gip_dept text;
  v_calc_id text;
  v_manager text;
begin
  if p_version_id is null or p_review_id is null then
    return;
  end if;

  select d.id into v_gip_dept
  from public.entity_records d
  where d.entity_id = v_cfg ->> 'departmentsEntityId'
    and public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId')) = 'гип'
  limit 1;
  if v_gip_dept is null then
    return;
  end if;

  select r.id,
         (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcManagerFieldId')))[1]
  into v_calc_id, v_manager
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'deptCalcEntityId'
    and p_review_id = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
    )
    and v_gip_dept = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId'))
    )
  limit 1;

  if exists (
    select 1 from public.tkp_calc_version_departments
    where version_id = p_version_id and department_id = v_gip_dept
  ) then
    update public.tkp_calc_version_departments
    set participation = 'участвует',
        calc_record_id = coalesce(v_calc_id, calc_record_id),
        manager_user_id = coalesce(v_manager, manager_user_id)
    where version_id = p_version_id
      and department_id = v_gip_dept;
    return;
  end if;

  if v_calc_id is null then
    return;
  end if;

  insert into public.tkp_calc_version_departments (
    id, version_id, department_id, manager_user_id, participation, calc_record_id
  ) values (
    'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
    p_version_id,
    v_gip_dept,
    v_manager,
    'участвует',
    v_calc_id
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
  v_spawned text[] := array[]::text[];
  v_task_id text;
  v_existing text;
  v_task_name text;
  v_stage_id text;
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

  v_task_name :=
    'Сформировать трудозатраты для расчета ТКП — версия ' || v_version.version_no::text;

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
        case
          when public.tkp_recalc_is_gip_department(v_dept) then 'участвует'
          when v_prev_dept.id is null then 'добавлен'
          else 'пересчет'
        end,
        v_calc_id
      )
      on conflict (version_id, department_id) do update
      set manager_user_id = excluded.manager_user_id,
          participation = excluded.participation,
          calc_record_id = excluded.calc_record_id;

      if v_prev_dept.id is null
        and not public.tkp_recalc_is_gip_department(v_dept)
      then
        v_added := v_added || v_dept;
      end if;

      perform public.tkp_recalc_cancel_standard_recalc_tasks(v_calc_id);
      perform public.tkp_recalc_rename_legacy_dept_tasks(
        v_calc_id,
        v_version.version_no
      );

      if not public.tkp_recalc_is_gip_department(v_dept)
        and to_regclass('public.automation_tasks') is not null
        and not exists (
          select 1
          from public.automation_tasks t
          where t.record_id = v_calc_id
            and t.status in ('pending', 'completed', 'returned')
            and public.tkp_recalc_is_version_dept_task(t.name, v_version.version_no)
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
        if v_task_id is not null then
          v_spawned := v_spawned || v_task_id;
        end if;
      end if;
    end loop;
  end loop;

  perform public.tkp_recalc_cancel_standard_recalc_tasks(p_review_id);

  for v_prev_dept in
    select *
    from public.tkp_calc_version_departments
    where version_id = v_prev.id
  loop
    if v_prev_dept.department_id = any (v_selected) then
      continue;
    end if;
    if public.tkp_recalc_is_gip_department(v_prev_dept.department_id) then
      continue;
    end if;

    select d.field_values ->> (v_cfg ->> 'departmentNameFieldId')
    into v_dept_name
    from public.entity_records d
    where d.id = v_prev_dept.department_id;

    select r.id into v_existing
    from public.entity_records r
    where r.entity_id = v_cfg ->> 'deptCalcEntityId'
      and p_review_id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
      )
      and v_prev_dept.department_id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId'))
      )
    limit 1;

    v_stage_id := coalesce(
      (
        select btrim(coalesce(root ->> 'id', ''))
        from jsonb_array_elements(v_parsed) root
        limit 1
      ),
      'stage'
    );

    if v_existing is null then
      v_calc_id := 'record-' || gen_random_uuid()::text;
      v_name := coalesce(v_dept_name, 'Отдел')
        || ' — версия ' || v_version.version_no::text
        || ' (исключен)';
      perform set_config('tkp_recalc.bypass_freeze', '1', true);
      insert into public.entity_records (id, entity_id, field_values)
      values (
        v_calc_id,
        v_cfg ->> 'deptCalcEntityId',
        jsonb_strip_nulls(jsonb_build_object(
          v_cfg ->> 'deptCalcNameFieldId', v_name,
          v_cfg ->> 'deptCalcParentFieldId', p_review_id,
          v_cfg ->> 'deptCalcDepartmentFieldId', v_prev_dept.department_id,
          v_cfg ->> 'deptCalcManagerFieldId', v_prev_dept.manager_user_id,
          v_cfg ->> 'deptCalcGroupsFieldId',
            public.tkp_recalc_pair_value(v_stage_id, v_prev_dept.department_id),
          v_cfg ->> 'deptCalcStatusFieldId', v_cfg ->> 'deptCalcNewStatusOptionId',
          v_cfg ->> 'deptCalcVersionNoFieldId', v_version.version_no::text,
          v_cfg ->> 'deptCalcLeadFieldId', v_lead_id,
          v_cfg ->> 'deptCalcFrozenFieldId', 'false'
        ))
      );
      v_created := v_created || v_calc_id;
    else
      v_calc_id := v_existing;
    end if;

    insert into public.tkp_calc_version_departments (
      id, version_id, department_id, manager_user_id, participation, calc_record_id
    ) values (
      'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
      v_version.id,
      v_prev_dept.department_id,
      v_prev_dept.manager_user_id,
      'исключен',
      v_calc_id
    )
    on conflict (version_id, department_id) do update
    set participation = 'исключен',
        calc_record_id = excluded.calc_record_id;
    v_excluded := v_excluded || v_prev_dept.department_id;

    if to_regclass('public.automation_tasks') is not null then
      update public.automation_tasks t
      set status = 'cancelled',
          description = 'Исключено из новой версии',
          updated_at = now()
      where t.status in ('pending', 'returned')
        and t.record_id = v_calc_id;
    end if;
  end loop;

  perform public.tkp_recalc_attach_gip_calc(v_version.id, p_review_id);

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set status = 'cancelled',
        description = 'Исключено из новой версии',
        updated_at = now()
    where t.status in ('pending', 'returned')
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
          and not public.tkp_recalc_is_gip_department(
            (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')))[1]
          )
      );
  end if;

  perform public.tkp_recalc_stamp_review_calcs(
    p_review_id,
    v_version.version_no,
    v_lead_id
  );
  perform public.tkp_recalc_dedupe_review_fill_tasks(p_review_id);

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
      'createdCalcIds', to_jsonb(v_created),
      'spawnedTaskIds', to_jsonb(v_spawned)
    )
  );

  if auth.uid() is not null
    and to_regprocedure('public.related_leads_sync(text)') is not null
  then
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

create or replace function public.tkp_recalc_cancel_duplicate_selection()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_name text;
  v_review_id text;
begin
  if to_regclass('public.tkp_calc_versions') is null then
    return new;
  end if;
  v_cfg := public.tkp_recalc_config();
  v_name := public.tkp_recalc_norm(new.name);

  if new.entity_id = (v_cfg ->> 'tkpEntityId') then
    if not exists (
      select 1
      from public.tkp_calc_versions v
      where v.review_id = new.record_id
        and v.status in ('in_progress', 'current')
    ) then
      return new;
    end if;
    if v_name like '%выбрать%'
      and v_name like '%отдел%'
      and not public.tkp_recalc_is_dedicated_selection_task(new.name)
    then
      new.status := 'cancelled';
      new.description := coalesce(
        nullif(new.description, ''),
        'Снято: для версии расчета создано отдельное задание'
      );
      return new;
    end if;
    if public.tkp_recalc_is_review_fill_task(new.name)
      and exists (
        select 1
        from public.automation_tasks t
        where t.record_id = new.record_id
          and t.status in ('pending', 'returned')
          and public.tkp_recalc_is_review_fill_task(t.name)
      )
    then
      new.status := 'cancelled';
      new.description := coalesce(
        nullif(new.description, ''),
        'Снято: для версии расчета оставлено одно задание'
      );
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'deptCalcEntityId') then
    select (public.tkp_recalc_ids(
      r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId')
    ))[1]
    into v_review_id
    from public.entity_records r
    where r.id = new.record_id;
    if v_review_id is null then
      return new;
    end if;
    if not exists (
      select 1
      from public.tkp_calc_versions v
      where v.review_id = v_review_id
        and v.status in ('in_progress', 'current')
    ) then
      return new;
    end if;
    if public.tkp_recalc_is_review_fill_task(new.name) then
      new.status := 'cancelled';
      new.description := coalesce(
        nullif(new.description, ''),
        'Снято: для версии расчета создано отдельное задание'
      );
    end if;
  end if;
  return new;
end;
$$;

do $$
declare
  v_version public.tkp_calc_versions;
  v_cfg jsonb;
  v_dept public.tkp_calc_version_departments;
begin
  if to_regclass('public.tkp_calc_versions') is null then
    return;
  end if;
  v_cfg := public.tkp_recalc_config();

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set name = 'Заполнить протокол запуска проекта — версия ' || v.version_no::text,
        updated_at = now()
    from public.tkp_calc_versions v
    where t.record_id = v.lead_id
      and t.status = 'cancelled'
      and public.tkp_recalc_norm(t.name)
        = public.tkp_recalc_norm('Заполнить протокол запуска проекта — версия')
      and v.version_no = (
        select min(v2.version_no)
        from public.tkp_calc_versions v2
        where v2.lead_id = v.lead_id
          and v2.version_no > 1
      );
  end if;

  for v_version in
    select * from public.tkp_calc_versions
    where status in ('current', 'in_progress')
      and review_id is not null
  loop
    perform public.tkp_recalc_attach_gip_calc(v_version.id, v_version.review_id);
    perform public.tkp_recalc_cancel_standard_recalc_tasks(v_version.review_id);
    perform public.tkp_recalc_dedupe_review_fill_tasks(v_version.review_id);

    for v_dept in
      select * from public.tkp_calc_version_departments
      where version_id = v_version.id
        and calc_record_id is not null
    loop
      perform public.tkp_recalc_cancel_standard_recalc_tasks(v_dept.calc_record_id);
      perform public.tkp_recalc_rename_legacy_dept_tasks(
        v_dept.calc_record_id,
        v_version.version_no
      );
    end loop;
  end loop;
end;
$$;

grant execute on function public.tkp_recalc_commit_departments(text) to authenticated;
