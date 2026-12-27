-- Once-only overdue notifications for CRM tracker «Задачи» / «Подзадачи задачника».
-- Resolves entities and fields by name / codex bindings (no hardcoded option ids).
-- Does not write on screen open: trigger on status/deadline change + hourly cron.

begin;

create table if not exists public.task_overdue_events (
  record_id text primary key references public.entity_records (id) on delete cascade,
  deadline_key text not null,
  notified_at timestamptz not null default now()
);

alter table public.task_overdue_events enable row level security;

revoke all on table public.task_overdue_events
  from public, anon, authenticated, service_role;

create or replace function private.task_overdue_norm(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(lower(btrim(coalesce(p_text, ''))), 'ё', 'е');
$$;

create or replace function private.task_overdue_root_entity()
returns public.entities
language plpgsql
stable
set search_path = ''
as $$
declare
  v_entity public.entities;
begin
  begin
    v_entity := private.codex_task_entity();
  exception when others then
    v_entity := null;
  end;
  if v_entity.id is not null then
    return v_entity;
  end if;
  select e.* into v_entity
  from public.entities e
  where private.task_overdue_norm(e.definition ->> 'name') = 'задачи'
    and private.task_overdue_norm(e.definition ->> 'namePlural') = 'задачи'
  order by e.id
  limit 1;
  return v_entity;
end;
$$;

create or replace function private.task_overdue_subject_entity_ids()
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_root public.entities := private.task_overdue_root_entity();
  v_link jsonb;
  v_ids text[] := array[]::text[];
  v_sub text;
begin
  if v_root.id is null then
    return v_ids;
  end if;
  v_ids := array[v_root.id];
  begin
    v_link := private.codex_linked_subtasks(v_root);
  exception when others then
    v_link := null;
  end;
  v_sub := nullif(v_link ->> 'entityId', '');
  if v_sub is null then
    select e.id into v_sub
    from public.entities e
    where private.task_overdue_norm(e.definition ->> 'name') = 'подзадачи задачника'
      and private.task_overdue_norm(e.definition ->> 'namePlural') = 'подзадачи задачника'
    order by e.id
    limit 1;
  end if;
  if v_sub is not null and not (v_sub = any (v_ids)) then
    v_ids := v_ids || v_sub;
  end if;
  return v_ids;
end;
$$;

create or replace function private.task_overdue_bindings(p_entity public.entities)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_bound jsonb;
  v_def jsonb := p_entity.definition;
begin
  begin
    v_bound := private.codex_task_bindings(p_entity.id, v_def);
  exception when others then
    v_bound := '{}'::jsonb;
  end;
  return coalesce(v_bound, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'title', coalesce(
      nullif(v_bound ->> 'title', ''),
      (
        select f ->> 'id' from jsonb_array_elements(v_def -> 'fields') f
        where private.task_overdue_norm(f ->> 'name') = 'название'
          and f ->> 'type' = 'text'
        order by f ->> 'id' limit 1
      )
    ),
    'status', coalesce(
      nullif(v_bound ->> 'status', ''),
      (
        select f ->> 'id' from jsonb_array_elements(v_def -> 'fields') f
        where private.task_overdue_norm(f ->> 'name') = 'статус'
          and f ->> 'type' = 'list'
        order by f ->> 'id' limit 1
      )
    ),
    'assignee', coalesce(
      nullif(v_bound ->> 'assignee', ''),
      (
        select f ->> 'id' from jsonb_array_elements(v_def -> 'fields') f
        where private.task_overdue_norm(f ->> 'name') = 'исполнитель'
          and f ->> 'type' = 'relation'
        order by f ->> 'id' limit 1
      )
    ),
    'setter', coalesce(
      nullif(v_bound ->> 'setter', ''),
      (
        select f ->> 'id' from jsonb_array_elements(v_def -> 'fields') f
        where private.task_overdue_norm(f ->> 'name') = 'постановщик'
          and f ->> 'type' = 'relation'
        order by f ->> 'id' limit 1
      )
    ),
    'deadline', coalesce(
      nullif(v_bound ->> 'deadline', ''),
      (
        select f ->> 'id' from jsonb_array_elements(v_def -> 'fields') f
        where private.task_overdue_norm(f ->> 'name') = 'срок'
          and f ->> 'type' = 'datetime'
        order by f ->> 'id' limit 1
      )
    )
  ));
