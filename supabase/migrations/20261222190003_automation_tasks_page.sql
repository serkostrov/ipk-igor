-- C-14 part 2: server page of the automation task table and inbox.
--
-- Replaces the client pipeline of `TaskTableView` / `TaskInbox`: load up to 500
-- tasks, `filterAutomationTasksForRole`, hide silent kinds, then filters,
-- search, pagination, filter options and labels per row in the browser
-- (`getEntityRecordById` per task — N+1).
--
-- Queue visibility = `automation_task_in_viewer_queue` (C-14 part 1).
-- Labels: record title (`taskRecordTitle`), assignee and «Менеджер лида»
-- (`features/automation-tasks/lib/task-people.ts`) via kernel record labels
-- (A-11 `er_record_label_text`).
--
-- Core `automation_tasks_page_for(p_viewer, p_query)` takes the viewer as a
-- parameter (contract P-2); the RPC wrapper reads `er_viewer_context()`.

-- ---- labels -----------------------------------------------------------------

-- getSystemUserName: label of a «Пользователи» record, null when unknown.
create or replace function public.automation_task_user_name(p_user_record_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.er_record_label_text(er.entity_id, er.field_values)
  from public.entity_records er
  where er.id = p_user_record_id
    and er.entity_id = 'entity-system-users';
$$;

-- Label of a record of `p_entity_id` (resolveRelationRecordLabel for one id).
create or replace function public.automation_task_record_label(
  p_entity_id text,
  p_record_id text
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select public.er_record_label_text(er.entity_id, er.field_values)
    from public.entity_records er
    where er.id = p_record_id
      and er.entity_id = p_entity_id
  ), 'Без названия');
$$;

