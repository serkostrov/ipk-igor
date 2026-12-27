-- Старт повторного расчёта ТКП: фиксация текущей версии, заморозка,
-- аннулирование не начатых заданий и задание главному инженеру.

create or replace function public.tkp_recalc_is_admin()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if to_regprocedure('public.app_current_user_role_id()') is null then
    return false;
  end if;
  return public.app_current_user_role_id() = 'role-system-admin';
end;
$$;

create or replace function public.tkp_recalc_current_user_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.id
  from public.entity_records r
  where r.entity_id = 'entity-system-users'
    and r.auth_user_id = auth.uid()
  order by r.created_at, r.id
  limit 1;
$$;

create or replace function public.tkp_recalc_cfg(p_key text)
returns text
language sql
stable
as $$
  select nullif(btrim(coalesce(public.tkp_recalc_config() ->> p_key, '')), '');
$$;

create or replace function public.tkp_recalc_truthy(p_value text)
returns boolean
language sql
immutable
as $$
  select public.tkp_recalc_norm(p_value) in ('true', '1', 'да', 'yes');
$$;

create or replace function public.tkp_recalc_record_frozen(
  p_entity_id text,
  p_values jsonb
)
returns boolean
language plpgsql
stable
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_field text;
begin
  if p_entity_id = v_cfg ->> 'protocolEntityId' then
    v_field := v_cfg ->> 'protocolFrozenFieldId';
  elsif p_entity_id = v_cfg ->> 'tkpEntityId' then
    v_field := v_cfg ->> 'tkpFrozenFieldId';
  elsif p_entity_id = v_cfg ->> 'deptCalcEntityId' then
    v_field := v_cfg ->> 'deptCalcFrozenFieldId';
  elsif p_entity_id = v_cfg ->> 'deptCalcLineEntityId' then
    v_field := v_cfg ->> 'lineFrozenFieldId';
  else
    return false;
  end if;
  if v_field is null or v_field = '' then
    return false;
  end if;
  return public.tkp_recalc_truthy(p_values ->> v_field);
end;
$$;

create or replace function public.tkp_recalc_patch_record(
  p_record_id text,
  p_patch jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('tkp_recalc.bypass_freeze', '1', true);
  update public.entity_records
  set field_values = coalesce(field_values, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb),
      updated_at = now()
  where id = p_record_id;
end;
$$;

create or replace function public.tkp_recalc_add_event(
  p_version_id text,
  p_lead_id text,
  p_kind text,
  p_payload jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.tkp_calc_version_events (
    id, version_id, lead_id, kind, actor_id, payload
  ) values (
    'tkp-recalc-event-' || replace(gen_random_uuid()::text, '-', ''),
    p_version_id,
    p_lead_id,
    p_kind,
    public.tkp_recalc_current_user_id(),
    coalesce(p_payload, '{}'::jsonb)
  );
end;
$$;

create or replace function public.tkp_recalc_find_review(p_lead_id text)
returns public.entity_records
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_row public.entity_records;
begin
  select r.* into v_row
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'tkpEntityId'
    and p_lead_id = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'tkpLeadFieldId'))
    )
    and not public.tkp_recalc_record_frozen(r.entity_id, r.field_values)
  order by r.created_at desc, r.id desc
  limit 1;
  if v_row.id is not null then
    return v_row;
  end if;
  select r.* into v_row
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'tkpEntityId'
    and p_lead_id = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'tkpLeadFieldId'))
    )
  order by r.created_at desc, r.id desc
  limit 1;
  return v_row;
end;
$$;

create or replace function public.tkp_recalc_find_protocol(p_lead_id text)
returns public.entity_records
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_row public.entity_records;
begin
  select r.* into v_row
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'protocolEntityId'
    and p_lead_id = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'protocolLeadFieldId'))
    )
    and not public.tkp_recalc_record_frozen(r.entity_id, r.field_values)
  order by r.created_at desc, r.id desc
  limit 1;
  if v_row.id is not null then
    return v_row;
  end if;
  select r.* into v_row
  from public.entity_records r
  where r.entity_id = v_cfg ->> 'protocolEntityId'
    and p_lead_id = any (
      public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'protocolLeadFieldId'))
    )
  order by r.created_at desc, r.id desc
  limit 1;
  return v_row;
