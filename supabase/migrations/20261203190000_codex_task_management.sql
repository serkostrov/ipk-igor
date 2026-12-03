-- Codex: manage general tasks (list, card, edit, comments, workflow buttons)
-- and publish to the news feed. Builds on 20261203170000_codex_tasks.sql.
-- Status changes go only through the task's automation outcomes
-- (complete_automation_task), the same path as the buttons in the CRM.
begin;

-- Replies to repeated Codex calls (retries must not duplicate posts/comments).
create table if not exists private.codex_requests (
  request_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
alter table private.codex_requests enable row level security;
revoke all on table private.codex_requests from public, anon, authenticated, service_role;

do $settings$
declare
  cfg jsonb := (select value from private.codex_settings where singleton);
  task_id text := cfg #>> '{task,entityId}';
  extra jsonb := $extra${
    "setter": "field-ec4076ef-f1d6-40ea-be87-0459007f6931",
    "watchers": "field-4a4a3990-c028-4921-8664-3435c31ab935",
    "startBefore": "field-189d591e-a9a5-406b-a18b-e63b3debd3e0",
    "customers": "field-35d76bbb-d377-472e-ad1a-580cc480e4b2",
    "status": "field-23ba3461-8017-4cb4-86e6-41c5c69a39ee",
    "result": "field-8e406004-f283-4ac9-82e7-b7af67fe1881",
    "commentsTab": "tab-d6677b07-7bfc-4cf9-abd7-d6ef97292674"
  }$extra$::jsonb;
  legal jsonb := $legal${
    "entityId": "entity-2d312b77-6580-484c-ba34-9503a192f246",
    "title": "field-ea711232-4312-4b37-96d3-9fd9341f78bd"
  }$legal$::jsonb;
  expected jsonb := '{"setter": "relation", "watchers": "relation", "startBefore": "datetime", "customers": "relation", "status": "list", "result": "textarea"}';
  def jsonb;
  slot record;
begin
  if cfg is null then
    raise exception 'Codex: apply 20261203170000_codex_tasks.sql first';
  end if;
  if cfg -> 'task' ? 'commentsTab' then
    return;
  end if;

  select definition into def from public.entities where id = task_id;
  for slot in select key, value from jsonb_each_text(expected) loop
    if not exists (
      select 1 from jsonb_array_elements(def -> 'fields') f
      where f ->> 'id' = extra ->> slot.key and f ->> 'type' = slot.value
    ) then
      raise exception 'Codex: task field "%" (%, type %) is missing. Adjust the ids in this migration for this database.',
        slot.key, extra ->> slot.key, slot.value;
    end if;
  end loop;
  if not exists (
    select 1 from jsonb_array_elements(def -> 'tabs') t
    where t ->> 'id' = extra ->> 'commentsTab' and t ->> 'kind' = 'records'
  ) then
    raise exception 'Codex: task comments tab % is missing.', extra ->> 'commentsTab';
  end if;
  if not exists (
    select 1 from public.entities e
    cross join jsonb_array_elements(e.definition -> 'fields') f
    where e.id = legal ->> 'entityId' and f ->> 'id' = legal ->> 'title' and f ->> 'type' = 'text'
  ) then
    raise exception 'Codex: legal entity title field % is missing.', legal ->> 'title';
  end if;

  update private.codex_settings
  set value = value
    || jsonb_build_object('task', (value -> 'task') || extra)
    || jsonb_build_object('legal', legal)
  where singleton;
end;
$settings$;

-- ─── Helpers ───────────────────────────────────────────────────────────────

create or replace function private.codex_require(p_token text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid := private.codex_session(p_token);
begin
  if v_user is null then
    raise exception 'Нет доступа к подключению Codex' using errcode = '42501';
  end if;
  return v_user;
end;
$$;

create or replace function private.codex_profile_id(p_user uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select r.id from public.entity_records r
  where r.entity_id = 'entity-system-users' and r.auth_user_id = p_user
  order by r.created_at asc nulls last
  limit 1;
$$;

create or replace function private.codex_replay(p_request_id uuid, p_user uuid, p_kind text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_row private.codex_requests;
begin
  select * into v_row from private.codex_requests where request_id = p_request_id;
  if not found then
    return null;
  end if;
  if v_row.user_id <> p_user or v_row.kind <> p_kind then
    raise exception 'Этот идентификатор запроса уже использован' using errcode = '23505';
  end if;
  return v_row.result;
end;
$$;

create or replace function private.codex_remember(p_request_id uuid, p_user uuid, p_kind text, p_result jsonb)
returns jsonb
language sql
set search_path = ''
as $$
  insert into private.codex_requests (request_id, user_id, kind, result)
  values (p_request_id, p_user, p_kind, p_result);
  select p_result;
$$;

create or replace function private.codex_task_entity()
returns public.entities
language sql
stable
set search_path = ''
as $$
  select e.* from public.entities e
  where e.id = private.codex_config() #>> '{task,entityId}';
$$;

create or replace function private.codex_field(p_def jsonb, p_field_id text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select f from jsonb_array_elements(p_def -> 'fields') f where f ->> 'id' = p_field_id limit 1;
$$;

create or replace function private.codex_option_id(p_def jsonb, p_field_id text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select o ->> 'id'
  from jsonb_array_elements(private.codex_field(p_def, p_field_id) -> 'listOptions') o
  where lower(btrim(o ->> 'name')) = lower(btrim(coalesce(p_name, '')))
  limit 1;
$$;

create or replace function private.codex_option_names(p_def jsonb, p_field_id text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(o ->> 'name' order by ord), '[]'::jsonb)
  from jsonb_array_elements(private.codex_field(p_def, p_field_id) -> 'listOptions')
    with ordinality as s(o, ord);
$$;

-- Readable title of any record: users by name, other entities by their
-- locked title field (the built-in «Название»).
create or replace function private.codex_record_title(p_record_id text)
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(r.field_values ->> 'field-system-users-name'), ''),
    nullif(btrim(r.field_values ->> (
      select f ->> 'id' from jsonb_array_elements(e.definition -> 'fields') f
      where f -> 'locked' = 'true'::jsonb and f ->> 'type' = 'text'
      limit 1
    )), ''),
    r.id
  )
  from public.entity_records r
  left join public.entities e on e.id = r.entity_id
  where r.id = p_record_id;
$$;

-- Field value as Codex sees it: list → option names, relation → record refs.
create or replace function private.codex_field_value(p_def jsonb, p_field_id text, p_raw text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_field jsonb := private.codex_field(p_def, p_field_id);
  v_ids text[] := public.pts_ids(p_raw);
begin
  if btrim(coalesce(p_raw, '')) = '' or v_field is null then
    return null;
  end if;
  if v_field ->> 'type' = 'list' then
    return (
      select to_jsonb(string_agg(coalesce(o ->> 'name', i.id), ', '))
      from unnest(v_ids) as i(id)
      left join lateral (
        select o from jsonb_array_elements(v_field -> 'listOptions') o where o ->> 'id' = i.id
      ) opt on true
    );
  end if;
  if v_field ->> 'type' in ('relation', 'belonging') then
    return (
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', private.codex_record_title(i.id)))
      from unnest(v_ids) as i(id)
    );
  end if;
  return to_jsonb(p_raw);
end;
$$;

create or replace function private.codex_task_summary(p_def jsonb, p_record public.entity_records)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with t as (select private.codex_config() -> 'task' as b)
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_record.id,
    'title', p_record.field_values ->> (t.b ->> 'title'),
    'status', private.codex_field_value(p_def, t.b ->> 'status', p_record.field_values ->> (t.b ->> 'status')),
    'priority', private.codex_field_value(p_def, t.b ->> 'priority', p_record.field_values ->> (t.b ->> 'priority')),
    'assignee', private.codex_field_value(p_def, t.b ->> 'assignee', p_record.field_values ->> (t.b ->> 'assignee')) -> 0,
    'setter', private.codex_field_value(p_def, t.b ->> 'setter', p_record.field_values ->> (t.b ->> 'setter')) -> 0,
    'deadline', nullif(p_record.field_values ->> (t.b ->> 'deadline'), ''),
    'createdAt', p_record.created_at
  ))
  from t;
$$;

-- Validated field patch for create/update. Keys are Codex slots, not field ids.
create or replace function private.codex_task_patch(p_def jsonb, p_changes jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_task jsonb := private.codex_config() -> 'task';
  v_patch jsonb := '{}'::jsonb;
  v_key text;
  v_value jsonb;
  v_text text;
  v_ids text[];
  v_option text;
  v_date date;
begin
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    return v_patch;
  end if;

  for v_key, v_value in select key, value from jsonb_each(p_changes) loop
    v_text := case when jsonb_typeof(v_value) = 'string' then btrim(v_value #>> '{}') end;
    case v_key
      when 'title' then
        if char_length(coalesce(v_text, '')) not between 1 and 300 then
          raise exception 'Название задачи: от 1 до 300 символов' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'title', v_text);
      when 'description', 'result' then
        if v_text is null then
          raise exception 'Поле % должно быть текстом', v_key using errcode = '22023';
        end if;
        if v_key = 'description' and v_text = '' then
          raise exception 'Нужно описание задачи' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, v_text);
      when 'priority' then
        v_option := private.codex_option_id(p_def, v_task ->> 'priority', v_text);
        if v_option is null then
          raise exception 'Неизвестный приоритет «%»', v_text using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'priority', v_option);
      when 'assignee' then
        if not exists (
          select 1 from public.entity_records u
          where u.id = v_text and u.entity_id = 'entity-system-users'
        ) then
          raise exception 'Исполнитель не найден' using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> 'assignee', v_text);
      when 'deadline', 'startBefore' then
        if v_text is null or v_text !~ '^\d{4}-\d{2}-\d{2}$' then
          raise exception 'Дата должна быть в формате ГГГГ-ММ-ДД' using errcode = '22023';
        end if;
        v_date := v_text::date;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, to_char(v_date, 'YYYY-MM-DD'));
      when 'watchers', 'customers' then
        if jsonb_typeof(v_value) <> 'array' then
          raise exception 'Поле % — список id', v_key using errcode = '22023';
        end if;
        select coalesce(array_agg(distinct btrim(x)), array[]::text[]) into v_ids
        from jsonb_array_elements_text(v_value) as t(x)
        where btrim(x) <> '';
        if exists (
          select 1 from unnest(v_ids) as i(id)
          where not exists (
            select 1 from public.entity_records r
            where r.id = i.id
              and r.entity_id = case v_key
                when 'watchers' then 'entity-system-users'
                else private.codex_config() #>> '{legal,entityId}'
              end
          )
        ) then
          raise exception '%: не найдены некоторые записи',
            case v_key when 'watchers' then 'Наблюдатели' else 'Компании-заказчики' end
            using errcode = '22023';
        end if;
        v_patch := v_patch || jsonb_build_object(v_task ->> v_key, array_to_string(v_ids, ','));
      when 'status' then
        raise exception 'Статус меняется только действиями задачи (task_action)' using errcode = '22023';
      else
        raise exception 'Поле % нельзя менять через Codex', v_key using errcode = '22023';
    end case;
  end loop;

  return v_patch;
