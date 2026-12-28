-- Schedule CPM respects FS, SS, FF and SF links.
-- Idempotent: replaces project_schedule_recalc_cpm and narrows dependency delete.

create or replace function public.project_schedule_recalc_cpm(
  p_project_entity_id text,
  p_project_record_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item record;
  v_edge record;
  v_start date;
  v_es date;
  v_ef date;
  v_ls date;
  v_lf date;
  v_dur integer;
  v_bound date;
  v_project_end date;
  v_changed boolean := true;
  v_pass integer;
  v_critical integer := 0;
  v_has_bound boolean;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  select min(task_start_date) into v_start
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  if v_start is null then
    return jsonb_build_object('critical', 0);
  end if;

  update public.project_work_items
  set early_start = null,
      early_finish = null,
      late_start = null,
      late_finish = null,
      total_float = null,
      is_critical = false
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  -- Forward pass
  v_pass := 0;
  while v_changed and v_pass < 5000 loop
    v_changed := false;
    v_pass := v_pass + 1;
    for v_item in
      select *
      from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
      order by row_order, id
    loop
      v_dur := coalesce(
        v_item.duration_business_days,
        public.project_gantt_business_duration(v_item.task_start_date, v_item.task_due_date),
        1
      );
      if v_dur < 1 then v_dur := 1; end if;

      v_es := v_start;
      v_has_bound := false;
      for v_edge in
        select
          d.dependency_type,
          d.lag_business_days,
          p.early_start as pred_es,
          p.early_finish as pred_ef
        from public.project_work_item_dependencies d
        join public.project_work_items p on p.id = d.predecessor_work_item_id
        where d.successor_work_item_id = v_item.id
      loop
        if v_edge.dependency_type in ('finish_to_start', 'finish_to_finish') then
          if v_edge.pred_ef is null then
            continue;
          end if;
        elsif v_edge.pred_es is null then
          continue;
        end if;

        v_bound := case v_edge.dependency_type
          when 'start_to_start' then
            public.project_gantt_add_business_days(
              v_edge.pred_es,
              coalesce(v_edge.lag_business_days, 0)
            )
          when 'start_to_finish' then
            public.project_gantt_add_business_days(
              v_edge.pred_es,
              coalesce(v_edge.lag_business_days, 0) - (v_dur - 1)
            )
          when 'finish_to_finish' then
            public.project_gantt_add_business_days(
              v_edge.pred_ef,
              coalesce(v_edge.lag_business_days, 0) - (v_dur - 1)
            )
          else
            public.project_gantt_add_business_days(
              v_edge.pred_ef,
              1 + coalesce(v_edge.lag_business_days, 0)
            )
        end;

        if not v_has_bound or v_bound > v_es then
          v_es := v_bound;
          v_has_bound := true;
        end if;
      end loop;

      v_ef := public.project_gantt_add_business_days(v_es, v_dur - 1);
      if v_item.early_start is distinct from v_es
         or v_item.early_finish is distinct from v_ef then
        update public.project_work_items
        set early_start = v_es,
            early_finish = v_ef,
            task_start_date = v_es,
            task_due_date = v_ef,
            duration_business_days = v_dur,
            updated_at = now()
        where id = v_item.id;
        v_changed := true;
      end if;
    end loop;
  end loop;

  select max(early_finish) into v_project_end
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  -- Backward pass
  update public.project_work_items
  set late_finish = v_project_end,
      late_start = public.project_gantt_add_business_days(
        v_project_end,
        -(greatest(coalesce(duration_business_days, 1), 1) - 1)
      )
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and not exists (
      select 1 from public.project_work_item_dependencies d
      where d.predecessor_work_item_id = project_work_items.id
    );

  v_changed := true;
  v_pass := 0;
  while v_changed and v_pass < 5000 loop
    v_changed := false;
    v_pass := v_pass + 1;
    for v_item in
      select *
      from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
      order by row_order desc, id desc
    loop
      v_dur := coalesce(v_item.duration_business_days, 1);
      if v_dur < 1 then v_dur := 1; end if;

      v_lf := coalesce(v_item.late_finish, v_project_end);
      for v_edge in
        select
          d.dependency_type,
          d.lag_business_days,
          s.late_start as succ_ls,
          s.late_finish as succ_lf
        from public.project_work_item_dependencies d
        join public.project_work_items s on s.id = d.successor_work_item_id
        where d.predecessor_work_item_id = v_item.id
      loop
        if v_edge.dependency_type in ('finish_to_start', 'start_to_start') then
          if v_edge.succ_ls is null then
            continue;
          end if;
        elsif v_edge.succ_lf is null then
          continue;
        end if;

        v_bound := case v_edge.dependency_type
          when 'start_to_start' then
            public.project_gantt_add_business_days(
              public.project_gantt_add_business_days(
                v_edge.succ_ls,
                -coalesce(v_edge.lag_business_days, 0)
              ),
              v_dur - 1
            )
          when 'start_to_finish' then
            public.project_gantt_add_business_days(
              public.project_gantt_add_business_days(
                v_edge.succ_lf,
                -coalesce(v_edge.lag_business_days, 0)
              ),
              v_dur - 1
            )
          when 'finish_to_finish' then
            public.project_gantt_add_business_days(
              v_edge.succ_lf,
              -coalesce(v_edge.lag_business_days, 0)
            )
          else
            public.project_gantt_add_business_days(
              v_edge.succ_ls,
              -(1 + coalesce(v_edge.lag_business_days, 0))
            )
        end;

        if v_bound < v_lf then
          v_lf := v_bound;
        end if;
      end loop;

      v_ls := public.project_gantt_add_business_days(v_lf, -(v_dur - 1));
      if v_item.late_finish is distinct from v_lf
         or v_item.late_start is distinct from v_ls then
        update public.project_work_items
        set late_finish = v_lf,
            late_start = v_ls,
            updated_at = now()
        where id = v_item.id;
        v_changed := true;
      end if;
    end loop;
  end loop;

  update public.project_work_items
  set total_float = greatest(
        public.project_gantt_business_duration(early_finish, late_finish) - 1,
        0
      ),
      is_critical = (
        early_start is not null
        and late_start is not null
        and early_start = late_start
        and early_finish = late_finish
      ),
      version = version + 1,
      updated_at = now()
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  select count(*)::integer into v_critical
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and is_critical;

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
  where s.id = sub.stage_id;

  return jsonb_build_object(
    'critical', v_critical,
    'projectEnd', v_project_end
  );
end;
$$;

grant execute on function public.project_schedule_recalc_cpm(text, text)
  to authenticated, service_role;

create or replace function public.project_schedule_set_dependency(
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

  if not p_enabled then
    delete from public.project_work_item_dependencies
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and predecessor_work_item_id = p_predecessor_work_item_id
      and successor_work_item_id = p_successor_work_item_id
      and dependency_type = p_dependency_type::public.project_work_item_dependency_type;
    perform public.project_schedule_recalc_cpm(p_project_entity_id, p_project_record_id);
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

  perform public.project_schedule_recalc_cpm(p_project_entity_id, p_project_record_id);
  return to_jsonb(v_row);
end;
$$;

grant execute on function public.project_schedule_set_dependency(
  text, text, uuid, uuid, text, integer, boolean
) to authenticated, service_role;
