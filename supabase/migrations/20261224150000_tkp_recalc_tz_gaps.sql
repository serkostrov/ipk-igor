-- Доводка повторного расчёта ТКП под ТЗ: одно задание на шаг,
-- зануление исключённых отделов, история с итогами и событиями,
-- сравнение протоколов с автором, запрет правки зафиксированной версии.

create or replace function public.tkp_recalc_to_numeric(p_value text)
returns numeric
language plpgsql
immutable
as $$
declare
  v_raw text := replace(btrim(coalesce(p_value, '')), ',', '.');
begin
  if v_raw = '' then
    return 0;
  end if;
  begin
    return v_raw::numeric;
  exception when others then
    return 0;
  end;
end;
$$;

create or replace function public.tkp_recalc_is_gip_department(p_department_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_name text;
begin
  if p_department_id is null or btrim(p_department_id) = '' then
    return false;
  end if;
  select public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId'))
  into v_name
  from public.entity_records d
  where d.id = p_department_id;
  return v_name = 'гип';
end;
$$;

create or replace function public.tkp_recalc_line_parent_field()
returns text
language sql
stable
as $$
  select public.tkp_recalc_cfg('lineParentFieldId');
$$;

create or replace function public.tkp_recalc_calc_totals(p_calc_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_line_entity text := v_cfg ->> 'deptCalcLineEntityId';
  v_parent_field text := v_cfg ->> 'lineParentFieldId';
  v_hours_field text;
  v_labor_field text;
  v_cost_field text;
  v_hours numeric := 0;
  v_labor numeric := 0;
  v_cost numeric := 0;
  v_line public.entity_records;
begin
  if p_calc_id is null or v_line_entity is null or v_parent_field is null then
    return jsonb_build_object('hours', 0, 'labor', 0, 'cost', 0);
  end if;
  v_hours_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Часы'),
    public.tkp_recalc_field_id(v_line_entity, 'Общие часы')
  );
  v_labor_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость трудозатрат'),
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость труда')
  );
  v_cost_field := coalesce(
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость с налогом'),
    public.tkp_recalc_field_id(v_line_entity, 'Стоимость')
  );
  for v_line in
    select r.*
    from public.entity_records r
    where r.entity_id = v_line_entity
      and p_calc_id = any (
        public.tkp_recalc_ids(r.field_values ->> v_parent_field)
      )
  loop
    if v_hours_field is not null then
      v_hours := v_hours + public.tkp_recalc_to_numeric(
        v_line.field_values ->> v_hours_field
      );
    end if;
    if v_labor_field is not null then
      v_labor := v_labor + public.tkp_recalc_to_numeric(
        v_line.field_values ->> v_labor_field
      );
    end if;
    if v_cost_field is not null then
      v_cost := v_cost + public.tkp_recalc_to_numeric(
        v_line.field_values ->> v_cost_field
      );
    end if;
  end loop;
  return jsonb_build_object('hours', v_hours, 'labor', v_labor, 'cost', v_cost);
end;
$$;

create or replace function public.tkp_recalc_review_totals(p_review_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_calc public.entity_records;
  v_part jsonb;
  v_hours numeric := 0;
  v_labor numeric := 0;
  v_cost numeric := 0;
begin
  if p_review_id is null then
    return jsonb_build_object('hours', 0, 'labor', 0, 'cost', 0);
  end if;
  for v_calc in
    select r.*
    from public.entity_records r
    where r.entity_id = v_cfg ->> 'deptCalcEntityId'
      and p_review_id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
      )
  loop
    v_part := public.tkp_recalc_calc_totals(v_calc.id);
    v_hours := v_hours + coalesce((v_part ->> 'hours')::numeric, 0);
    v_labor := v_labor + coalesce((v_part ->> 'labor')::numeric, 0);
    v_cost := v_cost + coalesce((v_part ->> 'cost')::numeric, 0);
  end loop;
  return jsonb_build_object('hours', v_hours, 'labor', v_labor, 'cost', v_cost);
end;
$$;

