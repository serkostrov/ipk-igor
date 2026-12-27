-- RPC кадрового учёта времени и зарплаты. Экраны читают только эти функции.

create or replace function public.payroll_require_auth()
returns void
language plpgsql
stable
as $$
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Требуется авторизация' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.payroll_viewer_user_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.id
  from public.entity_records r
  where r.entity_id = public.payroll_users_entity_id()
    and r.auth_user_id = auth.uid()
  limit 1;
$$;

create or replace function public.payroll_viewer_role_name()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role_id text;
  v_name text;
  v_users text := public.payroll_users_entity_id();
  v_role_field text;
begin
  select f ->> 'id' into v_role_field
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
  where e.id = v_users
    and (f ->> 'systemKey' = 'role' or public.payroll_norm(f ->> 'name') = 'роль')
  limit 1;
  select r.field_values ->> v_role_field into v_role_id
  from public.entity_records r
  where r.id = public.payroll_viewer_user_id();
  select role ->> 'name' into v_name
  from jsonb_array_elements(coalesce(
    (select value -> 'roles' from public.app_documents where key = 'roles'),
    '[]'::jsonb
  )) role
  where role ->> 'id' = v_role_id
     or public.payroll_norm(role ->> 'name') = public.payroll_norm(v_role_id)
  limit 1;
  return coalesce(v_name, '');
end;
$$;

create or replace function public.payroll_access_scope()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_name text := public.payroll_norm(public.payroll_viewer_role_name());
begin
  if v_name = '' then
    return 'own';
  end if;
  if v_name like '%администратор%'
     or v_name like '%учредител%'
     or v_name like '%кдп%'
     or v_name like '%hr%'
     or v_name like '%бухгалтер%'
     or v_name like '%финанс%'
     or v_name like '%генеральн%директор%' then
    return 'all';
  end if;
  if v_name like '%руководител%'
     or v_name like '%директор%'
     or v_name like '%ги.%'
     or v_name like 'гип%'
     or v_name like '%ги %' then
    return 'department';
  end if;
  return 'own';
end;
$$;

create or replace function public.payroll_can_see_money()
returns boolean
language sql
stable
as $$
  select public.payroll_access_scope() = 'all'
      or public.payroll_norm(public.payroll_viewer_role_name()) like '%руководител%';
$$;

create or replace function public.payroll_can_edit_hr()
returns boolean
language sql
stable
as $$
  select public.payroll_access_scope() = 'all';
$$;

