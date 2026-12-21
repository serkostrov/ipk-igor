-- SQL kernel infrastructure migration (Stream A, A-12a):
--   1. REPLICA IDENTITY FULL on entity_records (filtered DELETE events reach entity_id subscriptions)
--      and automation_task_time_sessions (filtered timer subscriptions by user_id).
--   2. Default sort composite index on entity_records (entity_id, created_at desc, id desc).
--   3. Add cross-tab reactive module tables to supabase_realtime publication (idempotent & guarded).

alter table public.entity_records replica identity full;

do $$
begin
  if exists (
    select 1 from pg_tables
    where schemaname = 'public' and tablename = 'automation_task_time_sessions'
  ) then
    execute 'alter table public.automation_task_time_sessions replica identity full';
  end if;
end $$;

create index if not exists entity_records_entity_created_id_idx
  on public.entity_records (entity_id, created_at desc, id desc);

do $$
declare
  v_tbl text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;

  foreach v_tbl in array array[
    'payment_allocations',
    'payment_receipt_manual_mode',
    'automation_task_time_sessions',
    'timesheet_settings',
    'dds_settings',
    'app_documents'
  ]
  loop
    if exists (
      select 1 from pg_tables
      where schemaname = 'public' and tablename = v_tbl
    ) and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_tbl);
    end if;
  end loop;
end $$;
