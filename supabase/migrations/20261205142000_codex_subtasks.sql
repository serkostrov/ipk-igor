-- Share the common-task hierarchy between the CRM table/card and Codex.
begin;

create function private.codex_task_parent_field(p_entity_id text, p_definition jsonb)
returns text
language sql immutable set search_path = ''
as $$
  with candidates as (
    select p_definition ->> 'tableParentFieldId' as id, 0::bigint as position
    union all
    select t ->> 'parentLinkFieldId', ord
    from jsonb_array_elements(p_definition -> 'tabs') with ordinality as tabs(t, ord)
    where t ->> 'kind' = 'entity' and t ->> 'linkedEntityId' = p_entity_id
      and t ->> 'name' ~ '[Пп]одзадач'
      and t -> 'singleRecord' is distinct from 'true'::jsonb
  )
  select c.id from candidates c
  cross join lateral (select private.codex_field(p_definition, c.id) as f) field
  where (f ->> 'type' = 'belonging' and coalesce(nullif(f ->> 'relationEntityId', ''), p_entity_id) = p_entity_id)
     or (f ->> 'type' = 'relation' and f ->> 'relationEntityId' = p_entity_id
         and f -> 'relationMultiple' is distinct from 'true'::jsonb)
  order by c.position limit 1;
$$;

do $migration$
declare
  v_entity public.entities;
  v_field_id constant text := 'field-codex-task-parent';
  v_tab_id constant text := 'tab-codex-task-subtasks';
  v_live jsonb;
  v_published jsonb;
  v_field jsonb;
  v_tab jsonb;
  v_next integer;
begin
  select * into v_entity from public.entities where id = (private.codex_task_entity()).id for update;
  if not found then raise exception 'Codex: сущность общих задач не найдена'; end if;
  v_live := v_entity.definition;
  if private.codex_task_parent_field(v_entity.id, v_live) is not null then return; end if;

  -- A separate subtask entity needs its own mappings. Keep that setup intact.
  if exists (
    select 1 from jsonb_array_elements(v_live -> 'tabs') t
    where t ->> 'kind' = 'entity' and t ->> 'name' ~ '[Пп]одзадач'
  ) then
    raise notice 'Codex: найдена отдельная конфигурация подзадач, настройки CRM сохранены';
    return;
  end if;

  v_field := jsonb_build_object(
    'id', v_field_id, 'name', 'Родительская задача', 'type', 'belonging',
    'tabId', 'overview', 'relationEntityId', v_entity.id, 'relationMultiple', false,
    'relationCascadeDelete', false, 'required', false
  );
  v_tab := jsonb_build_object(
    'id', v_tab_id, 'name', 'Подзадачи', 'kind', 'entity',
    'linkedEntityId', v_entity.id, 'parentLinkFieldId', v_field_id,
    'tableFlat', true, 'showOnRecord', true
  );
  select definition into v_published from public.entity_schema_versions
  where entity_id = v_entity.id and version = v_entity.published_version;
  v_published := coalesce(v_published, v_live);
  if nullif(btrim(v_live ->> 'tableParentFieldId'), '') is null
    and nullif(btrim(v_live ->> 'tableNestedEntityId'), '') is null then
    v_live := v_live || jsonb_build_object('tableParentFieldId', v_field_id);
    if nullif(btrim(v_published ->> 'tableParentFieldId'), '') is null
      and nullif(btrim(v_published ->> 'tableNestedEntityId'), '') is null then
      v_published := v_published || jsonb_build_object('tableParentFieldId', v_field_id);
    end if;
  end if;
  v_live := v_live || jsonb_build_object(
    'fields', coalesce(v_live -> 'fields', '[]') || jsonb_build_array(v_field),
    'tabs', coalesce(v_live -> 'tabs', '[]') || jsonb_build_array(v_tab)
  );
  v_published := v_published || jsonb_build_object(
    'fields', coalesce(v_published -> 'fields', '[]') || jsonb_build_array(v_field),
    'tabs', coalesce(v_published -> 'tabs', '[]') || jsonb_build_array(v_tab)
  );
  select greatest(v_entity.published_version, coalesce(max(version), 0)) + 1
  into v_next from public.entity_schema_versions where entity_id = v_entity.id;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_entity.id, v_next, v_published, 'Подзадачи в общих задачах');
  update public.entities set definition = v_live, published_version = v_next, updated_at = now()
  where id = v_entity.id;
