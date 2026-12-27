-- Расчёт зарплаты, регистр, выплаты, заявки, ДДС и отчёты.

create or replace function public.payroll_experience_years(p_employee_id text, p_on date)
returns numeric
language plpgsql
stable
as $$
declare
  v_hire date := public.payroll_iso_date(public.payroll_user_value(p_employee_id, 'hire'));
begin
  if v_hire is null then
    return 0;
  end if;
  return greatest(extract(year from age(p_on, v_hire)), 0);
end;
$$;

create or replace function public.payroll_sick_percent(p_years numeric)
returns numeric
language sql
immutable
as $$
  select case
    when p_years >= 8 then 100
    when p_years >= 5 then 80
    else 60
  end;
$$;

create or replace function public.payroll_average_daily(p_employee_id text, p_month date)
returns jsonb
language plpgsql
stable
as $$
declare
  v_sum numeric := 0;
  v_months int := 0;
  v_row record;
begin
  for v_row in
    select *
    from public.payroll_accruals a
    where a.employee_id = p_employee_id
      and a.month < date_trunc('month', p_month)::date
      and a.month >= (date_trunc('month', p_month) - interval '12 months')::date
      and a.source in ('calc', 'import')
    order by a.month
  loop
    v_sum := v_sum + coalesce(v_row.salary_amount, 0) + coalesce(v_row.premium_amount, 0)
      + coalesce(v_row.vacation_amount, 0);
    v_months := v_months + 1;
  end loop;
  return jsonb_build_object(
    'sum', v_sum,
    'months', v_months,
    'daily', case when v_months = 0 then 0 else public.payroll_round_money(v_sum / (v_months * 29.3)) end
  );
end;
$$;

create or replace function public.payroll_hours_in_range(
  p_days jsonb,
  p_from date,
  p_to date
)
returns numeric
language plpgsql
immutable
as $$
declare
  v_day jsonb;
  v_sum numeric := 0;
  v_date date;
