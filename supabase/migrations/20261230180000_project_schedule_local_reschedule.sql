-- Keep the saved chart in place and only push dependent tasks forward.
-- Idempotent: replaces local reschedule helpers and the task update RPC.

create or replace function public.project_schedule_refresh_stage_dates(
  p_project_entity_id text,
  p_project_record_id text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.project_stages s
  set start_date = sub.mn,
      end_date = sub.mx,
      updated_at = now()
  from (
    select stage_id,
           min(task_start_date) as mn,
           max(task_due_date) as mx
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and stage_id is not null
    group by stage_id
  ) sub
  where s.id = sub.stage_id
    and s.project_entity_id = p_project_entity_id
    and s.project_record_id = p_project_record_id;
end;
$$;

create or replace function public.project_schedule_required_successor_start(
  p_dependency_type text,
  p_lag integer,
  p_pred_start date,
  p_pred_finish date,
  p_successor_duration integer
)
returns date
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_lag integer := coalesce(p_lag, 0);
  v_dur integer := greatest(coalesce(p_successor_duration, 1), 1);
begin
  if p_dependency_type = 'start_to_start' then
    return public.project_gantt_add_business_days(p_pred_start, v_lag);
  end if;
  if p_dependency_type = 'start_to_finish' then
    return public.project_gantt_add_business_days(
      public.project_gantt_add_business_days(p_pred_start, v_lag),
      -(v_dur - 1)
    );
  end if;
  if p_dependency_type = 'finish_to_finish' then
    return public.project_gantt_add_business_days(
      public.project_gantt_add_business_days(p_pred_finish, v_lag),
      -(v_dur - 1)
    );
  end if;
  return public.project_gantt_add_business_days(p_pred_finish, 1 + v_lag);
end;
$$;

create or replace function public.project_schedule_push_successors(
  p_project_entity_id text,
  p_project_record_id text,
  p_work_item_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_queue uuid[] := array[p_work_item_id];
  v_pred uuid;
  v_guard integer := 0;
  v_edge record;
  v_required date;
  v_duration integer;
begin
  while coalesce(array_length(v_queue, 1), 0) > 0 and v_guard < 5000 loop
    v_guard := v_guard + 1;
    v_pred := v_queue[1];
    v_queue := v_queue[2:array_length(v_queue, 1)];

    for v_edge in
      select
        d.dependency_type::text as dependency_type,
        d.lag_business_days,
        p.task_start_date as pred_start,
        p.task_due_date as pred_finish,
        s.id as successor_id,
        s.task_start_date as succ_start,
        s.duration_business_days as succ_duration
      from public.project_work_item_dependencies d
      join public.project_work_items p on p.id = d.predecessor_work_item_id
      join public.project_work_items s on s.id = d.successor_work_item_id
      where d.project_entity_id = p_project_entity_id
        and d.project_record_id = p_project_record_id
        and d.predecessor_work_item_id = v_pred
        and p.task_start_date is not null
        and p.task_due_date is not null
    loop
      v_duration := greatest(coalesce(v_edge.succ_duration, 1), 1);
      v_required := public.project_schedule_required_successor_start(
        v_edge.dependency_type,
        v_edge.lag_business_days,
        v_edge.pred_start,
        v_edge.pred_finish,
        v_duration
      );

      if v_edge.succ_start is null or v_required > v_edge.succ_start then
        update public.project_work_items
        set task_start_date = v_required,
            task_due_date = public.project_gantt_add_business_days(
              v_required,
              v_duration - 1
            ),
            early_start = v_required,
            early_finish = public.project_gantt_add_business_days(
              v_required,
              v_duration - 1
            ),
            updated_at = now()
        where id = v_edge.successor_id;
        v_queue := v_queue || v_edge.successor_id;
      end if;
    end loop;
  end loop;

  perform public.project_schedule_refresh_stage_dates(
    p_project_entity_id,
    p_project_record_id
  );
end;
$$;

create or replace function public.project_schedule_update_work_item(
  p_project_entity_id text,
  p_project_record_id text,
  p_work_item_id uuid,
  p_name text,
  p_duration_business_days integer,
  p_stage_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.project_work_items%ROWTYPE;
  v_name text;
  v_duration integer;
  v_stage_code text;
  v_due date;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  v_name := btrim(coalesce(p_name, ''));
  if v_name = '' then
    raise exception 'Укажите название задачи';
  end if;

  v_duration := coalesce(p_duration_business_days, 0);
  if v_duration < 1 then
    raise exception 'Длительность должна быть не меньше 1 рабочего дня';
  end if;
  if v_duration > 3650 then
    raise exception 'Длительность слишком большая';
  end if;

  select *
    into v_item
  from public.project_work_items
  where id = p_work_item_id
    and project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  if not found then
    raise exception 'Задача не найдена';
  end if;

  if p_stage_id is not null and not exists (
    select 1
    from public.project_stages
    where id = p_stage_id
      and project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) then
    raise exception 'Этап не найден';
  end if;

  v_stage_code := null;
  if p_stage_id is not null then
    select wi.stage_code
      into v_stage_code
    from public.project_work_items wi
    where wi.project_entity_id = p_project_entity_id
      and wi.project_record_id = p_project_record_id
      and wi.stage_id = p_stage_id
      and wi.id <> p_work_item_id
      and nullif(btrim(wi.stage_code), '') is not null
    order by wi.row_order, wi.id
    limit 1;

    if v_stage_code is null and v_item.stage_id is not distinct from p_stage_id then
      v_stage_code := v_item.stage_code;
    end if;
  end if;

  v_due := v_item.task_due_date;
  if v_item.task_start_date is not null then
    v_due := public.project_gantt_add_business_days(
      v_item.task_start_date,
      v_duration - 1
    );
  end if;

  update public.project_work_items
  set name = v_name,
      duration_business_days = v_duration,
      stage_id = p_stage_id,
      stage_code = v_stage_code,
      task_due_date = v_due,
      early_finish = coalesce(v_due, early_finish),
      version = version + 1,
      updated_at = now()
  where id = v_item.id;

  if v_item.duration_business_days is distinct from v_duration then
    perform public.project_schedule_push_successors(
      p_project_entity_id,
      p_project_record_id,
      p_work_item_id
    );
  else
    perform public.project_schedule_refresh_stage_dates(
      p_project_entity_id,
      p_project_record_id
    );
  end if;

  select *
    into v_item
  from public.project_work_items
  where id = p_work_item_id;

  return jsonb_build_object(
    'id', v_item.id,
    'name', v_item.name,
    'durationBusinessDays', v_item.duration_business_days,
    'stageId', v_item.stage_id,
    'startDate', v_item.task_start_date,
    'endDate', v_item.task_due_date
  );
end;
$$;

create or replace function public.project_schedule_apply_dependency(
  p_project_entity_id text,
  p_project_record_id text,
  p_predecessor_work_item_id uuid,
  p_successor_work_item_id uuid,
  p_dependency_type text default 'finish_to_start',
  p_lag_business_days integer default 0,
  p_enabled boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.project_work_item_dependencies%ROWTYPE;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  if p_predecessor_work_item_id = p_successor_work_item_id then
    raise exception 'Задача не может зависеть от самой себя';
  end if;

  if not exists (
    select 1
    from public.project_work_items
    where id = p_predecessor_work_item_id
      and project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) or not exists (
    select 1
    from public.project_work_items
    where id = p_successor_work_item_id
      and project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) then
    raise exception 'Задача не найдена';
  end if;

  if not p_enabled then
    delete from public.project_work_item_dependencies
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and predecessor_work_item_id = p_predecessor_work_item_id
      and successor_work_item_id = p_successor_work_item_id
      and dependency_type = p_dependency_type::public.project_work_item_dependency_type;
    return jsonb_build_object('deleted', true);
  end if;

  insert into public.project_work_item_dependencies (
    project_entity_id,
    project_record_id,
    predecessor_work_item_id,
    successor_work_item_id,
    dependency_type,
    lag_business_days,
    source,
    created_by
  )
  values (
    p_project_entity_id,
    p_project_record_id,
    p_predecessor_work_item_id,
    p_successor_work_item_id,
    p_dependency_type::public.project_work_item_dependency_type,
    coalesce(p_lag_business_days, 0),
    'manual',
    auth.uid()
  )
  on conflict (
    project_entity_id,
    project_record_id,
    predecessor_work_item_id,
    successor_work_item_id,
    dependency_type
  )
  do update set
    lag_business_days = excluded.lag_business_days,
    source = 'manual',
    rule_code = null,
    updated_at = now()
  returning * into v_row;

  perform public.project_schedule_push_successors(
    p_project_entity_id,
    p_project_record_id,
    p_predecessor_work_item_id
  );

  return to_jsonb(v_row);
end;
$$;

grant execute on function public.project_schedule_refresh_stage_dates(text, text)
  to authenticated, service_role;
grant execute on function public.project_schedule_required_successor_start(text, integer, date, date, integer)
  to authenticated, service_role;
grant execute on function public.project_schedule_push_successors(text, text, uuid)
  to authenticated, service_role;
grant execute on function public.project_schedule_update_work_item(text, text, uuid, text, integer, uuid)
  to authenticated, service_role;
grant execute on function public.project_schedule_apply_dependency(text, text, uuid, uuid, text, integer, boolean)
  to authenticated, service_role;
