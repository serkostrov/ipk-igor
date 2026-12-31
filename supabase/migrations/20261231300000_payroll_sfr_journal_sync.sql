-- Сохранение сведений СФР пишет строку в журнал «Сведения СФР».

create or replace function public.payroll_sync_sfr_record(p_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.payroll_sfr_earnings;
  v_entity text := public.payroll_config() ->> 'sfrEntityId';
  v_name_field text;
  v_employee_field text;
  v_year_field text;
  v_amount_field text;
  v_source_field text;
  v_title text;
  v_values jsonb;
begin
  if coalesce(p_id, '') = '' or v_entity is null then
    return;
  end if;
  if not exists (select 1 from public.entities where id = v_entity) then
    return;
  end if;

  select * into v_row
  from public.payroll_sfr_earnings
  where id = p_id;
  if v_row.id is null then
    return;
  end if;

  v_name_field := public.payroll_field_id(v_entity, 'Название');
  v_employee_field := public.payroll_field_id(v_entity, 'Сотрудник');
  v_year_field := public.payroll_field_id(v_entity, 'Год');
  v_amount_field := public.payroll_field_id(v_entity, 'Сумма');
  v_source_field := public.payroll_field_id(v_entity, 'Источник');
  if v_name_field is null then
    return;
  end if;

  v_title :=
    'Сведения СФР ' || v_row.year::text || ' / ' ||
    coalesce(nullif(public.payroll_user_value(v_row.employee_id, 'name'), ''), 'Сотрудник');

  v_values := jsonb_strip_nulls(jsonb_build_object(
    v_name_field, v_title,
    v_employee_field, v_row.employee_id,
    v_year_field, v_row.year::text,
    v_amount_field, v_row.amount::text,
    v_source_field, nullif(v_row.source, '')
  ));

  insert into public.entity_records (
    id, entity_id, field_values, created_by, schema_version
  ) values (
    v_row.id,
    v_entity,
    v_values,
    public.payroll_viewer_user_id(),
    coalesce(
      (select published_version from public.entities where id = v_entity),
      1
    )
  )
  on conflict (id) do update set
    entity_id = excluded.entity_id,
    field_values = excluded.field_values,
    schema_version = excluded.schema_version,
    updated_at = now();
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
  v_employee text := nullif(p_payload ->> 'employeeId', '');
  v_year int := nullif(p_payload ->> 'year', '')::int;
  v_amount numeric := public.payroll_num(p_payload ->> 'amount');
begin
  perform public.payroll_require_auth();
  if not public.payroll_can_edit_hr() then
    raise exception 'Недостаточно прав' using errcode = '42501';
  end if;
  if v_employee is null or v_year is null then
    raise exception 'Укажите сотрудника и год';
  end if;

  insert into public.payroll_sfr_earnings (
    id, employee_id, year, amount, source, verified, verified_at
  ) values (
    v_id,
    v_employee,
    v_year,
    v_amount,
    coalesce(p_payload ->> 'source', ''),
    coalesce((p_payload ->> 'verified')::boolean, false),
    case
      when coalesce((p_payload ->> 'verified')::boolean, false) then current_date
      else null
    end
  )
  on conflict (employee_id, year) do update set
    amount = excluded.amount,
    source = excluded.source,
    verified = excluded.verified,
    verified_at = excluded.verified_at
  returning id into v_id;

  perform public.payroll_sync_sfr_record(v_id);
  return jsonb_build_object('id', v_id);
end;
$$;

do $backfill$
declare
  v_id text;
begin
  for v_id in
    select id from public.payroll_sfr_earnings
  loop
    perform public.payroll_sync_sfr_record(v_id);
  end loop;
end;
$backfill$;

revoke all on function public.payroll_sync_sfr_record(text) from public;
grant execute on function public.payroll_sync_sfr_record(text) to service_role;
grant execute on function public.payroll_save_sfr(jsonb) to authenticated, service_role;