begin
  for v_day in select jsonb_array_elements(coalesce(p_days, '[]'::jsonb))
  loop
    v_date := (v_day ->> 'date')::date;
    if v_date between p_from and p_to then
      v_sum := v_sum + coalesce((v_day ->> 'factHours')::numeric, 0);
    end if;
  end loop;
  return v_sum;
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
  v_h1 numeric;
  v_h2 numeric;
  v_salary numeric;
  v_premium numeric;
  v_adv numeric;
  v_pay2 numeric;
  v_vac numeric := 0;
  v_sick_emp numeric := 0;
  v_sick_sfr numeric := 0;
  v_avg jsonb;
  v_day jsonb;
  v_code text;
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
begin
  select * into v_existing
  from public.payroll_accruals
  where employee_id = p_employee_id and month = v_from
  order by version desc limit 1;
  if v_existing.id is not null and v_existing.status = 'closed' then
    return v_existing;
  end if;

  v_ts := public.payroll_build_timesheet_row(p_employee_id, v_from);
  v_tariff := public.payroll_tariff_on(p_employee_id, v_to);
  v_norm := nullif(v_ts.norm_hours, 0);
  v_h1 := public.payroll_hours_in_range(v_ts.payload -> 'days', v_from, v_mid);
  v_h2 := public.payroll_hours_in_range(v_ts.payload -> 'days', v_mid + 1, v_to);
  v_salary := coalesce((v_tariff ->> 'salary')::numeric, 0);
  v_premium := coalesce((v_tariff ->> 'premium')::numeric, 0);
  if v_norm is null then
    v_adv := 0;
    v_pay2 := 0;
  else
    v_adv := public.payroll_round_money(v_salary * v_h1 / v_norm);
    v_pay2 := public.payroll_round_money(v_salary * v_h2 / v_norm + v_premium * (v_h1 + v_h2) / v_norm);
  end if;

  for v_day in select jsonb_array_elements(coalesce(v_ts.payload -> 'days', '[]'::jsonb))
  loop
    v_code := v_day ->> 'code';
    if v_code = 'ОТ' then v_vac_days := v_vac_days + 1; end if;
    if v_code = 'Б' then v_sick_days := v_sick_days + 1; end if;
  end loop;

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
    when public.payroll_norm(v_staff) like '%админ%' then 'direct'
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
    public.payroll_round_money(v_salary * coalesce(v_h1 + v_h2, 0) / coalesce(v_norm, 1)),
    public.payroll_round_money(v_premium * coalesce(v_h1 + v_h2, 0) / coalesce(v_norm, 1)),
    v_vac, v_sick_emp, v_sick_sfr,
    v_ndfl, v_ins, v_acc, v_ndfl, v_accrued,
    public.payroll_round_money(v_accrued - v_ndfl),
    v_adv, v_pay2, v_group,
    coalesce(v_existing.status, 'formed'),
    'calc',
    jsonb_build_object(
      'tariff', v_tariff,
      'normHours', v_ts.norm_hours,
      'hoursFirst', v_h1,
      'hoursSecond', v_h2,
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

create or replace function public.payroll_calc_month(p_month text, p_employee_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_emp record;
  v_run text := 'run-' || gen_random_uuid()::text;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  insert into public.payroll_accrual_runs (id, month, status, created_by)
  values (v_run, v_from, 'formed', public.payroll_viewer_user_id());
  for v_emp in
    select id from public.entity_records where entity_id = public.payroll_users_entity_id()
  loop
    if p_employee_id is not null and v_emp.id <> p_employee_id then
      continue;
    end if;
    perform public.payroll_calc_employee(v_emp.id, v_from);
  end loop;
  return public.payroll_register(p_month, null, null, p_employee_id);
end;
$$;

create or replace function public.payroll_register(
  p_month text,
  p_legal_entity_id text default null,
  p_department_id text default null,
  p_employee_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_rows jsonb := '[]'::jsonb;
  v_row record;
  v_paid numeric;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_see_money() and p_employee_id is distinct from public.payroll_viewer_user_id() then
    if p_employee_id is null then
      p_employee_id := public.payroll_viewer_user_id();
    end if;
  end if;
  for v_row in
    select a.*, r.field_values ->> (public.payroll_config() -> 'userFields' ->> 'name') as employee_name
    from public.payroll_accruals a
    join public.entity_records r on r.id = a.employee_id
    where a.month = v_from
      and a.version = (
        select max(version) from public.payroll_accruals x
        where x.employee_id = a.employee_id and x.month = a.month
      )
  loop
    if p_employee_id is not null and v_row.employee_id <> p_employee_id then continue; end if;
    if not public.payroll_visible_employee(v_row.employee_id) then continue; end if;
    if p_legal_entity_id is not null and v_row.legal_entity_id is distinct from p_legal_entity_id then continue; end if;
    if p_department_id is not null and v_row.department_id is distinct from p_department_id then continue; end if;
    select coalesce(sum(amount), 0) into v_paid
    from public.payroll_payouts p
    where p.employee_id = v_row.employee_id and p.month = v_from and p.status in ('paid', 'partial');
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'employeeId', v_row.employee_id,
      'name', v_row.employee_name,
      'legalEntityId', v_row.legal_entity_id,
      'departmentId', v_row.department_id,
      'salary', v_row.salary_amount,
      'premium', v_row.premium_amount,
      'vacation', v_row.vacation_amount,
      'sickEmployer', v_row.sick_employer_amount,
      'sickSfr', v_row.sick_sfr_amount,
      'ndfl', v_row.ndfl_amount,
      'insurance', v_row.insurance_amount,
      'accident', v_row.accident_amount,
      'accrued', v_row.accrued_amount,
      'withheld', v_row.withheld_amount,
      'payable', v_row.payable_amount,
      'advance', v_row.advance_amount,
      'salaryPayout', v_row.salary_payout_amount,
      'paid', v_paid,
      'debt', public.payroll_round_money(v_row.payable_amount - v_paid),
      'fotGroup', v_row.fot_group,
      'status', v_row.status,
      'inputs', v_row.inputs
    ));
  end loop;
  return jsonb_build_object('month', to_char(v_from, 'YYYY-MM'), 'rows', v_rows);
end;
$$;

create or replace function public.payroll_import_history(p_rows jsonb, p_source text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_errors jsonb := '[]'::jsonb;
  v_ok int := 0;
  v_emp text;
  v_month date;
  v_i int := 0;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  for v_item in select jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    v_i := v_i + 1;
    v_emp := v_item ->> 'employeeId';
    v_month := public.payroll_month_start(v_item ->> 'month');
    if v_emp is null or v_month is null or v_item ->> 'accrued' is null then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object('row', v_i, 'error', 'Нужны сотрудник, месяц и начислено'));
      continue;
    end if;
    insert into public.payroll_accruals (
      id, employee_id, month, salary_amount, premium_amount, vacation_amount,
      accrued_amount, payable_amount, ndfl_amount, status, source, inputs, version
    ) values (
      'imp-' || gen_random_uuid()::text,
      v_emp, v_month,
      public.payroll_num(v_item ->> 'salary'),
      public.payroll_num(v_item ->> 'premium'),
      public.payroll_num(v_item ->> 'vacation'),
      public.payroll_num(v_item ->> 'accrued'),
      public.payroll_num(coalesce(v_item ->> 'payable', v_item ->> 'accrued')),
      public.payroll_num(v_item ->> 'ndfl'),
      'closed', 'import',
      jsonb_build_object('source', p_source, 'importedBy', public.payroll_viewer_user_id()),
      1
    )
    on conflict (employee_id, month, version) do update set
      salary_amount = excluded.salary_amount,
      premium_amount = excluded.premium_amount,
      vacation_amount = excluded.vacation_amount,
      accrued_amount = excluded.accrued_amount,
      payable_amount = excluded.payable_amount,
      source = 'import',
      inputs = excluded.inputs;
    v_ok := v_ok + 1;
  end loop;
  insert into public.payroll_import_log (id, kind, source_name, imported_by, protocol)
  values ('log-' || gen_random_uuid()::text, 'history', coalesce(p_source, ''), public.payroll_viewer_user_id(), v_errors);
  return jsonb_build_object('imported', v_ok, 'errors', v_errors);
end;
$$;

create or replace function public.payroll_save_sfr(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := coalesce(nullif(p_payload ->> 'id', ''), 'sfr-' || gen_random_uuid()::text);
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  insert into public.payroll_sfr_earnings (id, employee_id, year, amount, source, verified, verified_at)
  values (
    v_id,
    p_payload ->> 'employeeId',
    (p_payload ->> 'year')::int,
    public.payroll_num(p_payload ->> 'amount'),
    coalesce(p_payload ->> 'source', ''),
    coalesce((p_payload ->> 'verified')::boolean, false),
    case when coalesce((p_payload ->> 'verified')::boolean, false) then current_date else null end
  )
  on conflict (employee_id, year) do update set
    amount = excluded.amount,
    source = excluded.source,
    verified = excluded.verified,
    verified_at = excluded.verified_at;
  return jsonb_build_object('id', v_id);
end;
$$;

create or replace function public.payroll_article_id(p_name text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity text := public.payroll_config() ->> 'ddsArticleEntityId';
  v_name_field text;
  v_id text;
begin
  if v_entity is null then
    return null;
  end if;
  v_name_field := public.payroll_field_id(v_entity, 'Название');
  select r.id into v_id
  from public.entity_records r
  where r.entity_id = v_entity
    and public.payroll_norm(r.field_values ->> v_name_field) = public.payroll_norm(p_name)
  limit 1;
  return v_id;
end;
$$;

create or replace function public.payroll_legal_branch(p_legal_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity text := public.payroll_config() ->> 'legalEntityId';
  v_name text;
begin
  if p_legal_id is null then
    return 'ipk';
  end if;
  select r.field_values ->> public.payroll_field_id(v_entity, 'Наименование')
    into v_name
  from public.entity_records r
  where r.id = p_legal_id;
  if public.payroll_norm(v_name) like '%пбк%' then
    return 'pbk';
  end if;
  return 'ipk';
end;
$$;

create or replace function public.payroll_pick_article(
  p_legal_id text,
  p_staff text,
  p_kind text
)
returns text
language plpgsql
stable
as $$
declare
  v_branch text := public.payroll_legal_branch(p_legal_id);
  v_admin boolean := public.payroll_norm(p_staff) like '%админ%';
  v_name text;
begin
  if p_kind = 'ndfl' then
    v_name := case when v_admin then 'НДФЛ административного персонала' else 'НДФЛ производственного персонала' end;
  elsif p_kind = 'insurance' then
    v_name := case when v_admin then 'Страховые взносы административного персонала' else 'Страховые взносы производственного персонала' end;
  elsif p_kind = 'accident' then
    v_name := case when v_admin then 'Взносы от НС и ПЗ административного персонала' else 'Взносы от НС и ПЗ производственного персонала' end;
  elsif p_kind = 'premium' then
    if v_branch = 'pbk' then
      v_name := case when v_admin then 'ПБК Премии административного персонала' else 'Премии производственный персонал по зарплатному проекту' end;
    else
      v_name := case when v_admin then 'ИПК Премии административного персонала' else 'ИПК Премии производственного персонала' end;
    end if;
  elsif p_kind = 'other' then
    v_name := 'Дополнительная оплата';
  else
    if v_branch = 'pbk' then
      v_name := case when v_admin then 'ПБК Оклад административного персонала' else 'Оклад производственный персонал по зарплатному проекту' end;
    else
      v_name := case when v_admin then 'ИПК Оклад административного персонала' else 'ИПК Оклад производственного персонала' end;
    end if;
  end if;
  return public.payroll_article_id(v_name);
end;
$$;

create or replace function public.payroll_next_workday(p_date date)
returns date
language plpgsql
stable
as $$
declare
  v date := p_date;
begin
  while not public.payroll_is_working_day(v, '') loop
    v := v - 1;
  end loop;
  return v;
end;
$$;

create or replace function public.payroll_build_payouts(p_month text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_row record;
  v_cfg jsonb := public.payroll_config();
  v_adv_day int := coalesce((v_cfg ->> 'advanceDay')::int, 20);
  v_pay_day int := coalesce((v_cfg ->> 'payoutDay')::int, 5);
  v_adv_date date;
  v_pay_date date;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  v_adv_date := public.payroll_next_workday((v_from + (v_adv_day - 1)));
  v_pay_date := public.payroll_next_workday(((v_from + interval '1 month')::date + (v_pay_day - 1)));
  for v_row in
    select * from public.payroll_accruals a
    where a.month = v_from
      and a.version = (select max(version) from public.payroll_accruals x where x.employee_id = a.employee_id and x.month = a.month)
  loop
    insert into public.payroll_payouts (id, employee_id, month, period_kind, amount, status)
    values ('pay-' || gen_random_uuid()::text, v_row.employee_id, v_from, 'advance', v_row.advance_amount, 'formed')
    on conflict (employee_id, month, period_kind) do update
      set amount = excluded.amount
      where public.payroll_payouts.status = 'formed';
    insert into public.payroll_payouts (id, employee_id, month, period_kind, amount, status)
    values (
      'pay-' || gen_random_uuid()::text,
      v_row.employee_id,
      v_from,
      'salary',
      v_row.salary_payout_amount + v_row.vacation_amount + v_row.sick_employer_amount - v_row.ndfl_amount,
      'formed'
    )
    on conflict (employee_id, month, period_kind) do update
      set amount = excluded.amount
      where public.payroll_payouts.status = 'formed';
  end loop;
  return public.payroll_payout_register(p_month);
end;
$$;

-- Unique payouts: add constraint if missing
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'payroll_payouts_employee_month_period_key'
  ) then
    alter table public.payroll_payouts
      add constraint payroll_payouts_employee_month_period_key unique (employee_id, month, period_kind);
  end if;
end;
$$;

create or replace function public.payroll_payout_register(p_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_rows jsonb := '[]'::jsonb;
  v_row record;
begin
  perform public.payroll_require_auth();
  for v_row in
    select p.*, r.field_values ->> (public.payroll_config() -> 'userFields' ->> 'name') as employee_name
    from public.payroll_payouts p
    join public.entity_records r on r.id = p.employee_id
    where p.month = v_from
  loop
    if not public.payroll_visible_employee(v_row.employee_id) then continue; end if;
    if not public.payroll_can_see_money() and v_row.employee_id <> public.payroll_viewer_user_id() then continue; end if;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'id', v_row.id,
      'employeeId', v_row.employee_id,
      'name', v_row.employee_name,
      'period', v_row.period_kind,
      'amount', v_row.amount,
      'status', v_row.status,
      'paymentRequestId', v_row.payment_request_id,
      'paidAt', v_row.paid_at
    ));
  end loop;
  return jsonb_build_object('month', to_char(v_from, 'YYYY-MM'), 'rows', v_rows);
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
    insert into public.entity_records (id, entity_id, field_values, created_by)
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
        public.payroll_field_id(v_entity, 'Комментарий к платежу'),
          case when v_row.period_kind = 'advance' then 'Аванс 1–15' else 'Зарплата 16–31' end
      )),
      public.payroll_viewer_user_id()
    );
    update public.payroll_payouts
    set payment_request_id = v_id, status = 'handed'
    where id = v_row.id;
    v_created := v_created + 1;
  end loop;
  return jsonb_build_object('created', v_created);
