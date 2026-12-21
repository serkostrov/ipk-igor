-- C-14 (part 1): server rules of the global task queue, ahead of the
-- `automation_tasks_page` RPC (that one waits for kernel labels, A-11).
--
-- automation_task_in_viewer_queue(viewer, task) mirrors
-- filterAutomationTasksForRole (src/entities/access/model/permissions.ts) for
-- one task: «Задания автоматизации» access, task scope all / own / department /
-- filter, the assignee always seeing own work, then the record's data scope
-- and legal entities. Viewer = kernel `er_viewer_context()`.
--
-- automation_tasks_inbox_count() is today's menu counter
-- (AutomationTasksHost: interactive pending / returned tasks explicitly
-- assigned to the viewer), counted on the server instead of a 500-row fetch.
--
-- Parity test: src/entities/automation/lib/tasks-queue.sql.test.ts.

-- Task scope of the role (automationTasksScope + parseDataScope): admin → all,
-- absent → all, unknown value → own.
create or replace function public.automation_viewer_task_scope(p_viewer jsonb)
returns text
language plpgsql
immutable
as $$
declare
  v_raw jsonb := p_viewer -> 'role' -> 'permissions' -> 'automationTasksScope';
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return 'all';
  end if;
  if v_raw is null or jsonb_typeof(v_raw) = 'null' then
    return 'all';
  end if;
  if jsonb_typeof(v_raw) = 'string'
     and v_raw #>> '{}' in ('all', 'own', 'department', 'filter') then
    return v_raw #>> '{}';
  end if;
  return 'own';
end;
$$;

-- The viewer is the task assignee (viewerIsAutomationTaskAssignee).
create or replace function public.automation_viewer_is_task_assignee(
  p_viewer jsonb,
  p_assignee_user_id text
)
returns boolean
language sql
immutable
as $$
  select coalesce(p_assignee_user_id, '') <> ''
     and (
       p_assignee_user_id = p_viewer ->> 'authUserId'
       or p_assignee_user_id = p_viewer -> 'profile' ->> 'id'
     );
$$;

