-- Пустое значение и отсутствующий ключ поля графика считаются одним и тем же.
-- Форма проекта при сохранении записывает «» в незаполненные служебные поля,
-- и строгое сравнение с NULL блокировало обычное редактирование проекта.
-- Сущности и поля по-прежнему берутся из project_schedule_approval_settings.

create or replace function public.psa_guard_field_value(
  p_values jsonb,
  p_field_id text
)
returns text
language sql
immutable
as $$
  select case
    when p_field_id is null or btrim(p_field_id) = '' then null
    else nullif(
      nullif(btrim(coalesce(p_values ->> p_field_id, '')), ''),
      '[]'
    )
  end;
$$;

create or replace function public.psa_guard_project_schedule_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_status_field text := v_cfg ->> 'statusFieldId';
  v_rev_field text := v_cfg ->> 'revisionFieldId';
  v_approvers_field text := v_cfg ->> 'approversFieldId';
  v_lead_field text := v_cfg ->> 'leadingDepartmentFieldId';
  v_old_status text;
begin
  if v_cfg ->> 'projectEntityId' is null
     or new.entity_id is distinct from v_cfg ->> 'projectEntityId'
  then
    return new;
  end if;
  if current_setting('project_schedule.allow_status_write', true) = '1' then
    return new;
  end if;

  if v_status_field is not null
     and public.psa_guard_field_value(new.field_values, v_status_field)
       is distinct from public.psa_guard_field_value(old.field_values, v_status_field)
  then
    raise exception 'Статус графика меняется только процессом согласования';
  end if;
  if v_rev_field is not null
     and public.psa_guard_field_value(new.field_values, v_rev_field)
       is distinct from public.psa_guard_field_value(old.field_values, v_rev_field)
  then
    raise exception 'Ревизия графика меняется только процессом согласования';
  end if;
  if v_approvers_field is not null
     and public.psa_guard_field_value(new.field_values, v_approvers_field)
       is distinct from public.psa_guard_field_value(old.field_values, v_approvers_field)
  then
    raise exception 'Текущие согласующие графика меняются только процессом согласования';
  end if;

  v_old_status := public.psa_status_name(old.id);
  if v_lead_field is not null
     and public.psa_status_locked(v_old_status)
     and public.psa_guard_field_value(new.field_values, v_lead_field)
       is distinct from public.psa_guard_field_value(old.field_values, v_lead_field)
  then
    raise exception 'Ведущий отдел нельзя менять, пока график на согласовании';
  end if;
  return new;
end;
$$;