end;
$$;

create or replace function public.payroll_fill_payment_request(p_request_id text, p_month text, p_department_id text default null)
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
  v_staff text;
  v_article text;
  v_legal text;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  for v_row in
    select * from public.payroll_accruals a
    where a.month = v_from
      and (p_department_id is null or a.department_id = p_department_id)
  loop
    v_sum := v_sum + v_row.payable_amount;
    v_legal := coalesce(v_legal, v_row.legal_entity_id);
  end loop;
  v_staff := 'Производственный';
  v_article := public.payroll_pick_article(v_legal, v_staff, 'salary');
  update public.entity_records
  set field_values = field_values
        || jsonb_strip_nulls(jsonb_build_object(
          public.payroll_field_id(v_entity, 'Сумма платежа (без НДС)'), v_sum::text,
          public.payroll_field_id(v_entity, 'Статья затрат'), v_article,
          public.payroll_field_id(v_entity, 'Юрлицо'), v_legal,
          public.payroll_field_id(v_entity, 'Комментарий к платежу'),
            'Автозаполнение за ' || to_char(v_from, 'MM.YYYY')
        )),
      updated_at = now()
  where id = p_request_id and entity_id = v_entity;
  return jsonb_build_object('amount', v_sum, 'articleId', v_article);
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
    insert into public.entity_records (id, entity_id, field_values, created_by)
    values (
      v_dds_id,
      v_dds,
      jsonb_strip_nulls(jsonb_build_object(
        public.payroll_field_id(v_dds, 'Название'), 'Выплата зарплаты',
        public.payroll_field_id(v_dds, 'Дата'), to_char(current_date, 'YYYY-MM-DD'),
        public.payroll_field_id(v_dds, 'Юрлицо'), public.payroll_user_value(v_payout.employee_id, 'legal'),
        public.payroll_field_id(v_dds, 'Статья'), v_req.field_values ->> public.payroll_field_id(v_req.entity_id, 'Статья затрат'),
        public.payroll_field_id(v_dds, 'Сотрудник'), v_payout.employee_id,
        public.payroll_field_id(v_dds, 'Всего с НДС'), v_payout.amount::text
      )),
      public.payroll_viewer_user_id()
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

create or replace function public.payroll_employee_card(p_employee_id text, p_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date := public.payroll_month_start(p_month);
  v_ts jsonb;
  v_reg jsonb;
  v_pay jsonb;
  v_children jsonb;
begin
  perform public.payroll_require_auth();
  if not public.payroll_visible_employee(p_employee_id) then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  v_ts := public.payroll_timesheet_month(p_month, null, null, p_employee_id);
  v_reg := public.payroll_register(p_month, null, null, p_employee_id);
  v_pay := public.payroll_payout_register(p_month);
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'birthDate', c.birth_date, 'note', c.note) order by c.birth_date), '[]'::jsonb)
    into v_children
  from public.payroll_children c
  where c.employee_id = p_employee_id;
  return jsonb_build_object(
    'employeeId', p_employee_id,
    'month', to_char(v_from, 'YYYY-MM'),
    'timesheet', v_ts -> 'rows' -> 0,
    'accrual', v_reg -> 'rows' -> 0,
    'payouts', (
      select coalesce(jsonb_agg(x), '[]'::jsonb)
      from jsonb_array_elements(v_pay -> 'rows') x
      where x ->> 'employeeId' = p_employee_id
    ),
    'children', v_children,
    'tariff', public.payroll_tariff_on(p_employee_id, (v_from + interval '1 month - 1 day')::date),
    'canSeeMoney', public.payroll_can_see_money() or p_employee_id = public.payroll_viewer_user_id()
  );
