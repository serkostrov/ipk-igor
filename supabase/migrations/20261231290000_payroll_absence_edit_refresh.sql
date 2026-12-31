-- Правка отсутствия обновляет табель и за старый, и за новый период.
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
  v_old public.payroll_absences;
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  if coalesce(v_emp, '') = '' or v_from is null or v_to is null then
    raise exception 'Укажите сотрудника и период отсутствия';
  end if;
  if v_to < v_from then
    raise exception 'Дата окончания раньше даты начала';
  end if;
  select * into v_old from public.payroll_absences where id = v_id;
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
    employee_id = excluded.employee_id,
    kind = excluded.kind,
    date_from = excluded.date_from,
    date_to = excluded.date_to,
    hours = excluded.hours,
    status = excluded.status,
    comment = excluded.comment;
  if v_old.id is not null then
    perform public.payroll_refresh_employee(
      v_old.employee_id,
      v_old.date_from,
      v_old.date_to
    );
  end if;
  if v_old.id is null
    or v_old.employee_id is distinct from v_emp
    or v_old.date_from is distinct from v_from
    or v_old.date_to is distinct from v_to
  then
    perform public.payroll_refresh_employee(v_emp, v_from, v_to);
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;