end;
$$;

create or replace function public.tkp_recalc_groups_filled(p_value text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_parsed jsonb;
  v_root jsonb;
  v_child jsonb;
begin
  if btrim(coalesce(p_value, '')) in ('', '[]') then
    return false;
  end if;
  begin
    v_parsed := p_value::jsonb;
  exception when others then
    return false;
  end;
  if jsonb_typeof(v_parsed) <> 'array' then
    return false;
  end if;
  for v_root in select value from jsonb_array_elements(v_parsed)
  loop
    if jsonb_typeof(v_root -> 'children') = 'array' then
      for v_child in select value from jsonb_array_elements(v_root -> 'children')
      loop
        if btrim(coalesce(v_child ->> 'id', '')) <> '' then
          return true;
        end if;
      end loop;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.tkp_recalc_can_start(p_lead public.entity_records)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_user text := public.tkp_recalc_current_user_id();
  v_manager text;
  v_dept_id text;
  v_head text;
begin
  if public.tkp_recalc_is_admin() then
    return true;
  end if;
  if v_user is null then
    return false;
  end if;
  v_manager := (public.tkp_recalc_ids(
    p_lead.field_values ->> (v_cfg ->> 'leadManagerFieldId')
  ))[1];
  if v_manager = v_user then
    return true;
  end if;
  v_dept_id := (public.tkp_recalc_ids(
    p_lead.field_values ->> (v_cfg ->> 'leadManagerDeptFieldId')
  ))[1];
  if v_dept_id is null then
    return false;
  end if;
  select (public.tkp_recalc_ids(
    d.field_values ->> (v_cfg ->> 'departmentHeadFieldId')
  ))[1]
  into v_head
  from public.entity_records d
  where d.id = v_dept_id;
  return v_head = v_user;
end;
$$;

create or replace function public.tkp_recalc_task_started(p_task public.automation_tasks)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_status text;
  v_new text := v_cfg ->> 'deptCalcNewStatusOptionId';
begin
  if p_task.status in ('completed') then
    return true;
  end if;
  if to_regclass('public.automation_task_time_sessions') is not null then
    if exists (
      select 1
      from public.automation_task_time_sessions s
      where s.task_id = p_task.id
    ) then
      return true;
    end if;
  end if;
  if p_task.entity_id = v_cfg ->> 'deptCalcEntityId' then
    select field_values ->> (v_cfg ->> 'deptCalcStatusFieldId')
    into v_status
    from public.entity_records
    where id = p_task.record_id;
    if v_status is not null and v_status <> '' and v_status is distinct from v_new then
      return true;
    end if;
  end if;
  return false;
end;
$$;

create or replace function public.tkp_recalc_cancel_cycle_tasks(
  p_lead_id text,
  p_review_id text,
  p_protocol_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_task public.automation_tasks;
  v_annulled text[] := array[]::text[];
  v_released text[] := array[]::text[];
  v_started boolean;
  v_ids text[];
begin
  select coalesce(array_agg(r.id), array[]::text[]) into v_ids
  from public.entity_records r
  where r.id in (p_lead_id, p_review_id, p_protocol_id)
     or (
       r.entity_id = v_cfg ->> 'deptCalcEntityId'
       and p_review_id = any (
         public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
       )
     );

  for v_task in
    select t.*
    from public.automation_tasks t
    where t.status in ('pending', 'returned')
      and t.record_id = any (v_ids)
  loop
    v_started := public.tkp_recalc_task_started(v_task);
    update public.automation_tasks
    set status = 'cancelled',
        description = case
          when v_started then coalesce(nullif(description, ''), 'Снято с текущего цикла в связи с пересчетом')
          else 'Аннулировано в связи с пересчетом'
        end,
        updated_at = now()
    where id = v_task.id;
    if v_started then
      v_released := v_released || v_task.id;
    else
      v_annulled := v_annulled || v_task.id;
    end if;
  end loop;

  return jsonb_build_object(
    'annulledTaskIds', to_jsonb(v_annulled),
    'releasedTaskIds', to_jsonb(v_released)
  );
end;
$$;

create or replace function public.tkp_recalc_freeze_version(
  p_lead_id text,
  p_review public.entity_records,
  p_protocol public.entity_records,
  p_version_no integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_calc public.entity_records;
  v_true text := 'true';
begin
  if p_protocol.id is not null then
    perform public.tkp_recalc_patch_record(
      p_protocol.id,
      jsonb_strip_nulls(jsonb_build_object(
        v_cfg ->> 'protocolVersionNoFieldId', p_version_no::text,
        v_cfg ->> 'protocolFrozenFieldId', v_true,
        v_cfg ->> 'protocolLeadFieldId', p_lead_id
      ))
    );
  end if;
  if p_review.id is not null then
    perform public.tkp_recalc_patch_record(
      p_review.id,
      jsonb_strip_nulls(jsonb_build_object(
        v_cfg ->> 'tkpVersionNoFieldId', p_version_no::text,
        v_cfg ->> 'tkpFrozenFieldId', v_true,
        v_cfg ->> 'tkpLeadFieldId', p_lead_id
      ))
    );
    for v_calc in
      select r.*
      from public.entity_records r
      where r.entity_id = v_cfg ->> 'deptCalcEntityId'
        and p_review.id = any (
          public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
        )
    loop
      perform public.tkp_recalc_patch_record(
        v_calc.id,
        jsonb_strip_nulls(jsonb_build_object(
          v_cfg ->> 'deptCalcVersionNoFieldId', p_version_no::text,
          v_cfg ->> 'deptCalcFrozenFieldId', v_true,
          v_cfg ->> 'deptCalcLeadFieldId', p_lead_id
        ))
      );
      if v_cfg ->> 'deptCalcLineEntityId' is not null
        and v_cfg ->> 'lineParentFieldId' is not null
        and v_cfg ->> 'lineFrozenFieldId' is not null
      then
        perform set_config('tkp_recalc.bypass_freeze', '1', true);
        update public.entity_records line
        set field_values = coalesce(line.field_values, '{}'::jsonb)
          || jsonb_build_object(v_cfg ->> 'lineFrozenFieldId', v_true),
            updated_at = now()
        where line.entity_id = v_cfg ->> 'deptCalcLineEntityId'
          and v_calc.id = any (
            public.tkp_recalc_ids(line.field_values ->> (v_cfg ->> 'lineParentFieldId'))
          );
      end if;
    end loop;
  end if;
end;
$$;

create or replace function public.tkp_recalc_snapshot_departments(
  p_version_id text,
  p_review public.entity_records
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_calc public.entity_records;
  v_dept text;
  v_manager text;
begin
  if p_review.id is null then
    return;
  end if;
  for v_calc in
    select r.*
    from public.entity_records r
    where r.entity_id = v_cfg ->> 'deptCalcEntityId'
      and p_review.id = any (
        public.tkp_recalc_ids(r.field_values ->> (v_cfg ->> 'deptCalcParentFieldId'))
      )
  loop
    v_dept := coalesce(
      (public.tkp_recalc_ids(v_calc.field_values ->> (v_cfg ->> 'deptCalcDepartmentFieldId')))[1],
      ''
    );
    if v_dept = '' then
      continue;
    end if;
    v_manager := (public.tkp_recalc_ids(
      v_calc.field_values ->> (v_cfg ->> 'deptCalcManagerFieldId')
    ))[1];
    insert into public.tkp_calc_version_departments (
      id, version_id, department_id, manager_user_id, participation, calc_record_id
    ) values (
      'tkp-recalc-dept-' || replace(gen_random_uuid()::text, '-', ''),
      p_version_id,
      v_dept,
      v_manager,
      'участвует',
      v_calc.id
    )
    on conflict (version_id, department_id) do update
    set manager_user_id = excluded.manager_user_id,
        calc_record_id = excluded.calc_record_id;
  end loop;
end;
$$;

create or replace function public.tkp_recalc_spawn_named_task(
  p_process_name text,
  p_template_name text,
  p_entity_id text,
  p_record_id text,
  p_assignee text,
  p_name text,
  p_description text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tmpl jsonb;
  v_process_id text;
  v_scenario_id text;
  v_trigger_field text;
  v_task_id text;
begin
  if to_regclass('public.automation_task_templates') is null
    or to_regclass('public.automation_tasks') is null
  then
    return null;
  end if;

  execute $q$
    select to_jsonb(t), p.id, s.id, p.trigger_field_id
    from public.automation_task_templates t
    join public.automation_scenarios s on s.id = t.scenario_id
    join public.automation_processes p on p.id = s.process_id
    where public.tkp_recalc_norm(p.name) = public.tkp_recalc_norm($1)
      and public.tkp_recalc_norm(t.name) = public.tkp_recalc_norm($2)
    order by t.created_at, t.id
    limit 1
  $q$
  into v_tmpl, v_process_id, v_scenario_id, v_trigger_field
  using p_process_name, p_template_name;

  if v_tmpl is null then
    return null;
  end if;

  v_task_id := 'atask-tkp-recalc-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.automation_tasks (
    id, process_id, scenario_id, template_id, entity_id, record_id,
    trigger_field_id, trigger_option_id, assignee_user_id, status,
    is_blocking, step_order, name, description, config
  ) values (
    v_task_id,
    v_process_id,
    v_scenario_id,
    v_tmpl ->> 'id',
    p_entity_id,
    p_record_id,
    coalesce(v_trigger_field, ''),
    coalesce(v_tmpl ->> 'trigger_option_id', ''),
    p_assignee,
    'pending',
    true,
    coalesce((v_tmpl ->> 'step_order')::int, 0),
    coalesce(nullif(p_name, ''), v_tmpl ->> 'name'),
    coalesce(p_description, ''),
    v_tmpl
  );
  return v_task_id;
end;
$$;

create or replace function public.tkp_recalc_start(
  p_lead_id text,
  p_reason text,
  p_comment text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_review public.entity_records;
  v_protocol public.entity_records;
  v_open public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_comment text := btrim(coalesce(p_comment, ''));
  v_stage text;
  v_groups text;
  v_version_no integer;
  v_version_id text;
  v_cancel jsonb;
  v_chief text;
  v_task_id text;
  v_gip text;
begin
  if auth.uid() is null and not public.tkp_recalc_is_admin() then
    raise exception 'Нужна авторизация';
  end if;
  if v_reason = '' then
    raise exception 'Укажите причину пересчета';
  end if;

  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId'
  for update;
  if v_lead.id is null then
    raise exception 'Лид не найден';
  end if;
  if not public.tkp_recalc_can_start(v_lead) then
    raise exception 'Недостаточно прав для запуска пересчета';
  end if;

  select * into v_open
  from public.tkp_calc_versions
  where lead_id = p_lead_id and status = 'in_progress'
  limit 1;
  if v_open.id is not null then
    raise exception 'Пересчет уже запущен';
  end if;

  v_review := public.tkp_recalc_find_review(p_lead_id);
  if v_review.id is null then
    raise exception 'Сначала нужен разбор ТКП';
  end if;
  v_groups := coalesce(
    v_review.field_values ->> (v_cfg ->> 'tkpGroupsFieldId'),
    v_lead.field_values ->> (v_cfg ->> 'leadStageDepartmentsFieldId'),
    ''
  );
  if not public.tkp_recalc_groups_filled(v_groups) then
    raise exception 'Сначала выберите отделы в разборе ТКП';
  end if;

  v_stage := v_lead.field_values ->> (v_cfg ->> 'leadStageFieldId');
  if v_stage = v_cfg ->> 'draftStageOptionId'
    and v_review.id is null
  then
    raise exception 'Черновик без разбора нельзя отправить на пересчет';
  end if;

  v_protocol := public.tkp_recalc_find_protocol(p_lead_id);
  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = p_lead_id
  order by version_no desc
  limit 1;

  -- Первая фиксация: текущие записи становятся версией 1, новый цикл — версия 2.
  if v_prev.id is null then
    v_version_id := 'tkp-recalc-ver-' || replace(gen_random_uuid()::text, '-', '');
    v_gip := (public.tkp_recalc_ids(
      v_lead.field_values ->> (v_cfg ->> 'leadGipFieldId')
    ))[1];
    insert into public.tkp_calc_versions (
      id, lead_id, version_no, status, protocol_id, review_id, gip_user_id,
      reason, comment, started_by, frozen_at
    ) values (
      v_version_id, p_lead_id, 1, 'frozen', v_protocol.id, v_review.id, v_gip,
      v_reason, v_comment, public.tkp_recalc_current_user_id(), now()
    );
    perform public.tkp_recalc_freeze_version(p_lead_id, v_review, v_protocol, 1);
    perform public.tkp_recalc_snapshot_departments(v_version_id, v_review);
    perform public.tkp_recalc_add_event(
      v_version_id, p_lead_id, 'freeze',
      jsonb_build_object('versionNo', 1, 'reason', v_reason)
    );
    v_version_no := 2;
  else
    if v_prev.status <> 'frozen' then
      update public.tkp_calc_versions
      set status = 'frozen', frozen_at = now(), updated_at = now(),
          protocol_id = coalesce(v_protocol.id, protocol_id),
          review_id = coalesce(v_review.id, review_id)
      where id = v_prev.id;
      perform public.tkp_recalc_freeze_version(
        p_lead_id, v_review, v_protocol, v_prev.version_no
      );
      perform public.tkp_recalc_snapshot_departments(v_prev.id, v_review);
    elsif v_review.id is not null
      and not public.tkp_recalc_record_frozen(v_review.entity_id, v_review.field_values)
    then
      perform public.tkp_recalc_freeze_version(
        p_lead_id, v_review, v_protocol, v_prev.version_no
      );
    end if;
    v_version_no := v_prev.version_no + 1;
  end if;

  v_cancel := public.tkp_recalc_cancel_cycle_tasks(
    p_lead_id, v_review.id, v_protocol.id
  );

  perform public.tkp_recalc_patch_record(
    p_lead_id,
    jsonb_strip_nulls(jsonb_build_object(
      v_cfg ->> 'leadStageFieldId', v_cfg ->> 'recalcStageOptionId',
      v_cfg ->> 'recalcReasonFieldId', v_reason,
      v_cfg ->> 'recalcCommentFieldId', nullif(v_comment, ''),
      v_cfg ->> 'recalcStartedAtFieldId', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      v_cfg ->> 'recalcVersionFieldId', v_version_no::text,
      v_cfg ->> 'protocolVersionFieldId', v_version_no::text
    ))
  );

  v_version_id := 'tkp-recalc-ver-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.tkp_calc_versions (
    id, lead_id, version_no, status, reason, comment, started_by
  ) values (
    v_version_id,
    p_lead_id,
    v_version_no,
    'in_progress',
    v_reason,
    v_comment,
    public.tkp_recalc_current_user_id()
  );

  perform public.tkp_recalc_add_event(
    v_version_id,
    p_lead_id,
    'start',
    jsonb_build_object(
      'reason', v_reason,
      'comment', v_comment,
      'annulledTaskIds', v_cancel -> 'annulledTaskIds',
      'releasedTaskIds', v_cancel -> 'releasedTaskIds'
    )
  );

  v_chief := (public.tkp_recalc_ids(
    v_lead.field_values ->> (v_cfg ->> 'leadChiefFieldId')
  ))[1];
  v_task_id := public.tkp_recalc_spawn_named_task(
    'Лид · автоматизация',
    'Назначить ГИПа на пересчет',
    v_cfg ->> 'leadEntityId',
    p_lead_id,
    v_chief,
    'Назначить ГИПа на пересчет',
    'Причина: ' || v_reason || case when v_comment = '' then '' else E'\n' || v_comment end
  );

  return jsonb_build_object(
    'leadId', p_lead_id,
    'versionId', v_version_id,
    'versionNo', v_version_no,
    'frozenVersionNo', v_version_no - 1,
    'chiefTaskId', v_task_id,
    'cancel', v_cancel
  );
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.tkp_recalc_start(text, text, text)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end $$;