end;
$$;

create or replace function private.codex_task_record(p_task_id text)
returns public.entity_records
language plpgsql
stable
set search_path = ''
as $$
declare
  v_record public.entity_records;
begin
  select * into v_record from public.entity_records
  where id = p_task_id and entity_id = private.codex_config() #>> '{task,entityId}';
  if not found then
    raise exception 'Задача не найдена' using errcode = '22023';
  end if;
  return v_record;
end;
$$;

-- Comment entry in the record's «Комментарии» tab (same JSON as the UI).
create or replace function private.codex_comment_entries(p_raw text)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
begin
  if btrim(coalesce(p_raw, '')) = '' then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_raw::jsonb) = 'array' then
    return p_raw::jsonb;
  end if;
  return '[]'::jsonb;
exception when others then
  return '[]'::jsonb;
end;
$$;

create or replace function private.codex_prepend_comment(p_values jsonb, p_text text, p_author text)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  with k as (select '__tab_records__:' || (private.codex_config() #>> '{task,commentsTab}') as key)
  select p_values || jsonb_build_object(
    k.key,
    (jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid()::text,
      'text', p_text,
      'createdAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'authorId', p_author,
      'editedAt', null
    )) || private.codex_comment_entries(p_values ->> k.key))::text
  )
  from k;
