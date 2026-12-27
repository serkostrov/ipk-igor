-- Автозаполнение заявки учитывает связанные оплаты и период выплаты.
-- Создание заявок пропускает нулевые суммы. Отчёты показывают динамику начислений.

create or replace function public.payroll_request_paid_amount(
  p_request_id text,
  p_request_entity text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_pay text;
  v_link text;
  v_net text;
  v_sum numeric := 0;
begin
  if p_request_id is null or p_request_entity is null then
    return 0;
  end if;
  v_pay := public.prp_find_payment_entity(p_request_entity);
  if v_pay is null then
    return 0;
  end if;
  v_link := public.payroll_field_id(v_pay, 'Заявка на оплату');
  v_net := coalesce(
    public.payroll_field_id(v_pay, 'Сумма платежа (без НДС)'),
    public.payroll_field_id(v_pay, 'Сумма без НДС')
  );
  if v_link is null or v_net is null then
    return 0;
  end if;
  select coalesce(sum(public.payroll_num(r.field_values ->> v_net)), 0)
  into v_sum
  from public.entity_records r
  where r.entity_id = v_pay
    and position(p_request_id in coalesce(r.field_values ->> v_link, '')) > 0;
  return v_sum;
end;
$$;

drop function if exists public.payroll_fill_payment_request(text, text, text);

create or replace function public.payroll_fill_payment_request(
  p_request_id text,
  p_month text,
  p_department_id text default null,
  p_period text default null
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
  v_paid numeric := 0;
  v_row record;
  v_req record;
  v_employee text;
  v_staff text;
  v_article text;
  v_legal text;
  v_amount_net text;
  v_amount_gross text;
  v_payout public.payroll_payouts;
  v_period text := nullif(btrim(coalesce(p_period, '')), '');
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

  select * into v_payout
  from public.payroll_payouts
  where payment_request_id = p_request_id
  limit 1;

  if v_payout.id is not null then
    v_sum := coalesce(v_payout.amount, 0);
    v_employee := coalesce(v_employee, v_payout.employee_id);
    v_legal := public.payroll_user_value(v_employee, 'legal');
  elsif v_employee is not null and v_period in ('advance', 'salary') then
    select * into v_payout
    from public.payroll_payouts
    where employee_id = v_employee
      and month = v_from
      and period_kind = v_period;
    if v_payout.id is null then
      raise exception 'Реестр выплат за выбранный период ещё не сформирован';
    end if;
    v_sum := coalesce(v_payout.amount, 0);
    v_legal := public.payroll_user_value(v_employee, 'legal');
  else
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
  end if;

  v_paid := public.payroll_request_paid_amount(p_request_id, v_entity);
  if v_paid > v_sum + 0.001 then
    raise exception 'Сумма начисления меньше уже проведённых оплат по заявке';
  end if;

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
            case
              when v_period = 'advance' then 'Автозаполнение: аванс ' || to_char(v_from, 'MM.YYYY')
              when v_period = 'salary' then 'Автозаполнение: зарплата ' || to_char(v_from, 'MM.YYYY')
              else 'Автозаполнение за ' || to_char(v_from, 'MM.YYYY')
            end
        )),
      updated_at = now()
  where id = p_request_id and entity_id = v_entity;

  return jsonb_build_object('amount', v_sum, 'articleId', v_article, 'paid', v_paid);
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
      and coalesce(p.amount, 0) > 0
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
    'name', public.payroll_user_value(a.employee_id, 'name'),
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
    ),
    'dynamics', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'month', to_char(x.month, 'YYYY-MM'),
        'accrued', x.accrued
      ) order by x.month), '[]'::jsonb)
      from (
        select a.month, sum(a.accrued_amount) as accrued
        from public.payroll_accruals a
        where a.version = (
          select max(v.version) from public.payroll_accruals v
          where v.employee_id = a.employee_id and v.month = a.month
        )
          and public.payroll_visible_employee(a.employee_id)
        group by a.month
      ) x
    )
  );
end;
$$;

grant execute on function public.payroll_request_paid_amount(text, text) to authenticated, service_role;
grant execute on function public.payroll_fill_payment_request(text, text, text, text) to authenticated, service_role;
grant execute on function public.payroll_create_payment_requests(text, text) to authenticated, service_role;
grant execute on function public.payroll_reports(text) to authenticated, service_role;
