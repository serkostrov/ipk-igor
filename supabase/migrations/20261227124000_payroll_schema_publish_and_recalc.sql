-- Публикация схемы карточки, пересчёт при изменении источника и уточнение расчёта.

create or replace function public.payroll_publish_entity(p_entity_id text, p_message text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_next int;
begin
  if p_entity_id is null then
    return null;
  end if;
  select definition into v_def from public.entities where id = p_entity_id;
  if v_def is null then
    return null;
  end if;
  v_next := coalesce(
    (select published_version from public.entities where id = p_entity_id),
    (select max(version) from public.entity_schema_versions where entity_id = p_entity_id),
    0
  ) + 1;
  update public.entities
  set published_version = v_next,
      updated_at = now()
  where id = p_entity_id;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (p_entity_id, v_next, v_def, p_message)
  on conflict (entity_id, version) do nothing;
  update public.entity_records
  set schema_version = v_next
  where entity_id = p_entity_id
    and coalesce(schema_version, 0) < v_next;
  return v_next;
end;
$$;

do $publish$
declare
  v_cfg jsonb := public.payroll_config();
  v_id text;
begin
  perform public.payroll_publish_entity(
    public.payroll_users_entity_id(),
    'Карточка сотрудника: дата рождения, дети, график и окончание испытательного срока'
  );
  foreach v_id in array array[
    v_cfg ->> 'tariffEntityId',
    v_cfg ->> 'childrenEntityId',
    v_cfg ->> 'scheduleEntityId',
    v_cfg ->> 'absenceEntityId',
    v_cfg ->> 'attendanceEntityId',
    v_cfg ->> 'timesheetEntityId',
    v_cfg ->> 'accrualEntityId',
    v_cfg ->> 'payoutEntityId',
    v_cfg ->> 'averageEntityId',
    v_cfg ->> 'sfrEntityId'
  ]
  loop
    perform public.payroll_publish_entity(v_id, 'Кадровый модуль: публикация схемы');
  end loop;
end;
$publish$;

create or replace function public.payroll_refresh_employee(
  p_employee_id text,
  p_from date,
  p_to date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_from)::date;
  v_end date := date_trunc('month', coalesce(p_to, p_from))::date;
begin
  if p_employee_id is null or p_from is null then
    return;
  end if;
  while v_month <= v_end loop
    perform public.payroll_build_timesheet_row(p_employee_id, v_month);
    perform public.payroll_calc_employee(p_employee_id, v_month);
    v_month := (v_month + interval '1 month')::date;
  end loop;
end;
$$;

create or replace function public.payroll_calc_employee(p_employee_id text, p_month date)
returns public.payroll_accruals
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := date_trunc('month', p_month)::date;
  v_mid date := (date_trunc('month', p_month) + interval '14 days')::date;
  v_to date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_ts public.payroll_timesheets;
  v_tariff jsonb;
  v_rates jsonb := public.payroll_tax_rates(v_to);
  v_norm numeric;
  v_salary_pay numeric := 0;
  v_premium_pay numeric := 0;
  v_adv numeric := 0;
  v_pay2 numeric := 0;
  v_vac numeric := 0;
  v_sick_emp numeric := 0;
  v_sick_sfr numeric := 0;
  v_avg jsonb;
  v_day jsonb;
  v_code text;
  v_date date;
  v_hours numeric;
  v_vac_days int := 0;
  v_sick_days int := 0;
  v_daily numeric;
  v_pct numeric;
  v_sfr_ok boolean;
  v_accrued numeric;
  v_ndfl numeric;
  v_ins numeric;
  v_acc numeric;
  v_existing public.payroll_accruals;
  v_row public.payroll_accruals;
  v_staff text;
  v_group text;
  v_day_salary numeric;
  v_day_premium numeric;
begin
  select * into v_existing
  from public.payroll_accruals
  where employee_id = p_employee_id and month = v_from
  order by version desc limit 1;
  if v_existing.id is not null and v_existing.status = 'closed' then
    return v_existing;
  end if;

  v_ts := public.payroll_build_timesheet_row(p_employee_id, v_from);
  v_norm := nullif(v_ts.norm_hours, 0);

  for v_day in select jsonb_array_elements(coalesce(v_ts.payload -> 'days', '[]'::jsonb))
  loop
    v_code := v_day ->> 'code';
    v_date := (v_day ->> 'date')::date;
    v_hours := coalesce((v_day ->> 'factHours')::numeric, 0);
    if v_code = 'ОТ' then v_vac_days := v_vac_days + 1; end if;
    if v_code = 'Б' then v_sick_days := v_sick_days + 1; end if;
    v_tariff := public.payroll_tariff_on(p_employee_id, v_date);
    v_day_salary := coalesce((v_tariff ->> 'salary')::numeric, 0);
    v_day_premium := coalesce((v_tariff ->> 'premium')::numeric, 0);
    if v_norm is not null and v_hours > 0 then
      v_salary_pay := v_salary_pay + v_day_salary * v_hours / v_norm;
      v_premium_pay := v_premium_pay + v_day_premium * v_hours / v_norm;
      if v_date <= v_mid then
        v_adv := v_adv + v_day_salary * v_hours / v_norm;
      else
        v_pay2 := v_pay2 + v_day_salary * v_hours / v_norm + v_day_premium * v_hours / v_norm;
      end if;
    end if;
  end loop;

  v_salary_pay := public.payroll_round_money(v_salary_pay);
  v_premium_pay := public.payroll_round_money(v_premium_pay);
  v_adv := public.payroll_round_money(v_adv);
  v_pay2 := public.payroll_round_money(v_pay2);
  v_tariff := public.payroll_tariff_on(p_employee_id, v_to);

  v_avg := public.payroll_average_daily(p_employee_id, v_from);
  v_daily := coalesce((v_avg ->> 'daily')::numeric, 0);
  if v_vac_days > 0 then
    v_vac := public.payroll_round_money(v_daily * v_vac_days);
  end if;

  if v_sick_days > 0 then
    select exists(
      select 1 from public.payroll_sfr_earnings s
      where s.employee_id = p_employee_id and s.verified
    ) into v_sfr_ok;
    if not v_sfr_ok and coalesce((v_avg ->> 'months')::int, 0) = 0 then
      v_sick_emp := 0;
      v_sick_sfr := 0;
    else
      v_pct := public.payroll_sick_percent(public.payroll_experience_years(p_employee_id, v_to));
      v_sick_emp := public.payroll_round_money(v_daily * v_pct / 100 * least(v_sick_days, 3));
      v_sick_sfr := public.payroll_round_money(v_daily * v_pct / 100 * greatest(v_sick_days - 3, 0));
    end if;
  end if;

  v_accrued := public.payroll_round_money(v_adv + v_pay2 + v_vac + v_sick_emp);
  v_ndfl := public.payroll_round_money(v_accrued * coalesce((v_rates ->> 'ndfl')::numeric, 13) / 100);
  v_ins := public.payroll_round_money(v_accrued * coalesce((v_rates ->> 'insurance')::numeric, 30) / 100);
  v_acc := public.payroll_round_money(v_accrued * coalesce((v_rates ->> 'accident')::numeric, 0.2) / 100);

  v_staff := public.payroll_list_label(
    public.payroll_users_entity_id(),
    public.payroll_config() -> 'userFields' ->> 'staffKind',
    public.payroll_user_value(p_employee_id, 'staffKind')
  );
  v_group := case
    when v_vac_days > 0 or v_sick_days > 0 then 'fixed'
    else 'direct'
  end;

  insert into public.payroll_accruals as a (
    id, employee_id, month, legal_entity_id, department_id,
    salary_amount, premium_amount, vacation_amount, sick_employer_amount, sick_sfr_amount,
    ndfl_amount, insurance_amount, accident_amount, withheld_amount, accrued_amount,
    payable_amount, advance_amount, salary_payout_amount, fot_group, status, source, inputs, version
  ) values (
    coalesce(v_existing.id, 'acc-' || gen_random_uuid()::text),
    p_employee_id, v_from,
    public.payroll_user_value(p_employee_id, 'legal'),
    public.payroll_user_value(p_employee_id, 'department'),
    v_salary_pay, v_premium_pay, v_vac, v_sick_emp, v_sick_sfr,
    v_ndfl, v_ins, v_acc, v_ndfl, v_accrued,
    public.payroll_round_money(v_accrued - v_ndfl),
    v_adv, v_pay2, v_group,
    coalesce(v_existing.status, 'formed'),
    'calc',
    jsonb_build_object(
      'tariff', v_tariff,
      'normHours', v_ts.norm_hours,
      'salaryPay', v_salary_pay,
      'premiumPay', v_premium_pay,
      'average', v_avg,
      'vacationDays', v_vac_days,
      'sickDays', v_sick_days,
      'rates', v_rates,
      'needsSickData', v_sick_days > 0 and v_sick_emp = 0 and v_sick_sfr = 0,
      'formulaVersion', coalesce(public.payroll_config() ->> 'formulaVersion', 'payroll-v1')
    ),
    coalesce(v_existing.version, 1)
  )
  on conflict (employee_id, month, version) do update set
    salary_amount = excluded.salary_amount,
    premium_amount = excluded.premium_amount,
    vacation_amount = excluded.vacation_amount,
    sick_employer_amount = excluded.sick_employer_amount,
    sick_sfr_amount = excluded.sick_sfr_amount,
    ndfl_amount = excluded.ndfl_amount,
    insurance_amount = excluded.insurance_amount,
    accident_amount = excluded.accident_amount,
    withheld_amount = excluded.withheld_amount,
    accrued_amount = excluded.accrued_amount,
    payable_amount = excluded.payable_amount,
    advance_amount = excluded.advance_amount,
    salary_payout_amount = excluded.salary_payout_amount,
    fot_group = excluded.fot_group,
    inputs = excluded.inputs
  returning * into v_row;
  return v_row;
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
  perform public.payroll_refresh_employee(v_emp, v_today, v_today);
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
    perform public.payroll_refresh_employee(v_row.employee_id, v_row.work_date, v_row.work_date);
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
    perform public.payroll_refresh_employee(v_row.employee_id, v_row.work_date, v_row.work_date);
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
  v_from date := public.payroll_iso_date(p_payload ->> 'dateFrom');
  v_to date := public.payroll_iso_date(p_payload ->> 'dateTo');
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
    v_from,
    v_to,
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
  perform public.payroll_refresh_employee(v_emp, v_from, v_to);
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
  v_from date := public.payroll_iso_date(p_payload ->> 'effectiveFrom');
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
    v_from,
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
  perform public.payroll_refresh_employee(
    p_payload ->> 'employeeId',
    v_from,
    (timezone('Europe/Moscow', now()))::date
  );
  return jsonb_build_object('id', v_id, 'hoursNorm', v_hours);
end;
$$;

create or replace function public.payroll_control_payload(p_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_to date := (v_from + interval '1 month - 1 day')::date;
begin
  perform public.payroll_require_auth();
  return jsonb_build_object(
    'attendance', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id,
        'employeeId', a.employee_id,
        'name', public.payroll_user_value(a.employee_id, 'name'),
        'date', a.work_date,
        'startedAt', a.started_at,
        'endedAt', a.ended_at,
        'status', a.status,
        'source', a.source
      ) order by a.work_date, a.employee_id), '[]'::jsonb)
      from public.payroll_attendance a
      where a.work_date between v_from and v_to
        and public.payroll_visible_employee(a.employee_id)
    ),
    'corrections', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'attendanceId', c.attendance_id,
        'employeeId', c.employee_id,
        'name', public.payroll_user_value(c.employee_id, 'name'),
        'date', c.work_date,
        'reason', c.reason,
        'status', c.status,
        'newStartedAt', c.new_started_at,
        'newEndedAt', c.new_ended_at
      ) order by c.created_at desc), '[]'::jsonb)
      from public.payroll_attendance_corrections c
      where c.work_date between v_from and v_to
        and public.payroll_visible_employee(c.employee_id)
    ),
    'absences', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id,
        'employeeId', a.employee_id,
        'name', public.payroll_user_value(a.employee_id, 'name'),
        'kind', a.kind,
        'from', a.date_from,
        'to', a.date_to,
        'hours', a.hours,
        'status', a.status
      ) order by a.date_from desc), '[]'::jsonb)
      from public.payroll_absences a
      where a.date_from <= v_to
        and a.date_to >= v_from
        and public.payroll_visible_employee(a.employee_id)
    )
  );