create or replace function public.tkp_recalc_actor_name(p_actor text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  if p_actor is null or btrim(p_actor) = '' then
    return null;
  end if;
  v_name := public.tkp_recalc_user_display_name(p_actor);
  if v_name is not null then
    return v_name;
  end if;
  select public.tkp_recalc_user_display_name(r.id)
  into v_name
  from public.entity_records r
  where r.entity_id = 'entity-system-users'
    and r.auth_user_id::text = p_actor
  order by r.created_at, r.id
  limit 1;
  return v_name;
end;
$$;

create or replace function public.tkp_recalc_task_status_label(
  p_status text,
  p_description text
)
returns text
language plpgsql
immutable
as $$
declare
  v_text text := coalesce(p_description, '');
begin
  if p_status = 'cancelled' and v_text like '%Исключено из новой версии%' then
    return 'Исключено из новой версии';
  end if;
  if p_status = 'cancelled' and v_text like '%Аннулировано в связи с пересчетом%' then
    return 'Аннулировано в связи с пересчетом';
  end if;
  if p_status = 'completed' then
    return 'Выполнено';
  end if;
  if p_status = 'returned' then
    return 'В работе';
  end if;
  if p_status = 'pending' then
    return 'Не начато';
  end if;
  if p_status = 'cancelled' then
    return 'Отменена';
  end if;
  return coalesce(p_status, '—');
end;
$$;

create or replace function public.tkp_recalc_cancel_standard_recalc_tasks(
  p_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_record_id is null or to_regclass('public.automation_tasks') is null then
    return;
  end if;
  update public.automation_tasks t
  set status = 'cancelled',
      description = case
        when coalesce(t.description, '') = '' then 'Снято: для версии расчета создано отдельное задание'
        else t.description
      end,
      updated_at = now()
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and public.tkp_recalc_norm(t.name) not like '%версия%'
    and (
      (
        public.tkp_recalc_norm(t.name) like '%выбрать%'
        and public.tkp_recalc_norm(t.name) like '%отдел%'
      )
      or public.tkp_recalc_norm(t.name) = public.tkp_recalc_norm('Заполнить разбор ТКП')
    );
end;
$$;

create or replace function public.tkp_recalc_guard_frozen_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity text;
  v_values jsonb;
begin
  if current_setting('tkp_recalc.bypass_freeze', true) = '1' then
    if TG_OP = 'DELETE' then
      return OLD;
    end if;
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    v_entity := OLD.entity_id;
    v_values := OLD.field_values;
  else
    v_entity := NEW.entity_id;
    v_values := OLD.field_values;
  end if;

  if public.tkp_recalc_record_frozen(v_entity, v_values) then
    raise exception 'Зафиксированную версию расчёта ТКП нельзя изменить';
  end if;

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$$;

do $$
begin
  if to_regprocedure('public.tkp_recalc_create_review_base(text)') is null
    and to_regprocedure('public.tkp_recalc_create_review(text)') is not null
  then
    alter function public.tkp_recalc_create_review(text)
      rename to tkp_recalc_create_review_base;
  end if;
end;
$$;

create or replace function public.tkp_recalc_create_review(p_lead_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_review_id text;
begin
  v_result := public.tkp_recalc_create_review_base(p_lead_id);
  v_review_id := v_result ->> 'reviewId';
  if v_review_id is not null then
    perform public.tkp_recalc_cancel_standard_recalc_tasks(v_review_id);
  end if;
  return v_result;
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
  v_gip_dept text;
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

      if not public.tkp_recalc_is_gip_department(v_dept)
        and to_regclass('public.automation_tasks') is not null
        and not exists (
          select 1
          from public.automation_tasks t
          where t.record_id = v_calc_id
            and t.status in ('pending', 'completed', 'returned')
            and (
              t.name = v_task_name
              or t.name = 'Заполнить расчет отдела — версия ' || v_version.version_no::text
            )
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

  select d.id into v_gip_dept
  from public.entity_records d
  where d.entity_id = v_cfg ->> 'departmentsEntityId'
    and public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId')) = 'гип'
  limit 1;

  if v_gip_dept is not null
    and not exists (
      select 1 from public.tkp_calc_version_departments
      where version_id = v_version.id and department_id = v_gip_dept
    )
  then
    insert into public.tkp_calc_version_departments (
      id, version_id, department_id, manager_user_id, participation, calc_record_id
    )
    select
      'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
      v_version.id,
      v_gip_dept,
      (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcManagerFieldId')))[1],
      'участвует',
      r.id
    from public.entity_records r
    where r.entity_id = v_cfg ->> 'deptCalcEntityId'
      and p_review_id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
      )
      and v_gip_dept = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId'))
      )
    limit 1;
  end if;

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
          and (
            v_gip_dept is null
            or (public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')))[1]
              is distinct from v_gip_dept
          )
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

create or replace function public.tkp_recalc_history(p_lead_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_versions jsonb;
  v_current public.tkp_calc_versions;
  v_comment_field text;
begin
  v_comment_field := coalesce(
    public.tkp_recalc_field_id(v_cfg ->> 'deptCalcEntityId', 'Комментарий отдела'),
    public.tkp_recalc_field_id(v_cfg ->> 'deptCalcEntityId', 'Комментарий')
  );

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
        'startedByName', public.tkp_recalc_user_display_name(v.started_by),
        'startedAt', v.started_at,
        'frozenAt', v.frozen_at,
        'totals', public.tkp_recalc_review_totals(v.review_id),
        'departments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'departmentId', d.department_id,
            'departmentName', dept.field_values ->> (v_cfg ->> 'departmentNameFieldId'),
            'managerUserId', d.manager_user_id,
            'managerName', public.tkp_recalc_user_display_name(d.manager_user_id),
            'participation', d.participation,
            'calcRecordId', d.calc_record_id,
            'comment', case
              when v_comment_field is null or calc.id is null then ''
              else coalesce(calc.field_values ->> v_comment_field, '')
            end,
            'totals', public.tkp_recalc_calc_totals(d.calc_record_id),
            'taskStatus', (
              select public.tkp_recalc_task_status_label(t.status, t.description)
              from public.automation_tasks t
              where t.record_id = d.calc_record_id
              order by
                case t.status
                  when 'pending' then 0
                  when 'returned' then 1
                  when 'completed' then 2
                  else 3
                end,
                t.updated_at desc
              limit 1
            ),
            'completedAt', (
              select t.completed_at
              from public.automation_tasks t
              where t.record_id = d.calc_record_id
                and t.status = 'completed'
              order by t.completed_at desc nulls last
              limit 1
            ),
            'completedBy', (
              select public.tkp_recalc_user_display_name(t.assignee_user_id)
              from public.automation_tasks t
              where t.record_id = d.calc_record_id
                and t.status = 'completed'
              order by t.completed_at desc nulls last
              limit 1
            )
          ) order by d.department_id)
          from public.tkp_calc_version_departments d
          left join public.entity_records dept on dept.id = d.department_id
          left join public.entity_records calc on calc.id = d.calc_record_id
          where d.version_id = v.id
        ), '[]'::jsonb),
        'events', coalesce((
          select jsonb_agg(jsonb_build_object(
            'kind', e.kind,
            'actorId', e.actor_id,
            'actorName', public.tkp_recalc_actor_name(e.actor_id),
            'payload', e.payload,
            'createdAt', e.created_at
          ) order by e.created_at)
          from public.tkp_calc_version_events e
          where e.version_id = v.id
             or (
               e.lead_id = p_lead_id
               and e.kind in ('freeze', 'start')
               and e.version_id = v.id
             )
        ), '[]'::jsonb)
      ) as item
    from public.tkp_calc_versions v
    where v.lead_id = p_lead_id
  ) s;

  select * into v_current
  from public.tkp_calc_versions
  where lead_id = p_lead_id
    and status in ('current', 'in_progress')
  order by version_no desc
  limit 1;

  return jsonb_build_object(
    'leadId', p_lead_id,
    'versions', v_versions,
    'currentVersionNo', v_current.version_no
  );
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
    select ev.created_at, ev.actor_id::text as actor_id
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
      'actorId', v_event.actor_id,
      'actorName', public.tkp_recalc_actor_name(v_event.actor_id)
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
  v_parent public.entity_records;
  v_lead_id text;
  v_open public.tkp_calc_versions;
  v_current public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_dept text;
  v_parent_id text;
  v_participation text;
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

  if v_dept is not null then
    select d.participation into v_participation
    from public.tkp_calc_version_departments d
    where d.version_id = v_current.id and d.department_id = v_dept;
  end if;

  return jsonb_build_object(
    'leadId', v_lead_id,
    'versionNo', v_current.version_no,
    'status', v_current.status,
    'protocolId', v_current.protocol_id,
    'previousProtocolId', v_prev.protocol_id,
    'reviewId', v_current.review_id,
    'previousReviewId', v_prev.review_id,
    'startedAt', coalesce(v_open.started_at, v_current.started_at),
    'comment', coalesce(nullif(v_open.comment, ''), v_current.comment, ''),
    'startedByName', public.tkp_recalc_user_display_name(
      coalesce(v_open.started_by, v_current.started_by)
    ),
    'participation', v_participation,
    'previousCalcId', case
      when v_dept is null then null
      else (
        select d.calc_record_id
        from public.tkp_calc_version_departments d
        where d.version_id = v_prev.id
          and d.department_id = v_dept
        limit 1
      )
    end,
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
    'otherDepartments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'departmentId', d.id,
        'departmentName', d.field_values ->> (v_cfg ->> 'departmentNameFieldId'),
        'managerUserId', (public.tkp_recalc_ids(
          d.field_values ->> (v_cfg ->> 'departmentHeadFieldId')
        ))[1],
        'managerName', public.tkp_recalc_user_display_name(
          (public.tkp_recalc_ids(d.field_values ->> (v_cfg ->> 'departmentHeadFieldId')))[1]
        )
      ) order by d.field_values ->> (v_cfg ->> 'departmentNameFieldId'))
      from public.entity_records d
      where d.entity_id = v_cfg ->> 'departmentsEntityId'
        and public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId'))
          is distinct from 'гип'
        and not exists (
          select 1
          from public.tkp_calc_version_departments prev
          where prev.version_id = v_prev.id
            and prev.department_id = d.id
        )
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
    if v_name like '%выбрать%' and v_name like '%отдел%' and v_name not like '%версия%' then
      new.status := 'cancelled';
      new.description := coalesce(nullif(new.description, ''), 'Снято: для версии расчета создано отдельное задание');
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
    if v_name = public.tkp_recalc_norm('Заполнить разбор ТКП') then
      new.status := 'cancelled';
      new.description := coalesce(nullif(new.description, ''), 'Снято: для версии расчета создано отдельное задание');
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.tkp_recalc_on_task_completed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_name text;
  v_lead_id text;
  v_gip text;
  v_groups text;