end;
$migration$;

create function private.codex_task_parent_id(p_values jsonb, p_parent_field text)
returns text
language sql immutable set search_path = ''
as $$
  select (public.automation_field_ids(p_values ->> p_parent_field))[1];
$$;

create function private.codex_task_parent_patch(p_entity public.entities, p_task_id text, p_parent_id text)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_field text := private.codex_task_parent_field(p_entity.id, p_entity.definition);
begin
  if v_field is null then
    raise exception 'Подзадачи типа «Общие задачи» не настроены. Проверьте конфигурацию подзадач в CRM' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_entity.id, 29));
  if p_parent_id is null then
    if private.codex_field(p_entity.definition, v_field) -> 'required' = 'true'::jsonb then
      raise exception 'Родительская задача обязательна' using errcode = '22023';
    end if;
    return jsonb_build_object(v_field, '');
  end if;
  if p_task_id = p_parent_id then
    raise exception 'Задача не может быть подзадачей самой себя' using errcode = '22023';
  end if;
  perform 1 from public.entity_records where entity_id = p_entity.id and id = p_parent_id for key share;
  if not found then raise exception 'Родительская общая задача не найдена' using errcode = '22023'; end if;
  if exists (
    with recursive ancestors(id, parent_id, visited, cycle) as (
      select r.id, private.codex_task_parent_id(r.field_values, v_field), array[r.id], false
      from public.entity_records r where r.entity_id = p_entity.id and r.id = p_parent_id
      union all
      select r.id, private.codex_task_parent_id(r.field_values, v_field),
        a.visited || r.id, r.id = any(a.visited)
      from ancestors a join public.entity_records r on r.id = a.parent_id and r.entity_id = p_entity.id
      where not a.cycle
    )
    select 1 from ancestors where id = p_task_id or cycle
  ) then
    raise exception 'Эту связь нельзя сохранить: в дереве задач образуется цикл' using errcode = '22023';
  end if;
  return jsonb_build_object(v_field, p_parent_id);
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
    'parentTaskId', private.codex_task_parent_id(p_record.field_values,
      private.codex_task_parent_field(p_record.entity_id, p_def)),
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
  v_parent_id text := nullif(btrim(v_filter ->> 'parentTaskId'), '');
  v_parent_field text;
  v_role text := coalesce(nullif(v_filter ->> 'role', ''), case when v_parent_id is not null then 'all' else 'any' end);
  v_statuses text[];
  v_query text := nullif(btrim(v_filter ->> 'query'), '');
  v_deadline_to date := nullif(v_filter ->> 'deadlineTo', '')::date;
  v_limit int := least(greatest(coalesce((v_filter ->> 'limit')::int, 20), 1), 50);
  v_offset int := greatest(coalesce((v_filter ->> 'offset')::int, 0), 0);
  v_items jsonb;
  v_total int;