-- canViewRecordForLegalEntities: strict role legal-entity gate (no «own» bypass,
-- unlike the kernel's er_record_matches_legal_entities_allowing_own).
create or replace function public.automation_record_matches_role_legal_entities(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_allowed text[];
  v_legal_id text := nullif(p_viewer -> 'systemEntityIds' ->> 'legalEntities', '');
  v_linked text[];
begin
  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;
  select coalesce(array_agg(el), array[]::text[])
  into v_allowed
  from jsonb_array_elements_text(coalesce(p_viewer -> 'legalEntityIds', '[]'::jsonb)) as el;
  if cardinality(v_allowed) = 0 or v_legal_id is null then
    return true;
  end if;
  if not public.er_entity_can_link_to_legal_entities(
    p_record.entity_id, v_legal_id, 0, array[]::text[]
  ) then
    return true;
  end if;
  v_linked := public.er_collect_record_legal_entity_ids(
    p_record, v_legal_id, 0, array[]::text[]
  );
  return cardinality(v_linked) = 0 or v_linked && v_allowed;
end;
$$;

-- taskAssigneeInViewerDepartment: the assignee (Users record id or auth id)
-- belongs to one of the viewer's departments.
create or replace function public.automation_task_assignee_in_viewer_department(
  p_viewer jsonb,
  p_assignee_user_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_sys jsonb := coalesce(p_viewer -> 'systemEntityIds', '{}'::jsonb);
  v_users_id text := nullif(v_sys ->> 'users', '');
  v_viewer_depts text[];
  v_assignee public.entity_records;
begin
  if coalesce(p_assignee_user_id, '') = ''
     or nullif(v_sys ->> 'departments', '') is null
     or v_users_id is null then
    return false;
  end if;
  select coalesce(array_agg(el), array[]::text[])
  into v_viewer_depts
  from jsonb_array_elements_text(coalesce(p_viewer -> 'departmentIds', '[]'::jsonb)) as el;
  if cardinality(v_viewer_depts) = 0 then
    return false;
  end if;

  select er.* into v_assignee
  from public.entity_records er
  where er.entity_id = v_users_id and er.id = p_assignee_user_id
  limit 1;
  if v_assignee.id is null then
    select er.* into v_assignee
    from public.entity_records er
    where er.entity_id = v_users_id
      and er.auth_user_id::text = p_assignee_user_id
    limit 1;
  end if;
  if v_assignee.id is null then
    return false;
  end if;

  return public.er_collect_viewer_department_ids(
    v_assignee.id,
    coalesce(v_assignee.field_values, '{}'::jsonb),
    v_sys
  ) && v_viewer_depts;
end;
$$;

-- filterAutomationTasksForRole for one task (global inbox / table).
create or replace function public.automation_task_in_viewer_queue(
  p_viewer jsonb,
  p_task public.automation_tasks
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_is_admin boolean := coalesce((p_viewer ->> 'isAdmin')::boolean, false);
  v_permissions jsonb := p_viewer -> 'role' -> 'permissions';
  v_scope text;
  v_filter_entity_id text;
  v_conditions jsonb;
  v_record public.entity_records;
begin
  -- canAccessAutomationTasks
  if not v_is_admin and (
    jsonb_typeof(p_viewer -> 'role') is distinct from 'object'
    or v_permissions -> 'canAccessAutomationTasks' is distinct from 'true'::jsonb
  ) then
    return false;
  end if;

  v_scope := public.automation_viewer_task_scope(p_viewer);
  -- «Только свои» in the queue is assignee-only.
  if v_scope = 'own' then
    return public.automation_viewer_is_task_assignee(p_viewer, p_task.assignee_user_id);
  end if;
  -- The assignee always sees own work (canViewAutomationTask).
  if public.automation_viewer_is_task_assignee(p_viewer, p_task.assignee_user_id) then
    return true;
  end if;

  select er.* into v_record
  from public.entity_records er
  where er.id = p_task.record_id
    and er.entity_id = p_task.entity_id
    and exists (select 1 from public.entities e where e.id = p_task.entity_id)
  limit 1;

  if v_scope = 'department' then
    if not public.automation_task_assignee_in_viewer_department(p_viewer, p_task.assignee_user_id)
       and (v_record.id is null or not public.er_record_matches_department_scope(p_viewer, v_record)) then
      return false;
    end if;
  elsif v_scope = 'filter' then
    v_filter_entity_id := nullif(btrim(coalesce(v_permissions ->> 'automationTasksScopeEntityId', '')), '');
    v_conditions := case
      when jsonb_typeof(v_permissions -> 'automationTasksScopeFilter') = 'array'
        then v_permissions -> 'automationTasksScopeFilter'
      else '[]'::jsonb
    end;
    if v_filter_entity_id is null
       or p_task.entity_id <> v_filter_entity_id
       or jsonb_array_length(v_conditions) = 0
       or v_record.id is null
       or not public.er_condition_match(
         v_conditions,
         coalesce(v_record.field_values, '{}'::jsonb),
         p_viewer,
         v_record.entity_id,
         v_record.id,
         true
       ) then
      return false;
    end if;
  end if;

  if v_record.id is null then
    return false;
  end if;
  return public.er_record_visible_data_scope(p_viewer, v_record, 0, array[]::text[])
     and public.automation_record_matches_role_legal_entities(p_viewer, v_record);
end;
$$;

-- Menu counter: interactive (not autofill / actions) pending or returned
-- tasks explicitly assigned to the signed-in viewer.
create or replace function public.automation_tasks_inbox_count()
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer jsonb := public.er_viewer_context();
begin
  if nullif(v_viewer ->> 'authUserId', '') is null
     or (
       not coalesce((v_viewer ->> 'isAdmin')::boolean, false)
       and jsonb_typeof(v_viewer -> 'role') is distinct from 'object'
     ) then
    return 0;
  end if;
  return (
    select count(*)::integer
    from public.automation_tasks t
    where t.status in ('pending', 'returned')
      and coalesce(t.config ->> 'kind', '') not in ('autofill', 'actions')
      and public.automation_viewer_is_task_assignee(v_viewer, t.assignee_user_id)
  );
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.automation_viewer_task_scope(jsonb)',
    'public.automation_viewer_is_task_assignee(jsonb, text)',
    'public.automation_record_matches_role_legal_entities(jsonb, public.entity_records)',
    'public.automation_task_assignee_in_viewer_department(jsonb, text)',
    'public.automation_task_in_viewer_queue(jsonb, public.automation_tasks)',
    'public.automation_tasks_inbox_count()'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
