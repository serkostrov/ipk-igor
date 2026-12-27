-- «Главный инженер» на лиде — lookup с именем пользователя.
-- Исполнитель задания должен получить id пользователя, а не отображаемое имя.

create or replace function public.automation_system_user_id(p_value text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := nullif(btrim(coalesce(p_value, '')), '');
  v_users text;
  v_name_field text;
  v_id text;
  v_count int;
begin
  if v_raw is null then
    return null;
  end if;

  select e.id into v_users
  from public.entities e
  where e.id = 'entity-system-users'
  limit 1;
  if v_users is null then
    return v_raw;
  end if;

  if exists (
    select 1
    from public.entity_records er
    where er.entity_id = v_users
      and er.id = v_raw
  ) then
    return v_raw;
  end if;

  select f ->> 'id' into v_name_field
  from public.entities e,
       lateral jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) as f
  where e.id = v_users
    and (
      f ->> 'id' = 'field-system-users-name'
      or lower(replace(coalesce(f ->> 'name', ''), 'ё', 'е')) in ('имя', 'фио', 'name')
    )
  order by case when f ->> 'id' = 'field-system-users-name' then 0 else 1 end
  limit 1;
  if v_name_field is null then
    return null;
  end if;

  select min(er.id), count(*)
    into v_id, v_count
  from public.entity_records er
  where er.entity_id = v_users
    and lower(replace(btrim(coalesce(er.field_values ->> v_name_field, '')), 'ё', 'е'))
      = lower(replace(v_raw, 'ё', 'е'));

  if v_count = 1 then
    return v_id;
  end if;
  return null;
end;
$$;

create or replace function public.automation_assignee_user_ids(p_ids text[])
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
  v_mapped text;
  v_out text[] := array[]::text[];
begin
  if p_ids is null then
    return array[]::text[];
  end if;
  foreach v_id in array p_ids
  loop
    v_mapped := public.automation_system_user_id(v_id);
    if v_mapped is not null
       and btrim(v_mapped) <> ''
       and not (v_mapped = any (v_out))
    then
      v_out := v_out || v_mapped;
    end if;
  end loop;
  return v_out;
end;
$$;

do $$
begin
  if to_regprocedure('public.automation_resolve_assignees_unmapped(jsonb,jsonb,text,text)') is null
     and to_regprocedure('public.automation_resolve_assignees(jsonb,jsonb,text,text)') is not null
  then
    alter function public.automation_resolve_assignees(jsonb, jsonb, text, text)
      rename to automation_resolve_assignees_unmapped;
  end if;
end;
$$;

create or replace function public.automation_resolve_assignees(
  resolver jsonb,
  p_values jsonb,
  auth_user_id text default null,
  p_record_id text default null
)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select public.automation_assignee_user_ids(
    public.automation_resolve_assignees_unmapped(
      resolver,
      p_values,
      auth_user_id,
      p_record_id
    )
  );
$$;

revoke all on function public.automation_system_user_id(text) from public;
revoke all on function public.automation_assignee_user_ids(text[]) from public;
grant execute on function public.automation_system_user_id(text) to authenticated, service_role;
grant execute on function public.automation_assignee_user_ids(text[]) to authenticated, service_role;
grant execute on function public.automation_resolve_assignees(jsonb, jsonb, text, text)
  to anon, authenticated, service_role;
grant execute on function public.automation_resolve_assignees_unmapped(jsonb, jsonb, text, text)
  to anon, authenticated, service_role;

update public.automation_tasks t
set assignee_user_id = public.automation_system_user_id(t.assignee_user_id)
where t.status in ('pending', 'returned')
  and nullif(btrim(coalesce(t.assignee_user_id, '')), '') is not null
  and public.automation_system_user_id(t.assignee_user_id) is not null
  and public.automation_system_user_id(t.assignee_user_id)
    is distinct from t.assignee_user_id;