end;
$$;

create or replace function private.task_overdue_status_exempt(
  p_def jsonb,
  p_status_field text,
  p_values jsonb
)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_opt_id text;
  v_opt jsonb;
begin
  if nullif(p_status_field, '') is null then
    return false;
  end if;
  v_opt_id := (public.pts_ids(p_values ->> p_status_field))[1];
  if v_opt_id is null then
    return false;
  end if;
  select o into v_opt
  from jsonb_array_elements(
    coalesce(private.codex_field(p_def, p_status_field) -> 'listOptions', '[]'::jsonb)
  ) o
  where o ->> 'id' = v_opt_id
  limit 1;
  if v_opt is null then
    return false;
  end if;
  if coalesce((v_opt ->> 'final')::boolean, false) then
    return true;
  end if;
  return private.task_overdue_norm(v_opt ->> 'name') like '%на проверке%';
end;
$$;

create or replace function private.task_overdue_deadline_passed(
  p_def jsonb,
  p_deadline_field text,
  p_raw text
)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_field jsonb;
  v_with_time boolean;
  v_date text;
  v_today text;
  v_now_local text;
  v_due_local text;
begin
  v_date := nullif(btrim(left(coalesce(p_raw, ''), 10)), '');
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}$' then
    return false;
  end if;
  v_field := private.codex_field(p_def, p_deadline_field);
  -- Legacy missing datetimeWithTime ⇒ with time (same as client).
  v_with_time := coalesce((v_field ->> 'datetimeWithTime')::boolean, true);
  v_today := to_char(clock_timestamp() at time zone 'Europe/Moscow', 'YYYY-MM-DD');
  if not v_with_time then
    return v_date < v_today;
  end if;
  v_now_local := to_char(clock_timestamp() at time zone 'Europe/Moscow', 'YYYY-MM-DD"T"HH24:MI:SS');
  if coalesce(p_raw, '') ~ 'T\d{2}:\d{2}' then
    v_due_local := left(
      regexp_replace(btrim(p_raw), ' ', 'T') || ':00',
      19
    );
  else
    -- Date-only value on a with-time field: overdue from next day.
    return v_date < v_today;
  end if;
  return v_due_local < v_now_local;
end;
$$;

create or replace function private.task_overdue_format_deadline(p_raw text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_date text := nullif(btrim(left(coalesce(p_raw, ''), 10)), '');
  v_time text;
begin
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}$' then
    return coalesce(nullif(btrim(p_raw), ''), '—');
  end if;
  v_time := substring(coalesce(p_raw, '') from 'T(\d{2}:\d{2})');
  return to_char(v_date::date, 'DD.MM.YYYY')
    || case when v_time is not null then ' ' || v_time else '' end;
end;
$$;

create or replace function private.task_overdue_user_name(p_record_id text)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(r.field_values ->> 'field-system-users-name'), ''),
    r.id
  )
  from public.entity_records r
  where r.id = p_record_id and r.entity_id = 'entity-system-users';
$$;

create or replace function private.task_overdue_recipient_ids(p_profile_ids text[])
returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(distinct recipient), array[]::text[])
  from (
    select coalesce(r.auth_user_id::text, r.id) as recipient
    from unnest(coalesce(p_profile_ids, array[]::text[])) as i(id)
    join public.entity_records r
      on r.entity_id = 'entity-system-users' and r.id = i.id
  ) t
  where nullif(recipient, '') is not null;
$$;

