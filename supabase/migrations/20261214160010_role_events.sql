-- Audit trail for role configuration changes stored in app_documents (key = 'roles').
-- Mirrors public.entity_events: per-role events (insert / update / delete) with full
-- before/after role JSON snapshots for lazy diff rendering on the History -> Roles tab.

create table if not exists public.role_events (
  id bigint generated always as identity primary key,
  role_id text not null,
  action text not null check (action in ('insert', 'update', 'delete')),
  before_role jsonb,
  after_role jsonb,
  role_name text generated always as (
    coalesce(nullif(coalesce(after_role, before_role)->>'name', ''), role_id)
  ) stored,
  has_details boolean generated always as (
    before_role is not null and after_role is not null
  ) stored,
  actor_id uuid default auth.uid(),
  created_at timestamptz not null default now()
);

create index if not exists role_events_created_idx
  on public.role_events (created_at desc, id desc);
create index if not exists role_events_role_idx
  on public.role_events (role_id, created_at desc);
create index if not exists role_events_actor_idx
  on public.role_events (actor_id, created_at desc);

alter table public.role_events enable row level security;
revoke all on public.role_events from public, anon, authenticated;
grant select on public.role_events to authenticated, service_role;

drop policy if exists role_events_select on public.role_events;
create policy role_events_select
  on public.role_events
  for select
  to authenticated
  using (true);

create or replace function public.log_role_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_roles jsonb;
  v_new_roles jsonb;
  v_actor_id uuid := auth.uid();
  v_now timestamptz := now();
begin
  if coalesce(new.key, old.key) <> 'roles' then
    return null;
  end if;

  if tg_op = 'UPDATE' and old.value is not distinct from new.value then
    return null;
  end if;

  v_old_roles := case
    when tg_op in ('UPDATE', 'DELETE') and jsonb_typeof(old.value->'roles') = 'array'
      then old.value->'roles'
    else '[]'::jsonb
  end;

  v_new_roles := case
    when tg_op in ('INSERT', 'UPDATE') and jsonb_typeof(new.value->'roles') = 'array'
      then new.value->'roles'
    else '[]'::jsonb
  end;

  with old_items as (
    select distinct on (elem->>'id')
      elem->>'id' as role_id,
      elem as payload
    from jsonb_array_elements(v_old_roles) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and nullif(btrim(coalesce(elem->>'id', '')), '') is not null
    order by elem->>'id', ord desc
  ),
  new_items as (
    select distinct on (elem->>'id')
      elem->>'id' as role_id,
      elem as payload
    from jsonb_array_elements(v_new_roles) with ordinality as t(elem, ord)
    where jsonb_typeof(elem) = 'object'
      and nullif(btrim(coalesce(elem->>'id', '')), '') is not null
    order by elem->>'id', ord desc
  )
  insert into public.role_events (
    role_id,
    action,
    before_role,
    after_role,
    actor_id,
    created_at
  )
  select
    coalesce(n.role_id, o.role_id) as role_id,
    case
      when o.role_id is null then 'insert'
      when n.role_id is null then 'delete'
      else 'update'
    end as action,
    o.payload as before_role,
    n.payload as after_role,
    v_actor_id,
    v_now
  from old_items o
  full outer join new_items n on n.role_id = o.role_id
  where o.role_id is null
     or n.role_id is null
     or o.payload is distinct from n.payload;

  return null;
end;
$$;

drop trigger if exists app_documents_log_role_events on public.app_documents;
create trigger app_documents_log_role_events
  after insert or update or delete on public.app_documents
  for each row
  execute function public.log_role_events();

notify pgrst, 'reload schema';