end;
$$;

create or replace function public.payroll_fill_payment_request(
  p_request_id text,
  p_month text,
  p_department_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payroll_config();
  v_entity text := v_cfg ->> 'paymentRequestEntityId';
  v_from date := public.payroll_month_start(p_month);
  v_sum numeric := 0;
  v_row record;
  v_req record;
  v_employee text;
  v_staff text;
  v_article text;
  v_legal text;
  v_amount_net text;
  v_amount_gross text;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  select * into v_req
  from public.entity_records
  where id = p_request_id and entity_id = v_entity;
  if v_req.id is null then
    raise exception 'Заявка не найдена';
  end if;
  v_employee := nullif(v_req.field_values ->> public.payroll_field_id(v_entity, 'Сотрудник'), '');
  for v_row in
    select * from public.payroll_accruals a
    where a.month = v_from
      and a.version = (
        select max(version) from public.payroll_accruals x
        where x.employee_id = a.employee_id and x.month = a.month
      )
      and (p_department_id is null or a.department_id = p_department_id)
      and (v_employee is null or a.employee_id = v_employee)
  loop
    v_sum := v_sum + coalesce(v_row.payable_amount, 0);
    v_legal := coalesce(v_legal, v_row.legal_entity_id);
    v_employee := coalesce(v_employee, v_row.employee_id);
  end loop;
  v_staff := public.payroll_list_label(
    public.payroll_users_entity_id(),
    v_cfg -> 'userFields' ->> 'staffKind',
    public.payroll_user_value(v_employee, 'staffKind')
  );
  v_article := public.payroll_pick_article(v_legal, v_staff, 'salary');
  v_amount_net := public.payroll_field_id(v_entity, 'Сумма платежа (без НДС)');
  v_amount_gross := public.payroll_field_id(v_entity, 'Сумма платежа  (с НДС)');
  update public.entity_records
  set field_values = field_values
        || jsonb_strip_nulls(jsonb_build_object(
          v_amount_net, v_sum::text,
          v_amount_gross, v_sum::text,
          public.payroll_field_id(v_entity, 'Статья затрат'), v_article,
          public.payroll_field_id(v_entity, 'Юрлицо'), v_legal,
          public.payroll_field_id(v_entity, 'Сотрудник'), v_employee,
          public.payroll_field_id(v_entity, 'Комментарий к платежу'),
            'Автозаполнение за ' || to_char(v_from, 'MM.YYYY')
        )),
      updated_at = now()
  where id = p_request_id and entity_id = v_entity;
  return jsonb_build_object('amount', v_sum, 'articleId', v_article);
end;
$$;

create or replace function public.payroll_create_payment_requests(p_month text, p_period text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_cfg jsonb := public.payroll_config();
  v_entity text := v_cfg ->> 'paymentRequestEntityId';
  v_type_field text;
  v_type_opt text;
  v_row record;
  v_id text;
  v_created int := 0;
  v_staff text;
  v_article text;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  if v_entity is null then
    raise exception 'Не настроена сущность заявки на оплату';
  end if;
  v_type_field := public.payroll_field_id(v_entity, 'Тип заявки');
  select opt ->> 'id' into v_type_opt
  from public.entities e,
       jsonb_array_elements(e.definition -> 'fields') f,
       jsonb_array_elements(f -> 'listOptions') opt
  where e.id = v_entity
    and f ->> 'id' = v_type_field
    and public.payroll_norm(opt ->> 'name') = public.payroll_norm('Выплата сотруднику')
  limit 1;

  for v_row in
    select p.*, a.legal_entity_id, a.salary_amount, a.premium_amount
    from public.payroll_payouts p
    join public.payroll_accruals a on a.employee_id = p.employee_id and a.month = p.month
    where p.month = v_from
      and (p_period is null or p.period_kind = p_period)
      and p.payment_request_id is null
      and a.version = (select max(version) from public.payroll_accruals x where x.employee_id = a.employee_id and x.month = a.month)
  loop
    v_staff := public.payroll_list_label(
      public.payroll_users_entity_id(),
      v_cfg -> 'userFields' ->> 'staffKind',
      public.payroll_user_value(v_row.employee_id, 'staffKind')
    );
    v_article := public.payroll_pick_article(v_row.legal_entity_id, v_staff, 'salary');
    v_id := 'record-' || gen_random_uuid()::text;
    insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
    values (
      v_id,
      v_entity,
      jsonb_strip_nulls(jsonb_build_object(
        public.payroll_field_id(v_entity, 'Название'),
          'Зарплата ' || to_char(v_from, 'MM.YYYY') || ' / ' || coalesce(public.payroll_user_value(v_row.employee_id, 'name'), ''),
        v_type_field, v_type_opt,
        public.payroll_field_id(v_entity, 'Сотрудник'), v_row.employee_id,
        public.payroll_field_id(v_entity, 'Юрлицо'), v_row.legal_entity_id,
        public.payroll_field_id(v_entity, 'Статья затрат'), v_article,
        public.payroll_field_id(v_entity, 'Сумма платежа (без НДС)'), v_row.amount::text,
        public.payroll_field_id(v_entity, 'Сумма платежа  (с НДС)'), v_row.amount::text,
        public.payroll_field_id(v_entity, 'Комментарий к платежу'),
          case when v_row.period_kind = 'advance' then 'Аванс 1–15' else 'Зарплата 16–31' end
      )),
      public.payroll_viewer_user_id(),
      (select published_version from public.entities where id = v_entity)
    );
    update public.payroll_payouts
    set payment_request_id = v_id, status = 'handed'
    where id = v_row.id;
    v_created := v_created + 1;
  end loop;
  return jsonb_build_object('created', v_created);
end;
$$;

create or replace function public.payroll_mark_paid_from_request(p_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payout public.payroll_payouts;
  v_cfg jsonb := public.payroll_config();
  v_dds text := v_cfg ->> 'ddsEntityId';
  v_dds_id text;
  v_stage text;
  v_paid_opt text;
  v_req record;
begin
  perform public.payroll_require_auth();
  select * into v_req from public.entity_records where id = p_request_id;
  if v_req.id is null then
    return jsonb_build_object('ok', false);
  end if;
  select opt ->> 'id' into v_paid_opt
  from public.entities e,
       jsonb_array_elements(e.definition -> 'fields') f,
       jsonb_array_elements(f -> 'listOptions') opt
  where e.id = v_req.entity_id
    and public.payroll_norm(f ->> 'name') = 'стадия'
    and public.payroll_norm(opt ->> 'name') = 'оплачено'
  limit 1;
  v_stage := v_req.field_values ->> public.payroll_field_id(v_req.entity_id, 'Стадия');
  if v_paid_opt is not null and v_stage is distinct from v_paid_opt then
    return jsonb_build_object('ok', false, 'reason', 'not_paid');
  end if;
  select * into v_payout from public.payroll_payouts where payment_request_id = p_request_id;
  if v_payout.id is null then
    return jsonb_build_object('ok', false);
  end if;
  if v_dds is not null and v_payout.dds_record_id is null then
    v_dds_id := 'record-' || gen_random_uuid()::text;
    insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
    values (
      v_dds_id,
      v_dds,
      jsonb_strip_nulls(jsonb_build_object(
        public.payroll_field_id(v_dds, 'Название'), 'Выплата зарплаты',
        public.payroll_field_id(v_dds, 'Дата'), to_char(current_date, 'YYYY-MM-DD'),
        public.payroll_field_id(v_dds, 'Юрлицо'), public.payroll_user_value(v_payout.employee_id, 'legal'),
        public.payroll_field_id(v_dds, 'Статья'), v_req.field_values ->> public.payroll_field_id(v_req.entity_id, 'Статья затрат'),
        public.payroll_field_id(v_dds, 'Сотрудник'), v_payout.employee_id,
        public.payroll_field_id(v_dds, 'Всего с НДС'), v_payout.amount::text,
        public.payroll_field_id(v_dds, 'Сумма без НДС'), v_payout.amount::text
      )),
      public.payroll_viewer_user_id(),
      (select published_version from public.entities where id = v_dds)
    );
  else
    v_dds_id := v_payout.dds_record_id;
  end if;
  update public.payroll_payouts
  set status = 'paid', paid_at = current_date, dds_record_id = v_dds_id
  where id = v_payout.id;
  return jsonb_build_object('ok', true, 'ddsId', v_dds_id);
end;
$$;

grant execute on function public.payroll_publish_entity(text, text) to service_role;
grant execute on function public.payroll_refresh_employee(text, date, date) to service_role;
grant execute on function public.payroll_control_payload(text) to authenticated, service_role;
grant execute on function public.payroll_clock(text) to authenticated, service_role;
grant execute on function public.payroll_request_correction(text, timestamptz, timestamptz, text) to authenticated, service_role;
grant execute on function public.payroll_decide_correction(text, boolean) to authenticated, service_role;
grant execute on function public.payroll_save_absence(jsonb) to authenticated, service_role;
grant execute on function public.payroll_save_schedule(jsonb) to authenticated, service_role;
grant execute on function public.payroll_calc_employee(text, date) to service_role;
grant execute on function public.payroll_fill_payment_request(text, text, text) to authenticated, service_role;
grant execute on function public.payroll_create_payment_requests(text, text) to authenticated, service_role;
grant execute on function public.payroll_mark_paid_from_request(text) to authenticated, service_role;