end;
$$;

create or replace function public.payroll_reports(p_month text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ts jsonb := public.payroll_timesheet_month(p_month, null, null, null);
  v_reg jsonb := public.payroll_register(p_month, null, null, null);
  v_pay jsonb := public.payroll_payout_register(p_month);
  v_abs jsonb;
  v_missing jsonb := '[]'::jsonb;
  v_row jsonb;
begin
  perform public.payroll_require_auth();
  select coalesce(jsonb_agg(jsonb_build_object(
    'employeeId', a.employee_id,
    'kind', a.kind,
    'from', a.date_from,
    'to', a.date_to,
    'status', a.status
  )), '[]'::jsonb)
  into v_abs
  from public.payroll_absences a
  where public.payroll_visible_employee(a.employee_id);

  for v_row in select jsonb_array_elements(v_ts -> 'rows')
  loop
    if coalesce((v_row ->> 'normHours')::numeric, 0) = 0
       or public.payroll_tariff_on(v_row ->> 'employeeId', public.payroll_month_start(p_month)) = '{}'::jsonb then
      v_missing := v_missing || jsonb_build_array(jsonb_build_object(
        'employeeId', v_row ->> 'employeeId',
        'name', v_row ->> 'name',
        'reason', case
          when public.payroll_tariff_on(v_row ->> 'employeeId', public.payroll_month_start(p_month)) = '{}'::jsonb then 'Нет тарифа'
          else 'Нет нормы часов'
        end
      ));
    end if;
  end loop;

  return jsonb_build_object(
    'timesheet', v_ts,
    'register', v_reg,
    'payouts', v_pay,
    'absences', v_abs,
    'incomplete', v_missing,
    'deviations', (
      select coalesce(jsonb_agg(x), '[]'::jsonb)
      from jsonb_array_elements(v_ts -> 'rows') x
      where coalesce((x ->> 'deviations')::int, 0) > 0
    )
  );
end;
$$;

create or replace function public.payroll_save_settings(p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  insert into public.app_documents (key, value, updated_at)
  values ('payroll_settings', public.payroll_config() || coalesce(p_patch, '{}'::jsonb), now())
  on conflict (key) do update
    set value = public.payroll_config() || coalesce(p_patch, '{}'::jsonb),
        updated_at = now();
  return public.payroll_config();
end;
$$;

create or replace function public.payroll_bootstrap_payload()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.payroll_require_auth();
  return jsonb_build_object(
    'settings', public.payroll_config(),
    'scope', public.payroll_access_scope(),
    'canSeeMoney', public.payroll_can_see_money(),
    'canEditHr', public.payroll_can_edit_hr(),
    'viewerId', public.payroll_viewer_user_id(),
    'clock', public.payroll_clock_status(null)
  );
end;
$$;

grant execute on function public.payroll_config() to authenticated, service_role;
grant execute on function public.payroll_clock_status(text) to authenticated, service_role;
grant execute on function public.payroll_clock(text) to authenticated, service_role;
grant execute on function public.payroll_request_correction(text, timestamptz, timestamptz, text) to authenticated, service_role;
grant execute on function public.payroll_decide_correction(text, boolean) to authenticated, service_role;
grant execute on function public.payroll_save_absence(jsonb) to authenticated, service_role;
grant execute on function public.payroll_save_schedule(jsonb) to authenticated, service_role;
grant execute on function public.payroll_save_child(jsonb) to authenticated, service_role;
grant execute on function public.payroll_timesheet_month(text, text, text, text) to authenticated, service_role;
grant execute on function public.payroll_rebuild_timesheet(text, text) to authenticated, service_role;
grant execute on function public.payroll_set_timesheet_status(text, text, text) to authenticated, service_role;
grant execute on function public.payroll_calc_month(text, text) to authenticated, service_role;
grant execute on function public.payroll_register(text, text, text, text) to authenticated, service_role;
grant execute on function public.payroll_import_history(jsonb, text) to authenticated, service_role;
grant execute on function public.payroll_save_sfr(jsonb) to authenticated, service_role;
grant execute on function public.payroll_build_payouts(text) to authenticated, service_role;
grant execute on function public.payroll_payout_register(text) to authenticated, service_role;
grant execute on function public.payroll_create_payment_requests(text, text) to authenticated, service_role;
grant execute on function public.payroll_fill_payment_request(text, text, text) to authenticated, service_role;
grant execute on function public.payroll_mark_paid_from_request(text) to authenticated, service_role;
grant execute on function public.payroll_employee_card(text, text) to authenticated, service_role;
grant execute on function public.payroll_reports(text) to authenticated, service_role;
grant execute on function public.payroll_save_settings(jsonb) to authenticated, service_role;
grant execute on function public.payroll_bootstrap_payload() to authenticated, service_role;
grant execute on function public.payroll_schedule_hours(text, text, text, text) to authenticated, service_role;
grant execute on function public.payroll_is_working_day(date, text) to authenticated, service_role;