create or replace function private.task_overdue_is_record_overdue(
  p_entity public.entities,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_b jsonb := private.task_overdue_bindings(p_entity);
  v_deadline_field text := v_b ->> 'deadline';
  v_status_field text := v_b ->> 'status';
  v_raw text;
begin
  if nullif(v_deadline_field, '') is null then
    return false;
  end if;
  v_raw := p_record.field_values ->> v_deadline_field;
  if not private.task_overdue_deadline_passed(p_entity.definition, v_deadline_field, v_raw) then
    return false;
  end if;
  if private.task_overdue_status_exempt(p_entity.definition, v_status_field, p_record.field_values) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.task_register_overdue(
  p_record_id text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
  v_subjects text[] := private.task_overdue_subject_entity_ids();
  rec public.entity_records;
  v_entity public.entities;
  v_b jsonb;
  v_deadline_raw text;
  v_deadline_key text;
  v_title text;
  v_assignee_id text;
  v_assignee_name text;
  v_message text;
  v_recipients text[];
  v_recipient text;
  v_existing_key text;
begin
  if coalesce(array_length(v_subjects, 1), 0) = 0 then
    return 0;
  end if;

  for rec in
    select r.*
    from public.entity_records r
    where r.entity_id = any (v_subjects)
      and (p_record_id is null or r.id = p_record_id)
  loop
    select e.* into v_entity from public.entities e where e.id = rec.entity_id;
    if v_entity.id is null then
      continue;
    end if;
    v_b := private.task_overdue_bindings(v_entity);
    v_deadline_raw := coalesce(rec.field_values ->> (v_b ->> 'deadline'), '');
    v_deadline_key := nullif(btrim(v_deadline_raw), '');

    if not private.task_overdue_is_record_overdue(v_entity, rec) then
      delete from public.task_overdue_events e where e.record_id = rec.id;
      continue;
    end if;

    select e.deadline_key into v_existing_key
    from public.task_overdue_events e
    where e.record_id = rec.id;

    if v_existing_key is not null and v_existing_key = v_deadline_key then
      continue;
    end if;

    insert into public.task_overdue_events (record_id, deadline_key, notified_at)
    values (rec.id, v_deadline_key, now())
    on conflict (record_id) do update
      set deadline_key = excluded.deadline_key,
          notified_at = excluded.notified_at;

    v_title := coalesce(
      nullif(btrim(rec.field_values ->> (v_b ->> 'title')), ''),
      private.codex_record_title(rec.id),
      'Задача'
    );
    v_assignee_id := (public.pts_ids(rec.field_values ->> (v_b ->> 'assignee')))[1];
    v_assignee_name := coalesce(
      private.task_overdue_user_name(v_assignee_id),
      'не указан'
    );
    -- Same shape as automation overdue: formatNotificationCopy → title=name, message=Просрочено.
    v_message := 'Просрочена задача: ' || v_title;

    v_recipients := private.task_overdue_recipient_ids(
      public.pts_ids(rec.field_values ->> (v_b ->> 'assignee'))
      || public.pts_ids(rec.field_values ->> (v_b ->> 'setter'))
    );

    foreach v_recipient in array v_recipients
    loop
      begin
        perform public.create_notification(
          v_recipient,
          'Просрочена задача',
          v_message,
          'action',
          null,
          rec.entity_id,
          rec.id,
          null,
          true
        );
      exception when others then
        raise warning 'task overdue notify failed for %: %', rec.id, sqlerrm;
      end;
    end loop;

    n := n + 1;
  end loop;

  return n;
end;
$$;

revoke all on function public.task_register_overdue(text)
  from public, anon, authenticated;
grant execute on function public.task_register_overdue(text) to service_role;

create or replace function private.task_overdue_on_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (NEW.entity_id = any (private.task_overdue_subject_entity_ids())) then
    return NEW;
  end if;
  begin
    perform public.task_register_overdue(NEW.id);
  exception when others then
    raise warning 'task_register_overdue trigger failed: %', sqlerrm;
  end;
  return NEW;
end;
$$;

drop trigger if exists task_overdue_on_record_change on public.entity_records;
create trigger task_overdue_on_record_change
  after insert or update of field_values
  on public.entity_records
  for each row
  execute function private.task_overdue_on_record_change();

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'task-overdue-scan') then
      perform cron.unschedule('task-overdue-scan');
    end if;
    perform cron.schedule(
      'task-overdue-scan',
      '5 * * * *',
      'select public.task_register_overdue()'
    );
  end if;
exception
  when others then
    raise notice 'task overdue cron was not scheduled: %', sqlerrm;
end;
$$;

commit;