$$;

-- Outcome of an automation task that Codex can press: simple field writes,
-- no files, timers or client-only actions.
create or replace function private.codex_outcome_blocker(p_task public.automation_tasks, p_outcome jsonb)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when exists (
      select 1 from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]'::jsonb)) a
      where a ->> 'kind' not in ('setField', 'noop', 'cancelTasks', 'requireFields', 'viewField', 'viewTabs')
    ) then 'у кнопки есть действия, которые выполняются только в CRM'
    when coalesce((p_outcome #>> '{fieldAccess,requireAttachment}')::boolean, false)
      or coalesce((p_task.config #>> '{fieldAccess,requireAttachment}')::boolean, false)
      or exists (
        select 1 from jsonb_array_elements_text(coalesce(p_task.config -> 'materials', '[]'::jsonb)) m
        where m like 'uploadTarget:%:required'
      ) then 'нужно приложить файл'
    when coalesce(p_task.config -> 'materials', '[]'::jsonb) ? 'requireTimeTracking'
      then 'нужен учёт времени'
    when jsonb_array_length(coalesce(p_outcome #> '{fieldAccess,relatedRequiredIds}', '[]'::jsonb)) > 0
      then 'нужно заполнить поля связанных записей'
  end;
$$;

-- Fields Codex may fill when pressing the outcome.
create or replace function private.codex_outcome_fields(p_def jsonb, p_outcome jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with fa as (select coalesce(p_outcome -> 'fieldAccess', '{}'::jsonb) as v),
  ids as (
    select distinct x as id from fa, jsonb_array_elements_text(
      coalesce(fa.v -> 'visibleFieldIds', '[]') || coalesce(fa.v -> 'requiredFieldIds', '[]')
      || coalesce(fa.v -> 'commentFieldIds', '[]') || coalesce(fa.v -> 'recordFieldIds', '[]')
      || coalesce((
        select jsonb_agg(f) from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]'::jsonb)) a,
          jsonb_array_elements(coalesce(a -> 'fieldIds', '[]'::jsonb)) f
        where a ->> 'kind' = 'requireFields'
      ), '[]')
    ) as t(x)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', ids.id,
    'name', s.f ->> 'name',
    'required', coalesce((select fa.v -> 'requiredFieldIds' ? ids.id from fa), false)
      or exists (
        select 1 from jsonb_array_elements(coalesce(p_outcome -> 'actions', '[]'::jsonb)) a
        where a ->> 'kind' = 'requireFields' and a -> 'fieldIds' ? ids.id
      )
  ) order by s.f ->> 'name'), '[]'::jsonb)
  from ids
  join lateral (select private.codex_field(p_def, ids.id) as f) s on s.f is not null
  where s.f ->> 'type' in ('text', 'textarea');
$$;

create or replace function private.codex_task_actions(p_def jsonb, p_record_id text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'automationTaskId', t.id,
    'name', t.name,
    'assignee', private.codex_record_title(t.assignee_user_id),
    'buttons', (
      select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'outcomeId', o ->> 'id',
        'label', o ->> 'label',
        'fields', private.codex_outcome_fields(p_def, o),
        'onlyInCrm', private.codex_outcome_blocker(t, o)
      )) order by ord), '[]'::jsonb)
      from jsonb_array_elements(coalesce(t.config -> 'outcomes', '[]'::jsonb)) with ordinality as s(o, ord)
    )
  ) order by t.created_at), '[]'::jsonb)
  from public.automation_tasks t
  where t.record_id = p_record_id and t.status in ('pending', 'returned');