begin
  if v_parent_id is not null then
    v_parent_field := private.codex_task_parent_field(v_entity.id, v_entity.definition);
    if v_parent_field is null then raise exception 'Подзадачи типа «Общие задачи» не настроены' using errcode = '22023'; end if;
    perform private.codex_task_record(v_parent_id);
  end if;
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
      and (v_parent_id is null or private.codex_task_parent_id(r.field_values, v_parent_field) = v_parent_id)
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
    order by deadline asc nulls last, created_at desc, id
    limit v_limit offset v_offset
  )
  select
    (select count(*) from matched),
    coalesce((
      select jsonb_agg(private.codex_task_summary(v_entity.definition, r)
        order by p.deadline asc nulls last, p.created_at desc, p.id)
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
  v_user uuid := private.codex_require(p_token);
  v_task jsonb := private.codex_config() -> 'task';
  v_entity public.entities;
  v_record public.entity_records;
  v_fields jsonb;
  v_comments jsonb;
  v_parent_field text;
  v_parent jsonb;
  v_child_count integer := 0;
begin
  v_entity := private.codex_task_entity();
  v_record := private.codex_task_record(p_task_id);
  v_parent_field := private.codex_task_parent_field(v_entity.id, v_entity.definition);
  if v_parent_field is not null then
    select private.codex_task_summary(v_entity.definition, r) into v_parent
    from public.entity_records r where r.entity_id = v_entity.id
      and r.id = private.codex_task_parent_id(v_record.field_values, v_parent_field);
    select count(*) into v_child_count from public.entity_records r
    where r.entity_id = v_entity.id and private.codex_task_parent_id(r.field_values, v_parent_field) = v_record.id;
  end if;

  select coalesce(jsonb_object_agg(f ->> 'name', v), '{}'::jsonb) into v_fields
  from jsonb_array_elements(v_entity.definition -> 'fields') with ordinality as s(f, ord)
  cross join lateral (
    select private.codex_field_value(v_entity.definition, f ->> 'id', v_record.field_values ->> (f ->> 'id')) as v
  ) val
  where f ->> 'type' not in ('formula', 'lookup', 'rollup', 'numberSum', 'timeHours', 'relatedTimeHours', 'file')
    and val.v is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c ->> 'id',
    'author', private.codex_record_title(c ->> 'authorId'),
    'canEdit', coalesce(c ->> 'authorId' = private.codex_profile_id(v_user), false),
    'createdAt', c ->> 'createdAt',
    'text', c ->> 'text', 'editedAt', c ->> 'editedAt',
    'links', coalesce(nullif(c -> 'links', 'null'), '[]'),
    'attachments', (select coalesce(jsonb_agg(a - 'storagePath' - 'dataUrl' order by ord), '[]'::jsonb)
      from jsonb_array_elements(coalesce(nullif(c -> 'attachments', 'null'), '[]')) with ordinality as files(a, ord))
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
    'parentTask', v_parent,
    'subtasksAvailable', v_parent_field is not null,
    'subtaskCount', v_child_count,
    'comments', v_comments,
    'fileTabs', private.codex_task_file_tabs(v_entity.definition, v_record.field_values),
    'actions', private.codex_task_step_buttons(v_entity.definition, v_record, v_user)
  );
end;
$$;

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

  v_values := v_values || private.codex_task_patch(v_entity.definition, p_fields - 'parentTaskId');
  if p_fields ? 'parentTaskId' then
    v_values := v_values || private.codex_task_parent_patch(v_entity, v_record_id, p_fields ->> 'parentTaskId');
  end if;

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
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'update_task');
  if v_result is not null then
    return v_result;
  end if;
  v_record := private.codex_task_record(p_task_id);
  v_patch := private.codex_task_patch(v_entity.definition, p_changes - 'parentTaskId');
  if p_changes ? 'parentTaskId' then
    v_patch := v_patch || private.codex_task_parent_patch(v_entity, v_record.id, p_changes ->> 'parentTaskId');
  end if;
  if v_patch = '{}'::jsonb then
    raise exception 'Нечего менять' using errcode = '22023';
  end if;

  update public.entity_records
  set field_values = field_values || v_patch, updated_at = now()
  where id = v_record.id
  returning * into v_record;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;

  return private.codex_remember(p_request_id, v_user, 'update_task',
    private.codex_task_summary(v_entity.definition, v_record) || jsonb_build_object('entityId', v_entity.id));
end;
$$;

create or replace function public.codex_task_delete(p_token text, p_task_id text, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity();
  v_parent_field text := private.codex_task_parent_field(v_entity.id, v_entity.definition);
  v_record public.entity_records;
  v_result jsonb;
begin
  if p_request_id is null then raise exception 'Нужен идентификатор запроса' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'delete_task');
  if v_result is not null then return v_result; end if;
  if v_parent_field is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_entity.id, 29));
    if coalesce(
      private.codex_field(v_entity.definition, v_parent_field) ->> 'relationCascadeDelete',
      private.codex_field(v_entity.definition, v_parent_field) ->> 'relation_cascade_delete'
    ) is distinct from 'true' and exists (
      select 1 from public.entity_records r where r.entity_id = v_entity.id
        and private.codex_task_parent_id(r.field_values, v_parent_field) = p_task_id
    ) then
      raise exception 'У задачи есть подзадачи. Сначала перенесите или удалите их' using errcode = '22023';
    end if;
  end if;
  v_record := private.codex_task_record(p_task_id);
  v_result := public.delete_entity_record_cascade(v_record.id);
  return private.codex_remember(p_request_id, v_user, 'delete_task', jsonb_build_object(
    'taskId', v_record.id, 'deleted', jsonb_array_length(v_result) > 0));
end;
$$;

revoke all on function private.codex_task_parent_field(text, jsonb),
  private.codex_task_parent_id(jsonb, text), private.codex_task_parent_patch(public.entities, text, text)
from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;
