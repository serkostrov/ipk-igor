-- Project schedule R1: settings, work-item schedule attributes, import/generate/CPM RPCs.
-- No stand-specific entity/field UUIDs in business logic.

-- ─── Settings ───────────────────────────────────────────────────────────────

create table if not exists public.schedule_settings (
  id text primary key default 'default',
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint schedule_settings_singleton check (id = 'default')
);

alter table public.schedule_settings enable row level security;

drop policy if exists schedule_settings_select on public.schedule_settings;
create policy schedule_settings_select on public.schedule_settings
  for select to authenticated using (true);

drop policy if exists schedule_settings_write on public.schedule_settings;
create policy schedule_settings_write on public.schedule_settings
  for all to authenticated
  using (true)
  with check (true);

grant select, insert, update on public.schedule_settings to authenticated, service_role;

insert into public.schedule_settings (id, config)
values (
  'default',
  jsonb_build_object(
    'departments', jsonb_build_array(
      jsonb_build_object('code', 'ГИП', 'name', 'ГИП', 'aliases', jsonb_build_array('ГИП')),
      jsonb_build_object('code', 'ТХО', 'name', 'ТХО', 'aliases', jsonb_build_array('ТХО')),
      jsonb_build_object('code', 'МРО', 'name', 'МРО', 'aliases', jsonb_build_array('МРО')),
      jsonb_build_object('code', 'ОАиС', 'name', 'ОАиС', 'aliases', jsonb_build_array('ОАиС')),
      jsonb_build_object('code', 'ЭТО', 'name', 'ЭТО', 'aliases', jsonb_build_array('ЭТО')),
      jsonb_build_object('code', 'АСО', 'name', 'АСО', 'aliases', jsonb_build_array('АСО')),
      jsonb_build_object('code', 'ОВК', 'name', 'ОВК', 'aliases', jsonb_build_array('ОВК', 'ОВиК')),
      jsonb_build_object('code', 'ООВиК', 'name', 'ООВиК', 'aliases', jsonb_build_array('ООВиК')),
      jsonb_build_object('code', 'ГП', 'name', 'ГП', 'aliases', jsonb_build_array('ГП', 'ОГП')),
      jsonb_build_object('code', 'СМО', 'name', 'СМО', 'aliases', jsonb_build_array('СМО')),
      jsonb_build_object('code', 'ТО(НК)', 'name', 'ТО(НК)', 'aliases', jsonb_build_array('ТО(НК)', 'ТО (НК)', 'НК'))
    ),
    'stages', jsonb_build_array(
      jsonb_build_object('code', 'survey', 'name', 'ИД и изыскания', 'order', 1),
      jsonb_build_object('code', 'technology', 'name', 'Технология и согласования', 'order', 2),
      jsonb_build_object('code', 'equipment', 'name', 'Оборудование', 'order', 3),
      jsonb_build_object('code', 'structures', 'name', 'Конструкции', 'order', 4),
      jsonb_build_object('code', 'adjacent', 'name', 'Смежные разделы', 'order', 5),
      jsonb_build_object('code', 'genplan', 'name', 'Генплан', 'order', 6),
      jsonb_build_object('code', 'construction', 'name', 'Строительные решения', 'order', 7),
      jsonb_build_object('code', 'summary', 'name', 'Сводный том', 'order', 8),
      jsonb_build_object('code', 'control', 'name', 'Контроль и экспертиза', 'order', 9)
    ),
    'defaultDurations', jsonb_build_object(
      'organizational', 3,
      'survey', 10,
      'design_study', 5,
      'customer_approval', 5,
      'assignment', 3,
      'documentation', 15,
      'normocontrol', 5,
      'remarks', 5,
      'expertise', 20,
      'other', 5
    ),
    'rdToPdLagBusinessDays', 0,
    'milestoneWaitBusinessDays', 5
  )
)
on conflict (id) do nothing;

create or replace function public.schedule_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select config from public.schedule_settings where id = 'default'),
    '{}'::jsonb
  );
$$;

grant execute on function public.schedule_config() to authenticated, service_role;