-- taskRecordTitle (TaskTableView): name field value, else the record label;
-- never a raw record id. Null when there is nothing to show.
create or replace function public.automation_task_record_title(
  p_entity_id text,
  p_record_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_name_field_id text;
  v_raw text := '';
  v_label text;
begin
  if v_def is null then
    return null;
  end if;

  select f ->> 'id'
  into v_name_field_id
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as x(f, ord)
  where jsonb_typeof(f -> 'locked') = 'boolean' and (f -> 'locked')::boolean
  order by x.ord
  limit 1;

  if v_name_field_id is not null then
    select public.er_formula_trim(coalesce(er.field_values ->> v_name_field_id, ''))
    into v_raw
    from public.entity_records er
    where er.id = p_record_id
      and er.entity_id = p_entity_id;
    v_raw := coalesce(v_raw, '');
  end if;

  if v_raw <> '' and v_raw <> p_record_id and v_raw not like 'record-%' then
    return v_raw;
  end if;
  if v_raw <> '' and v_raw <> p_record_id and v_raw like 'record-%' then
    -- The name holds record id(s) of the same entity: their labels.
    select public.er_formula_trim(string_agg(
      public.automation_task_record_label(p_entity_id, x.id), ', ' order by x.ord
    ))
    into v_label
    from unnest(public.er_relation_ids(v_raw)) with ordinality as x(id, ord);
    v_label := coalesce(v_label, '');
    if v_label <> '' and v_label <> 'Без названия' and v_label not like 'record-%' then
      return v_label;
    end if;
  end if;

  v_label := public.automation_task_record_label(p_entity_id, p_record_id);
  if v_label <> 'Без названия'
     and v_label <> p_record_id
     and v_label not like 'record-%'
  then
    return v_label;
  end if;
  return case when v_raw <> '' then 'Без названия' else null end;
end;
$$;

-- findLeadManagerField: Users relation scored «менеджер лида» > «менеджер» >
-- «ответственн»; the first field with the best positive score.
create or replace function public.automation_task_lead_manager_field(p_def jsonb)
returns text
language sql
stable
as $$
  select s.id
  from (
    select
      n.id,
      n.ord,
      case
        when strpos(n.name, 'менеджер лид') > 0 then 3
        when strpos(n.name, 'менеджер') > 0 then 2
        when strpos(n.name, 'ответственн') > 0 then 1
        else 0
      end as score
    from (
      select
        f ->> 'id' as id,
        x.ord,
        public.er_formula_lower(public.automation_field_display_name_lower(f)) as name
      from jsonb_array_elements(public.er_entity_fields(p_def)) with ordinality as x(f, ord)
      where f ->> 'type' in ('relation', 'belonging')
        and public.er_field_relation_target(f) = 'entity-system-users'
    ) as n
  ) as s
  where s.score > 0
  order by s.score desc, s.ord
  limit 1;
$$;

-- managerNameOnRecord: first user of the manager field, by name.
create or replace function public.automation_task_manager_on_record(
  p_def jsonb,
  p_values jsonb
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.automation_task_user_name((public.er_relation_ids(
    p_values ->> public.automation_task_lead_manager_field(p_def)
  ))[1]);
$$;

-- resolveTaskLeadManagerName: manager on the trigger record, else on its
-- parent (owned sub-entity) or on a related «Лид» record.
create or replace function public.automation_task_lead_manager(
  p_entity_id text,
  p_record_id text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_values jsonb;
  v_name text;
  v_parent_id text;
  v_parent_def jsonb;
  v_link_id text;
  v_field jsonb;
  v_target_id text;
  v_target_def jsonb;
  v_related jsonb;
begin
  if v_def is null then
    return null;
  end if;
  select er.field_values
  into v_values
  from public.entity_records er
  where er.id = p_record_id
    and er.entity_id = p_entity_id;
  if not found then
    return null;
  end if;

  v_name := public.automation_task_manager_on_record(v_def, v_values);
  if v_name is not null then
    return v_name;
  end if;

  -- Owned sub-entity: parent link = first relation to `parentEntityId`.
  v_parent_id := nullif(public.er_formula_trim(coalesce(v_def ->> 'parentEntityId', '')), '');
  v_parent_def := public.er_entity_def(v_parent_id);
  if v_parent_def is not null then
    select f ->> 'id'
    into v_link_id
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as x(f, ord)
    where f ->> 'type' = 'relation'
      and public.er_field_relation_target(f) = v_parent_id
    order by x.ord
    limit 1;
    if v_link_id is not null then
      select er.field_values
      into v_related
      from public.entity_records er
      where er.id = (public.er_relation_ids(v_values ->> v_link_id))[1]
        and er.entity_id = v_parent_id;
      if found then
        return public.automation_task_manager_on_record(v_parent_def, v_related);
      end if;
    end if;
  end if;

  -- First relation to an entity named like «Лид» with a linked record.
  for v_field in
    select f
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as x(f, ord)
    where f ->> 'type' in ('relation', 'belonging')
    order by x.ord
  loop
    v_target_id := public.er_field_relation_target(v_field);
    continue when v_target_id is null or v_target_id = 'entity-system-users';
    v_target_def := public.er_entity_def(v_target_id);
    continue when v_target_def is null
      or strpos(public.er_formula_lower(coalesce(v_target_def ->> 'name', '') || ' '
        || coalesce(v_target_def ->> 'namePlural', '')), 'лид') = 0;
    select er.field_values
    into v_related
    from public.entity_records er
    where er.id = (public.er_relation_ids(v_values ->> (v_field ->> 'id')))[1]
      and er.entity_id = v_target_id;
    if found then
      return public.automation_task_manager_on_record(v_target_def, v_related);
    end if;
  end loop;
  return null;
end;
$$;

-- ---- page -------------------------------------------------------------------

-- p_query: { status: 'active'|'pending'|'returned'|'completed'|'cancelled'|'all',
--            entityId, recordId, assigneeId ('__none__' = without assignee),
--            search, limit (1..500, default 50), offset }.
-- Filters that are not among the options fall back to «all», as in the UI.
create or replace function public.automation_tasks_page_for(
  p_viewer jsonb,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_query jsonb := coalesce(p_query, '{}'::jsonb);
  v_status text := coalesce(nullif(v_query ->> 'status', ''), 'active');
  v_entity text := nullif(v_query ->> 'entityId', '');
  v_record text := nullif(v_query ->> 'recordId', '');
  v_assignee text := nullif(v_query ->> 'assigneeId', '');
  v_search text := public.er_formula_lower(public.er_formula_trim(coalesce(v_query ->> 'search', '')));
  v_limit integer := least(greatest(coalesce((v_query ->> 'limit')::integer, 50), 1), 500);
  v_offset integer := greatest(coalesce((v_query ->> 'offset')::integer, 0), 0);
  v_result jsonb;
begin
  -- Without a session the queue is empty (`automation_task_in_viewer_queue`).
  with scoped as (
    select
      t,
      t.id,
      t.entity_id,
      t.record_id,
      t.assignee_user_id,
      t.created_at
    from public.automation_tasks t
    where coalesce(t.config ->> 'kind', '') not in ('autofill', 'actions')
      and case v_status
        when 'active' then t.status in ('pending', 'returned')
        when 'all' then true
        else t.status = v_status
      end
      and public.automation_task_in_viewer_queue(p_viewer, t)
  ),
  labeled as (
    select
      s.*,
      public.automation_task_record_title(s.entity_id, s.record_id) as record_title,
      public.automation_task_user_name(s.assignee_user_id) as assignee_name,
      public.automation_task_lead_manager(s.entity_id, s.record_id) as lead_manager,
      public.er_entity_def(s.entity_id) as entity_def
    from scoped s
  ),
  entity_facet as (
    select distinct on (l.entity_id)
      l.entity_id as id,
      coalesce(
        nullif(public.er_formula_trim(coalesce(l.entity_def ->> 'namePlural', '')), ''),
        l.entity_def ->> 'name'
      ) as label
    from labeled l
    where l.entity_def is not null
    order by l.entity_id
  ),
  effective_entity as (
    select case when v_entity in (select id from entity_facet) then v_entity end as id
  ),
  -- Narrowed by the requested entity as is (UI: raw entity filter). The title
  -- depends on the record only, so any task of it gives the label.
  record_facet as (
    select distinct on (l.record_id)
      l.record_id as id,
      coalesce(l.record_title, 'Без названия') as label
    from labeled l
    where v_entity is null or l.entity_id = v_entity
    order by l.record_id
  ),
  effective_record as (
    select case when v_record in (select id from record_facet) then v_record end as id
  ),
  assignee_facet as (
    select distinct on (l.assignee_user_id)
      l.assignee_user_id as id,
      coalesce(l.assignee_name, 'Без имени') as label
    from labeled l
    where coalesce(l.assignee_user_id, '') <> ''
    order by l.assignee_user_id
  ),
  effective_assignee as (
    select case
      when v_assignee = '__none__' and exists (
        select 1 from labeled l where coalesce(l.assignee_user_id, '') = ''
      ) then '__none__'
      when v_assignee in (select id from assignee_facet) then v_assignee
    end as id
  ),
  filtered as (
    select l.*
    from labeled l, effective_entity ee, effective_record er, effective_assignee ea
    where (ee.id is null or l.entity_id = ee.id)
      and (er.id is null or l.record_id = er.id)
      and (
        ea.id is null
        or (ea.id = '__none__' and coalesce(l.assignee_user_id, '') = '')
        or l.assignee_user_id = ea.id
      )
      and (
        v_search = ''
        -- Same haystack as the UI: fields joined by one space.
        or strpos(public.er_formula_lower(concat_ws(' ',
          coalesce((l.t).name, ''),
          coalesce((l.t).description, ''),
          coalesce(l.entity_def ->> 'name', ''),
          coalesce(l.record_title, ''),
          coalesce(l.assignee_name, ''),
          coalesce(l.lead_manager, ''),
          case (l.t).status
            when 'pending' then 'Ожидает'
            when 'returned' then 'На доработке'
            when 'completed' then 'Завершена'
            when 'cancelled' then 'Отменена'
            else ''
          end,
          (l.t).step_order::text
        )), v_search) > 0
      )
  ),
  page as (
    select f.*
    from filtered f
    order by f.created_at desc, f.id
    limit v_limit
    offset v_offset
  )
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'task', to_jsonb(p.t),
          'recordTitle', p.record_title,
          'assigneeName', p.assignee_name,
          'leadManager', p.lead_manager
        )
        order by p.created_at desc, p.id
      )
      from page p
    ), '[]'::jsonb),
    'total', (select count(*) from filtered),
    'facets', jsonb_build_object(
      'entities', coalesce((
        select jsonb_agg(jsonb_build_object('id', id, 'label', label)) from entity_facet
      ), '[]'::jsonb),
      'records', coalesce((
        select jsonb_agg(jsonb_build_object('id', id, 'label', label)) from record_facet
      ), '[]'::jsonb),
      'assignees', coalesce((
        select jsonb_agg(jsonb_build_object('id', id, 'label', label)) from assignee_facet
      ), '[]'::jsonb),
      'hasNoAssignee', exists (
        select 1 from labeled l where coalesce(l.assignee_user_id, '') = ''
      )
    )
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.automation_tasks_page(p_query jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.automation_tasks_page_for(public.er_viewer_context(), p_query);
$$;

-- Only the RPC is callable by clients; the core and the label helpers read
-- any record and take the viewer as a parameter.
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.automation_task_user_name(text)',
    'public.automation_task_record_label(text, text)',
    'public.automation_task_record_title(text, text)',
    'public.automation_task_lead_manager_field(jsonb)',
    'public.automation_task_manager_on_record(jsonb, jsonb)',
    'public.automation_task_lead_manager(text, text)',
    'public.automation_tasks_page_for(jsonb, jsonb)',
    'public.automation_tasks_page(jsonb)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', v_fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.automation_tasks_page(jsonb) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';