begin
  if new.status is distinct from 'completed' or old.status = 'completed' then
    return new;
  end if;
  if to_regclass('public.tkp_calc_versions') is null then
    return new;
  end if;
  v_name := public.tkp_recalc_norm(new.name);

  if new.entity_id = (v_cfg ->> 'leadEntityId')
    and v_name like '%назначить гипа на пересчет%'
  then
    select (public.tkp_recalc_ids(
      r.field_values ->> (v_cfg ->> 'leadGipFieldId')
    ))[1]
    into v_gip
    from public.entity_records r
    where r.id = new.record_id;
    if v_gip is not null then
      perform public.tkp_recalc_assign_gip(new.record_id, v_gip);
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'protocolEntityId')
    and v_name like '%протокол%'
    and v_name like '%версия%'
  then
    select (public.tkp_recalc_ids(
      r.field_values ->> (v_cfg ->> 'protocolLeadFieldId')
    ))[1]
    into v_lead_id
    from public.entity_records r
    where r.id = new.record_id;
    if v_lead_id is not null
      and exists (
        select 1
        from public.tkp_calc_versions v
        where v.lead_id = v_lead_id
          and v.status = 'in_progress'
          and v.protocol_id = new.record_id
      )
    then
      perform public.tkp_recalc_create_review(v_lead_id);
      perform public.tkp_recalc_cancel_standard_recalc_tasks(
        (select review_id from public.tkp_calc_versions
         where lead_id = v_lead_id and protocol_id = new.record_id
         limit 1)
      );
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'tkpEntityId')
    and v_name like '%выбрать%'
    and v_name like '%отдел%'
  then
    select r.field_values ->> (v_cfg ->> 'tkpGroupsFieldId')
    into v_groups
    from public.entity_records r
    where r.id = new.record_id;
    if public.tkp_recalc_groups_filled(v_groups) then
      perform public.tkp_recalc_commit_departments(new.record_id);
    end if;
    return new;
  end if;

  if new.entity_id = (v_cfg ->> 'deptCalcEntityId')
    and (
      v_name like '%версия%'
      or v_name = public.tkp_recalc_norm('Заполнить разбор ТКП')
    )
  then
    select v.id, v.lead_id
    into v_gip, v_lead_id
    from public.entity_records r
    join public.tkp_calc_versions v
      on v.review_id = (public.tkp_recalc_ids(
        r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId')
      ))[1]
    where r.id = new.record_id
    limit 1;
    if v_gip is not null then
      perform public.tkp_recalc_add_event(
        v_gip,
        v_lead_id,
        'calc_completed',
        jsonb_build_object(
          'taskId', new.id,
          'calcId', new.record_id,
          'assigneeUserId', new.assignee_user_id
        )
      );
    end if;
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

  drop trigger if exists trg_tkp_recalc_on_task_completed on public.automation_tasks;
  create trigger trg_tkp_recalc_on_task_completed
    after update on public.automation_tasks
    for each row
    execute function public.tkp_recalc_on_task_completed();
