-- Per-user browse filter field visibility for entity list / kanban / timeline.
-- Does not change shared entity schema (`showInFilters`); only personal prefs.

create table if not exists public.user_entity_browse_filter_prefs (
  user_id uuid not null references auth.users (id) on delete cascade,
  entity_id text not null,
  hidden_filter_field_ids text[] not null default '{}'::text[],
  updated_at timestamptz not null default now(),
  primary key (user_id, entity_id)
);

create index if not exists user_entity_browse_filter_prefs_entity_id_idx
  on public.user_entity_browse_filter_prefs (entity_id);

alter table public.user_entity_browse_filter_prefs enable row level security;

drop policy if exists "user_entity_browse_filter_prefs_select" on public.user_entity_browse_filter_prefs;
create policy "user_entity_browse_filter_prefs_select"
  on public.user_entity_browse_filter_prefs
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "user_entity_browse_filter_prefs_insert" on public.user_entity_browse_filter_prefs;
create policy "user_entity_browse_filter_prefs_insert"
  on public.user_entity_browse_filter_prefs
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "user_entity_browse_filter_prefs_update" on public.user_entity_browse_filter_prefs;
create policy "user_entity_browse_filter_prefs_update"
  on public.user_entity_browse_filter_prefs
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "user_entity_browse_filter_prefs_delete" on public.user_entity_browse_filter_prefs;
create policy "user_entity_browse_filter_prefs_delete"
  on public.user_entity_browse_filter_prefs
  for delete to authenticated
  using (user_id = auth.uid());

grant select, insert, update, delete on public.user_entity_browse_filter_prefs
  to authenticated, service_role;