$$;

-- ─── RPC ───────────────────────────────────────────────────────────────────

create or replace function public.codex_task_form(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task jsonb := private.codex_config() -> 'task';
  v_def jsonb;
begin
  perform private.codex_require(p_token);
  v_def := (private.codex_task_entity()).definition;
  return jsonb_build_object(
    'priorities', private.codex_option_names(v_def, v_task ->> 'priority'),
    'statuses', private.codex_option_names(v_def, v_task ->> 'status')
  );
end;
$$;

create or replace function public.codex_list_tasks(p_token text, p_filter jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities := private.codex_task_entity();
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_person text := coalesce(nullif(btrim(v_filter ->> 'userId'), ''), private.codex_profile_id(v_user));
  v_role text := coalesce(nullif(v_filter ->> 'role', ''), 'any');
  v_statuses text[];
  v_query text := nullif(btrim(v_filter ->> 'query'), '');
  v_deadline_to date := nullif(v_filter ->> 'deadlineTo', '')::date;
  v_limit int := least(greatest(coalesce((v_filter ->> 'limit')::int, 20), 1), 50);
  v_offset int := greatest(coalesce((v_filter ->> 'offset')::int, 0), 0);
  v_items jsonb;
  v_total int;
begin
  if v_role not in ('any', 'assignee', 'setter', 'watcher', 'all') then
    raise exception 'role: any | assignee | setter | watcher | all' using errcode = '22023';
  end if;
  select array_agg(private.codex_option_id(v_entity.definition, v_task ->> 'status', s))
  into v_statuses
  from jsonb_array_elements_text(coalesce(v_filter -> 'statuses', '[]'::jsonb)) as t(s);
  if v_statuses is not null and array_position(v_statuses, null) is not null then
    raise exception 'Неизвестный статус. Возможные: %',
      private.codex_option_names(v_entity.definition, v_task ->> 'status') using errcode = '22023';
  end if;

  with matched as (
    select r.id, r.created_at,
      nullif(left(r.field_values ->> (v_task ->> 'deadline'), 10), '') as deadline
    from public.entity_records r
    where r.entity_id = v_entity.id
      and (
        v_role = 'all'
        or (v_role in ('any', 'assignee') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'assignee'))))
        or (v_role in ('any', 'setter') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'setter'))))
        or (v_role in ('any', 'watcher') and v_person = any(public.pts_ids(r.field_values ->> (v_task ->> 'watchers'))))
      )
      and (v_statuses is null
        or (public.pts_ids(r.field_values ->> (v_task ->> 'status')))[1] = any(v_statuses))
      and (v_query is null
        or r.field_values ->> (v_task ->> 'title') ilike '%' || v_query || '%'
        or r.field_values ->> (v_task ->> 'description') ilike '%' || v_query || '%')
      and (v_deadline_to is null
        or nullif(left(r.field_values ->> (v_task ->> 'deadline'), 10), '')::date <= v_deadline_to)
  ),
  page as (
    select id, deadline, created_at from matched
    order by deadline asc nulls last, created_at desc
    limit v_limit offset v_offset
  )
  select
    (select count(*) from matched),
    coalesce((
      select jsonb_agg(private.codex_task_summary(v_entity.definition, r)
        order by p.deadline asc nulls last, p.created_at desc)
      from page p
      join public.entity_records r on r.id = p.id
    ), '[]'::jsonb)
  into v_total, v_items;

  return jsonb_build_object(
    'entityId', v_entity.id,
    'total', v_total,
    'hasMore', v_offset + v_limit < v_total,
    'items', v_items
  );