exception
  when undefined_function then
    drop trigger if exists trg_tkp_recalc_cancel_duplicate_selection on public.automation_tasks;
    create trigger trg_tkp_recalc_cancel_duplicate_selection
      before insert on public.automation_tasks
      for each row
      execute procedure public.tkp_recalc_cancel_duplicate_selection();
    drop trigger if exists trg_tkp_recalc_on_task_completed on public.automation_tasks;
    create trigger trg_tkp_recalc_on_task_completed
      after update on public.automation_tasks
      for each row
      execute procedure public.tkp_recalc_on_task_completed();
end;
$$;

-- Текущие версии: одно задание на шаг, занулённая строка исключённого отдела,
-- отдел «ГИП» не помечается как исключённый.
do $$
declare
  v_version public.tkp_calc_versions;
  v_cfg jsonb;
  v_dept public.tkp_calc_version_departments;
  v_gip text;
begin
  if to_regclass('public.tkp_calc_versions') is null then
    return;
  end if;
  v_cfg := public.tkp_recalc_config();

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set status = 'cancelled',
        description = coalesce(nullif(t.description, ''), 'Снято: для версии расчета создано отдельное задание'),
        updated_at = now()
    where t.status in ('pending', 'returned')
      and public.tkp_recalc_norm(t.name) not like '%версия%'
      and (
        (
          t.entity_id = v_cfg ->> 'tkpEntityId'
          and public.tkp_recalc_norm(t.name) like '%выбрать%'
          and public.tkp_recalc_norm(t.name) like '%отдел%'
          and exists (
            select 1 from public.tkp_calc_versions v
            where v.review_id = t.record_id
              and v.status in ('in_progress', 'current')
          )
        )
        or (
          t.entity_id = v_cfg ->> 'deptCalcEntityId'
          and public.tkp_recalc_norm(t.name) = public.tkp_recalc_norm('Заполнить разбор ТКП')
          and exists (
            select 1
            from public.entity_records r
            join public.tkp_calc_versions v
              on v.review_id = (public.tkp_recalc_ids(
                r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId')
              ))[1]
            where r.id = t.record_id
              and v.status in ('in_progress', 'current')
          )
        )
      );

    update public.automation_tasks t
    set status = 'completed',
        description = case
          when t.description like '%Аннулировано в связи с пересчетом%' then ''
          else t.description
        end,
        completed_at = coalesce(t.completed_at, now()),
        updated_at = now()
    where t.status = 'cancelled'
      and t.entity_id = v_cfg ->> 'protocolEntityId'
      and public.tkp_recalc_norm(t.name) like '%протокол%'
      and public.tkp_recalc_norm(t.name) like '%версия%'
      and exists (
        select 1
        from public.tkp_calc_versions v
        where v.protocol_id = t.record_id
          and v.review_id is not null
          and v.status in ('current', 'frozen')
      );
  end if;

  for v_version in
    select * from public.tkp_calc_versions
    where status in ('current', 'in_progress')
      and review_id is not null
  loop
    if public.tkp_recalc_groups_filled((
      select field_values ->> (v_cfg ->> 'tkpGroupsFieldId')
      from public.entity_records
      where id = v_version.review_id
    )) then
      perform public.tkp_recalc_commit_departments(v_version.review_id);
    end if;

    select d.id into v_gip
    from public.entity_records d
    where d.entity_id = v_cfg ->> 'departmentsEntityId'
      and public.tkp_recalc_norm(d.field_values ->> (v_cfg ->> 'departmentNameFieldId')) = 'гип'
    limit 1;

    if v_gip is not null then
      update public.tkp_calc_version_departments
      set participation = 'участвует'
      where version_id = v_version.id
        and department_id = v_gip
        and participation = 'исключен';
    end if;
  end loop;
end;
$$;

grant execute on function public.tkp_recalc_create_review(text) to authenticated;
grant execute on function public.tkp_recalc_commit_departments(text) to authenticated;
grant execute on function public.tkp_recalc_history(text) to authenticated;
grant execute on function public.tkp_recalc_compare_protocols(text, text) to authenticated;
grant execute on function public.tkp_recalc_task_context(text) to authenticated;
