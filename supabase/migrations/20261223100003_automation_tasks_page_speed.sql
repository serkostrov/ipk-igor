-- C-14: faster task page. «Менеджер лида» (`automation_task_lead_manager`, up
-- to three record reads per task) was resolved for the whole queue of the
-- viewer; now only for the rows of the page and, when there is a search, for
-- the rows it scans. Facets keep the record title and the assignee name of
-- every task. Same response as 20261222190003.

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
        case when v_search = '' then true else
        -- Same haystack as the UI: fields joined by one space.
        strpos(public.er_formula_lower(concat_ws(' ',
          coalesce((l.t).name, ''),
          coalesce((l.t).description, ''),
          coalesce(l.entity_def ->> 'name', ''),
          coalesce(l.record_title, ''),
          coalesce(l.assignee_name, ''),
          -- Only a search needs the manager of every task.
          coalesce(public.automation_task_lead_manager(l.entity_id, l.record_id), ''),
          case (l.t).status
            when 'pending' then 'Ожидает'
            when 'returned' then 'На доработке'
            when 'completed' then 'Завершена'
            when 'cancelled' then 'Отменена'
            else ''
          end,
          (l.t).step_order::text
        )), v_search) > 0
        end
      )
  ),
  page as (
    select
      f.*,
      public.automation_task_lead_manager(f.entity_id, f.record_id) as lead_manager
    from (
      select f.*
      from filtered f
      order by f.created_at desc, f.id
      limit v_limit
      offset v_offset
    ) as f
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

notify pgrst, 'reload schema';