end;
$$;

create or replace function public.codex_get_task(p_token text, p_task_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities;
  v_record public.entity_records;
  v_fields jsonb;
  v_comments jsonb;
begin
  perform private.codex_require(p_token);
  v_entity := private.codex_task_entity();
  v_record := private.codex_task_record(p_task_id);

  select coalesce(jsonb_object_agg(f ->> 'name', v), '{}'::jsonb) into v_fields
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as s(f, ord)
  cross join lateral (
    select private.codex_field_value(v_entity.definition, f ->> 'id', v_record.field_values ->> (f ->> 'id')) as v
  ) val
  where f ->> 'type' not in ('formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file')
    and val.v is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'author', private.codex_record_title(c ->> 'authorId'),
    'createdAt', c ->> 'createdAt',
    'text', c ->> 'text'
  )), '[]'::jsonb) into v_comments
  from (
    select c from jsonb_array_elements(private.codex_comment_entries(
      v_record.field_values ->> ('__tab_records__:' || (v_task ->> 'commentsTab'))
    )) c
    limit 30
  ) s;

  return jsonb_build_object(
    'id', v_record.id,
    'entityId', v_entity.id,
    'createdAt', v_record.created_at,
    'updatedAt', v_record.updated_at,
    'fields', v_fields,
    'comments', v_comments,
    'actions', private.codex_task_actions(v_entity.definition, v_record.id)
  );
