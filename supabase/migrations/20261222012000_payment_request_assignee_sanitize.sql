-- Ghost duplicate tasks on payment-request founder / distribution steps:
-- assignee.fixedUsers still listed a deleted user id, so spawn created one
-- pending task per id (completeWhen=all). The missing user shows as «—».
--
-- Sanitize fixedUsers to existing system-user records and cancel orphan
-- pending/returned tasks whose assignee no longer exists.

create or replace function public.prp_sanitize_fixed_user_ids(p_user_ids jsonb)
returns jsonb
language sql
stable
as $$
  select coalesce(
    (
      select jsonb_agg(to_jsonb(x) order by ord)
      from (
        select nullif(btrim(t.x), '') as x, t.ord
        from jsonb_array_elements_text(coalesce(p_user_ids, '[]'::jsonb))
          with ordinality as t(x, ord)
        where nullif(btrim(t.x), '') is not null
          and exists (
            select 1
            from public.entity_records er
            where er.id = nullif(btrim(t.x), '')
              and er.entity_id = 'entity-system-users'
          )
      ) kept
      where kept.x is not null
    ),
    '[]'::jsonb
  );
$$;

create or replace function public.prp_sanitize_assignee(p_assignee jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  v_type text;
  v_ids jsonb;
begin
  if p_assignee is null or jsonb_typeof(p_assignee) <> 'object' then
    return p_assignee;
  end if;

  v_type := coalesce(p_assignee->>'type', '');
  if v_type <> 'fixedUsers' then
    return p_assignee;
  end if;

  v_ids := public.prp_sanitize_fixed_user_ids(
    coalesce(p_assignee->'userIds', p_assignee->'user_ids', '[]'::jsonb)
  );

  return jsonb_set(
    p_assignee - 'user_ids',
    '{userIds}',
    v_ids
  );
end;
$$;

do $fix$
declare
  v_request_id text;
  v_tpl record;
  v_next jsonb;
  v_before jsonb;
  v_cancelled int := 0;
begin
  if to_regclass('public.automation_task_templates') is null then
    return;
  end if;

  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'payment assignee sanitize: request entity not found, skipped';
    return;
  end if;

  for v_tpl in
    select t.id, t.assignee
    from public.automation_task_templates t
    join public.automation_scenarios s on s.id = t.scenario_id
    join public.automation_processes p on p.id = s.process_id
    where p.entity_id = v_request_id
      and coalesce(t.assignee->>'type', '') = 'fixedUsers'
  loop
    v_before := v_tpl.assignee;
    v_next := public.prp_sanitize_assignee(v_before);
    if v_next is not distinct from v_before then
      continue;
    end if;

    update public.automation_task_templates
    set assignee = v_next, updated_at = now()
    where id = v_tpl.id;

    if to_regclass('public.automation_tasks') is not null then
      update public.automation_tasks t
      set
        config = jsonb_set(coalesce(t.config, '{}'::jsonb), '{assignee}', v_next),
        updated_at = now()
      where t.template_id = v_tpl.id
        and t.status in ('pending', 'returned');
    end if;
  end loop;

  -- Drop ghost pending tasks for deleted assignees (shows as «—» in the inbox).
  if to_regclass('public.automation_tasks') is not null then
    with doomed as (
      select t.id
      from public.automation_tasks t
      join public.automation_processes p on p.id = t.process_id
      where p.entity_id = v_request_id
        and t.status in ('pending', 'returned')
        and nullif(btrim(coalesce(t.assignee_user_id, '')), '') is not null
        and not exists (
          select 1
          from public.entity_records er
          where er.id = t.assignee_user_id
            and er.entity_id = 'entity-system-users'
        )
    )
    update public.automation_tasks t
    set
      status = 'cancelled',
      updated_at = now(),
      completed_at = coalesce(t.completed_at, now())
    from doomed
    where t.id = doomed.id;

    get diagnostics v_cancelled = row_count;
  end if;

  raise notice 'payment assignee sanitize: cancelled % ghost tasks', v_cancelled;
end;
$fix$;
