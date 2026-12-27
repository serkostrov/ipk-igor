-- Tracker meetings: type is immutable after create; held meetings need outcomes;
-- end cannot be earlier than start. Ids are resolved by field name.

create or replace function public.tm_scalar_id(p_raw text)
returns text
language plpgsql
immutable
as $$
declare
  parsed jsonb;
begin
  if p_raw is null or btrim(p_raw) = '' then
    return '';
  end if;
  if left(btrim(p_raw), 1) = '[' then
    begin
      parsed := btrim(p_raw)::jsonb;
      return coalesce(parsed ->> 0, '');
    exception
      when others then
        return btrim(p_raw);
    end;
  end if;
  return btrim(p_raw);
end;
$$;

create or replace function public.tm_datetime_before(p_left text, p_right text)
returns boolean
language plpgsql
immutable
as $$
declare
  left_value text := btrim(coalesce(p_left, ''));
  right_value text := btrim(coalesce(p_right, ''));
  left_key text;
  right_key text;
begin
  if left_value = '' or right_value = '' then
    return false;
  end if;
  if position('T' in left_value) > 0 and position('T' in right_value) > 0 then
    left_key := left_value;
    right_key := right_value;
  else
    left_key := left(left_value, 10);
    right_key := left(right_value, 10);
  end if;
  return left_key < right_key;
end;
$$;

create or replace function public.tm_rich_text_empty(p_raw text)
returns boolean
language sql
immutable
as $$
  select btrim(
    regexp_replace(
      regexp_replace(coalesce(p_raw, ''), '<[^>]*>', '', 'g'),
      '&nbsp;',
      ' ',
      'g'
    )
  ) = '';
$$;

create or replace function public.tm_guard_tracker_record()
returns trigger
language plpgsql
as $$
declare
  v_def jsonb;
  v_type_id text;
  v_meeting_opt text;
  v_status_id text;
  v_held_opt text;
  v_start_id text;
  v_end_id text;
  v_outcomes_id text;
  v_old_type text;
  v_new_type text;
begin
  select definition into v_def
  from public.entities
  where id = new.entity_id
    and public.tm_norm(definition ->> 'name') = 'задачи'
    and public.tm_norm(definition ->> 'namePlural') = 'задачи'
    and public.tm_tab_id(definition, 'Подзадачи') is not null;

  if v_def is null then
    return new;
  end if;

  v_type_id := public.tm_field_id(v_def, 'Тип записи');
  if v_type_id is null then
    return new;
  end if;

  v_new_type := public.tm_scalar_id(new.field_values ->> v_type_id);
  if tg_op = 'UPDATE' then
    v_old_type := public.tm_scalar_id(old.field_values ->> v_type_id);
    if v_old_type <> '' and v_new_type <> '' and v_old_type <> v_new_type then
      raise exception 'Тип записи нельзя изменить после создания.';
    end if;
  end if;

  v_meeting_opt := public.tm_option_id(v_def, 'Тип записи', 'Встреча');
  if v_meeting_opt is null or v_new_type <> v_meeting_opt then
    return new;
  end if;

  v_start_id := public.tm_field_id(v_def, 'Начало');
  v_end_id := public.tm_field_id(v_def, 'Окончание');
  if v_start_id is not null and v_end_id is not null
     and public.tm_datetime_before(
       new.field_values ->> v_end_id,
       new.field_values ->> v_start_id
     ) then
    raise exception 'Окончание встречи не может быть раньше начала.';
  end if;

  v_status_id := public.tm_field_id(v_def, 'Статус встречи');
  v_held_opt := public.tm_option_id(v_def, 'Статус встречи', 'Проведена');
  v_outcomes_id := public.tm_field_id(v_def, 'Итоги');
  if v_status_id is not null
     and v_held_opt is not null
     and public.tm_scalar_id(new.field_values ->> v_status_id) = v_held_opt
     and (
       v_outcomes_id is null
       or public.tm_rich_text_empty(new.field_values ->> v_outcomes_id)
     ) then
    raise exception 'Чтобы отметить встречу проведённой, заполните итоги.';
  end if;

  return new;
end;
$$;

drop trigger if exists tm_guard_tracker_record on public.entity_records;
create trigger tm_guard_tracker_record
before insert or update of field_values on public.entity_records
for each row
execute function public.tm_guard_tracker_record();