end;
$$;

drop function if exists public.codex_create_task(text, uuid, text, text, text, text, date);

-- Creates a task like the create form: field defaults from the entity
-- settings (status, date, author…) plus the values Codex passed.
create or replace function public.codex_create_task(
  p_token text,
  p_request_id uuid,
  p_fields jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities := private.codex_task_entity();
  v_now timestamp := now() at time zone 'Europe/Moscow';
  v_profile text := private.codex_profile_id(v_user);
  v_field jsonb;
  v_default jsonb;
  v_values jsonb := '{}'::jsonb;
  v_missing text;
  v_record_id text := 'record-codex-' || p_request_id::text;
  v_record public.entity_records;
  v_computed text[] := array['formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours'];
begin
  if p_request_id is null then
    raise exception 'Нужен идентификатор запроса (UUID)' using errcode = '22023';
  end if;
  if v_entity.id is null then
    raise exception 'Сущность задач не найдена' using errcode = '22023';
  end if;

  select * into v_record from public.entity_records where id = v_record_id;
  if found then
    if v_record.entity_id is distinct from v_entity.id or v_record.created_by is distinct from v_user::text then
      raise exception 'Этот идентификатор запроса уже использован' using errcode = '23505';
    end if;
    return private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id);
  end if;

  for v_field in select f from jsonb_array_elements(v_entity.definition -> 'fields') f loop
    v_default := v_field -> 'defaultValue';
    continue when jsonb_typeof(v_default) is distinct from 'object'
      or (v_field ->> 'type' = any(v_computed) and v_field -> 'allowManualInput' is distinct from 'true'::jsonb);
    case v_default ->> 'kind'
      when 'value' then
        if jsonb_typeof(v_default -> 'value') = 'string' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_default ->> 'value');
        end if;
      when 'today' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD'));
        end if;
      when 'now' then
        if v_field ->> 'type' = 'datetime' then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', to_char(v_now, 'YYYY-MM-DD"T"HH24:MI'));
        end if;
      when 'currentUser' then
        if v_field ->> 'type' = 'relation' and v_profile is not null then
          v_values := v_values || jsonb_build_object(v_field ->> 'id', v_profile);
        end if;
      else
        null;
    end case;
  end loop;

  v_values := v_values || private.codex_task_patch(v_entity.definition, p_fields);

  -- Required fields added later in the settings are reported, not skipped.
  select string_agg(f ->> 'name', ', ') into v_missing
  from jsonb_array_elements(v_entity.definition -> 'fields') f
  where f -> 'required' = 'true'::jsonb
    and not (f ->> 'type' = any(v_computed))
    and coalesce(jsonb_array_length(f -> 'visibilityConditions'), 0) = 0
    and btrim(coalesce(v_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля задачи: %', v_missing using errcode = '22023';
  end if;

  insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
  values (v_record_id, v_entity.id, v_values, v_user::text, v_entity.published_version)
  returning * into v_record;

  return private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id);
end;
$$;

create or replace function public.codex_update_task(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity();
  v_record public.entity_records;
  v_patch jsonb;
  v_result jsonb := private.codex_replay(p_request_id, v_user, 'update_task');
begin
  if v_result is not null then
    return v_result;
  end if;
  v_record := private.codex_task_record(p_task_id);
  v_patch := private.codex_task_patch(v_entity.definition, p_changes);
  if v_patch = '{}'::jsonb then
    raise exception 'Нечего менять' using errcode = '22023';
  end if;

  update public.entity_records
  set field_values = field_values || v_patch, updated_at = now()
  where id = v_record.id
  returning * into v_record;

  return private.codex_remember(p_request_id, v_user, 'update_task',
    private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id));
end;
$$;

create or replace function public.codex_add_task_comment(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_text text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_record public.entity_records;
  v_text text := btrim(coalesce(p_text, ''));
  v_result jsonb := private.codex_replay(p_request_id, v_user, 'add_comment');
begin
  if v_result is not null then
    return v_result;
  end if;
  if char_length(v_text) not between 1 and 5000 then
    raise exception 'Комментарий: от 1 до 5000 символов' using errcode = '22023';
  end if;
  select * into v_record from public.entity_records
  where id = (private.codex_task_record(p_task_id)).id
  for update;

  update public.entity_records
  set field_values = private.codex_prepend_comment(field_values, v_text, private.codex_profile_id(v_user)),
      updated_at = now()
  where id = v_record.id;

  return private.codex_remember(p_request_id, v_user, 'add_comment',
    jsonb_build_object('taskId', v_record.id, 'entityId', v_record.entity_id, 'text', v_text));
end;
$$;

-- Presses an outcome button of the task's open automation step, exactly as
-- the CRM does: write the asked fields, copy them to comments, then
-- complete_automation_task moves the status and spawns the next step.
create or replace function public.codex_task_action(
  p_token text,
  p_request_id uuid,
  p_task_id text,
  p_automation_task_id text,
  p_outcome_id text,
  p_values jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_entity public.entities := private.codex_task_entity();
  v_record public.entity_records;
  v_auto public.automation_tasks;
  v_outcome jsonb;
  v_blocker text;
  v_allowed jsonb;
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_key text;
  v_missing text;
  v_comment text;
  v_patch jsonb := '{}'::jsonb;
  v_result jsonb := private.codex_replay(p_request_id, v_user, 'task_action');
begin
  if v_result is not null then
    return v_result;
  end if;
  if jsonb_typeof(v_values) <> 'object' then
    raise exception 'values — объект {id поля: текст}' using errcode = '22023';
  end if;

  v_record := private.codex_task_record(p_task_id);
  select * into v_auto from public.automation_tasks
  where id = p_automation_task_id and record_id = v_record.id
  for update;
  if not found or v_auto.status not in ('pending', 'returned') then
    raise exception 'Это действие задачи уже недоступно. Обновите карточку задачи.' using errcode = '22023';
  end if;

  select o into v_outcome
  from jsonb_array_elements(coalesce(v_auto.config -> 'outcomes', '[]'::jsonb)) o
  where o ->> 'id' = p_outcome_id;
  if v_outcome is null then
    raise exception 'Кнопка не найдена' using errcode = '22023';
  end if;
  v_blocker := private.codex_outcome_blocker(v_auto, v_outcome);
  if v_blocker is not null then
    raise exception 'Это действие нужно выполнить в CRM: %', v_blocker using errcode = '22023';
  end if;

  if v_profile is not null and exists (
    select 1 from public.automation_task_time_sessions s
    where s.task_id = v_auto.id and s.ended_at is null
      and s.user_id in (v_profile, v_user::text)
  ) then
    raise exception 'Остановите таймер задачи в CRM' using errcode = '22023';
  end if;

  v_allowed := private.codex_outcome_fields(v_entity.definition, v_outcome);
  for v_key in select jsonb_object_keys(v_values) loop
    if not exists (select 1 from jsonb_array_elements(v_allowed) f where f ->> 'id' = v_key) then
      raise exception 'Поле % не запрашивается этой кнопкой', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_values -> v_key) <> 'string' then
      raise exception 'Значение поля % — текст', v_key using errcode = '22023';
    end if;
    v_patch := v_patch || jsonb_build_object(v_key, btrim(v_values ->> v_key));
  end loop;

  select string_agg(f ->> 'name', ', ') into v_missing
  from jsonb_array_elements(v_allowed) f
  where coalesce((f ->> 'required')::boolean, false)
    and btrim(coalesce(v_patch ->> (f ->> 'id'), v_record.field_values ->> (f ->> 'id'), '')) = '';
  if v_missing is not null then
    raise exception 'Не заполнены обязательные поля: %', v_missing using errcode = '22023';
  end if;

  select string_agg((private.codex_field(v_entity.definition, c) ->> 'name') || ': ' || btrim(v), E'\n')
  into v_comment
  from jsonb_array_elements_text(coalesce(v_outcome #> '{fieldAccess,commentFieldIds}', '[]'::jsonb)) as t(c)
  cross join lateral (
    select coalesce(v_patch ->> c, v_record.field_values ->> c) as v
  ) val
  where btrim(coalesce(val.v, '')) <> '';

  if v_patch <> '{}'::jsonb or v_comment is not null then
    update public.entity_records
    set field_values = case
          when v_comment is null then field_values || v_patch
          else private.codex_prepend_comment(field_values || v_patch, v_comment, v_profile)
        end,
        updated_at = now()
    where id = v_record.id;
  end if;

  perform public.complete_automation_task(v_auto.id, p_outcome_id, v_user::text);

  select * into v_record from public.entity_records where id = v_record.id;
  return private.codex_remember(p_request_id, v_user, 'task_action',
    private.codex_task_summary(v_entity.definition, v_record)
      || jsonb_build_object('entityId', v_entity.id, 'pressed', v_outcome ->> 'label'));
end;
$$;

create or replace function public.codex_list_legal_entities(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_legal jsonb := private.codex_config() -> 'legal';
begin
  perform private.codex_require(p_token);
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.field_values ->> (v_legal ->> 'title'))
      order by r.field_values ->> (v_legal ->> 'title'))
    from public.entity_records r
    where r.entity_id = v_legal ->> 'entityId'
  ), '[]'::jsonb);
end;
$$;

-- The feed RPCs check access and set the author from auth.uid() themselves.
create or replace function public.codex_feed_publish(
  p_token text,
  p_request_id uuid,
  p_title text,
  p_body text,
  p_targets_all boolean,
  p_legal_entity_ids text[],
  p_links jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_result jsonb := private.codex_replay(p_request_id, v_user, 'feed_publish');
  v_post jsonb;
begin
  if v_result is not null then
    return v_result;
  end if;
  v_post := public.feed_create_post(
    p_title, p_body, coalesce(p_targets_all, false),
    coalesce(p_legal_entity_ids, array[]::text[]), coalesce(p_links, '[]'::jsonb), null
  );
  return private.codex_remember(p_request_id, v_user, 'feed_publish',
    jsonb_build_object('postId', v_post ->> 'id', 'title', v_post ->> 'title'));
end;
$$;

create or replace function public.codex_feed_list(p_token text, p_limit int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.codex_require(p_token);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p ->> 'id',
      'title', p ->> 'title',
      'body', left(p ->> 'body', 500),
      'createdAt', p ->> 'created_at'
    )), '[]'::jsonb)
    from jsonb_array_elements(public.feed_list_posts(least(greatest(coalesce(p_limit, 10), 1), 30), null) -> 'items') p
  );