create or replace function public.schedule_settings_validate()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_issues jsonb := '[]'::jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Требуется авторизация' using errcode = '42501';
  end if;
  v_cfg := public.schedule_config();
  if jsonb_typeof(v_cfg -> 'departments') is distinct from 'array' then
    v_issues := v_issues || jsonb_build_object(
      'path', 'departments',
      'kind', 'missing'
    );
  end if;
  if jsonb_typeof(v_cfg -> 'stages') is distinct from 'array' then
    v_issues := v_issues || jsonb_build_object(
      'path', 'stages',
      'kind', 'missing'
    );
  end if;
  return v_issues;
end;
$$;

grant execute on function public.schedule_settings_validate() to authenticated, service_role;

-- ─── Work item / dependency columns ─────────────────────────────────────────

alter table public.project_work_items
  add column if not exists task_type text,
  add column if not exists document_type text,
  add column if not exists kit_code text,
  add column if not exists section_codes text[] not null default '{}',
  add column if not exists is_milestone boolean not null default false,
  add column if not exists duration_business_days integer,
  add column if not exists early_start date,
  add column if not exists early_finish date,
  add column if not exists late_start date,
  add column if not exists late_finish date,
  add column if not exists total_float integer,
  add column if not exists is_critical boolean not null default false,
  add column if not exists lock_reason text,
  add column if not exists version integer not null default 1,
  add column if not exists stage_code text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'project_work_items_lock_reason_check'
  ) then
    alter table public.project_work_items
      add constraint project_work_items_lock_reason_check
      check (lock_reason is null or lock_reason in ('awaiting_assignment'));
  end if;
end $$;

alter table public.project_work_item_dependencies
  add column if not exists source text not null default 'manual',
  add column if not exists rule_code text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'project_work_item_dependencies_source_check'
  ) then
    alter table public.project_work_item_dependencies
      add constraint project_work_item_dependencies_source_check
      check (source in ('auto_rule', 'manual'));
  end if;
end $$;