create or replace function public.payroll_visible_employee(p_employee_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_scope text := public.payroll_access_scope();
  v_me text := public.payroll_viewer_user_id();
  v_cfg jsonb := public.payroll_config();
  v_dept_field text := v_cfg -> 'userFields' ->> 'department';
  v_mgr_field text := v_cfg -> 'userFields' ->> 'manager';
  v_my_dept text;
  v_emp_dept text;
  v_mgr text;
begin
  if p_employee_id is null then
    return false;
  end if;
  if v_scope = 'all' then
    return true;
  end if;
  if p_employee_id = v_me then
    return true;
  end if;
  if v_scope = 'department' then
    select field_values ->> v_dept_field into v_my_dept
    from public.entity_records where id = v_me;
    select field_values ->> v_dept_field, field_values ->> v_mgr_field
      into v_emp_dept, v_mgr
    from public.entity_records where id = p_employee_id;
    if v_mgr is not null and v_mgr = v_me then
      return true;
    end if;
    return v_my_dept is not null and v_my_dept = v_emp_dept;
  end if;
  return false;
end;
$$;

create or replace function public.payroll_user_value(p_employee_id text, p_key text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.field_values ->> (public.payroll_config() -> 'userFields' ->> p_key)
  from public.entity_records r
  where r.id = p_employee_id;
$$;

create or replace function public.payroll_list_label(p_entity_id text, p_field_id text, p_raw text)
returns text
language sql
stable
as $$
  select coalesce(
    (
      select opt ->> 'name'
      from public.entities e,
           jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f,
           jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) opt
      where e.id = p_entity_id
        and f ->> 'id' = p_field_id
        and opt ->> 'id' = p_raw
      limit 1
    ),
    p_raw
  );
$$;

create or replace function public.payroll_iso_date(p_raw text)
returns date
language plpgsql
immutable
as $$
begin
  if p_raw is null or btrim(p_raw) = '' then
    return null;
  end if;
  if p_raw ~ '^\d{4}-\d{2}-\d{2}' then
    return substr(p_raw, 1, 10)::date;
  end if;
  return null;
exception when others then
  return null;
end;
$$;

create or replace function public.payroll_num(p_raw text)
returns numeric
language plpgsql
immutable
as $$
declare
  v text;
begin
  if p_raw is null or btrim(p_raw) = '' then
    return 0;
  end if;
  v := replace(replace(btrim(p_raw), ' ', ''), ',', '.');
  if v ~ '^[+-]?[0-9]+([.][0-9]+)?$' then
    return v::numeric;
  end if;
  return 0;
end;
$$;

create or replace function public.payroll_time_minutes(p_hhmm text)
returns int
language plpgsql
immutable
as $$
declare
  v_h int;
  v_m int;
begin
  if p_hhmm is null or p_hhmm !~ '^\d{1,2}:\d{2}' then
    return null;
  end if;
  v_h := split_part(p_hhmm, ':', 1)::int;
  v_m := split_part(p_hhmm, ':', 2)::int;
  return v_h * 60 + v_m;
end;
$$;

create or replace function public.payroll_schedule_hours(
  p_start text,
  p_end text,
  p_break_start text,
  p_break_end text
)
returns numeric
language plpgsql
immutable
as $$
declare
  v_start int := public.payroll_time_minutes(p_start);
  v_end int := public.payroll_time_minutes(p_end);
  v_bs int := public.payroll_time_minutes(p_break_start);
  v_be int := public.payroll_time_minutes(p_break_end);
  v_break int := 0;
begin
  if v_start is null or v_end is null or v_end <= v_start then
    return 8;
  end if;
  if v_bs is not null and v_be is not null and v_be > v_bs then
    v_break := v_be - v_bs;
  end if;
  return round(((v_end - v_start - v_break)::numeric) / 60, 2);
end;
$$;

create or replace function public.payroll_region_for_city(p_city text)
returns text
language sql
stable
as $$
  select coalesce(public.payroll_config() -> 'cityRegions' ->> p_city, '');
$$;

create or replace function public.payroll_is_working_day(p_date date, p_city text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cal jsonb := coalesce((select value from public.app_documents where key = 'work-calendar'), '{}'::jsonb);
  v_iso text := to_char(p_date, 'YYYY-MM-DD');
  v_dow int := extract(dow from p_date)::int;
  v_weekends jsonb := coalesce(v_cal -> 'weekendDays', '[0,6]'::jsonb);
  v_day jsonb;
  v_region text := public.payroll_region_for_city(p_city);
  v_region_days jsonb;
begin
  for v_day in select jsonb_array_elements(coalesce(v_cal -> 'specialDays', '[]'::jsonb))
  loop
    if v_iso >= coalesce(v_day ->> 'date', '')
       and v_iso <= coalesce(nullif(v_day ->> 'endDate', ''), v_day ->> 'date', '') then
      return coalesce(v_day ->> 'kind', 'holiday') = 'workday';
    end if;
  end loop;
  if v_region <> '' then
    v_region_days := coalesce(v_cal -> 'regions' -> v_region, '[]'::jsonb);
    for v_day in select jsonb_array_elements(v_region_days)
    loop
      if v_iso >= coalesce(v_day ->> 'date', '')
         and v_iso <= coalesce(nullif(v_day ->> 'endDate', ''), v_day ->> 'date', '') then
        return coalesce(v_day ->> 'kind', 'holiday') = 'workday';
      end if;
    end loop;
  end if;
  if v_weekends @> to_jsonb(v_dow) then
    return false;
  end if;
  -- Federal holidays used when the company calendar has no override.
  if to_char(p_date, 'MM-DD') in ('01-01','01-02','01-03','01-04','01-05','01-06','01-07','01-08','02-23','03-08','05-01','05-09','06-12','11-04') then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.payroll_schedule_on(p_employee_id text, p_date date)
returns public.payroll_schedules
language sql
stable
as $$
  select *
  from public.payroll_schedules s
  where s.employee_id = p_employee_id
    and s.effective_from <= p_date
  order by s.effective_from desc
  limit 1;
$$;

create or replace function public.payroll_tariff_on(p_employee_id text, p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payroll_config();
  v_entity text := v_cfg ->> 'tariffEntityId';
  v_emp text := v_cfg -> 'tariffFields' ->> 'employee';
  v_date text := v_cfg -> 'tariffFields' ->> 'date';
  v_values jsonb;
begin
  if v_entity is null then
    return '{}'::jsonb;
  end if;
  select r.field_values into v_values
  from public.entity_records r
  where r.entity_id = v_entity
    and r.field_values ->> v_emp = p_employee_id
    and coalesce(public.payroll_iso_date(r.field_values ->> v_date), '1900-01-01'::date) <= p_date
  order by coalesce(public.payroll_iso_date(r.field_values ->> v_date), '1900-01-01'::date) desc
  limit 1;
  if v_values is null then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'salary', public.payroll_num(v_values ->> (v_cfg -> 'tariffFields' ->> 'salary')),
    'premium', public.payroll_num(v_values ->> (v_cfg -> 'tariffFields' ->> 'premium')),
    'bonus', public.payroll_num(v_values ->> (v_cfg -> 'tariffFields' ->> 'bonus')),
    'kpi', public.payroll_num(v_values ->> (v_cfg -> 'tariffFields' ->> 'kpi')),
    'date', v_values ->> v_date
  );
end;
$$;

create or replace function public.payroll_tax_rates(p_date date)
returns jsonb
language plpgsql
stable
as $$
declare
  v_cfg jsonb := public.payroll_config();
  v_row jsonb;
  v_best jsonb;
begin
  for v_row in select jsonb_array_elements(coalesce(v_cfg -> 'taxRates', '[]'::jsonb))
  loop
    if coalesce(public.payroll_iso_date(v_row ->> 'from'), '1900-01-01'::date) <= p_date then
      v_best := v_row;
    end if;
  end loop;
  return coalesce(v_best, jsonb_build_object(
    'ndfl', coalesce((v_cfg ->> 'ndflRate')::numeric, 13),
    'insurance', coalesce((v_cfg ->> 'insuranceRate')::numeric, 30),
    'accident', coalesce((v_cfg ->> 'accidentRate')::numeric, 0.2)
  ));
end;
$$;

create or replace function public.payroll_round_money(p_value numeric)
returns numeric
language sql
immutable
as $$
  select round(coalesce(p_value, 0), 2);
$$;

create or replace function public.payroll_month_start(p_month text)
returns date
language sql
immutable
as $$
  select date_trunc('month', coalesce(public.payroll_iso_date(p_month || '-01'), public.payroll_iso_date(p_month), current_date))::date;
$$;

create or replace function public.payroll_clock_status(p_employee_id text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_emp text := coalesce(p_employee_id, public.payroll_viewer_user_id());
  v_today date := (timezone('Europe/Moscow', now()))::date;
  v_row public.payroll_attendance;
begin
  perform public.payroll_require_auth();
  if not public.payroll_visible_employee(v_emp) then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  select * into v_row from public.payroll_attendance
  where employee_id = v_emp and work_date = v_today;
  return jsonb_build_object(
    'employeeId', v_emp,
    'date', v_today,
    'startedAt', v_row.started_at,
    'endedAt', v_row.ended_at,
    'status', coalesce(v_row.status, 'idle'),
    'canStart', v_row.id is null or v_row.started_at is null,
    'canStop', v_row.started_at is not null and v_row.ended_at is null
  );
end;
$$;

create or replace function public.payroll_clock(p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_emp text := public.payroll_viewer_user_id();
  v_today date := (timezone('Europe/Moscow', now()))::date;
  v_now timestamptz := now();
  v_row public.payroll_attendance;
  v_id text;
begin
  perform public.payroll_require_auth();
  if v_emp is null then
    raise exception 'Не найден сотрудник текущей сессии';
  end if;
  select * into v_row from public.payroll_attendance
  where employee_id = v_emp and work_date = v_today
  for update;
  if p_action = 'start' then
    if v_row.id is not null and v_row.started_at is not null then
      return public.payroll_clock_status(v_emp);
    end if;
    v_id := coalesce(v_row.id, 'att-' || gen_random_uuid()::text);
    insert into public.payroll_attendance (
      id, employee_id, work_date, started_at, legal_entity_id, department_id, source, status
    ) values (
      v_id, v_emp, v_today, v_now,
      public.payroll_user_value(v_emp, 'legal'),
      public.payroll_user_value(v_emp, 'department'),
      'clock', 'open'
    )
    on conflict (employee_id, work_date) do update
      set started_at = coalesce(public.payroll_attendance.started_at, excluded.started_at),
          status = 'open';
  elsif p_action = 'stop' then
    if v_row.id is null or v_row.started_at is null then
      raise exception 'Сначала отметьте начало работы';
    end if;
    if v_row.ended_at is not null then
      return public.payroll_clock_status(v_emp);
    end if;
    update public.payroll_attendance
    set ended_at = v_now, status = 'closed'
    where id = v_row.id;
  else
    raise exception 'Неизвестное действие';
  end if;
  return public.payroll_clock_status(v_emp);
end;
$$;

create or replace function public.payroll_request_correction(
  p_attendance_id text,
  p_started_at timestamptz,
  p_ended_at timestamptz,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.payroll_attendance;
  v_id text := 'corr-' || gen_random_uuid()::text;
begin
  perform public.payroll_require_auth();
  select * into v_row from public.payroll_attendance where id = p_attendance_id;
  if v_row.id is null or not public.payroll_visible_employee(v_row.employee_id) then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'Укажите причину корректировки';
  end if;
  insert into public.payroll_attendance_corrections (
    id, attendance_id, employee_id, work_date, old_started_at, old_ended_at,
    new_started_at, new_ended_at, reason, status, requested_by
  ) values (
    v_id, v_row.id, v_row.employee_id, v_row.work_date, v_row.started_at, v_row.ended_at,
    p_started_at, p_ended_at, p_reason,
    case when public.payroll_can_edit_hr() then 'approved' else 'requested' end,
    public.payroll_viewer_user_id()
  );
  if public.payroll_can_edit_hr() then
    update public.payroll_attendance
    set started_at = p_started_at,
        ended_at = p_ended_at,
        status = case when p_ended_at is null then 'open' else 'closed' end,
        source = 'correction'
    where id = v_row.id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.payroll_decide_correction(p_id text, p_approve boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.payroll_attendance_corrections;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() and public.payroll_access_scope() <> 'department' then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  select * into v_row from public.payroll_attendance_corrections where id = p_id;
  if v_row.id is null then
    raise exception 'Запрос не найден';
  end if;
  update public.payroll_attendance_corrections
  set status = case when p_approve then 'approved' else 'rejected' end,
      decided_by = public.payroll_viewer_user_id(),
      decided_at = now()
  where id = p_id;
  if p_approve then
    update public.payroll_attendance
    set started_at = v_row.new_started_at,
        ended_at = v_row.new_ended_at,
        status = case when v_row.new_ended_at is null then 'open' else 'closed' end,
        source = 'correction'
    where id = v_row.attendance_id;
  end if;
  return jsonb_build_object('id', p_id, 'approved', p_approve);
end;
$$;

create or replace function public.payroll_save_absence(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := coalesce(nullif(p_payload ->> 'id', ''), 'abs-' || gen_random_uuid()::text);
  v_emp text := p_payload ->> 'employeeId';
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  insert into public.payroll_absences (
    id, employee_id, kind, date_from, date_to, hours, status, comment, created_by
  ) values (
    v_id,
    v_emp,
    p_payload ->> 'kind',
    public.payroll_iso_date(p_payload ->> 'dateFrom'),
    public.payroll_iso_date(p_payload ->> 'dateTo'),
    nullif(p_payload ->> 'hours', '')::numeric,
    coalesce(p_payload ->> 'status', 'draft'),
    coalesce(p_payload ->> 'comment', ''),
    public.payroll_viewer_user_id()
  )
  on conflict (id) do update set
    kind = excluded.kind,
    date_from = excluded.date_from,
    date_to = excluded.date_to,
    hours = excluded.hours,
    status = excluded.status,
    comment = excluded.comment;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.payroll_save_schedule(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := coalesce(nullif(p_payload ->> 'id', ''), 'sch-' || gen_random_uuid()::text);
  v_hours numeric;
  v_users text := public.payroll_users_entity_id();
  v_work_field text := public.payroll_config() -> 'userFields' ->> 'workTime';
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  v_hours := coalesce(
    nullif(p_payload ->> 'hoursNorm', '')::numeric,
    public.payroll_schedule_hours(
      p_payload ->> 'startTime',
      p_payload ->> 'endTime',
      p_payload ->> 'breakStart',
      p_payload ->> 'breakEnd'
    )
  );
  insert into public.payroll_schedules (
    id, employee_id, effective_from, mode, start_time, end_time, break_start, break_end, hours_norm
  ) values (
    v_id,
    p_payload ->> 'employeeId',
    public.payroll_iso_date(p_payload ->> 'effectiveFrom'),
    coalesce(p_payload ->> 'mode', '5/2'),
    coalesce(p_payload ->> 'startTime', '09:00'),
    coalesce(p_payload ->> 'endTime', '18:00'),
    coalesce(p_payload ->> 'breakStart', '13:00'),
    coalesce(p_payload ->> 'breakEnd', '14:00'),
    v_hours
  )
  on conflict (employee_id, effective_from) do update set
    mode = excluded.mode,
    start_time = excluded.start_time,
    end_time = excluded.end_time,
    break_start = excluded.break_start,
    break_end = excluded.break_end,
    hours_norm = excluded.hours_norm;
  if v_work_field is not null then
    update public.entity_records
    set field_values = jsonb_set(
          field_values,
          array[v_work_field],
          to_jsonb(
            coalesce(p_payload ->> 'startTime', '09:00') || '–' ||
            coalesce(p_payload ->> 'endTime', '18:00') || ', перерыв ' ||
            coalesce(p_payload ->> 'breakStart', '13:00') || '–' ||
            coalesce(p_payload ->> 'breakEnd', '14:00')
          ),
          true
        ),
        updated_at = now()
    where id = p_payload ->> 'employeeId'
      and entity_id = v_users;
  end if;
  return jsonb_build_object('id', v_id, 'hoursNorm', v_hours);
end;
$$;

create or replace function public.payroll_save_child(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := coalesce(nullif(p_payload ->> 'id', ''), 'child-' || gen_random_uuid()::text);
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() and p_payload ->> 'employeeId' <> public.payroll_viewer_user_id() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  insert into public.payroll_children (id, employee_id, birth_date, note, created_by)
  values (
    v_id,
    p_payload ->> 'employeeId',
    public.payroll_iso_date(p_payload ->> 'birthDate'),
    coalesce(p_payload ->> 'note', ''),
    public.payroll_viewer_user_id()
  )
  on conflict (id) do update set
    birth_date = excluded.birth_date,
    note = excluded.note;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.payroll_absence_on(p_employee_id text, p_date date)
returns public.payroll_absences
language sql
stable
as $$
  select *
  from public.payroll_absences a
  where a.employee_id = p_employee_id
    and a.status in ('approved', 'confirmed', 'Согласован', 'Утверждён')
    and p_date between a.date_from and a.date_to
  order by a.created_at desc
  limit 1;
$$;

create or replace function public.payroll_day_code(p_kind text, p_code text)
returns text
language sql
immutable
as $$
  select case
    when p_code is not null and p_code <> '' then p_code
    when p_kind in ('annual_vacation', 'Ежегодный оплачиваемый отпуск') then 'ОТ'
    when p_kind in ('unpaid', 'Отпуск без сохранения зарплаты', 'Административный отпуск', 'admin') then 'ДО'
    when p_kind in ('sick', 'Больничный') then 'Б'
    when p_kind in ('maternity', 'Беременность и роды') then 'Р'
    when p_kind in ('childcare', 'Уход за ребёнком') then 'ОЖ'
    when p_kind in ('truancy', 'Неявка без подтверждённого основания') then 'НН'
    when p_kind in ('tkp', 'Расчёт ТКП') then 'ТКП'
    when p_kind in ('idle', 'Простой') then 'ПР'
    else 'Я'
  end;
$$;

create or replace function public.payroll_build_timesheet_row(p_employee_id text, p_month date)
returns public.payroll_timesheets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := date_trunc('month', p_month)::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_day date;
  v_city text := public.payroll_list_label(
    public.payroll_users_entity_id(),
    public.payroll_config() -> 'userFields' ->> 'city',
    public.payroll_user_value(p_employee_id, 'city')
  );
  v_hire date := public.payroll_iso_date(public.payroll_user_value(p_employee_id, 'hire'));
  v_fire date := public.payroll_iso_date(public.payroll_user_value(p_employee_id, 'fire'));
  v_sched public.payroll_schedules;
  v_att public.payroll_attendance;
  v_abs public.payroll_absences;
  v_working boolean;
  v_hours numeric;
  v_norm_day numeric;
  v_code text;
  v_days jsonb := '[]'::jsonb;
  v_norm_days numeric := 0;
  v_norm_hours numeric := 0;
  v_fact_days numeric := 0;
  v_fact_hours numeric := 0;
  v_vac numeric := 0;
  v_unpaid numeric := 0;
  v_sick numeric := 0;
  v_other numeric := 0;
  v_weekend numeric := 0;
  v_dev int := 0;
  v_status text := 'forming';
  v_existing public.payroll_timesheets;
  v_id text;
  v_row public.payroll_timesheets;
  v_start_min int;
  v_end_min int;
  v_break int;
  v_round int := coalesce((public.payroll_config() ->> 'roundMinutes')::int, 1);
begin
  select * into v_existing
  from public.payroll_timesheets
  where employee_id = p_employee_id and month = v_from
  order by version desc
  limit 1;
  if v_existing.id is not null and v_existing.status = 'closed' then
    return v_existing;
  end if;

  v_day := v_from;
  while v_day <= v_to loop
    if (v_hire is not null and v_day < v_hire) or (v_fire is not null and v_day > v_fire) then
      v_day := v_day + 1;
      continue;
    end if;
    v_working := public.payroll_is_working_day(v_day, v_city);
    select * into v_sched from public.payroll_schedule_on(p_employee_id, v_day);
    v_norm_day := coalesce(v_sched.hours_norm, public.payroll_schedule_hours('09:00','18:00','13:00','14:00'));
    select * into v_att from public.payroll_attendance
    where employee_id = p_employee_id and work_date = v_day;
    select * into v_abs from public.payroll_absence_on(p_employee_id, v_day);
    v_hours := 0;
    v_code := case when v_working then 'Я' else 'В' end;
    if not v_working then
      v_weekend := v_weekend + 1;
    else
      v_norm_days := v_norm_days + 1;
      v_norm_hours := v_norm_hours + v_norm_day;
    end if;
    if v_abs.id is not null then
      v_code := public.payroll_day_code(v_abs.kind, '');
      if v_code = 'ОТ' then v_vac := v_vac + 1;
      elsif v_code = 'ДО' then v_unpaid := v_unpaid + 1;
      elsif v_code = 'Б' then v_sick := v_sick + 1;
      else v_other := v_other + 1;
      end if;
      if v_att.started_at is not null then
        v_code := 'ПРВ';
        v_dev := v_dev + 1;
      end if;
      if v_abs.hours is not null and v_working and v_code not in ('ДО') then
        v_hours := greatest(v_norm_day - v_abs.hours, 0);
      end if;
    elsif v_att.started_at is not null then
      v_start_min := extract(hour from timezone('Europe/Moscow', v_att.started_at))::int * 60
        + extract(minute from timezone('Europe/Moscow', v_att.started_at))::int;
      if v_att.ended_at is null then
        v_code := 'НК';
        v_dev := v_dev + 1;
      else
        v_end_min := extract(hour from timezone('Europe/Moscow', v_att.ended_at))::int * 60
          + extract(minute from timezone('Europe/Moscow', v_att.ended_at))::int;
        v_break := 0;
        if v_sched.break_start is not null then
          v_break := greatest(
            least(v_end_min, public.payroll_time_minutes(v_sched.break_end))
            - greatest(v_start_min, public.payroll_time_minutes(v_sched.break_start)),
            0
          );
        else
          v_break := greatest(least(v_end_min, 14*60) - greatest(v_start_min, 13*60), 0);
        end if;
        v_hours := greatest(v_end_min - v_start_min - v_break, 0)::numeric / 60;
        if v_round > 1 then
          v_hours := round(v_hours * 60 / v_round) * v_round / 60;
        else
          v_hours := round(v_hours, 2);
        end if;
        if v_working then
          v_fact_days := v_fact_days + 1;
          v_fact_hours := v_fact_hours + v_hours;
        end if;
      end if;
    elsif v_working then
      v_code := 'НТ';
      v_dev := v_dev + 1;
    end if;
    v_days := v_days || jsonb_build_array(jsonb_build_object(
      'date', v_day,
      'code', v_code,
      'working', v_working,
      'normHours', case when v_working then v_norm_day else 0 end,
      'factHours', v_hours,
      'absence', v_abs.kind
    ));
    v_day := v_day + 1;
  end loop;

  v_id := coalesce(v_existing.id, 'ts-' || gen_random_uuid()::text);
  insert into public.payroll_timesheets as t (
    id, employee_id, month, status, version, norm_days, norm_hours, fact_days, fact_hours,
    paid_vacation_days, unpaid_days, sick_days, other_absence_days, weekend_days,
    overtime_hours, deviation_count, payload, updated_at
  ) values (
    v_id, p_employee_id, v_from, coalesce(v_existing.status, 'forming'),
    coalesce(v_existing.version, 1),
    v_norm_days, v_norm_hours, v_fact_days, v_fact_hours,
    v_vac, v_unpaid, v_sick, v_other, v_weekend, 0, v_dev,
    jsonb_build_object('days', v_days, 'city', v_city),
    now()
  )
  on conflict (employee_id, month, version) do update set
    status = case when t.status = 'closed' then t.status else t.status end,
    norm_days = excluded.norm_days,
    norm_hours = excluded.norm_hours,
    fact_days = excluded.fact_days,
    fact_hours = excluded.fact_hours,
    paid_vacation_days = excluded.paid_vacation_days,
    unpaid_days = excluded.unpaid_days,
    sick_days = excluded.sick_days,
    other_absence_days = excluded.other_absence_days,
    weekend_days = excluded.weekend_days,
    deviation_count = excluded.deviation_count,
    payload = excluded.payload,
    updated_at = now()
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.payroll_timesheet_month(
  p_month text,
  p_legal_entity_id text default null,
  p_department_id text default null,
  p_employee_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_users text := public.payroll_users_entity_id();
  v_rows jsonb := '[]'::jsonb;
  v_emp record;
  v_ts public.payroll_timesheets;
begin
  perform public.payroll_require_auth();
  for v_emp in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_users
  loop
    if p_employee_id is not null and v_emp.id <> p_employee_id then
      continue;
    end if;
    if not public.payroll_visible_employee(v_emp.id) then
      continue;
    end if;
    if p_legal_entity_id is not null
       and coalesce(v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'legal'), '') <> p_legal_entity_id then
      continue;
    end if;
    if p_department_id is not null
       and coalesce(v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'department'), '') <> p_department_id then
      continue;
    end if;
    if public.payroll_iso_date(v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'hire')) is not null
       and public.payroll_iso_date(v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'hire'))
         > (v_from + interval '1 month - 1 day')::date then
      continue;
    end if;
    select * into v_ts
    from public.payroll_timesheets
    where employee_id = v_emp.id and month = v_from
    order by version desc
    limit 1;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'employeeId', v_emp.id,
      'name', v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'name'),
      'legalEntityId', v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'legal'),
      'departmentId', v_emp.field_values ->> (public.payroll_config() -> 'userFields' ->> 'department'),
      'status', coalesce(v_ts.status, 'forming'),
      'normDays', coalesce(v_ts.norm_days, 0),
      'normHours', coalesce(v_ts.norm_hours, 0),
      'factDays', coalesce(v_ts.fact_days, 0),
      'factHours', coalesce(v_ts.fact_hours, 0),
      'vacationDays', coalesce(v_ts.paid_vacation_days, 0),
      'unpaidDays', coalesce(v_ts.unpaid_days, 0),
      'sickDays', coalesce(v_ts.sick_days, 0),
      'deviations', coalesce(v_ts.deviation_count, 0),
      'days', coalesce(v_ts.payload -> 'days', '[]'::jsonb)
    ));
  end loop;
  return jsonb_build_object(
    'month', to_char(v_from, 'YYYY-MM'),
    'scope', public.payroll_access_scope(),
    'rows', v_rows
  );
end;
$$;

create or replace function public.payroll_rebuild_timesheet(p_month text, p_employee_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_emp record;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() and public.payroll_access_scope() <> 'department' then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  for v_emp in
    select id from public.entity_records where entity_id = public.payroll_users_entity_id()
  loop
    if p_employee_id is not null and v_emp.id <> p_employee_id then
      continue;
    end if;
    if not public.payroll_visible_employee(v_emp.id) then
      continue;
    end if;
    perform public.payroll_build_timesheet_row(v_emp.id, v_from);
  end loop;
  return public.payroll_timesheet_month(p_month, null, null, p_employee_id);
end;
$$;

create or replace function public.payroll_set_timesheet_status(
  p_month text,
  p_employee_id text,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  perform public.payroll_build_timesheet_row(p_employee_id, v_from);
  update public.payroll_timesheets
  set status = p_status, updated_at = now()
  where employee_id = p_employee_id and month = v_from
    and version = (
      select max(version) from public.payroll_timesheets
      where employee_id = p_employee_id and month = v_from
    );
  return jsonb_build_object('ok', true);
end;
$$;