end;
$$;

-- ─── Grants ────────────────────────────────────────────────────────────────

do $grants$
declare
  fn text;
begin
  foreach fn in array array[
    'private.codex_require(text)', 'private.codex_profile_id(uuid)',
    'private.codex_replay(uuid, uuid, text)', 'private.codex_remember(uuid, uuid, text, jsonb)',
    'private.codex_task_entity()', 'private.codex_field(jsonb, text)',
    'private.codex_option_id(jsonb, text, text)', 'private.codex_option_names(jsonb, text)',
    'private.codex_record_title(text)', 'private.codex_field_value(jsonb, text, text)',
    'private.codex_task_summary(jsonb, public.entity_records)', 'private.codex_task_patch(jsonb, jsonb)',
    'private.codex_task_record(text)', 'private.codex_comment_entries(text)',
    'private.codex_prepend_comment(jsonb, text, text)',
    'private.codex_outcome_blocker(public.automation_tasks, jsonb)',
    'private.codex_outcome_fields(jsonb, jsonb)', 'private.codex_task_actions(jsonb, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;

  foreach fn in array array[
    'public.codex_task_form(text)', 'public.codex_list_tasks(text, jsonb)',
    'public.codex_get_task(text, text)', 'public.codex_create_task(text, uuid, jsonb)',
    'public.codex_update_task(text, uuid, text, jsonb)',
    'public.codex_add_task_comment(text, uuid, text, text)',
    'public.codex_task_action(text, uuid, text, text, text, jsonb)',
    'public.codex_list_legal_entities(text)',
    'public.codex_feed_publish(text, uuid, text, text, boolean, text[], jsonb)',
    'public.codex_feed_list(text, int)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end;
$grants$;

notify pgrst, 'reload schema';

commit;