create table if not exists public.project_schedule_import_sessions (
  id uuid primary key default gen_random_uuid(),
  project_entity_id text not null,
  project_record_id text not null,
  status text not null default 'draft'
    check (status in ('draft', 'committed', 'cancelled')),
  rows jsonb not null default '[]'::jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_schedule_import_sessions_project
  on public.project_schedule_import_sessions (project_entity_id, project_record_id);

alter table public.project_schedule_import_sessions enable row level security;

drop policy if exists project_schedule_import_sessions_select
  on public.project_schedule_import_sessions;
create policy project_schedule_import_sessions_select
  on public.project_schedule_import_sessions
  for select to authenticated using (true);

grant select on public.project_schedule_import_sessions to authenticated;
grant all on public.project_schedule_import_sessions to service_role;
revoke insert, update, delete on public.project_schedule_import_sessions from authenticated;

-- ─── Helpers ────────────────────────────────────────────────────────────────

create or replace function public.project_schedule_default_duration(p_task_type text)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_days integer;
begin
  v_days := nullif(v_cfg #>> array['defaultDurations', coalesce(p_task_type, 'other')], '')::integer;
  if v_days is null or v_days < 1 then
    return 5;
  end if;
  return v_days;
end;
$$;

create or replace function public.project_schedule_resolve_stage_code(
  p_department_code text,
  p_task_type text,
  p_name text
)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_name text := lower(coalesce(p_name, ''));
begin
  if p_task_type in ('expertise', 'normocontrol', 'remarks')
     or p_department_code = 'ТО(НК)' then
    return 'control';
  end if;
  if p_task_type in ('organizational', 'survey')
     or v_name ~ 'изыскан|обследован|ппо|запрос недостающих' then
    return 'survey';
  end if;
  if p_department_code = 'ТХО' then
    return 'technology';
  end if;
  if p_department_code = 'МРО' then
    return 'equipment';
  end if;
  if p_department_code = 'АСО' then
    return 'structures';
  end if;
  if p_department_code in ('ОАиС', 'ЭТО', 'ОВК', 'ООВиК') then
    return 'adjacent';
  end if;
  if p_department_code = 'ГП' then
    return 'genplan';
  end if;
  if p_department_code = 'СМО' then
    return 'construction';
  end if;
  if p_department_code = 'ГИП' then
    if v_name ~ 'пз|спецраздел|сид|оск|комплект' then
      return 'summary';
    end if;
    if v_name ~ 'экспертиз' then
      return 'control';
    end if;
    return 'survey';
  end if;
  return 'adjacent';
end;
$$;

-- ─── Import commit ──────────────────────────────────────────────────────────

create or replace function public.project_schedule_import_commit(
  p_project_entity_id text,
  p_project_record_id text,
  p_rows jsonb,
  p_start_date date default null,
  p_replace boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_start date := coalesce(p_start_date, current_date);
  v_stage record;
  v_stage_ids jsonb := '{}'::jsonb;
  v_row jsonb;
  v_idx integer := 0;
  v_duration integer;
  v_item_id uuid;
  v_stage_code text;
  v_stage_id uuid;
  v_end date;
  v_created integer := 0;
  v_is_milestone boolean;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;
  if p_project_entity_id is null or btrim(p_project_entity_id) = '' then
    raise exception 'Не указан проект';
  end if;
  if p_project_record_id is null or btrim(p_project_record_id) = '' then
    raise exception 'Не указана запись проекта';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Нет строк для импорта';
  end if;

  perform public.ensure_project_gantt_project_state(
    p_project_entity_id, p_project_record_id, ''
  );

  if p_replace then
    delete from public.project_work_item_dependencies
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and source = 'auto_rule';
    delete from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id;
    delete from public.project_stages
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id;
  end if;

  for v_stage in
    select *
    from jsonb_to_recordset(coalesce(v_cfg -> 'stages', '[]'::jsonb))
      as x(code text, name text, "order" integer)
    order by "order" nulls last, name
  loop
    insert into public.project_stages (
      project_entity_id, project_record_id, name, sort_order, start_date
    )
    values (
      p_project_entity_id,
      p_project_record_id,
      v_stage.name,
      coalesce(v_stage."order", 0),
      v_start
    )
    returning id into v_stage_id;
    v_stage_ids := v_stage_ids || jsonb_build_object(v_stage.code, v_stage_id);
  end loop;

  for v_row in select * from jsonb_array_elements(p_rows)
  loop
    v_idx := v_idx + 1;
    v_duration := coalesce(
      nullif(v_row ->> 'durationBusinessDays', '')::integer,
      public.project_schedule_default_duration(v_row ->> 'taskType')
    );
    if v_duration < 1 then
      v_duration := 1;
    end if;
    v_is_milestone := coalesce((v_row ->> 'isMilestone')::boolean, false)
      or (v_row ->> 'taskType') = 'customer_approval'
      or (v_row ->> 'taskType') = 'expertise';
    if v_is_milestone then
      v_duration := coalesce(
        nullif(v_cfg ->> 'milestoneWaitBusinessDays', '')::integer,
        5
      );
    end if;
    v_stage_code := coalesce(
      nullif(btrim(v_row ->> 'stageCode'), ''),
      public.project_schedule_resolve_stage_code(
        v_row ->> 'departmentCode',
        v_row ->> 'taskType',
        v_row ->> 'name'
      )
    );
    v_stage_id := nullif(v_stage_ids ->> v_stage_code, '')::uuid;
    v_end := public.project_gantt_add_business_days(v_start, greatest(v_duration - 1, 0));

    insert into public.project_work_items (
      project_entity_id,
      project_record_id,
      stage_id,
      name,
      task_start_date,
      task_due_date,
      row_order,
      department_id,
      department_name,
      status,
      completion_percent,
      task_type,
      document_type,
      kit_code,
      section_codes,
      is_milestone,
      duration_business_days,
      stage_code,
      created_by
    )
    values (
      p_project_entity_id,
      p_project_record_id,
      v_stage_id,
      coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Без названия'),
      v_start,
      v_end,
      v_idx - 1,
      nullif(btrim(v_row ->> 'departmentCode'), ''),
      nullif(btrim(v_row ->> 'departmentName'), ''),
      'Не начата',
      0,
      nullif(btrim(v_row ->> 'taskType'), ''),
      nullif(btrim(v_row ->> 'documentType'), ''),
      nullif(btrim(v_row ->> 'kitCode'), ''),
      coalesce(
        (select array_agg(x) from jsonb_array_elements_text(coalesce(v_row -> 'sectionCodes', '[]'::jsonb)) as t(x)),
        '{}'::text[]
      ),
      v_is_milestone,
      v_duration,
      v_stage_code,
      auth.uid()
    )
    returning id into v_item_id;
    v_created := v_created + 1;
  end loop;

  insert into public.project_schedule_import_sessions (
    project_entity_id, project_record_id, status, rows, created_by
  )
  values (
    p_project_entity_id,
    p_project_record_id,
    'committed',
    p_rows,
    auth.uid()
  );

  return jsonb_build_object(
    'created', v_created,
    'startDate', v_start
  );
end;
$$;

grant execute on function public.project_schedule_import_commit(text, text, jsonb, date, boolean)
  to authenticated, service_role;

-- ─── Link insert helper ─────────────────────────────────────────────────────

create or replace function public.project_schedule_add_auto_link(
  p_project_entity_id text,
  p_project_record_id text,
  p_pred uuid,
  p_succ uuid,
  p_rule_code text,
  p_lag integer default 0,
  p_dep_type text default 'finish_to_start'
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_pred is null or p_succ is null or p_pred = p_succ then
    return;
  end if;
  insert into public.project_work_item_dependencies (
    project_entity_id,
    project_record_id,
    predecessor_work_item_id,
    successor_work_item_id,
    dependency_type,
    lag_business_days,
    source,
    rule_code,
    created_by
  )
  values (
    p_project_entity_id,
    p_project_record_id,
    p_pred,
    p_succ,
    p_dep_type::public.project_work_item_dependency_type,
    coalesce(p_lag, 0),
    'auto_rule',
    p_rule_code,
    auth.uid()
  )
  on conflict do nothing;
exception
  when unique_violation then
    null;
  when others then
    if sqlerrm like '%цикл%' or sqlerrm like '%cycle%' then
      null;
    else
      raise;
    end if;
end;
$$;

-- ─── Generate links ─────────────────────────────────────────────────────────

create or replace function public.project_schedule_generate_links(
  p_project_entity_id text,
  p_project_record_id text,
  p_regenerate boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_lag integer := coalesce(nullif(v_cfg ->> 'rdToPdLagBusinessDays', '')::integer, 0);
  v_count integer := 0;
  r record;
  prev_id uuid;
  chain_dept text;
  v_pred uuid;
  v_succ uuid;
  v_target text;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  if not p_regenerate and exists (
    select 1 from public.project_work_item_dependencies d
    where d.project_entity_id = p_project_entity_id
      and d.project_record_id = p_project_record_id
      and d.source = 'auto_rule'
  ) then
    raise exception 'Автосвязи уже созданы. Перегенерация только с подтверждением.';
  end if;

  delete from public.project_work_item_dependencies
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and source = 'auto_rule';

  -- Rule 1: intra-department sequential chain by row_order within department
  for r in
    select id, department_id, task_type, row_order
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and coalesce(department_id, '') <> ''
    order by department_id, row_order, id
  loop
    if chain_dept is distinct from r.department_id then
      chain_dept := r.department_id;
      prev_id := null;
    end if;
    if prev_id is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, prev_id, r.id, 'rule_1'
      );
      v_count := v_count + 1;
    end if;
    prev_id := r.id;
  end loop;

  -- Rule 2: remarks after RD → first PD of same department
  for r in
    select rd.id as rd_remarks_id, pd.id as pd_id
    from public.project_work_items rd
    join public.project_work_items pd
      on pd.project_entity_id = rd.project_entity_id
     and pd.project_record_id = rd.project_record_id
     and pd.department_id = rd.department_id
     and pd.document_type = 'ПД'
     and pd.task_type = 'documentation'
    where rd.project_entity_id = p_project_entity_id
      and rd.project_record_id = p_project_record_id
      and rd.task_type = 'remarks'
      and exists (
        select 1 from public.project_work_items x
        where x.project_entity_id = rd.project_entity_id
          and x.project_record_id = rd.project_record_id
          and x.department_id = rd.department_id
          and x.document_type = 'РД'
      )
  loop
    perform public.project_schedule_add_auto_link(
      p_project_entity_id, p_project_record_id,
      r.rd_remarks_id, r.pd_id, 'rule_2', v_lag
    );
    v_count := v_count + 1;
  end loop;

  -- Rule 3: assignment tasks → target department start tasks
  for r in
    select id, name, department_id
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and task_type = 'assignment'
  loop
    v_target := null;
    if r.name ~* 'МРО' then v_target := 'МРО';
    elsif r.name ~* 'ОАиС' then v_target := 'ОАиС';
    elsif r.name ~* 'ЭТО' then v_target := 'ЭТО';
    elsif r.name ~* 'ООВиК' then v_target := 'ООВиК';
    elsif r.name ~* 'ОВК|ОВиК' then v_target := 'ОВК';
    elsif r.name ~* 'АСО' then v_target := 'АСО';
    elsif r.name ~* 'СМО' then v_target := 'СМО';
    elsif r.name ~* '\mГП\M' then v_target := 'ГП';
    end if;
    if v_target is null then
      continue;
    end if;
    select id into v_succ
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = v_target
      and task_type in ('organizational', 'survey', 'design_study', 'documentation')
    order by row_order, id
    limit 1;
    if v_succ is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, r.id, v_succ, 'rule_3'
      );
      v_count := v_count + 1;
    end if;
  end loop;

  -- Rule 4: TХО gate (customer approval) → later assignment tasks of ТХО
  select id into v_pred
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'ТХО'
    and task_type = 'customer_approval'
  order by row_order
  limit 1;
  if v_pred is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id = 'ТХО'
        and task_type = 'assignment'
        and row_order > (
          select row_order from public.project_work_items where id = v_pred
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_4'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  select id into v_pred
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'МРО'
    and task_type = 'customer_approval'
  order by row_order
  limit 1;
  if v_pred is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id = 'МРО'
        and task_type = 'assignment'
        and row_order > (
          select row_order from public.project_work_items where id = v_pred
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_4'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  -- Rule 5: ASO structure calc ← MRO assignment + GIP survey
  select id into v_succ
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'АСО'
    and name ~* 'расчет строительных конструкций'
  limit 1;
  if v_succ is not null then
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'МРО'
      and task_type = 'assignment'
      and name ~* 'АСО'
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, v_succ, 'rule_5'
      );
      v_count := v_count + 1;
    end if;
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and name ~* 'обследование строительных конструкций'
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, v_succ, 'rule_5'
      );
      v_count := v_count + 1;
    end if;
  end if;

  -- Rule 6: RD GP ← assignments from MRO/ASO/ETO/OAiS/OVK/OOViK
  select id into v_succ
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'ГП'
    and document_type = 'РД'
  order by row_order
  limit 1;
  if v_succ is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and task_type = 'assignment'
        and department_id in ('МРО', 'АСО', 'ЭТО', 'ОАиС', 'ОВК', 'ООВиК')
        and name ~* 'ГП'
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, r.id, v_succ, 'rule_6'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  -- Rule 7: GIP summary docs ← department remarks (simplified)
  for r in
    select id from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and (
        name ~* 'рД пз|пд пз|псср пз|спецраздел'
        or document_type in ('РД', 'ПД', 'ПССР')
      )
      and task_type = 'documentation'
  loop
    for v_pred in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id is distinct from 'ГИП'
        and task_type = 'remarks'
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_7'
      );
      v_count := v_count + 1;
    end loop;
  end loop;

  -- Rule 8: expertise ← GIP remarks + NC
  for r in
    select id from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and task_type = 'expertise'
  loop
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and task_type = 'remarks'
    order by row_order
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_8'
      );
      v_count := v_count + 1;
    end if;
  end loop;

  -- Rule 9: TO(NK) tasks ← documentation by document_type keyword
  for r in
    select id, name, document_type from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ТО(НК)'
  loop
    for v_pred in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and task_type = 'documentation'
        and (
          (r.name ~* 'рД' and document_type = 'РД')
          or (r.name ~* 'пД' and document_type = 'ПД')
          or (r.name ~* 'псср' and document_type = 'ПССР')
          or (r.name ~* 'отр' and document_type = 'ОТР')
          or (r.name ~* 'ии' and document_type = 'Изыскания')
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_9'
      );
      v_count := v_count + 1;
    end loop;
  end loop;

  perform public.project_schedule_recalc_cpm(p_project_entity_id, p_project_record_id);

  return jsonb_build_object(
    'linksCreated', (
      select count(*)::integer
      from public.project_work_item_dependencies
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and source = 'auto_rule'
    )
  );
end;
$$;

grant execute on function public.project_schedule_generate_links(text, text, boolean)
  to authenticated, service_role;

-- ─── CPM recalculation ──────────────────────────────────────────────────────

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
  v_pred_ef date;
  v_succ_ls date;
  v_project_end date;
  v_changed boolean := true;
  v_pass integer;
  v_critical integer := 0;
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
      for v_edge in
        select d.*, p.early_finish as pred_ef
        from public.project_work_item_dependencies d
        join public.project_work_items p on p.id = d.predecessor_work_item_id
        where d.successor_work_item_id = v_item.id
      loop
        if v_edge.pred_ef is null then
          continue;
        end if;
        v_pred_ef := public.project_gantt_add_business_days(
          v_edge.pred_ef,
          1 + coalesce(v_edge.lag_business_days, 0)
        );
        if v_pred_ef > v_es then
          v_es := v_pred_ef;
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
        select d.*, s.late_start as succ_ls
        from public.project_work_item_dependencies d
        join public.project_work_items s on s.id = d.successor_work_item_id
        where d.predecessor_work_item_id = v_item.id
      loop
        if v_edge.succ_ls is null then
          continue;
        end if;
        v_succ_ls := public.project_gantt_add_business_days(
          v_edge.succ_ls,
          -(1 + coalesce(v_edge.lag_business_days, 0))
        );
        if v_succ_ls < v_lf then
          v_lf := v_succ_ls;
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

  -- Refresh stage bounds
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

-- Fix forward reference: generate_links calls recalc — recreate generate after recalc exists
-- (already defined above after helper; PostgreSQL resolves at call time for plpgsql)

-- ─── Slice ──────────────────────────────────────────────────────────────────

create or replace function public.project_schedule_slice(
  p_project_entity_id text,
  p_project_record_id text,
  p_scope_department_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_stages jsonb;
  v_items jsonb;
  v_deps jsonb;
  v_state record;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  select * into v_state
  from public.project_gantt_project_state
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  select coalesce(jsonb_agg(to_jsonb(s) order by s.sort_order, s.name), '[]'::jsonb)
  into v_stages
  from (
    select id, name, start_date, end_date, sort_order
    from public.project_stages
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
    order by sort_order, name
  ) s;

  select coalesce(jsonb_agg(to_jsonb(w) order by w.row_order, w.id), '[]'::jsonb)
  into v_items
  from (
    select
      id, stage_id, name, task_start_date, task_due_date, row_order,
      planned_hours, department_id, department_name, status, status_color,
      is_done, completion_percent, assignee_id, assignee_name, assignee_role,
      task_type, document_type, kit_code, section_codes, is_milestone,
      duration_business_days, early_start, early_finish, late_start, late_finish,
      total_float, is_critical, lock_reason, version, stage_code
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and (
        p_scope_department_id is null
        or department_id = p_scope_department_id
        or department_name = p_scope_department_id
      )
    order by row_order, id
  ) w;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.id), '[]'::jsonb)
  into v_deps
  from (
    select
      id, predecessor_work_item_id, successor_work_item_id,
      dependency_type::text as dependency_type,
      lag_business_days, source, rule_code
    from public.project_work_item_dependencies
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
  ) d;

  return jsonb_build_object(
    'project', jsonb_build_object(
      'id', p_project_record_id,
      'title', coalesce(v_state.project_title, ''),
      'status', case
        when v_state.operational_plan_state = 'published' then 'Опубликован'
        else 'Черновик'
      end,
      'leadingDepartmentId', v_state.leading_department_id,
      'leadingDepartmentName', v_state.leading_department_name
    ),
    'stages', v_stages,
    'workItems', v_items,
    'dependencies', v_deps
  );
end;
$$;

grant execute on function public.project_schedule_slice(text, text, text)
  to authenticated, service_role;

-- Manual dependency with source=manual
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
      and successor_work_item_id = p_successor_work_item_id;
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
