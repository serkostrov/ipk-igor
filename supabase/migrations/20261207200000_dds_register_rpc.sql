-- DDS register (server-paged journal), wallet balances, transfers and splits
-- over one core.
--
-- One core function, dds_registry_rows, returns every operation the viewer may
-- see with all joins resolved server-side from the admin `dds_settings`
-- mapping (same source of truth as the dashboards — no Russian-name
-- heuristics, no record load into the browser). Everything else consumes it:
--   * dds_registry_page    — a page slice + total + turnover totals +
--                            filter catalogs + column meta. The list is paged
--                            by its lines: a transfer is one line of two
--                            operations
--   * dds_registry_export  — every filtered row (XLSX journal)
--   * dds_registry_group   — the whole linked group of one record (both legs
--                            of a transfer, a split with its parts, a chain
--                            of versions) for the details under a line
--   * dds_wallet_balances  — opening / income / expense / closing per wallet
--                            and wallet part for a period
-- and dds_balance_postings, which turns the rows into signed postings on the
-- wallet parts (a deposit movement is mirrored on р/с) for the turnover
-- totals and the balances. dds_wallet_period_balances runs those postings
-- through any run of periods — the report columns, the columns of a graph;
-- the one-period balances and the report both read it.
-- dds_report and dds_report_catalogs build the DDS report (the shape of the old
-- one) for a run of periods over the same rows and postings. The activities it
-- leaves out are the options mapped in `articles.technicalActivityOptions`.
--
-- Visibility follows the wallet: the viewer's role must be allowed to read
-- the wallets entity and must see the wallet record (the role's data-scope on
-- wallets and the viewer's legal-entity scope). The operation itself still has
-- to pass the role's right and data-scope on operations and the legal-entity
-- scope, so the register never shows more than the generic lists would. An
-- operation without a wallet is governed by those generic rules alone.
--
-- The wallet part (р/с, депозит, овердрафт, факторинг) is a property of the
-- article: articles.walletPart list field + articles.walletPartOptions. An
-- article inherits its parent's part; anything unmapped counts as р/с.
-- Internal transfers (articles.kinds.internalTransfer) are marked on their
-- rows; they count in the totals and keep moving money between parts. Money
-- placed on a deposit part or taken back stays inside the wallet: it is
-- mirrored on р/с and never changes the wallet total.
--
-- Links between operations live in dds_operation_links (ids only — the table
-- knows nothing about DDS; entity and fields always come from dds_settings):
--   * transfer — a transfer between two wallets stays two operations
--     (withdrawal + receipt) and needs BOTH wallets visible to the viewer;
--   * split    — «Разбить сумму»: parts replace their source operation, which
--     stays in the database as long as its parts exist. The source steps
--     aside only for a viewer who sees the parts; a viewer they are closed to
--     (the role's data scope on operations) keeps seeing the source. A part
--     can be split in its turn, any level deep: the journal then shows the
--     leaves of the tree, and a source steps aside as soon as anything below
--     it is visible to the viewer.
--   * correction — «Исправить»: a new operation stands in for the record it
--     corrects; the record itself is not touched and stays as its own level
--     entered it.
-- DDS levels (the role's `permissions.ddsLevel`, 1–3; a role without a level
-- sees everything): an operation carries the level of whoever entered it and
-- is shown to the levels from its own upwards. A replacement is made from a
-- level above the record's own and carries its author's level; every viewer
-- is shown the highest version of a record up to their own level. The
-- versions of the levels form a chain (a correction corrected in its turn) or
-- stand side by side on one record (whichever level came first). An operation
-- is edited in place only by its own level, and that edit sends to the
-- archive everything that stood on the record; «Удалить» archives a whole
-- chain.
-- A wallet has a DDS level of its own (`wallets.level` on its record: 1–3,
-- empty — none): a wallet of a level is seen and used only by the levels
-- not below it, as the level of a wallet did in the old journal — in the
-- register, its balances and the plan alike (dds_wallet_open_to).
-- Safes (settings `safes` + operations.safe) break the settlement account of
-- a wallet down: every safe is a record with its wallet and a starting
-- balance, an operation names the safe its money sits in — and must when the
-- wallet keeps safes (dds_check_operation_wallet). Which levels are shown
-- safes is picked in the settings (`safes.visibleLevels`, nothing by default
-- — see dds_shown_safes); the other levels enter that safe but are never
-- shown safes. The safes of a
-- wallet are a breakdown of its р/с, not money of their own — what р/с holds
-- outside them is the difference, shown as «Без сейфа».
-- An archived operation (operations.archived flag — a boolean field the
-- settings map, as dds_settings_validate checks) leaves the journal, totals
-- and balances until the viewer asks for the archive, and an archived
-- version no longer stands on the record below it. «Удалить» is that
-- archive, as in the old journal: dds_archive_save sets the flag on the whole
-- linked group, dds_archive_delete removes what is archived for good; both
-- only by a level not below the highest one of the records they touch
-- (`chainLevel` of a row). The guard keeps the same rules on the generic
-- record paths: a working operation is never deleted for good.
-- Clients write links only through dds_transfer_* / dds_split_* /
-- dds_correction_* (security definer, atomic); a guard keeps the two legs of
-- a transfer from drifting apart when changed by the generic record paths,
-- and stops those paths from deleting a working operation or from editing in
-- place what is not the caller's own level, nor lets an operation name a
-- wallet above the caller's level or go without the safe its wallet asks
-- for (dds_check_operation_wallet). Their dialogs read the server as well:
-- dds_relation_options is the picker of a relation slot, dds_picker_options
-- the one of wallets, articles and the safes of a wallet, and dds_split_get
-- brings the source as the register shows it — no records need to be in the
-- browser.
--
-- Every function resolves the caller through dds_caller_viewer: through the
-- API the JWT decides who is calling, so `p_viewer.userId` can never name
-- another user.
--
-- Reuses helpers from 20261124150000 (pts_*), 20261129120000 (dds_*) and
-- 20261123180000 (delete_entity_record_cascade).

-- ============================================================================
-- Small helpers
-- ============================================================================

-- True when a stored field ref is a non-empty path.
create or replace function public.dds_has_path(p_ref jsonb)
returns boolean
language sql
immutable
as $$
  select p_ref is not null and jsonb_typeof(p_ref) = 'array'
    and jsonb_array_length(p_ref) > 0;
$$;

-- Field definition by field id on any entity (field ids are globally unique).
create or replace function public.dds_field_def_any(p_field_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select f
  from public.entities e,
    lateral jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end) f
  where p_field_id is not null and f ->> 'id' = p_field_id
  limit 1;
$$;

-- List options of a field: its own, or those of the source field it reuses
-- (`listSourceFieldId`) — a sourced list keeps no local options.
create or replace function public.dds_list_options(p_field_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with def as (
    select coalesce(
      public.dds_field_def_any(
        public.dds_field_def_any(p_field_id) ->> 'listSourceFieldId'),
      public.dds_field_def_any(p_field_id)) as f
  )
  select case
    when jsonb_typeof((select f from def) -> 'listOptions') = 'array'
      then (select f from def) -> 'listOptions'
    else '[]'::jsonb
  end;
$$;

-- Display name of one list option (falls back to the option id).
create or replace function public.dds_list_option_name(
  p_field_id text, p_option_id text
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select opt ->> 'name'
    from jsonb_array_elements(public.dds_list_options(p_field_id)) opt
    where opt ->> 'id' = p_option_id
    limit 1), p_option_id);
$$;

-- Wallet part meant by an option of the article «Часть кошелька» field.
create or replace function public.dds_wallet_part(p_option text, p_options jsonb)
returns text
language sql
immutable
as $$
  select case
    when exists (
      select 1
      from jsonb_array_elements_text(
        case when jsonb_typeof(coalesce(p_options, '{}'::jsonb) -> 'deposit') = 'array'
          then p_options -> 'deposit' else '[]'::jsonb end) o
      where o = p_option) then 'deposit'
    when exists (
      select 1
      from jsonb_array_elements_text(
        case when jsonb_typeof(coalesce(p_options, '{}'::jsonb) -> 'overdraft') = 'array'
          then p_options -> 'overdraft' else '[]'::jsonb end) o
      where o = p_option) then 'overdraft'
    when exists (
      select 1
      from jsonb_array_elements_text(
        case when jsonb_typeof(coalesce(p_options, '{}'::jsonb) -> 'factoring') = 'array'
          then p_options -> 'factoring' else '[]'::jsonb end) o
      where o = p_option) then 'factoring'
    else 'main'
  end;
$$;

-- Stored key of a typed path ref when it points at the record's own field
-- (a single-element path); null for refs that hop through a relation.
create or replace function public.dds_leaf_key(p_ref jsonb)
returns text
language sql
immutable
as $$
  select case
    when public.dds_has_path(p_ref) and jsonb_array_length(p_ref) = 1
      then p_ref ->> 0
  end;
$$;

-- A stored boolean-like value read as a flag (anything but an explicit
-- "false" counts as set — same reading as the register's «Проверено»).
create or replace function public.dds_flag(p_value text)
returns boolean
language sql
immutable
as $$
  select p_value is not null
    and lower(btrim(p_value)) not in ('false', '0', 'нет', 'no', '');
$$;

-- Field values sent by a client, as a flat text → text object.
create or replace function public.dds_text_values(p_values jsonb)
returns jsonb
language sql
immutable
as $$
  select coalesce(jsonb_object_agg(
      key,
      case when jsonb_typeof(value) = 'string' then value
        else to_jsonb(value #>> '{}') end), '{}'::jsonb)
  from jsonb_each(coalesce(p_values, '{}'::jsonb))
  where jsonb_typeof(value) <> 'null';
$$;

-- The DDS config (admin `dds_settings` singleton); `{}` until it is saved.
create or replace function public.dds_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select ds.config from public.dds_settings ds where ds.id = 'default'),
    '{}'::jsonb);
$$;

-- Every record (with its entity) that removing these records takes with it.
create or replace function public.dds_cascade_ids(p_ids text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.record_id, 'entityId', c.entity_id)), '[]'::jsonb)
  from unnest(coalesce(p_ids, array[]::text[])) i(id),
    lateral public.entity_record_cascade_collect(i.id) c;
$$;

-- ============================================================================
-- Links between operations
-- ============================================================================

create table if not exists public.dds_operation_links (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  -- transfer:   source = the withdrawal operation, target = the receipt one;
  -- split:      source = the replaced operation, target = one of its parts;
  -- correction: source = the corrected record, target = the record standing in
  --             for it — at most one per level; a correction is corrected in
  --             its turn through a link of its own.
  source_record_id text not null
    references public.entity_records (id) on delete cascade,
  target_record_id text not null
    references public.entity_records (id) on delete cascade,
  position int,
  created_by text,
  created_at timestamptz not null default now(),
  constraint dds_operation_links_distinct_check
    check (source_record_id <> target_record_id)
);

-- Apart from the table so that the kinds can grow on an existing table.
alter table public.dds_operation_links
  drop constraint if exists dds_operation_links_kind_check;
alter table public.dds_operation_links
  add constraint dds_operation_links_kind_check
  check (kind in ('transfer', 'split', 'correction'));

comment on table public.dds_operation_links is
  'Links between DDS operations: a transfer (two legs), a split (source → parts) '
  'or a correction (corrected record → the one standing in for it). Ids only; '
  'entity and fields come from dds_settings, levels from dds_operation_levels. '
  'Written through dds_transfer_* / dds_split_* / dds_correction_* only; '
  'an archived group is removed by dds_archive_delete.';

-- An operation takes part in at most one transfer, as either leg.
create unique index if not exists dds_operation_links_transfer_source_uidx
  on public.dds_operation_links (source_record_id)
  where kind = 'transfer';
create unique index if not exists dds_operation_links_transfer_target_uidx
  on public.dds_operation_links (target_record_id)
  where kind = 'transfer';
-- A part belongs to exactly one split.
create unique index if not exists dds_operation_links_split_target_uidx
  on public.dds_operation_links (target_record_id)
  where kind = 'split';
-- A correction stands in for exactly one record.
create unique index if not exists dds_operation_links_correction_target_uidx
  on public.dds_operation_links (target_record_id)
  where kind = 'correction';
create index if not exists dds_operation_links_target_idx
  on public.dds_operation_links (target_record_id);
create index if not exists dds_operation_links_source_idx
  on public.dds_operation_links (source_record_id);

alter table public.dds_operation_links enable row level security;
-- No API access: the register shows links inside its rows, and the write
-- functions below check access themselves.
revoke all on public.dds_operation_links from anon, authenticated;
-- The parts of the given operations in their split trees, every level down:
-- the parts, the parts of those parts, and so on. The operations themselves
-- and the records their removal takes along are not included.
create or replace function public.dds_split_descendants(p_ids text[])
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive tree as (
    select l.target_record_id as id
    from public.dds_operation_links l
    where l.kind = 'split' and l.source_record_id = any(coalesce(p_ids, array[]::text[]))
    union
    select l.target_record_id
    from public.dds_operation_links l
    join tree t on l.source_record_id = t.id
    where l.kind = 'split'
  )
  select coalesce(array(select id from tree), array[]::text[]);
$$;

-- ============================================================================
-- DDS levels
-- ============================================================================
-- A role with a DDS level (`permissions.ddsLevel` of the role document: 1, 2
-- or 3) sees the operations of its own level and below. An operation takes
-- the level of its creator, a replacement (a split part, a correction) the
-- level of its author — so a replacement stands in for the record it replaces
-- only for the viewers whose level is not below the replacement's own. A role
-- without a level sees everything. Until no role has a level, every operation
-- is of the first level and nothing is level-protected.

-- The DDS level of every operation above the first one; an operation without
-- a row is of the first level. Written by dds_operation_level_stamp and by
-- the linking functions. No API access.
create table if not exists public.dds_operation_levels (
  record_id text primary key
    references public.entity_records (id) on delete cascade,
  level smallint not null
    constraint dds_operation_levels_level_check check (level between 2 and 3)
);

alter table public.dds_operation_levels enable row level security;
revoke all on public.dds_operation_levels from anon, authenticated;

-- DDS level of a role; null for a role that takes no part in the levels.
create or replace function public.dds_role_level(p_role_id text)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select case
    when v_level in ('1', '2', '3') then v_level::int
  end
  from (
    select public.pts_role_permissions(
      coalesce(
        (select ad.value from public.app_documents ad where ad.key = 'roles'),
        '{}'::jsonb),
      p_role_id) ->> 'ddsLevel' as v_level
  ) l;
$$;

-- DDS level of a user, given by the user's record id or by their auth id
-- (record forms store the former in `created_by`, the linking RPCs the latter).
create or replace function public.dds_user_role_level(p_user text)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select public.dds_role_level(public.pts_first_id(
    (select er.field_values ->> 'field-system-users-role'
     from public.entity_records er
     where er.entity_id = 'entity-system-users'
       and (er.id = p_user or er.auth_user_id::text = p_user)
     order by (er.id = p_user) desc
     limit 1)));
$$;

-- DDS level of whoever is calling. Null without a user JWT (service role,
-- console, server jobs) and for roles without a level: both see and change
-- any operation.
create or replace function public.dds_caller_level()
returns int
language sql
stable
security definer
set search_path = public
as $$
  select public.dds_user_role_level(auth.uid()::text);
$$;

-- The DDS levels safes are shown to, lowest first — exactly the list the
-- settings hold (`safes.visibleLevels`; the levels are 1, 2, 3, the rest is
-- ignored): nothing is chosen by default, and an empty list shows safes to
-- no level.
create or replace function public.dds_safe_levels()
returns int[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array(
    select case e #>> '{}' when '1' then 1 when '2' then 2 when '3' then 3 end
    from jsonb_array_elements(case
        when jsonb_typeof(public.dds_config() #> '{safes,visibleLevels}') = 'array'
        then public.dds_config() #> '{safes,visibleLevels}'
        else '[]'::jsonb end) e), array[]::int[]);
$$;

-- True when the viewer is shown safes — the column of the register, the
-- breakdown of a wallet's balance, the rows of the report: their level is one
-- of dds_safe_levels, or the role has no level at all. A level that is not
-- shown safes still names the safe of an operation when it enters it.
create or replace function public.dds_shown_safes(p_ctx jsonb)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select nullif(p_ctx ->> 'ddsLevel', '')::int is null
    or nullif(p_ctx ->> 'ddsLevel', '')::int = any(public.dds_safe_levels());
$$;

-- Level of an operation: 1 unless a higher one was stamped for it.
create or replace function public.dds_level(p_id text)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select ol.level from public.dds_operation_levels ol where ol.record_id = p_id),
    1);
$$;

-- Raises the level of an operation to `p_level` when it is still lower: a
-- replacement never sits below the record it replaces.
create or replace function public.dds_raise_level(p_id text, p_level int)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level int := greatest(public.dds_level(p_id), coalesce(p_level, 1));
begin
  -- The first level is the absence of a row: there is nothing to write for it.
  if v_level <= 1 then
    return;
  end if;
  insert into public.dds_operation_levels (record_id, level)
  values (p_id, v_level)
  on conflict (record_id) do update
    set level = greatest(
      public.dds_operation_levels.level, excluded.level);
end;
$$;

-- A new operation takes the DDS level of its creator.
create or replace function public.dds_operation_level_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ops_entity text := nullif(
    (select ds.config #>> '{operations,entityId}'
     from public.dds_settings ds where ds.id = 'default'), '');
  v_level int;
begin
  if v_ops_entity is null or new.entity_id <> v_ops_entity then
    return new;
  end if;
  v_level := coalesce(
    public.dds_user_role_level(new.created_by),
    public.dds_caller_level());
  if v_level > 1 then
    insert into public.dds_operation_levels (record_id, level)
    values (new.id, v_level);
  end if;
  return new;
end;
$$;

drop trigger if exists dds_operation_level_stamp on public.entity_records;
create trigger dds_operation_level_stamp
  after insert on public.entity_records
  for each row execute function public.dds_operation_level_stamp();

-- ============================================================================
-- Who is calling
-- ============================================================================

-- True when the caller is a signed-in user (or an anonymous one): then
-- the JWT decides who they are and their role's rights bind them. Without a
-- user JWT (service role, SQL console, server jobs) nothing does.
create or replace function public.dds_is_user_call()
returns boolean
language sql
stable
as $$
  select coalesce(auth.role()::text, '') in ('anon', 'authenticated');
$$;

-- The calling user. Through the API the JWT decides who is calling and
-- `p_viewer.userId` may only repeat it — never name somebody else (otherwise
-- any signed-in user could read the journal as an administrator). Without a
-- user JWT (service role, SQL console, server jobs) the explicit viewer is
-- trusted.
create or replace function public.dds_caller_viewer(p_viewer jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_claimed text := nullif(p_viewer ->> 'userId', '');
  v_auth text := nullif(auth.uid()::text, '');
  v_own text;
begin
  if not public.dds_is_user_call() then
    return coalesce(p_viewer, '{}'::jsonb);
  end if;

  select er.id into v_own
  from public.entity_records er
  where er.entity_id = 'entity-system-users' and er.auth_user_id::text = v_auth
  limit 1;

  if v_own is null then
    raise exception 'Недостаточно прав: у текущего пользователя нет профиля'
      using errcode = '42501';
  end if;
  if v_claimed is not null and v_claimed <> v_own then
    raise exception 'Недостаточно прав: нельзя работать от имени другого пользователя'
      using errcode = '42501';
  end if;
  return jsonb_build_object('userId', v_own);
end;
$$;

-- Viewer scope (identical resolution to the dashboard), now bound to the
-- caller: redefined here only to route p_viewer through dds_caller_viewer.
create or replace function public.dds_viewer_context(
  p_viewer jsonb, p_user_dept_path jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user text := nullif(public.dds_caller_viewer(p_viewer) ->> 'userId', '');
  v_roles jsonb := coalesce(
    (select ad.value from public.app_documents ad where ad.key = 'roles'),
    '{}'::jsonb);
  v_vals jsonb;
  v_auth text;
  v_role_id text;
  v_perms jsonb;
  v_all boolean;
  v_legal text[] := array[]::text[];
  v_dept text[] := array[]::text[];
begin
  if v_user is not null then
    select er.field_values, er.auth_user_id::text into v_vals, v_auth
    from public.entity_records er
    where er.entity_id = 'entity-system-users' and er.id = v_user
    limit 1;
  end if;
  v_role_id := nullif(
    public.pts_first_id(v_vals ->> 'field-system-users-role'), '');
  if v_role_id is null then v_role_id := 'role-system-employee'; end if;
  v_perms := public.pts_role_permissions(v_roles, v_role_id);
  v_all := (v_role_id = 'role-system-admin'
    or v_perms is null
    or (v_perms -> 'entities') = '"*"'::jsonb);
  if not v_all then
    v_legal := coalesce(
      public.pts_jsonb_text_array(v_perms -> 'legalEntityIds'),
      array[]::text[]);
  end if;
  if v_vals is not null and p_user_dept_path is not null
     and jsonb_typeof(p_user_dept_path) = 'array'
     and jsonb_array_length(p_user_dept_path) > 0 then
    v_dept := public.pts_ids(
      public.pts_resolve_leaf('entity-system-users', v_vals, p_user_dept_path));
  end if;
  return jsonb_build_object(
    'userId', v_user,
    'auth', v_auth,
    'allAccess', v_all,
    'perms', v_perms,
    'values', v_vals,
    'legalIds', to_jsonb(v_legal),
    'deptIds', to_jsonb(v_dept),
    -- DDS level of the viewer's role; null for a role without one.
    'ddsLevel', public.dds_role_level(v_role_id)
  );
end;
$$;

-- ============================================================================
-- Access pieces shared by the core and the write functions
-- ============================================================================

-- May the viewer perform an action on an entity (same reading as the client:
-- admin / "all entities" roles may; otherwise the role needs read + action).
create or replace function public.dds_entity_allowed(
  p_ctx jsonb, p_entity text, p_action text
)
returns boolean
language sql
immutable
as $$
  select coalesce((p_ctx ->> 'allAccess')::boolean, false)
    or (p_ctx -> 'perms') -> 'entities' = '"*"'::jsonb
    or exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof((p_ctx -> 'perms') -> 'entities') = 'array'
          then (p_ctx -> 'perms') -> 'entities' else '[]'::jsonb end) e
      where e ->> 'entityId' = p_entity
        and coalesce((e ->> 'read')::boolean, false)
        and coalesce((e ->> p_action)::boolean, false));
$$;

-- The DDS level of a wallet (1–3): the number its record holds in the field
-- the settings map (`wallets.level`). Empty or out of range — a wallet
-- without a level, for everyone.
create or replace function public.dds_wallet_level(p_id text)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select case public.dds_num(public.pts_resolve_leaf(
           nullif(c.cfg -> 'wallets' ->> 'entityId', ''), er.field_values,
           c.cfg #> '{wallets,level,path}'))
    when 1 then 1 when 2 then 2 when 3 then 3 end
  from (select public.dds_config() as cfg) c
    left join public.entity_records er on er.id = p_id;
$$;

-- True when the viewer's level (`p_level`, null — a role without one) is not
-- below the wallet's own: a wallet of a DDS level is for the levels not below
-- it, in everything of theirs — operations, balances and the plan. A wallet
-- that is not named is bound by nothing.
create or replace function public.dds_wallet_open_to(p_wallet text, p_level int)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_level is null
    or coalesce(public.dds_wallet_level(p_wallet), 1) <= p_level;
$$;

-- The rows of a plan slice (dds_planned_slice) on wallets the viewer may
-- work with, as the operations of those wallets are: `wallet_id` is the only
-- thing of a row that asks for the viewer's level. A row without a wallet stays.
create or replace function public.dds_plan_open_to(p_rows jsonb, p_level int)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(r), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
  where public.dds_wallet_open_to(nullif(r ->> 'wallet_id', ''), p_level);
$$;

-- Wallets the viewer may see: read access to the wallets entity, the role's
-- data-scope on wallets, the viewer's legal-entity scope — and the wallet's
-- own DDS level, not above the viewer's (see dds_wallet_open_to). `p_ctx` is
-- a dds_viewer_context(...) result.
create or replace function public.dds_visible_wallets(p_ctx jsonb)
returns table (id text, name text, legal_id text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_wal jsonb := coalesce(v_config -> 'wallets', '{}'::jsonb);
  v_entity text := nullif(v_wal ->> 'entityId', '');
  v_name_p jsonb := v_wal #> '{name,path}';
  v_leg_p jsonb := v_wal #> '{legalEntity,path}';
  v_dept_p jsonb := v_wal #> '{department,path}';
  v_all boolean := coalesce((p_ctx ->> 'allAccess')::boolean, false);
  v_scope jsonb := public.dds_entity_scope(v_all, p_ctx -> 'perms', v_entity);
  v_urf jsonb := public.dds_user_relation_fields(v_entity);
  v_legal text[] := public.pts_jsonb_text_array(p_ctx -> 'legalIds');
  v_dept text[] := public.pts_jsonb_text_array(p_ctx -> 'deptIds');
  -- DDS level of the viewer's role; null — every wallet is theirs to see.
  v_level int := nullif(p_ctx ->> 'ddsLevel', '')::int;
begin
  if v_entity is null
     or not public.dds_entity_allowed(p_ctx, v_entity, 'read') then
    return;
  end if;

  return query
    select
      er.id,
      coalesce(nullif(btrim(coalesce(
        public.pts_resolve_leaf(v_entity, er.field_values, v_name_p), '')), ''),
        'Без названия'),
      public.pts_first_id(
        public.pts_resolve_leaf(v_entity, er.field_values, v_leg_p))
    from public.entity_records er
    where er.entity_id = v_entity
      -- A wallet of a DDS level is for the levels not below it.
      and public.dds_wallet_open_to(er.id, v_level)
      and (cardinality(v_legal) = 0
           or public.pts_first_id(
             public.pts_resolve_leaf(v_entity, er.field_values, v_leg_p)) = any(v_legal))
      -- The scope holds a JSON null where the role's «свои записи» names no
      -- own fields: then the creator's records alone are the viewer's.
      and public.dds_record_visible(
        v_scope ->> 'scope', v_scope -> 'filter',
        nullif(v_scope -> 'ownFields', 'null'::jsonb),
        v_entity, er.field_values, er.id, er.created_by,
        er.auth_user_id::text,
        nullif(p_ctx ->> 'userId', ''), nullif(p_ctx ->> 'auth', ''),
        p_ctx -> 'values', v_urf, v_dept_p, v_dept);
end;
$$;

-- True when every one of the operations is the viewer's to act on: the role's
-- right on the operations entity, the role's data-scope and the viewer's
-- legal-entity scope on each record — the same checks the record form makes
-- before a write.
create or replace function public.dds_operations_allowed(
  p_ctx jsonb, p_action text, p_ids text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ops jsonb := coalesce(public.dds_config() -> 'operations', '{}'::jsonb);
  v_entity text := nullif(v_ops ->> 'entityId', '');
  v_leg_p jsonb := v_ops #> '{legalEntity,path}';
  v_all boolean := coalesce((p_ctx ->> 'allAccess')::boolean, false);
  v_scope jsonb := public.dds_entity_scope(v_all, p_ctx -> 'perms', v_entity);
  v_urf jsonb := public.dds_user_relation_fields(v_entity);
  v_dept_ids text[] := public.pts_jsonb_text_array(p_ctx -> 'deptIds');
  v_legal text[] := public.pts_jsonb_text_array(p_ctx -> 'legalIds');
begin
  if cardinality(coalesce(p_ids, array[]::text[])) = 0
     or not public.dds_entity_allowed(p_ctx, v_entity, p_action) then
    return false;
  end if;

  return not exists (
    select 1
    from unnest(p_ids) i(id)
    left join public.entity_records er
      on er.id = i.id and er.entity_id = v_entity
    where er.id is null
       or (cardinality(v_legal) > 0
           and public.pts_first_id(
             public.pts_resolve_leaf(v_entity, er.field_values, v_leg_p))
               <> all(v_legal))
       or not public.dds_record_visible(
         v_scope ->> 'scope', v_scope -> 'filter',
         nullif(v_scope -> 'ownFields', 'null'::jsonb),
         v_entity, er.field_values, er.id, er.created_by, er.auth_user_id::text,
         nullif(p_ctx ->> 'userId', ''), nullif(p_ctx ->> 'auth', ''),
         p_ctx -> 'values', v_urf, v_ops #> '{department,path}', v_dept_ids));
end;
$$;

-- Facts of one operation that linking needs, read through the settings
-- mapping: wallet, date, amount (with VAT, else without), direction (the
-- operation's own field, else its article's) and article.
create or replace function public.dds_operation_facts(p_values jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_inc text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_exp text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_article text := public.pts_first_id(
    p_values ->> public.dds_leaf_key(v_ops #> '{article,path}'));
begin
  return jsonb_build_object(
    'wallet', public.pts_first_id(
      p_values ->> public.dds_leaf_key(v_ops #> '{wallet,path}')),
    'date', public.dds_date_part(
      p_values ->> public.dds_leaf_key(v_ops #> '{date,path}')),
    'amount', coalesce(
      public.dds_num(p_values ->> public.dds_leaf_key(v_ops #> '{amountWithVat,path}')),
      public.dds_num(p_values ->> public.dds_leaf_key(v_ops #> '{amountWithoutVat,path}'))),
    'movement', coalesce(
      public.dds_movement(
        p_values ->> public.dds_leaf_key(v_ops #> '{movement,path}'), v_inc, v_exp),
      public.dds_movement(
        (select art.field_values ->>
           public.dds_leaf_key(v_config #> '{articles,movement,path}')
         from public.entity_records art
         where art.entity_id = nullif(v_config #>> '{articles,entityId}', '')
           and art.id = v_article),
        v_inc, v_exp)),
    'article', v_article);
end;
$$;


-- The first record of a chain of replacements: the operation the split parts
-- and the corrections go back to. It owns the flags every version shows.
create or replace function public.dds_chain_root(p_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  with recursive chain as (
    select p_id as id
    union
    select l.source_record_id
    from public.dds_operation_links l
    join chain c on c.id = l.target_record_id
    where l.kind in ('split', 'correction')
  )
  select c.id
  from chain c
  where not exists (
    select 1 from public.dds_operation_links l
    where l.kind in ('split', 'correction') and l.target_record_id = c.id)
  limit 1;
$$;

-- The records the given ones are tied to by a link, themselves included:
-- both legs of a transfer, the source and every part of a split, a record and
-- its corrections. They leave and return to the journal together.
create or replace function public.dds_linked_records(p_ids text[])
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive linked as (
    select unnest(coalesce(p_ids, array[]::text[])) as id
    union
    select case when l.source_record_id = c.id
                then l.target_record_id else l.source_record_id end
    from public.dds_operation_links l
    join linked c on l.source_record_id = c.id or l.target_record_id = c.id
  )
    select coalesce(array(select id from linked), array[]::text[]);
$$;

-- The records of the linked groups (see dds_linked_records) that are in the
-- archive. The register archives and restores a group as a whole, but a
-- record edited by its own level sends to the archive only the versions that
-- stood on it (see dds_operation_links_guard) — so the archived part may be
-- the top of a chain, and for good goes exactly that part.
create or replace function public.dds_archived_records(p_ids text[])
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array(
    select er.id
    from public.entity_records er
    where er.id = any(public.dds_linked_records(coalesce(p_ids, array[]::text[])))
      and coalesce(public.dds_flag(er.field_values ->> public.dds_leaf_key(
            public.dds_config() #> '{operations,archived,path}')), false)
    order by er.id), array[]::text[]);
$$;

-- The wallet a safe's record names (settings `safes.wallet`); null when the
-- record names none, or when the safes are mapped to no wallet field — then
-- no wallet keeps safes.
create or replace function public.dds_safe_wallet(p_values jsonb)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.pts_first_id(public.pts_resolve_leaf(
    nullif(public.dds_config() -> 'safes' ->> 'entityId', ''), p_values,
    public.dds_config() #> '{safes,wallet,path}'));
$$;

-- True when the wallet has safes of its own (see dds_safe_wallet): such a
-- wallet asks every operation on it for the safe its money sits in.
create or replace function public.dds_wallet_keeps_safes(p_wallet text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_wallet is not null and exists (
    select 1 from public.entity_records er
    where er.entity_id = nullif(public.dds_config() -> 'safes' ->> 'entityId', '')
      and public.dds_safe_wallet(er.field_values) = p_wallet);
$$;

-- Everything the wallet of an operation asks of it, raised as one message:
--   * the wallet is not above the caller's own DDS level (a wallet of a level
--     is for the levels not below it — see dds_wallet_level);
--   * the safe the operation names is one of its wallet's — as the safe
--     analytics of the old journal belonged to the wallet that kept them: the
--     breakdown of a wallet's р/с by safes only adds up when the operations
--     of the wallet name the safes of that wallet. A safe that is not found
--     is not one of the wallet's either;
--   * a wallet that keeps safes asks for one — as the wallet «Сейф» of the
--     old journal asked for its analytics.
-- The first and the last are the user's to keep: a caller without a user JWT
-- (service role, SQL console, server jobs — imports among them) is not bound.
-- An operation without a wallet is asked nothing.
create or replace function public.dds_check_operation_wallet(p_values jsonb)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_safes_entity text := nullif(
    v_config -> 'safes' ->> 'entityId', '');
  v_wallet text := public.pts_first_id(
    public.pts_resolve_leaf(v_ops_entity, p_values, v_ops #> '{wallet,path}'));
  v_safe text := public.pts_first_id(
    public.pts_resolve_leaf(v_ops_entity, p_values, v_ops #> '{safe,path}'));
  v_level int := public.dds_caller_level();
  v_is_user boolean := public.dds_is_user_call();
  v_safe_wallet text;
begin
  if v_wallet is null then
    return;
  end if;
  if v_level is not null and public.dds_wallet_level(v_wallet) > v_level then
    raise exception 'Недостаточно прав для кошелька этого уровня ДДС'
      using errcode = '42501';
  end if;

  if v_safes_entity is null then
    return;
  end if;
  if v_safe is not null then
    select public.dds_safe_wallet(er.field_values)
      into v_safe_wallet
      from public.entity_records er
      where er.id = v_safe and er.entity_id = v_safes_entity;
    if v_safe_wallet is distinct from v_wallet then
      raise exception 'Сейф должен принадлежать кошельку операции'
        using errcode = 'P0001';
    end if;
    return;
  end if;
  -- The wallet keeps safes and the operation names none.
  if v_is_user and public.dds_wallet_keeps_safes(v_wallet) then
    raise exception 'У кошелька есть сейфы — укажите сейф операции'
      using errcode = 'P0001';
  end if;
end;
$$;

-- Raises when the caller's DDS level is below the highest level among the
-- given records: a linked group (see dds_linked_records) is archived,
-- restored and deleted for good only by a level not below its highest one. A
-- role without a level (and a caller without a user JWT) is not bound.
create or replace function public.dds_check_group_level(
  p_ids text[], p_action text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level int := public.dds_caller_level();
  v_max int;
begin
  if v_level is null then return; end if;
  select max(public.dds_level(i.id)) into v_max
  from unnest(coalesce(p_ids, array[]::text[])) i(id);
  if v_max > v_level then
    raise exception
      'В цепочке операции есть запись %-го уровня — % может только уровень % или выше',
      v_max, p_action, v_max;
  end if;
end;
$$;

-- Raises when a user lacks the right on the operations entity or the access
-- to any of the given records — the two checks the linking RPCs make with the
-- viewer's context. The guard needs it where a generic write spreads over a
-- linked group: the statement names one record, the rest go with it. A
-- caller without a user JWT is not bound by roles. Internal — no API access.
create or replace function public.dds_check_group_rights(
  p_ids text[], p_action text, p_message text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb;
begin
  if not public.dds_is_user_call() then
    return;
  end if;
  v_ctx := public.dds_viewer_context('{}'::jsonb, null);
  if not public.dds_entity_allowed(
       v_ctx, nullif(public.dds_config() #>> '{operations,entityId}', ''), p_action)
     or not public.dds_operations_allowed(v_ctx, p_action, p_ids) then
    raise exception 'Недостаточно прав, чтобы %: не все записи группы в вашем доступе',
      p_message using errcode = '42501';
  end if;
end;
$$;

-- Sets the archive flag of the settings (`operations.archived`) on the given
-- records as one group. The guard is off while they are written: it would
-- spread the flag again. Internal — no API access.
create or replace function public.dds_group_archive(
  p_ids text[], p_archived boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := public.dds_leaf_key(
    public.dds_config() #> '{operations,archived,path}');
  v_flag jsonb := to_jsonb(case when p_archived then 'true' else 'false' end);
begin
  if v_key is null then
    raise exception 'В настройках ДДС не привязано поле «Архив»';
  end if;
  perform set_config('dds.links.archiving', 'on', true);
  update public.entity_records er
    set field_values = jsonb_set(
          coalesce(er.field_values, '{}'::jsonb), array[v_key], v_flag),
        updated_at = now()
   where er.id = any(coalesce(p_ids, array[]::text[]))
     and coalesce(er.field_values -> v_key, 'null'::jsonb) is distinct from v_flag;
  perform set_config('dds.links.archiving', '', true);
end;
$$;

-- Removes the given records with everything their removal takes along, as
-- one linked group. The guard is off while they go: the callers check the
-- rights and the level themselves. Internal — no API access.
create or replace function public.dds_group_delete(p_ids text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  perform set_config('dds.links.writing', 'on', true);
  foreach v_id in array coalesce(p_ids, array[]::text[]) loop
    -- A member may already be gone with an earlier one's cascade.
    if exists (select 1 from public.entity_records er where er.id = v_id) then
      perform public.delete_entity_record_cascade(v_id);
    end if;
  end loop;
  perform set_config('dds.links.writing', '', true);
end;
$$;

-- Keeps linked operations consistent when they are changed by the generic
-- record paths. The linking RPCs check the caller's rights themselves and
-- write under `dds.links.writing`, which switches this guard off.
--   * a working operation is never deleted for good — «Удалить» archives it
--     (dds_archive_save); for good goes what is in the archive, whole, with
--     everything it is linked to, and only by a level not below the highest
--     one of the deleted records (see dds_archived_records);
--   * the wallet of an operation is not above the caller's level, the safe it
--     names is one of that wallet's, and a wallet that keeps safes asks for
--     one (dds_check_operation_wallet);
--   * a split source and its parts keep their fields (a split is changed as a
--     whole by dds_split_save), and so do the fields a transfer keeps in sync
--     — wallets, date, article, amounts, legal entity (dds_transfer_save);
--   * an operation is edited in place only by its own level: a lower-level
--     one is corrected, not overwritten, and an upper-level one is not the
--     caller's to change. «Проверено» is free. Everything standing on the
--     edited record goes to the archive: those versions were made over the
--     old values, and their levels see the new record and may correct it
--     again. A correction edited into a copy of its record is not saved;
--   * the archive flag set on a record is set on everything it is tied to —
--     a transfer, a split, a chain of corrections leaves and returns to the
--     journal as a whole — by a level not below the highest one of the group;
--   * an archived operation is changed after it is returned from the archive;
--   * what spreads over a linked group — archiving, restoring, deleting for
--     good, the in-place edit of a record with versions on top — is done by a
--     user with the access to every record of the group
--     (dds_check_group_rights).
create or replace function public.dds_operation_links_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ops_entity text := nullif(
    (select ds.config #>> '{operations,entityId}'
     from public.dds_settings ds where ds.id = 'default'), '');
  v_keys text[];
  v_sync text[];
  v_changed text[];
  v_archived text;
  v_arch boolean;
  v_ids text[];
  v_level int;
begin
  -- Every way an operation comes into being names a wallet of the caller's
  -- level and the safe its wallet asks for — the record form and the linking
  -- RPCs alike.
  if tg_op = 'INSERT' then
    if v_ops_entity is not null and new.entity_id = v_ops_entity then
      perform public.dds_check_operation_wallet(new.field_values);
    end if;
    return new;
  end if;

  -- The guard is off: the statement goes as it is. (A BEFORE trigger's return
  -- is the row the statement goes on with — `old` lets a delete through, and
  -- would quietly drop an update.)
  if v_ops_entity is null
     or nullif(current_setting('dds.links.writing', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.entity_id <> v_ops_entity then return old; end if;

    -- A working operation is never deleted for good: «Удалить» archives it
    -- (dds_archive_save). For good goes only what is in the archive — whole,
    -- with everything archived it is linked to — and by a level not below
    -- the highest one of the deleted records (dds_archive_delete makes the
    -- same checks for the register; here they hold for the generic record
    -- paths). A working record of the group stays: the one its own level
    -- edited sends only the versions above to the archive.
    v_archived := public.dds_leaf_key(
      public.dds_config() #> '{operations,archived,path}');
    if v_archived is null
       or not coalesce(public.dds_flag(old.field_values ->> v_archived), false) then
      raise exception
        'Действующая операция не удаляется — сначала архивируйте её в реестре ДДС';
    end if;
    v_ids := public.dds_archived_records(array[old.id]);
    perform public.dds_check_group_level(v_ids, 'окончательно удалить её');
    perform public.dds_check_group_rights(v_ids, 'delete', 'окончательно удалить её');
    -- The rest goes with this one; the statement removes it.
    perform public.dds_group_delete(
      array(select unnest(v_ids) except select old.id));
    return old;
  end if;

  if new.entity_id <> v_ops_entity
     or new.field_values is not distinct from old.field_values then
    return new;
  end if;

  -- Own keys of the operation slots: every one but the two flags, and the
  -- ones a transfer keeps in sync on both legs.
  select array_agg(distinct k) filter (where s.key not in ('archived', 'verified')),
    array_agg(distinct k) filter (where s.key in (
      'wallet', 'date', 'movement', 'article', 'legalEntity',
      'amountWithVat', 'amountWithoutVat'))
  into v_keys, v_sync
  from public.dds_settings ds,
    lateral jsonb_each(
      case when jsonb_typeof(ds.config -> 'operations') = 'object'
        then ds.config -> 'operations' else '{}'::jsonb end) s(key, value),
    lateral jsonb_array_elements_text(
      case when jsonb_typeof(value #> '{path}') = 'array'
            and jsonb_array_length(value #> '{path}') = 1
        then value #> '{path}' else '[]'::jsonb end) k
  where ds.id = 'default';

  select coalesce(array_agg(k), array[]::text[])
  into v_changed
  from unnest(coalesce(v_keys, array[]::text[])) k
  where new.field_values -> k is distinct from old.field_values -> k;

  v_archived := public.dds_leaf_key(public.dds_config() #> '{operations,archived,path}');
  -- The wallet asks its level of the caller and its safes of the operation;
  -- the safe follows the wallet it is named with.
  if v_changed && array[
       public.dds_leaf_key(public.dds_config() #> '{operations,wallet,path}'),
       public.dds_leaf_key(public.dds_config() #> '{operations,safe,path}')] then
    perform public.dds_check_operation_wallet(new.field_values);
  end if;
  -- An archived operation is changed after it is returned from the archive
  -- (as dds_correction_save and dds_split_save say for a replacement).
  if cardinality(v_changed) > 0
     and coalesce(public.dds_flag(old.field_values ->> v_archived), false) then
    raise exception 'Архивную операцию сначала верните из архива';
  end if;
  if cardinality(v_changed) > 0 then
    -- Edited in place only by the operation's own level.
    v_level := public.dds_caller_level();
    if v_level is not null and public.dds_level(new.id) > v_level then
      raise exception 'Нельзя изменять операции уровнем выше вашего';
    end if;
    if v_level is not null and public.dds_level(new.id) < v_level then
      raise exception
        'Запись нижнего уровня не редактируется на месте — сохраните исправление';
    end if;

    -- A split made above the caller's own level is not theirs to change.
    if exists (
         select 1 from public.dds_operation_links l
         where l.kind = 'split'
           and (l.source_record_id = new.id or l.target_record_id = new.id)) then
      raise exception '%', case when exists (
         select 1 from public.dds_operation_links l
         where l.kind = 'split'
           and (l.source_record_id = new.id or l.target_record_id = new.id)
           and public.dds_level(l.target_record_id) >
               coalesce(public.dds_caller_level(), 3))
        then 'Операция входит в разбивку — изменить её на месте нельзя'
        else 'Операция входит в разбивку — измените или отмените разбивку в реестре ДДС'
      end;
    end if;
    if v_changed && v_sync and exists (
         select 1 from public.dds_operation_links l
         where l.kind = 'transfer'
           and (l.source_record_id = new.id or l.target_record_id = new.id)) then
      raise exception 'Перевод изменяется целиком — из реестра ДДС';
    end if;

    -- A correction edited into a copy of the record it stands in for is no
    -- correction — it is cancelled, not saved (dds_correction_save refuses
    -- the same values from the «Исправить» dialog).
    if exists (
         select 1 from public.dds_operation_links l
         join public.entity_records src on src.id = l.source_record_id
         where l.kind = 'correction' and l.target_record_id = new.id
           and new.field_values = src.field_values) then
      raise exception
        'Исправление не отличается от исходника — отмените исправление';
    end if;

    -- Everything standing on the record goes to the archive: those versions
    -- were made over the old values. Their levels see the new record and may
    -- correct it again; the archived versions are listed under «Архив» and
    -- come back from there (see dds_registry_rows on the archive part).
    if exists (
         select 1 from public.dds_operation_links l
         where l.kind in ('split', 'correction')
           and l.source_record_id = new.id) then
      if v_archived is null then
        raise exception
          'В настройках ДДС не привязано поле «Архив» — правка записи с версиями сверху невозможна';
      end if;
      v_ids := public.dds_replacement_descendants(array[new.id]);
      perform public.dds_check_group_rights(v_ids, 'update', 'изменить её');
      perform public.dds_group_archive(v_ids, true);
    end if;
  end if;

  if v_archived is not null
     and new.field_values -> v_archived is distinct from old.field_values -> v_archived
     -- Already writing the tied records.
     and coalesce(nullif(current_setting('dds.links.archiving', true), ''), 'off') <> 'on' then
    -- The flag covers the whole linked group, so the caller's level must not
    -- be below the highest one of it (as dds_archive_save checks).
    v_ids := public.dds_linked_records(array[new.id]);
    v_arch := public.dds_flag(new.field_values ->> v_archived);
    perform public.dds_check_group_level(
      v_ids,
      case when v_arch then 'архивировать её' else 'вернуть её из архива' end);
    perform public.dds_check_group_rights(
      v_ids, 'update',
      case when v_arch then 'архивировать её' else 'вернуть её из архива' end);
    -- The record itself is written by the statement in hand.
    perform public.dds_group_archive(
      array(select unnest(v_ids) except select new.id), v_arch);
  end if;
  return new;
end;
$$;

drop trigger if exists dds_operation_links_guard on public.entity_records;
create trigger dds_operation_links_guard
  before insert or update of field_values or delete on public.entity_records
  for each row execute function public.dds_operation_links_guard();

-- ============================================================================
-- Core
-- ============================================================================

-- Superseded by 20261209150000_dds_register_operation_name.sql: the row's
-- `name` instead of `purpose`, the search over the name. Running this file
-- again after it puts the older version back — run 20261209150000 after it.
--
-- Every operation the viewer may see, scoped + filtered, with display values
-- resolved. Typed columns beside `row_obj` let totals and balances aggregate
-- over this same set, so page, export and balances cannot diverge.
--
-- `family_id` + `family_position` keep the legs of a transfer and the parts
-- of a split next to each other in date order.
drop function if exists public.dds_registry_rows(jsonb, jsonb);
create or replace function public.dds_registry_rows(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb
)
returns table(
  row_obj jsonb,
  op_id text,
  entry_date text,
  wallet_id text,
  wallet_part text,
  movement text,
  signed_amt numeric,
  is_done boolean,
  is_transfer boolean,
  family_id text,
  family_position int,
  safe_id text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_wal jsonb := coalesce(v_config -> 'wallets', '{}'::jsonb);
  v_safe jsonb := coalesce(v_config -> 'safes', '{}'::jsonb);

  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p jsonb := v_ops #> '{date,path}';
  v_ops_mov_p jsonb := v_ops #> '{movement,path}';
  v_ops_inc text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_ops_exp text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_ops_art_p jsonb := v_ops #> '{article,path}';
  v_ops_wal_p jsonb := v_ops #> '{wallet,path}';
  v_ops_leg_p jsonb := v_ops #> '{legalEntity,path}';
  v_ops_prj_p jsonb := v_ops #> '{project,path}';
  v_ops_wvat_p jsonb := v_ops #> '{amountWithVat,path}';
  v_ops_novat_p jsonb := v_ops #> '{amountWithoutVat,path}';
  v_ops_status_p jsonb := v_ops #> '{status,path}';
  v_ops_status_field text := case
    when public.dds_has_path(v_ops_status_p)
      then v_ops_status_p ->> (jsonb_array_length(v_ops_status_p) - 1)
    else null end;
  v_ops_done jsonb := coalesce(v_ops -> 'doneStatusOptions', '[]'::jsonb);
  v_ops_cpty_p jsonb := v_ops #> '{counterparty,path}';
  v_ops_purp_p jsonb := v_ops #> '{purpose,path}';
  v_ops_ver_p jsonb := v_ops #> '{verified,path}';
  v_ops_rbp_p jsonb := v_ops #> '{rbpMonths,path}';
  v_ops_arch_key text := public.dds_leaf_key(v_ops #> '{archived,path}');
  v_ops_safe_p jsonb := v_ops #> '{safe,path}';
  -- Display path of the safe: the operation's safe relation, then its name.
  v_safe_name_full jsonb := case
    when public.dds_has_path(v_ops_safe_p)
         and public.dds_has_path(v_safe #> '{name,path}')
      then v_ops_safe_p || (v_safe #> '{name,path}')
    else v_ops_safe_p end;

  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_art_name_p jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';
  v_art_mov_p jsonb := v_art #> '{movement,path}';
  v_art_act_p jsonb := v_art #> '{activity,path}';
  v_art_part_p jsonb := v_art #> '{walletPart,path}';
  v_part_opts jsonb := coalesce(v_art -> 'walletPartOptions', '{}'::jsonb);
  v_art_transfer text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,internalTransfer}'),
    array[]::text[]);

  v_wal_entity text := nullif(v_wal ->> 'entityId', '');

  -- Article display paths rooted on the operation (the article relation hop
  -- first). Empty when the article slot is unmapped.
  v_art_parent_id_full jsonb := case
    when public.dds_has_path(v_ops_art_p) and public.dds_has_path(v_art_parent_p)
      then v_ops_art_p || v_art_parent_p
    else null end;
  v_art_name_full jsonb := case
    when public.dds_has_path(v_ops_art_p) and public.dds_has_path(v_art_name_p)
      then v_ops_art_p || v_art_name_p
    else v_ops_art_p end;
  v_art_parent_name_full jsonb := case
    when v_art_parent_id_full is null then null
    when public.dds_has_path(v_art_name_p)
      then v_art_parent_id_full || v_art_name_p
    else v_art_parent_id_full end;
  v_art_part_own_full jsonb := case
    when public.dds_has_path(v_ops_art_p) and public.dds_has_path(v_art_part_p)
      then v_ops_art_p || v_art_part_p
    else null end;
  v_art_part_parent_full jsonb := case
    when v_art_parent_id_full is null or not public.dds_has_path(v_art_part_p)
    then null
    else v_art_parent_id_full || v_art_part_p end;
  v_art_act_full jsonb := case
    when public.dds_has_path(v_ops_art_p) and public.dds_has_path(v_art_act_p)
      then v_ops_art_p || v_art_act_p
    else null end;

  -- Viewer scope (identical resolution to the dashboard).
  v_ctx jsonb := public.dds_viewer_context(
    p_viewer, v_config #> '{access,userDepartment,path}');
  v_vuser text := nullif(v_ctx ->> 'userId', '');
  v_vauth text := nullif(v_ctx ->> 'auth', '');
  v_vvals jsonb := v_ctx -> 'values';
  v_legal_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'legalIds');
  v_dept_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'deptIds');
  v_ops_scope jsonb := public.dds_entity_scope(
    coalesce((v_ctx ->> 'allAccess')::boolean, false), v_ctx -> 'perms', v_ops_entity);
  -- DDS level of the viewer's role; null — every level is visible.
  v_level int := nullif(v_ctx ->> 'ddsLevel', '')::int;
  -- The levels safes are shown to are set in the settings (dds_shown_safes).
  v_no_safes boolean := not public.dds_shown_safes(v_ctx);
  v_ops_urf jsonb := public.dds_user_relation_fields(v_ops_entity);
  v_ops_dept_p jsonb := v_ops #> '{department,path}';

  -- Wallet rule (see the migration header).
  v_wallet_ids text[] := coalesce(
    (select array(select w.id from public.dds_visible_wallets(v_ctx) w)),
    array[]::text[]);

  -- Display filters. `includeArchived` / `includeReplacedSources` widen the
  -- row list only: totals and balances always work on the effective
  -- operations.
  f_from text := nullif(p_filter ->> 'dateFrom', '');
  f_to text := nullif(p_filter ->> 'dateTo', '');
  f_wallet text := nullif(p_filter ->> 'walletId', '');
  f_article text := nullif(p_filter ->> 'articleId', '');
  f_legal text := nullif(p_filter ->> 'legalId', '');
  f_project text := nullif(p_filter ->> 'projectId', '');
  f_mov text := nullif(p_filter ->> 'movement', '');
  f_status text := nullif(p_filter ->> 'statusId', '');
  f_safe text := nullif(p_filter ->> 'safeId', '');
  f_archived boolean := coalesce((p_filter ->> 'includeArchived')::boolean, false);
  f_sources boolean := coalesce(
    (p_filter ->> 'includeReplacedSources')::boolean, false);
  -- Search: an ILIKE pattern with the user's own wildcards neutralized.
  f_search text := case
    when nullif(btrim(coalesce(p_filter ->> 'search', '')), '') is null then null
    else '%' || replace(replace(replace(
           btrim(p_filter ->> 'search'), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
begin
  if v_ops_entity is null
     or not public.dds_has_path(v_ops_date_p)
     or not public.dds_entity_allowed(v_ctx, v_ops_entity, 'read') then
    return;
  end if;

  return query
  with ops as (
    select
      er.id as op_id,
      er.field_values as op_values,
      er.created_by as op_created_by,
      er.auth_user_id::text as op_auth_user_id,
      coalesce(ol.level, 1) as op_level,
      public.dds_date_part(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)) as entry_date,
      public.dds_num(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_wvat_p)) as wvat,
      public.dds_num(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_novat_p)) as novat,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_wal_p)) as wallet_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_leg_p)) as legal_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_art_p)) as article_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_art_parent_id_full)) as article_parent_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_prj_p)) as project_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_status_p)) as status_id,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_safe_p)) as safe_id,
      public.pts_resolve_display(
        v_ops_entity, er.field_values, v_safe_name_full) as safe_name,
      coalesce(
        public.dds_movement(
          public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_mov_p),
          v_ops_inc, v_ops_exp),
        public.dds_movement(
          public.pts_resolve_leaf(v_art_entity, art.field_values, v_art_mov_p),
          v_ops_inc, v_ops_exp)
      ) as movement,
      public.dds_wallet_part(
        coalesce(
          public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_art_part_own_full)),
          public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_art_part_parent_full))),
        v_part_opts) as wallet_part,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_ops_wal_p) as wallet_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_ops_leg_p) as legal_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_art_name_full) as article_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_art_parent_name_full) as article_parent_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_ops_prj_p) as project_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_ops_cpty_p) as counterparty_name,
      public.pts_resolve_display(v_ops_entity, er.field_values, v_art_act_full) as activity_type,
      nullif(btrim(coalesce(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_purp_p), '')), '') as purpose,
      public.dds_num(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_rbp_p)) as rbp_months,
      public.dds_flag(nullif(btrim(coalesce(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_ver_p), '')), '')) as is_verified,
      v_ops_arch_key is not null
        and public.dds_flag(er.field_values ->> v_ops_arch_key) as is_archived,
      case
        when not public.dds_has_path(v_ops_status_p) then true
        when jsonb_array_length(v_ops_done) > 0 then
          public.pts_ids(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_status_p))
            && public.pts_jsonb_text_array(v_ops_done)
        else nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_status_p), '')), '') is not null
      end as is_done
    from public.entity_records er
    left join public.dds_operation_levels ol on ol.record_id = er.id
    left join public.entity_records art
      on art.entity_id = v_art_entity
      and art.id = public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_art_p))
    where er.entity_id = v_ops_entity
      and public.dds_date_part(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)) is not null
  ),
  linked as (
    select
      o.*,
      coalesce(tr_out.target_record_id, tr_in.source_record_id) as pair_id,
      coalesce(tr_out.id, tr_in.id) as transfer_id,
      coalesce(tr_out.source_record_id, tr_in.source_record_id) as transfer_source_id,
      case when tr_out.id is not null then 0 else 1 end as transfer_position,
      sp.source_record_id as split_source_id,
      sp.position as split_position,
      cr.source_record_id as correction_source_id
    from ops o
    left join public.dds_operation_links tr_out
      on tr_out.kind = 'transfer' and tr_out.source_record_id = o.op_id
    left join public.dds_operation_links tr_in
      on tr_in.kind = 'transfer' and tr_in.target_record_id = o.op_id
    left join public.dds_operation_links sp
      on sp.kind = 'split' and sp.target_record_id = o.op_id
    left join public.dds_operation_links cr
      on cr.kind = 'correction' and cr.target_record_id = o.op_id
  ),
  with_pair as (
    select
      l.*,
      public.pts_first_id(
        public.pts_resolve_leaf(v_ops_entity, pair.field_values, v_ops_wal_p)) as pair_wallet_id,
      public.pts_resolve_display(
        v_ops_entity, pair.field_values, v_ops_wal_p) as pair_wallet_name
    from linked l
    left join public.entity_records pair
      on pair.id = l.pair_id
  ),
  -- Operations the viewer may see at all: by wallet, legal entity and the
  -- role's data scope on operations.
  visible as materialized (
    select l.*
    from with_pair l
    -- Only the levels the viewer takes in.
    where (v_level is null or l.op_level <= v_level)
      and (
        v_wal_entity is null
        or l.wallet_id is null
        or l.wallet_id = any(v_wallet_ids)
      )
      -- Both wallets of a transfer must be visible.
      and (
        l.transfer_id is null
        or v_wal_entity is null
        or (l.pair_wallet_id is not null and l.pair_wallet_id = any(v_wallet_ids))
      )
      and (cardinality(v_legal_ids) = 0 or l.legal_id = any(v_legal_ids))
      and public.dds_record_visible(
        v_ops_scope ->> 'scope', v_ops_scope -> 'filter',
        nullif(v_ops_scope -> 'ownFields', 'null'::jsonb),
        v_ops_entity, l.op_values, l.op_id, l.op_created_by, l.op_auth_user_id,
        v_vuser, v_vauth, v_vvals,
        v_ops_urf, v_ops_dept_p, v_dept_ids)
  ),
  -- Replacements a higher-level one puts in the shade. Several may stand on
  -- one record — a split, a correction per level — and the viewer is shown
  -- the highest of them up to their own level. The parts of a split share a
  -- level and are shown together. The shade is cast inside one archive
  -- state (see `replaced`).
  shaded as materialized (
    select r.target_record_id as op_id
    from public.dds_operation_links r
    join visible v on v.op_id = r.target_record_id
    where r.kind in ('split', 'correction')
      and exists (
        select 1 from public.dds_operation_links h
        join visible vh on vh.op_id = h.target_record_id
        where h.kind in ('split', 'correction')
          and h.source_record_id = r.source_record_id
          and vh.is_archived = v.is_archived
          and vh.op_level > v.op_level)
  ),
  -- Records that step aside for the viewer: the ones a replacement effective
  -- for the viewer descends from, and the shaded ones. An effective
  -- replacement is visible, not shaded and replaced by nothing effective —
  -- so the viewer is shown the top of every chain up to their own level. A
  -- replacement they cannot see (a higher level, another wallet) never hides
  -- the record: without it the operation would vanish altogether.
  -- The archive divides a chain instead of breaking it. A record edited by
  -- its own level sends to the archive the versions that stood on it, and
  -- stays in the journal itself: an archived version stands on nothing, so
  -- the journal shows the record again and the levels above see the new
  -- values. The structure is therefore built inside one archive state — the
  -- journal out of the working records, the archived listing out of the
  -- archived ones by the same rule — so that a whole group archived comes
  -- back as the same version it was.
  replaced as (
    with recursive effective as (
      -- `arch`: the archive state the structure is built in.
      select v.op_id, v.is_archived as arch
      from visible v
      left join shaded s on s.op_id = v.op_id
      where s.op_id is null
        and not exists (
          select 1 from public.dds_operation_links l
          join visible c on c.op_id = l.target_record_id
          left join shaded s on s.op_id = c.op_id
          where l.kind in ('split', 'correction')
            and l.source_record_id = v.op_id
            and c.is_archived = v.is_archived
            and s.op_id is null)
    ),
    climb as (
      -- The record an effective replacement stands on steps aside, and so
      -- does every record it replaced in its turn.
      select l.source_record_id as op_id, e.arch
      from public.dds_operation_links l
      join effective e on e.op_id = l.target_record_id
      join visible src on src.op_id = l.source_record_id and src.is_archived = e.arch
      where l.kind in ('split', 'correction')
      union
      select l.source_record_id, c.arch
      from public.dds_operation_links l
      join climb c on c.op_id = l.target_record_id
      join visible src on src.op_id = l.source_record_id and src.is_archived = c.arch
      where l.kind in ('split', 'correction')
    )
    select c.op_id from climb c
    union
    select sh.op_id from shaded sh
  ),
  -- What the viewer is shown instead of a record that steps aside: the
  -- highest of the replacements standing on it that the viewer can see. A
  -- correction replaced in its turn passes it on — down to the version the
  -- viewer sees. A split does not: its parts are what is shown, some of them
  -- possibly corrected, and the record stays «split» with the parts' level.
  -- An archived version stands on nothing (`arch` keeps the walk inside the
  -- archive state of the record).
  standing as materialized (
    with recursive down as (
      select l.source_record_id as op_id, l.target_record_id as top_id,
        l.kind as top_kind, v.op_level as top_level, src.is_archived as arch
      from public.dds_operation_links l
      join visible src on src.op_id = l.source_record_id
      join visible v on v.op_id = l.target_record_id and v.is_archived = src.is_archived
      left join shaded s on s.op_id = v.op_id
      where l.kind in ('split', 'correction')
        and s.op_id is null
      union all
      select d.op_id, l.target_record_id, l.kind, v.op_level, d.arch
      from down d
      join public.dds_operation_links l
        on l.kind in ('split', 'correction')
       and l.source_record_id = d.top_id
      join visible v on v.op_id = l.target_record_id and v.is_archived = d.arch
      left join shaded s on s.op_id = v.op_id
      where d.top_kind = 'correction'
        and s.op_id is null
    )
    select d.op_id,
      (array_agg(d.top_id order by d.top_level desc, d.top_id))[1] as top_id,
      (array_agg(d.top_kind order by d.top_level desc, d.top_id))[1] as top_kind,
      max(d.top_level) as top_level
    from down d
    group by d.op_id
  ),
  base as (
    select v.*,
      r.op_id is not null as replaced,
      st.top_id as standing_id,
      st.top_kind as standing_kind,
      st.top_level as replacement_level
    from visible v
    left join replaced r on r.op_id = v.op_id
    left join standing st on st.op_id = v.op_id
    where (not v.is_archived or f_archived)
      -- A replaced record is listed only on request (see f_sources).
      and (f_sources or r.op_id is null)
  ),
  signed as (
    select b.*,
      case b.movement
        when 'Поступление' then coalesce(b.wvat, b.novat, 0)
        when 'Выбытие' then -coalesce(b.wvat, b.novat, 0)
        else 0 end as signed_amt,
      ((b.article_id is not null and b.article_id = any(v_art_transfer))
        or (b.article_parent_id is not null
          and b.article_parent_id = any(v_art_transfer))) as is_transfer
    from base b
  ),
  -- Every replacement with each of the records it goes back to.
  ancestry as materialized (
    with recursive walk as (
      select l.target_record_id as id, l.source_record_id as ancestor, 1 as depth
      from public.dds_operation_links l
      where l.kind in ('split', 'correction')
      union all
      select w.id, l.source_record_id, w.depth + 1
      from walk w
      join public.dds_operation_links l
        on l.kind in ('split', 'correction') and l.target_record_id = w.ancestor
    )
    select id, ancestor, depth from walk
  ),
  -- Every replacement with the first record of its chain: the operation the
  -- parts and the corrections go back to, which owns the flags every version
  -- shows (the deepest ancestor is the first record).
  chain as materialized (
    select distinct on (id) id, ancestor as root_id
    from ancestry
    order by id, depth desc
  ),
  -- The records with working versions standing on them, of any level and
  -- whether the viewer sees them or not: an edit by the record's own level
  -- sends those to the archive (dds_operation_links_guard), so the register
  -- tells the editor about it (`hasStandingVersions`).
  with_versions as materialized (
    select distinct a.ancestor as op_id
    from ancestry a
    join ops o on o.op_id = a.id
    where not o.is_archived
  ),
  -- How many parts a split source was split into.
  split_parts as materialized (
    select l.source_record_id, count(*) as total
    from public.dds_operation_links l
    where l.kind = 'split'
    group by l.source_record_id
  ),
  -- The DDS level of a whole linked group (a transfer, a split with its
  -- parts, a chain of corrections): the highest level among its records,
  -- whether the viewer sees them or not. Archiving, restoring and deleting
  -- for good are open only to that level.
  group_level as materialized (
    with recursive walk as (
      select ops.op_id as start_id, ops.op_id as member_id from ops
      union
      select w.start_id,
        case when l.source_record_id = w.member_id
             then l.target_record_id else l.source_record_id end
      from walk w
      join public.dds_operation_links l
        on l.source_record_id = w.member_id or l.target_record_id = w.member_id
    )
    select w.start_id as group_id, max(o.op_level) as chain_level
    from walk w
    join ops o on o.op_id = w.member_id
    group by w.start_id
  )
  select
    jsonb_build_object(
      'id', s.op_id,
      'entryDate', s.entry_date,
      'amountWithVat', s.wvat,
      'vat', case when s.wvat is not null and s.novat is not null
                  then s.wvat - s.novat else null end,
      'amountWithoutVat', s.novat,
      'walletPart', s.wallet_part,
      'legalEntityId', s.legal_id,
      'legalEntityName', s.legal_name,
      'walletId', s.wallet_id,
      'walletName', s.wallet_name,
      -- Safes are shown to the levels the settings name, and not to the rest.
      'safeId', case when v_no_safes then null else s.safe_id end,
      'safeName', case when v_no_safes then null else s.safe_name end,
      'counterpartyName', s.counterparty_name,
      'purpose', s.purpose,
      'articleId', s.article_id,
      'articleName', s.article_name,
      'articleParentId', s.article_parent_id,
      'articleParentName', s.article_parent_name,
      'projectId', s.project_id,
      'projectName', s.project_name,
      'rbpMonths', s.rbp_months,
      'movement', s.movement,
      'activityType', s.activity_type,
      'statusId', s.status_id,
      'statusName', public.dds_list_option_name(
        v_ops_status_field, s.status_id),
      'isDone', coalesce(s.is_done, false),
      -- «Проверено» belongs to the first record of the chain.
      'isVerified', coalesce(origin.is_verified, s.is_verified),
      'isInternalTransfer', s.is_transfer,
      'isArchived', s.is_archived,
      'transferId', s.transfer_id,
      -- Wallets of the transfer a leg belongs to; empty for other operations.
      'transferFromWalletId', case
        when s.transfer_id is null then null
        when s.movement = 'Выбытие' then s.wallet_id
        else s.pair_wallet_id end,
      'transferFromWalletName', case
        when s.transfer_id is null then null
        when s.movement = 'Выбытие' then s.wallet_name
        else s.pair_wallet_name end,
      'transferToWalletId', case
        when s.transfer_id is null then null
        when s.movement = 'Выбытие' then s.pair_wallet_id
        else s.wallet_id end,
      'transferToWalletName', case
        when s.transfer_id is null then null
        when s.movement = 'Выбытие' then s.pair_wallet_name
        else s.wallet_name end,
      -- The record steps aside for this viewer and is listed only on request.
      'isReplaced', s.replaced,
      'isSplitSource', s.replaced and s.standing_kind = 'split',
      'isCorrected', s.replaced and s.standing_kind = 'correction',
      -- The correction standing on the record (`isCorrected`).
      'correctionId',
        case when s.standing_kind = 'correction' then s.standing_id end,
      -- The DDS level of what stands on the record (`isSplitSource`, `isCorrected`).
      'replacementLevel', s.replacement_level,
      'splitParts', sp.total,
      -- The record stands in for another one (`correctionOf`).
      'isCorrection', s.correction_source_id is not null,
      'correctionOf', s.correction_source_id,
      'rootId', coalesce(ch.root_id, s.op_id),
      -- DDS level of the record (1–3).
      'level', s.op_level,
      -- The highest level of the group the record is linked into (`level`).
      'chainLevel', gl.chain_level,
      -- Working versions stand on the record; its own level's edit archives them.
      'hasStandingVersions', wv.op_id is not null,
      'splitSourceId', s.split_source_id,
      'splitPosition', s.split_position
    ),
    s.op_id,
    s.entry_date,
    s.wallet_id,
    s.wallet_part,
    s.movement,
    s.signed_amt,
    coalesce(s.is_done, false),
    s.is_transfer,
    coalesce(s.transfer_source_id, s.split_source_id, s.op_id),
    coalesce(s.transfer_position, s.split_position),
    case when v_no_safes then null else s.safe_id end
  from signed s
    left join chain ch on ch.id = s.op_id
    left join group_level gl on gl.group_id = s.op_id
    left join with_versions wv on wv.op_id = s.op_id
    left join ops origin on origin.op_id = ch.root_id
    left join split_parts sp on sp.source_record_id = s.op_id
  where (f_from is null or s.entry_date >= f_from)
    and (f_to is null or s.entry_date <= f_to)
    and (f_wallet is null or s.wallet_id = f_wallet)
    and (f_article is null or s.article_id = f_article
         or s.article_parent_id = f_article)
    and (f_legal is null or s.legal_id = f_legal)
    and (f_project is null or s.project_id = f_project)
    and (f_mov is null or s.movement = f_mov)
    and (f_status is null or s.status_id = f_status)
    and (f_safe is null or s.safe_id = f_safe)
    and (f_search is null or
      concat_ws(' ', s.article_name, s.article_parent_name, s.counterparty_name,
        s.wallet_name, s.safe_name, s.legal_name, s.purpose,
        s.wvat::text, s.novat::text)
      ilike f_search);
end;
$$;

-- Dropdown catalogs for the filter bar: wallets / articles / legal entities /
-- projects, safes and statuses. Reference data, scoped only where the register
-- is: wallets follow the wallet rule (safes with them — by their wallet),
-- legal entities the viewer's legal scope.
create or replace function public.dds_registry_catalogs(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_leg jsonb := coalesce(v_config -> 'legalEntities', '{}'::jsonb);
  v_prj jsonb := coalesce(v_config -> 'projects', '{}'::jsonb);
  v_safe jsonb := coalesce(v_config -> 'safes', '{}'::jsonb);
  v_safe_entity text := nullif(v_safe ->> 'entityId', '');
  v_safe_name_p jsonb := v_safe #> '{name,path}';
  v_safe_wallet_p jsonb := v_safe #> '{wallet,path}';

  v_ops_status_p jsonb := v_ops #> '{status,path}';
  v_ops_status_field text := case
    when public.dds_has_path(v_ops_status_p)
      then v_ops_status_p ->> (jsonb_array_length(v_ops_status_p) - 1)
    else null end;
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_art_name_p jsonb := v_art #> '{name,path}';
  v_art_parent_name_p jsonb := case
    when public.dds_has_path(v_art #> '{parent,path}')
      then (v_art #> '{parent,path}') || v_art_name_p
    else null end;
  v_art_transfer text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,internalTransfer}'),
    array[]::text[]);
  v_leg_entity text := nullif(v_leg ->> 'entityId', '');
  v_leg_name_p jsonb := v_leg #> '{name,path}';
  v_prj_entity text := nullif(v_prj ->> 'entityId', '');
  v_prj_name_p jsonb := v_prj #> '{name,path}';

  v_ctx jsonb := public.dds_viewer_context(
    p_viewer, v_config #> '{access,userDepartment,path}');
  v_legal_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'legalIds');

  v_wallets jsonb := '[]'::jsonb;
  v_articles jsonb := '[]'::jsonb;
  v_legal jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;
  v_safes jsonb := '[]'::jsonb;
  v_statuses jsonb := '[]'::jsonb;
begin
  v_wallets := (
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', w.id, 'name', w.name, 'legalEntityId', w.legal_id)
        order by w.name, w.id), '[]'::jsonb)
    from public.dds_visible_wallets(v_ctx) w);

  if v_art_entity is not null then
    v_articles := (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', x.id, 'name', x.name, 'parentName', x.parent_name,
          'isTransfer', x.is_transfer)
          order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_name_p), '')), ''),
            'Без названия') as name,
          public.pts_resolve_display(
            v_art_entity, er.field_values, v_art_parent_name_p) as parent_name,
          er.id = any(v_art_transfer) as is_transfer
        from public.entity_records er
        where er.entity_id = v_art_entity
      ) x);
  end if;

  if v_leg_entity is not null then
    v_legal := (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)
                                order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(v_leg_entity, er.field_values, v_leg_name_p), '')), ''),
            'Без названия') as name
        from public.entity_records er
        where er.entity_id = v_leg_entity
          and (cardinality(v_legal_ids) = 0 or er.id = any(v_legal_ids))
      ) x);
  end if;

  if v_prj_entity is not null then
    v_projects := (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)
                                order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(v_prj_entity, er.field_values, v_prj_name_p), '')), ''),
            'Без названия') as name
        from public.entity_records er
        where er.entity_id = v_prj_entity
      ) x);
  end if;

  -- Safes of the wallets the viewer may see (and of no wallet at all).
  if v_safe_entity is not null
     and public.dds_has_path(v_ops #> '{safe,path}')
     and public.dds_has_path(v_safe_wallet_p)
     and public.dds_shown_safes(v_ctx) then
    v_safes := (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', x.id, 'name', x.name, 'walletId', x.wallet_id)
          order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(v_safe_entity, er.field_values, v_safe_name_p), '')), ''),
            'Без названия') as name,
          public.pts_first_id(public.pts_resolve_leaf(
            v_safe_entity, er.field_values, v_safe_wallet_p)) as wallet_id
        from public.entity_records er
        where er.entity_id = v_safe_entity
      ) x
      where x.wallet_id is null or x.wallet_id = any(array(
        select w.id from public.dds_visible_wallets(v_ctx) w)));
  end if;

  -- Statuses from the operation status field's own list options.
  v_statuses := (
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)
                              order by x.name, x.id), '[]'::jsonb)
    from (
      select opt ->> 'id' as id, coalesce(opt ->> 'name', opt ->> 'id') as name
      from jsonb_array_elements(public.dds_list_options(v_ops_status_field)) opt
      where nullif(btrim(coalesce(opt ->> 'id', '')), '') is not null
    ) x);

  return jsonb_build_object(
    'wallets', v_wallets,
    'articles', v_articles,
    'legalEntities', v_legal,
    'projects', v_projects,
    'safes', v_safes,
    'statuses', v_statuses
  );
end;
$$;

-- Options of one relation slot of the operations («counterparty», «project»)
-- for a picker: the records of the relation target with their titles — the
-- same records the record form offers for that field, so the picker needs no
-- records in the browser. The role must be allowed to read the target; a
-- wallet comes as the register lists it (the viewer's scope, legal entities
-- and DDS level — see dds_visible_wallets), and safes only to a level that is
-- shown them. A search keeps the titles that contain it; at most `p_limit`
-- come by name, and the records in `p_ids` always come too, so a choice
-- already made keeps its title.
create or replace function public.dds_relation_options(
  p_viewer jsonb default '{}'::jsonb,
  p_slot text default null,
  p_search text default null,
  p_ids text[] default array[]::text[],
  p_limit int default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ops jsonb := coalesce(public.dds_config() -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_field_id text := public.dds_leaf_key(v_ops #> array[p_slot, 'path']);
  v_target text := public.pts_field_def(
    v_ops_entity, v_field_id) ->> 'relationEntityId';
  v_name_field text := public.pts_name_field(v_target);
  v_wallets_entity text := nullif(
    public.dds_config() -> 'wallets' ->> 'entityId', '');
  v_safes_entity text := nullif(
    public.dds_config() -> 'safes' ->> 'entityId', '');
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  -- An ILIKE pattern with the user's own wildcards neutralized.
  v_pattern text := case
    when nullif(btrim(coalesce(p_search, '')), '') is null then null
    else '%' || replace(replace(replace(
           btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
  v_pinned text[] := array(
    select distinct x from unnest(coalesce(p_ids, array[]::text[])) x
    where nullif(btrim(x), '') is not null);
begin
  if v_target is null or v_name_field is null
     or not public.dds_entity_allowed(v_ctx, v_target, 'read') then
    return '[]'::jsonb;
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'name', y.name)
        order by y.pinned desc, y.name, y.id), '[]'::jsonb)
    from (
      select x.id, x.name, x.pinned
      from (
        select er.id,
          coalesce(nullif(btrim(er.field_values ->> v_name_field), ''),
            'Без названия') as name,
          er.id = any(v_pinned) as pinned
        from public.entity_records er
        where er.entity_id = v_target
          -- A wallet as the register lists it; safes to a level shown them.
          and (v_target is distinct from v_wallets_entity
               or er.id in (
                 select w.id from public.dds_visible_wallets(v_ctx) w))
          and (v_target is distinct from v_safes_entity
               or public.dds_shown_safes(v_ctx))
          and (er.id = any(v_pinned)
               or v_pattern is null
               or er.field_values ->> v_name_field ilike v_pattern)
      ) x
      order by x.pinned desc, x.name, x.id
      limit greatest(coalesce(p_limit, 50), 1) + cardinality(v_pinned)
    ) y
  );
end;
$$;

-- Superseded by 20261209150000_dds_register_operation_name.sql (no `purpose`
-- and no `parentArticle`).
--
-- Which optional register columns have a mapped slot behind them, and which
-- linked-operation features the settings make possible.
drop function if exists public.dds_registry_columns();
create or replace function public.dds_registry_columns(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'counterparty', public.dds_has_path(v_config #> '{operations,counterparty,path}'),
    'purpose', public.dds_has_path(v_config #> '{operations,purpose,path}'),
    'project', public.dds_has_path(v_config #> '{operations,project,path}'),
    'activity', public.dds_has_path(v_config #> '{articles,activity,path}'),
    'rbpMonths', public.dds_has_path(v_config #> '{operations,rbpMonths,path}'),
    'verified', public.dds_has_path(v_config #> '{operations,verified,path}'),
    'status', public.dds_has_path(v_config #> '{operations,status,path}'),
    'parentArticle', public.dds_has_path(v_config #> '{articles,parent,path}'),
    'walletPart', public.dds_has_path(v_config #> '{articles,walletPart,path}'),
    'archive', public.dds_has_path(v_config #> '{operations,archived,path}'),
    -- Safes go to the levels the settings name (see dds_shown_safes).
    'safe', public.dds_has_path(v_config #> '{operations,safe,path}')
      and public.dds_has_path(v_config #> '{safes,name,path}')
      and public.dds_shown_safes(public.dds_viewer_context(p_viewer, null)),
    -- Transfers need a direction on the operation itself (both legs share
    -- one article), plus transfer articles to recognise them by.
    'transfers',
      public.dds_has_path(v_config #> '{operations,movement,path}')
      and nullif(v_config #>> '{operations,movementIncomeOption}', '') is not null
      and nullif(v_config #>> '{operations,movementExpenseOption}', '') is not null
      and cardinality(public.pts_jsonb_text_array(
        v_config #> '{articles,kinds,internalTransfer}')) > 0
  )
  from (
    select public.dds_config() as v_config
  ) cfg;
$$;

-- Balance postings of the filtered operations: one signed posting per done
-- operation on its wallet part, and a mirror on р/с for a deposit movement.
-- Money on the deposit part only travels between the settlement account and
-- the deposit of the same wallet, so р/с takes the opposite sign and the
-- wallet total stays unchanged (the «Движение средств по депозиту» article of
-- the old journal). In the turnover a deposit movement is therefore both
-- income and expense. Each posting keeps its date and operation: the report
-- runs the balances through periods and opens the operations behind a cell.
-- A posting on р/с keeps the safe its operation sits in; the mirror of a
-- deposit movement and the other parts belong to no safe.
drop function if exists public.dds_balance_postings(jsonb, jsonb);
create or replace function public.dds_balance_postings(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb
)
returns table(
  wallet_id text,
  wallet_part text,
  signed_amt numeric,
  entry_date text,
  op_id text,
  safe_id text
)
language sql
stable
security definer
set search_path = public
as $$
  with done as materialized (
    select r.wallet_id, r.wallet_part, r.signed_amt, r.entry_date, r.op_id, r.safe_id
    from public.dds_registry_rows(p_viewer, p_filter) r
    where r.is_done
  )
  select d.wallet_id, d.wallet_part, d.signed_amt, d.entry_date, d.op_id,
    case when d.wallet_part = 'main' then d.safe_id end
  from done d
  union all
  select d.wallet_id, 'main', -d.signed_amt, d.entry_date, d.op_id, null
    from done d
  where d.wallet_part = 'deposit'
$$;

-- Wallets visible to the viewer with the starting balance of every part.
create or replace function public.dds_wallet_parts(
  p_viewer jsonb default '{}'::jsonb,
  p_wallet text default null,
  p_legal text default null
)
returns table(
  wallet_id text,
  wallet_name text,
  legal_id text,
  legal_name text,
  part text,
  starting_balance numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with cfg as (
    select
      nullif(c.wal ->> 'entityId', '') as entity_id,
      c.wal -> 'name' -> 'path' as name_p,
      c.wal -> 'legalEntity' -> 'path' as leg_p,
      c.wal -> 'startingBalance' -> 'path' as bal_p,
      c.wal -> 'startingBalances' as part_bals
    from (select public.dds_config() -> 'wallets' as wal) c
  ),
  wallets as (
    select
      vw.id,
      er.field_values,
      coalesce(nullif(btrim(coalesce(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.name_p), '')), ''),
        'Без названия') as name,
      public.pts_first_id(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.leg_p)) as legal_id,
      public.pts_resolve_display(
        cfg.entity_id, er.field_values, cfg.leg_p) as legal_name
    from public.dds_visible_wallets(public.dds_viewer_context(
        p_viewer, public.dds_config() #> '{access,userDepartment,path}')) vw
    cross join cfg
    join public.entity_records er on er.id = vw.id
    where (p_wallet is null or vw.id = p_wallet)
      and (p_legal is null or public.pts_first_id(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.leg_p)) = p_legal)
  )
  select
    w.id, w.name, w.legal_id, w.legal_name, p.part,
    coalesce(
      public.dds_num(public.pts_resolve_leaf(cfg.entity_id, w.field_values,
        cfg.part_bals #> ('{' || p.part || ',path}')::text[])),
      case when p.part = 'main' then coalesce(public.dds_num(
        public.pts_resolve_leaf(cfg.entity_id, w.field_values, cfg.bal_p)), 0)
      else 0 end,
      0) as starting_balance
  from wallets w
  cross join cfg
  cross join (values ('main', 1), ('deposit', 2), ('overdraft', 3), ('factoring', 4))
    as p(part, ord)
  order by w.name, w.id, p.ord
$$;

-- Balances of every visible wallet and part for each period:
--   opening = starting balance of the part + signed operations before `from`
--   income / expense = done operations between `from` and `to`
--   closing = opening + income − expense
-- One row per wallet, part and period, the empty periods included, so the
-- rows line up with the periods whatever they are — neighbouring report
-- columns or the scattered columns of a graph. `from` / `to` of every period
-- are dates; an open end is passed as the widest date. The wallet comes with
-- its name and legal entity, so a graph reads the strips from these rows alone.
create or replace function public.dds_wallet_period_balances(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_periods jsonb default '[]'::jsonb
)
returns table(
  wallet_id text,
  wallet_name text,
  legal_id text,
  legal_name text,
  wallet_part text,
  idx int,
  opening numeric,
  income numeric,
  expense numeric,
  ids jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
    where nullif(per ->> 'from', '') is not null
      and nullif(per ->> 'to', '') is not null
  ),
  post as materialized (
    select pp.*
    from public.dds_balance_postings(p_viewer, jsonb_strip_nulls(jsonb_build_object(
        'walletId', nullif(p_filter ->> 'walletId', ''),
        'legalId', nullif(p_filter ->> 'legalId', '')))) pp
    where pp.entry_date <= (select max(p_to) from per)
  ),
  moved as (
    select pp.wallet_id, pp.wallet_part, per.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from post pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by pp.wallet_id, pp.wallet_part, per.idx
  ),
  -- Postings summed per day: the opening joins every day with every later
  -- period, and a sum of daily sums is the same sum.
  daily as (
    select pp.wallet_id, pp.wallet_part, pp.entry_date, sum(pp.signed_amt) as signed
    from post pp
    group by pp.wallet_id, pp.wallet_part, pp.entry_date
  ),
  -- Everything before a period starts, whatever lies between the periods.
  before as (
    select d.wallet_id, d.wallet_part, per.idx, sum(d.signed) as signed
    from daily d
    join per on d.entry_date < per.p_from
    group by d.wallet_id, d.wallet_part, per.idx
  )
  select wp.wallet_id, wp.wallet_name, wp.legal_id, wp.legal_name, wp.part,
    per.idx,
    wp.starting_balance + coalesce(b.signed, 0),
    coalesce(m.income, 0),
    coalesce(m.expense, 0),
    coalesce(m.ids, '[]'::jsonb)
  from public.dds_wallet_parts(
      p_viewer, nullif(p_filter ->> 'walletId', ''),
      nullif(p_filter ->> 'legalId', '')) wp
  cross join per
  left join moved m
    on m.wallet_id = wp.wallet_id and m.wallet_part = wp.part and m.idx = per.idx
  left join before b
    on b.wallet_id = wp.wallet_id and b.wallet_part = wp.part and b.idx = per.idx
$$;

-- The safes of the wallets the viewer may see, with their starting balances.
drop function if exists public.dds_safes(jsonb, text, text);
create or replace function public.dds_safes(
  p_viewer jsonb default '{}'::jsonb,
  p_wallet text default null,
  p_legal text default null
)
returns table(
  wallet_id text,
  safe_id text,
  safe_name text,
  starting_balance numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with cfg as (
    select
      nullif(c.cfg -> 'safes' ->> 'entityId', '') as entity_id,
      c.cfg -> 'safes' -> 'name' -> 'path' as name_p,
      c.cfg -> 'safes' -> 'wallet' -> 'path' as wallet_p,
      c.cfg -> 'safes' -> 'startingBalance' -> 'path' as bal_p
    from (select public.dds_config() as cfg) c
  ),
  safes as (
    select er.id,
      coalesce(nullif(btrim(coalesce(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.name_p), '')), ''),
        'Без названия') as name,
      public.pts_first_id(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.wallet_p)) as wallet_id,
      coalesce(public.dds_num(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.bal_p)), 0) as starting_balance
    from public.entity_records er
    cross join cfg
    where cfg.entity_id is not null
      and er.entity_id = cfg.entity_id
      and public.dds_has_path(cfg.wallet_p)
  )
  select s.wallet_id, s.id, s.name, s.starting_balance
  from safes s
  -- Only for a viewer safes are shown to (see dds_shown_safes), and only the
  -- safes of a wallet the viewer may see; the wallet and legal-entity filters
  -- narrow the same way as the balances.
  where public.dds_shown_safes(public.dds_viewer_context(p_viewer, null))
    and s.wallet_id in (
    select wp.wallet_id
    from public.dds_wallet_parts(p_viewer, p_wallet, p_legal) wp)
  order by s.name, s.id
$$;

-- Balances of every safe for each period, oldest first:
--   opening = starting balance of the safe + signed operations before `from`
--   income / expense = done operations kept in the safe between `from` and `to`
-- One row per safe and period, so the rows line up with the periods however
-- many of them have operations.
drop function if exists public.dds_safe_balances(jsonb, jsonb, jsonb);
create or replace function public.dds_safe_balances(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_periods jsonb default '[]'::jsonb
)
returns table(
  wallet_id text,
  safe_id text,
  safe_name text,
  idx int,
  opening numeric,
  income numeric,
  expense numeric,
  ids jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  bounds as (
    select min(p_from) as v_from, max(p_to) as v_to, count(*) as n from per
  ),
  post as materialized (
    select pp.*
    from public.dds_balance_postings(p_viewer, jsonb_strip_nulls(jsonb_build_object(
        'walletId', nullif(p_filter ->> 'walletId', ''),
        'legalId', nullif(p_filter ->> 'legalId', '')))) pp
    where pp.wallet_part = 'main'
      and pp.safe_id is not null
      and pp.entry_date <= (select v_to from bounds)
  ),
  moved as (
    select pp.wallet_id, pp.safe_id, per.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from post pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by pp.wallet_id, pp.safe_id, per.idx
  ),
  before as (
    select pp.wallet_id, pp.safe_id, sum(pp.signed_amt) as signed
    from post pp
    where pp.entry_date < (select v_from from bounds)
    group by pp.wallet_id, pp.safe_id
  )
  select s.wallet_id, s.safe_id, s.safe_name, per.idx,
    s.starting_balance + coalesce(b.signed, 0)
      + coalesce(sum(m.signed) over (partition by s.wallet_id, s.safe_id
          order by per.idx rows between unbounded preceding and 1 preceding), 0),
    coalesce(m.income, 0),
    coalesce(m.expense, 0),
    coalesce(m.ids, '[]'::jsonb)
  from public.dds_safes(
      p_viewer, nullif(p_filter ->> 'walletId', ''), nullif(p_filter ->> 'legalId', '')) s
  cross join per
  left join moved m
    on m.wallet_id = s.wallet_id and m.safe_id = s.safe_id and m.idx = per.idx
  left join before b
    on b.wallet_id = s.wallet_id and b.safe_id = s.safe_id
  where (select n from bounds) > 0
  order by s.wallet_id, s.safe_name, s.safe_id, per.idx
$$;

-- One page: ordered slice + total + totals over the whole filtered set +
-- catalogs + meta. The totals sum the balance postings of the filtered rows —
-- done operations, internal transfers included (as in the journal they belong
-- to); archived operations and replaced sources never count: those only
-- widen the row list.
create or replace function public.dds_registry_page(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_offset int default 0,
  p_limit int default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_active jsonb := v_filter - 'includeArchived' - 'includeReplacedSources';
  v_total int;
  v_income numeric := 0;
  v_expense numeric := 0;
  v_rows jsonb;
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_limit int := greatest(coalesce(p_limit, 50), 1);
begin
  -- Over the balance postings, so the totals agree with the wallet panel.
  select coalesce(sum(case when p.signed_amt > 0 then p.signed_amt else 0 end), 0),
    coalesce(sum(case when p.signed_amt < 0 then -p.signed_amt else 0 end), 0)
  into v_income, v_expense
  from public.dds_balance_postings(p_viewer, v_active) p;

  -- Newest first; the legs of a transfer and the parts of a split stay
  -- together. The list is paged by its lines — a transfer is one line of two
  -- operations — so both stay on one page and count once; the display
  -- switches only move lines in and out of the list.
  with ordered as (
    select r.row_obj, r.op_id, r.row_obj ->> 'transferId' as transfer_id,
      row_number() over (order by
        r.entry_date desc nulls last, r.family_id desc,
        r.family_position nulls first, r.op_id desc) as rn
    from public.dds_registry_rows(p_viewer, v_filter) r
  ),
  line as (
    -- The line an operation is listed by: the transfer's, else its own.
    select coalesce(transfer_id, op_id) as line_id, min(rn) as first_rn
    from ordered
    group by 1
  )
  select (select count(*) from line),
    (select coalesce(jsonb_agg(o.row_obj order by o.rn), '[]'::jsonb)
     from ordered o
     join line l on l.line_id = coalesce(o.transfer_id, o.op_id)
     where l.first_rn > v_offset and l.first_rn <= v_offset + v_limit)
  into v_total, v_rows;

  return jsonb_build_object(
    'rows', v_rows,
    'total', coalesce(v_total, 0),
    'totals', jsonb_build_object(
      'income', v_income, 'expense', v_expense, 'net', v_income - v_expense),
    'catalogs', public.dds_registry_catalogs(p_viewer),
    'meta', jsonb_build_object(
      'hasOperations', exists (
        select 1
        from public.dds_settings ds
        where ds.id = 'default'
          and nullif(ds.config #>> '{operations,entityId}', '') is not null),
      'columns', public.dds_registry_columns(p_viewer)
    )
  );
end;
$$;

-- Every operation of the linked group a record belongs to (see
-- dds_linked_records: both legs of a transfer, the source and the parts of a
-- split, a record with the versions standing on it), as the register shows
-- them, with the links in between — the details under a register line. Only
-- what the viewer may see comes back, the replaced sources and the archived
-- records included: a record the register hides is never shown.
create or replace function public.dds_registry_group(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ids text[] := public.dds_linked_records(array[nullif(p_record_id, '')]);
  v_rows jsonb;
  -- The records shown; a link is shown only between two of them.
  v_shown text[];
begin
  select coalesce(jsonb_agg(r.row_obj order by
      r.entry_date, r.family_position nulls first, r.op_id), '[]'::jsonb)
  into v_rows
  from public.dds_registry_rows(p_viewer,
    '{"includeArchived":true,"includeReplacedSources":true}'::jsonb) r
  where r.op_id = any(v_ids);
  v_shown := array(select x ->> 'id' from jsonb_array_elements(v_rows) x);

  return jsonb_build_object(
    'rows', v_rows,
    'links', coalesce((
      select jsonb_agg(jsonb_build_object(
          'kind', l.kind,
          'sourceId', l.source_record_id,
          'targetId', l.target_record_id,
          'position', l.position)
        order by l.kind, l.position nulls first, l.target_record_id)
      from public.dds_operation_links l
      where l.source_record_id = any(v_shown)
        and l.target_record_id = any(v_shown)), '[]'::jsonb));
end;
$$;

-- Options for the pickers of the linking dialogs, read as the user searches
-- — no catalog needs to be in the browser. `wallet`: the wallets the viewer
-- may see, each with its legal entity (a transfer leg goes together with
-- it, and whether it keeps safes — `keepsSafes`, see dds_wallet_keeps_safes);
-- `article`: the articles of the operations, with `p_transfer` set —
-- only those of the kind «Перевод между счетами» (true) or all the others
-- (false); `safe`: the safes of the wallet `p_wallet`, one the viewer may
-- see — whatever the viewer's level, as the first level names the safe of an
-- operation when it enters it (it is just never shown safes). A search keeps
-- the titles that contain it; at most `p_limit` come by name, and the records
-- in `p_ids` always come too, so a choice already made keeps its title.
drop function if exists public.dds_picker_options(jsonb, text, text, text[], boolean, int);
create or replace function public.dds_picker_options(
  p_viewer jsonb default '{}'::jsonb,
  p_kind text default null,
  p_search text default null,
  p_ids text[] default array[]::text[],
  p_transfer boolean default null,
  p_limit int default 50,
  p_wallet text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_art jsonb := coalesce(public.dds_config() -> 'articles', '{}'::jsonb);
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_name_p jsonb := v_art #> '{name,path}';
  v_parent_name_p jsonb := case
    when public.dds_has_path(v_art #> '{parent,path}')
      then (v_art #> '{parent,path}') || v_name_p
    else null end;
  v_art_transfer text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,internalTransfer}'),
    array[]::text[]);
  v_safe jsonb := coalesce(public.dds_config() -> 'safes', '{}'::jsonb);
  v_safe_entity text := nullif(v_safe ->> 'entityId', '');
  v_safe_name_p jsonb := v_safe #> '{name,path}';
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  -- An ILIKE pattern with the user's own wildcards neutralized.
  v_pattern text := case
    when nullif(btrim(coalesce(p_search, '')), '') is null then null
    else '%' || replace(replace(replace(
           btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' end;
  v_pinned text[] := array(
    select distinct x from unnest(coalesce(p_ids, array[]::text[])) x
    where nullif(btrim(x), '') is not null);
begin
  return (
    with opts as (
      select w.id, w.name, w.legal_id, null::text as parent_name,
        null::boolean as is_transfer,
        public.dds_wallet_keeps_safes(w.id) as keeps_safes
      from public.dds_visible_wallets(v_ctx) w
      where p_kind = 'wallet'
      union all
      select er.id,
        coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_art_entity, er.field_values, v_name_p), '')), ''),
          'Без названия'),
        null::text,
        public.pts_resolve_display(v_art_entity, er.field_values, v_parent_name_p),
        er.id = any(v_art_transfer),
        false
      from public.entity_records er
      where p_kind = 'article'
        and v_art_entity is not null
        and er.entity_id = v_art_entity
        and (p_transfer is null or er.id = any(v_art_transfer) = p_transfer)
      union all
      select er.id,
        coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_safe_entity, er.field_values, v_safe_name_p), '')), ''),
          'Без названия'),
        null::text, null::text, null::boolean, false
      from public.entity_records er
      where p_kind = 'safe'
        and v_safe_entity is not null
        and er.entity_id = v_safe_entity
        and nullif(p_wallet, '') = any(array(
          select w.id from public.dds_visible_wallets(v_ctx) w))
        and public.dds_safe_wallet(er.field_values) = nullif(p_wallet, '')
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', y.id, 'name', y.name,
        'legalEntityId', y.legal_id, 'parentName', y.parent_name,
        'isTransfer', y.is_transfer, 'keepsSafes', y.keeps_safes)
        order by y.pinned desc, y.name, y.id), '[]'::jsonb)
    from (
      select o.*, o.id = any(v_pinned) as pinned
      from opts o
      where o.id = any(v_pinned)
        or v_pattern is null
        or o.name ilike v_pattern
      order by (o.id = any(v_pinned)) desc, o.name, o.id
      limit greatest(coalesce(p_limit, 50), 1) + cardinality(v_pinned)
    ) y
  );
end;
$$;

-- Every filtered row (no pagination) for the XLSX export, newest first.
create or replace function public.dds_registry_export(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(r.row_obj order by
      r.entry_date desc nulls last, r.family_id desc,
      r.family_position nulls first, r.op_id desc), '[]'::jsonb)
  into v_rows
  from public.dds_registry_rows(p_viewer, coalesce(p_filter, '{}'::jsonb)) r;

  return jsonb_build_object(
    'columns', public.dds_registry_columns(p_viewer),
    'rows', v_rows);
end;
$$;

-- Opening / income / expense / closing per visible wallet and wallet part:
--   opening = starting balance of the part + signed operations before `p_from`
--   income / expense = done operations between `p_from` and `p_to`
--   closing = opening + income − expense
-- Internal transfers count here (they move money between parts); a deposit
-- movement is mirrored on р/с (dds_balance_postings) and leaves the wallet
-- total unchanged. Only the wallet and legal-entity filters of the register
-- narrow the panel: narrowing by article or search would stop the figures
-- from being balances. Every wallet comes with its safes: opening / income /
-- expense / closing of each, the difference to р/с being its money outside them.
create or replace function public.dds_wallet_balances(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_from text default null,
  p_to text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  f_wallet text := nullif(p_filter ->> 'walletId', '');
  f_legal text := nullif(p_filter ->> 'legalId', '');
  v_from text := case
    when coalesce(p_from, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_from end;
  v_to text := case
    when coalesce(p_to, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_to end;
  -- Without a period start there is no history before the opening; an open
  -- end runs to the widest date.
  v_periods jsonb := jsonb_build_array(jsonb_build_object(
    'from', coalesce(v_from, '0001-01-01'),
    'to', coalesce(v_to, '9999-12-31')));
  v_base_filter jsonb := jsonb_strip_nulls(jsonb_build_object(
    'walletId', f_wallet, 'legalId', f_legal));
begin
  return jsonb_build_object(
    'hasWallets',
      nullif(public.dds_config() -> 'wallets' ->> 'entityId', '') is not null,
    'wallets', coalesce((
      with parts as (
        select b.*,
          b.opening + b.income - b.expense as closing
        from public.dds_wallet_period_balances(p_viewer, v_base_filter, v_periods) b
      ),
      wallets as (
        select distinct wallet_id, wallet_name, legal_id, legal_name from parts
      )
      select jsonb_agg(jsonb_build_object(
        'id', w.wallet_id,
        'name', w.wallet_name,
        'legalEntityId', w.legal_id,
        'legalEntityName', w.legal_name,
        'parts', (
          select jsonb_object_agg(pp.wallet_part, jsonb_build_object(
            'opening', pp.opening,
            'income', pp.income,
            'expense', pp.expense,
            'closing', pp.closing))
          from parts pp where pp.wallet_id = w.wallet_id),
        'safes', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'id', sb.safe_id, 'name', sb.safe_name,
              'opening', sb.opening,
              'income', sb.income,
              'expense', sb.expense,
              'closing', sb.opening + sb.income - sb.expense)
              order by sb.safe_name, sb.safe_id), '[]'::jsonb)
          from public.dds_safe_balances(p_viewer, v_base_filter, v_periods) sb
          where sb.wallet_id = w.wallet_id)
      ) order by w.wallet_name, w.wallet_id)
      from wallets w
    ), '[]'::jsonb)
  );
end;
$$;

-- ============================================================================
-- DDS report
-- ============================================================================

-- Reference data of the report: the wallets with their legal entities, the
-- legal entities of the filter, the articles with their tree and directions,
-- and the article activities in their catalog order. The activities mapped in
-- `articles.technicalActivityOptions` are marked: money that only moves
-- between own accounts, which the report leaves out.
create or replace function public.dds_report_catalogs(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_act_p jsonb := v_art #> '{activity,path}';
  v_act_field text := case when public.dds_has_path(v_act_p)
    then v_act_p ->> (jsonb_array_length(v_act_p) - 1) end;
  v_technical text[] := coalesce(
    public.pts_jsonb_text_array(v_art -> 'technicalActivityOptions'),
    array[]::text[]);
  v_transfer text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,internalTransfer}'),
    array[]::text[]);
begin
  return jsonb_build_object(
    'wallets', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', w.wallet_id, 'name', w.wallet_name,
          'legalEntityId', w.legal_id, 'legalEntityName', w.legal_name)
          order by w.wallet_name, w.wallet_id), '[]'::jsonb)
      from (select distinct on (wallet_id) *
            from public.dds_wallet_parts(p_viewer)
            order by wallet_id) w),
    'legalEntities',
      coalesce(public.dds_registry_catalogs(p_viewer) -> 'legalEntities', '[]'::jsonb),
    'activities', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', opt ->> 'id', 'name', opt ->> 'name',
          'isTechnical', (opt ->> 'id') = any(v_technical)) order by ord), '[]'::jsonb)
      from jsonb_array_elements(public.dds_list_options(v_act_field))
        with ordinality as t(opt, ord)
      where nullif(btrim(coalesce(opt ->> 'id', '')), '') is not null),
    'articles', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', a.id, 'name', a.name, 'parentId', a.parent_id,
          'activityId', a.activity_id, 'movements', to_jsonb(a.movements),
          'isTransfer', (a.id = any(v_transfer)
            or (a.parent_id is not null and a.parent_id = any(v_transfer))))
          order by a.name, a.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(
              v_art_entity, er.field_values, v_art #> '{name,path}'), '')), ''),
            'Без названия') as name,
          public.pts_first_id(public.pts_resolve_leaf(
            v_art_entity, er.field_values, v_art #> '{parent,path}')) as parent_id,
          public.pts_first_id(public.pts_resolve_leaf(
            v_art_entity, er.field_values, v_act_p)) as activity_id,
          public.pts_ids(public.pts_resolve_leaf(
            v_art_entity, er.field_values, v_art #> '{movement,path}')) as movements
        from public.entity_records er
        where v_art_entity is not null and er.entity_id = v_art_entity
      ) a)
  );
end;
$$;

-- One DDS report for a run of neighbouring periods, oldest first:
--   * wallets   — opening / income / expense / closing of every visible wallet
--                 and part for each period; the balances run through the
--                 periods, the history before the first one included. The
--                 safes of a wallet come with their opening and closing;
--                 `looseSafeIds` are the operations of р/с outside them;
--   * articles  — turnover of every article for each period, posted the way
--                 the old report did it: an expense carries its amount without
--                 VAT and the VAT goes to the outflow VAT article; a receipt
--                 from clients without VAT too, its VAT to the receipt VAT
--                 article; every other operation carries the full amount. The
--                 VAT articles are the articles of kind «НДС»; unmapped, the
--                 VAT goes to the built-in rows `vat:receipt` / `vat:outflow`;
--   * transfers — reconciliation of the internal transfers: income minus
--                 expense per period, only for periods that have them;
--   * metrics   — income and expense of all wallets per period.
-- Every figure keeps the ids of the operations behind it for the drill-down;
-- `signs` tells for each of these operations whether the report counts it
-- as money in (+1) or out (-1), so the drill-down shows it the way the cell
-- it was opened from sums it.
create or replace function public.dds_report(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_periods jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_inc text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_exp text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_clients text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,clients}'), array[]::text[]);
  v_vat text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,vat}'), array[]::text[]);
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_base_filter jsonb := jsonb_strip_nulls(jsonb_build_object(
    'walletId', nullif(v_filter ->> 'walletId', ''),
    'legalId', nullif(v_filter ->> 'legalId', '')));
  v_count int := case when jsonb_typeof(p_periods) = 'array'
    then jsonb_array_length(p_periods) else 0 end;
  v_from text := p_periods -> 0 ->> 'from';
  v_to text := p_periods -> (v_count - 1) ->> 'to';
  v_empty jsonb := '[]'::jsonb;
  v_turnover jsonb;
  v_wallets jsonb;
  v_metrics jsonb;
begin
  if v_count = 0 or v_from is null or v_to is null or v_from > v_to then
    return jsonb_build_object(
      'periodCount', 0,
      'wallets', v_empty,
      'articles', v_empty,
      'transfers', v_empty,
      'metrics', jsonb_build_object(
        'income', v_empty, 'expense', v_empty,
        'incomeIds', v_empty, 'expenseIds', v_empty),
      'vat', jsonb_build_object(
        'receiptArticleId', 'vat:receipt', 'outflowArticleId', 'vat:outflow'),
      'signs', '{}'::jsonb);
  end if;

  -- Article turnover and the transfers of every period.
  with recursive
  per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  arts as (
    select er.id,
      public.pts_first_id(public.pts_resolve_leaf(
        v_art_entity, er.field_values, v_art #> '{parent,path}')) as parent_id,
      public.pts_ids(public.pts_resolve_leaf(
        v_art_entity, er.field_values, v_art #> '{movement,path}')) as movements
    from public.entity_records er
    where v_art_entity is not null and er.entity_id = v_art_entity
  ),
  -- Every article with each of its ancestors.
  closure as (
    select a.id, a.id as ancestor from arts a
    union
    select c.id, p.parent_id
    from closure c
    join arts p on p.id = c.ancestor
    where p.parent_id is not null
  ),
  kinds as (
    select distinct c.id,
      exists (select 1 from closure c2
              where c2.id = c.id and c2.ancestor = any(v_clients)) as is_client,
      exists (select 1 from closure c2
              where c2.id = c.id and c2.ancestor = any(v_vat)) as is_vat
    from closure c
  ),
  vat_targets as (
    select
      coalesce((select min(a.id) from arts a
        where a.id = any(v_vat) and v_inc = any(a.movements)), 'vat:receipt')
        as receipt_article,
      coalesce((select min(a.id) from arts a
        where a.id = any(v_vat) and v_exp = any(a.movements)), 'vat:outflow')
        as outflow_article
  ),
  ops as (
    select r.op_id, r.entry_date, r.movement, r.is_transfer, per.idx,
      coalesce(r.row_obj ->> 'articleId', 'no-article') as article_id,
      coalesce((r.row_obj ->> 'amountWithVat')::numeric,
               (r.row_obj ->> 'amountWithoutVat')::numeric, 0) as gross,
      (r.row_obj ->> 'amountWithoutVat')::numeric as net,
      coalesce((r.row_obj ->> 'vat')::numeric, 0) as vat
    from public.dds_registry_rows(p_viewer, v_base_filter) r
    join per on r.entry_date >= per.p_from and r.entry_date <= per.p_to
    where r.is_done
  ),
  -- An operation whose VAT is posted separately.
  split as (
    select o.* from ops o
    left join kinds k on k.id = o.article_id
    where o.vat > 0 and o.movement is not null
      and not coalesce(k.is_vat, false)
      and (o.movement = 'Выбытие'
        or (o.movement = 'Поступление' and coalesce(k.is_client, false)))
  ),
  postings as (
    select o.idx, o.op_id, o.movement, o.article_id, o.gross as amount
    from ops o
    left join kinds k on k.id = o.article_id
    where not (o.vat > 0 and o.movement is not null
      and not coalesce(k.is_vat, false)
      and (o.movement = 'Выбытие'
        or (o.movement = 'Поступление' and coalesce(k.is_client, false))))
    union all
    select s.idx, s.op_id, s.movement, s.article_id,
      coalesce(s.net, s.gross - s.vat)
    from split s
    union all
    select s.idx, s.op_id, s.movement,
      case when s.movement = 'Выбытие' then t.outflow_article else t.receipt_article end,
      s.vat
    from split s
    cross join vat_targets t
  )
  select jsonb_build_object(
    'vat', jsonb_build_object(
      'receiptArticleId', (select receipt_article from vat_targets),
      'outflowArticleId', (select outflow_article from vat_targets)),
    'articles', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'articleId', p.article_id, 'movement', p.movement, 'idx', p.idx,
          'amount', p.amount, 'ids', p.ids)
          order by p.movement, p.article_id, p.idx), '[]'::jsonb)
      from (
        select p.article_id, p.movement, p.idx, sum(p.amount) as amount,
          jsonb_agg(distinct p.op_id order by p.op_id) as ids
        from postings p
        where p.movement is not null
        group by p.article_id, p.movement, p.idx
      ) p),
    'transfers', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'idx', t.idx, 'amount', t.amount, 'ids', t.ids) order by t.idx), '[]'::jsonb)
      from (
        select o.idx,
          sum(case when o.movement = 'Поступление' then o.gross else -o.gross end)
            as amount,
          jsonb_agg(distinct o.op_id order by o.op_id) as ids
        from ops o
        where o.is_transfer and o.movement is not null
        group by o.idx
      ) t),
    'signs', (
      select coalesce(jsonb_object_agg(s.op_id, s.sgn), '{}'::jsonb)
      from (
        -- An operation without a direction is on neither side, as in the
        -- wallets' balances.
        select op_id, case when movement = 'Поступление' then 1 else -1 end as sgn
        from ops
        where movement is not null
        group by op_id, movement
      ) s)
  )
  into v_turnover;

  -- Balances of every wallet and part, run through the periods.
  with per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  post as materialized (
    select pp.*
    from public.dds_balance_postings(p_viewer, v_base_filter) pp
    where pp.entry_date <= v_to
  ),
  cells as (
    select b.wallet_id, b.wallet_part as part, b.idx,
      b.opening, b.income, b.expense, b.ids
    from public.dds_wallet_period_balances(p_viewer, v_base_filter, p_periods) b
  ),
  -- The operations of every wallet and period, all parts together. One
  -- entry per period, empty ones included, so they line up with the columns.
  wallet_ops as (
    select w.wallet_id, per.idx,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.op_id is not null), '[]'::jsonb) as ids
    from (
      select distinct wallet_id
      from public.dds_wallet_parts(
        p_viewer, v_base_filter ->> 'walletId', v_base_filter ->> 'legalId')
    ) w
    cross join per
    left join post pp
      on pp.wallet_id = w.wallet_id
      and pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by w.wallet_id, per.idx
  ),
  -- Operations of р/с that sit in no safe: together with the starting
  -- balances they make up the difference between р/с and its safes.
  loose as (
    select pp.wallet_id, per.idx,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from post pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    where pp.wallet_part = 'main' and pp.safe_id is null
    group by pp.wallet_id, per.idx
  ),
  wallets as (
    select distinct wallet_id, wallet_name, legal_id, legal_name
    from public.dds_wallet_parts(
      p_viewer, v_base_filter ->> 'walletId', v_base_filter ->> 'legalId')
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', w.wallet_id,
      'name', w.wallet_name,
      'legalEntityId', w.legal_id,
      'legalEntityName', w.legal_name,
      'parts', (
        select jsonb_object_agg(x.part, jsonb_build_object(
            'opening', x.opening, 'income', x.income, 'expense', x.expense,
            'closing', x.closing, 'ids', x.ids))
        from (
          select c.part,
            jsonb_agg(c.opening order by c.idx) as opening,
            jsonb_agg(c.income order by c.idx) as income,
            jsonb_agg(c.expense order by c.idx) as expense,
            jsonb_agg(c.opening + c.income - c.expense order by c.idx) as closing,
            jsonb_agg(c.ids order by c.idx) as ids
          from cells c
          where c.wallet_id = w.wallet_id
          group by c.part
        ) x),
      'ids', (
        select jsonb_agg(coalesce(o.ids, '[]'::jsonb) order by p.idx)
        from per p
        left join wallet_ops o on o.wallet_id = w.wallet_id and o.idx = p.idx),
      'safes', (
        select coalesce(jsonb_agg(jsonb_build_object(
            'id', x.safe_id, 'name', x.safe_name,
            'opening', x.opening, 'closing', x.closing, 'ids', x.ids)
            order by x.safe_name, x.safe_id), '[]'::jsonb)
        from (
          select c.safe_id, c.safe_name,
            jsonb_agg(c.opening order by c.idx) as opening,
            jsonb_agg(c.opening + c.income - c.expense order by c.idx) as closing,
            jsonb_agg(c.ids order by c.idx) as ids
          from public.dds_safe_balances(p_viewer, v_base_filter, p_periods) c
          where c.wallet_id = w.wallet_id
          group by c.safe_id, c.safe_name
        ) x),
      'looseSafeIds', (
        select jsonb_agg(coalesce(l.ids, '[]'::jsonb) order by p.idx)
        from per p
        left join loose l on l.wallet_id = w.wallet_id and l.idx = p.idx))
    order by w.wallet_name, w.wallet_id))
  into v_wallets
  from wallets w;

  -- Income and expense of all wallets per period.
  with per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  totals as (
    select per.idx,
      coalesce(sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end), 0) as income,
      coalesce(sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end), 0) as expense,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.signed_amt > 0), '[]'::jsonb) as income_ids,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.signed_amt < 0), '[]'::jsonb) as expense_ids
    from public.dds_balance_postings(p_viewer, v_base_filter) pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by per.idx
  )
  select jsonb_build_object(
    'income', t.income, 'expense', t.expense,
    'incomeIds', t.income_ids, 'expenseIds', t.expense_ids)
  into v_metrics
  from (
    select jsonb_agg(coalesce(tt.income, 0) order by p.idx) as income,
      jsonb_agg(coalesce(tt.expense, 0) order by p.idx) as expense,
      jsonb_agg(coalesce(tt.income_ids, '[]'::jsonb) order by p.idx) as income_ids,
      jsonb_agg(coalesce(tt.expense_ids, '[]'::jsonb) order by p.idx) as expense_ids
    from per p
    left join totals tt on tt.idx = p.idx
  ) t;

  return jsonb_build_object(
    'periodCount', v_count,
    'wallets', coalesce(v_wallets, v_empty),
    'articles', coalesce(v_turnover -> 'articles', v_empty),
    'transfers', coalesce(v_turnover -> 'transfers', v_empty),
    'metrics', v_metrics,
    'vat', coalesce(v_turnover -> 'vat', '{}'::jsonb),
    'signs', coalesce(v_turnover -> 'signs', '{}'::jsonb)
  );
end;
$$;

-- ============================================================================
-- Transfers between wallets
-- ============================================================================

-- Create or change a transfer atomically: two operations (withdrawal and
-- receipt) + their link. The client prepares each operation's field values
-- the way the record form would; the server checks everything that makes the
-- pair a transfer. The legal entity of each leg follows its wallet.
create or replace function public.dds_transfer_save(
  p_viewer jsonb default '{}'::jsonb,
  p_link_id uuid default null,
  p_expense jsonb default '{}'::jsonb,
  p_income jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_leg_key text := public.dds_leaf_key(v_ops #> '{legalEntity,path}');
  v_transfer_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_config #> '{articles,kinds,internalTransfer}'),
    array[]::text[]);

  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_creator text := nullif(v_ctx ->> 'auth', '');
  v_wallet_ids text[] := coalesce(
    (select array(select w.id from public.dds_visible_wallets(v_ctx) w)),
    array[]::text[]);

  v_action text := case when p_link_id is null then 'create' else 'update' end;
  v_leg record;
  v_values jsonb;
  v_facts jsonb;
  v_wallet_legal text;
  v_legs jsonb := '[]'::jsonb;
  v_exp_values jsonb;
  v_exp_facts jsonb;
  v_inc_values jsonb;
  v_inc_facts jsonb;
  v_exp_id text;
  v_inc_id text;
  v_link uuid;
  v_schema_version int;
begin
  if v_ops_entity is null
     or public.dds_leaf_key(v_ops #> '{movement,path}') is null
     or nullif(v_ops ->> 'movementIncomeOption', '') is null
     or nullif(v_ops ->> 'movementExpenseOption', '') is null
     or public.dds_leaf_key(v_ops #> '{wallet,path}') is null
     or public.dds_leaf_key(v_ops #> '{date,path}') is null
     or (public.dds_leaf_key(v_ops #> '{amountWithVat,path}') is null
         and public.dds_leaf_key(v_ops #> '{amountWithoutVat,path}') is null) then
    raise exception
      'Переводы недоступны: в настройках ДДС не привязаны направление, кошелёк, дата или сумма операции';
  end if;
  if cardinality(v_transfer_articles) = 0 then
    raise exception 'Переводы недоступны: в настройках ДДС не указаны статьи переводов';
  end if;
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, v_action) then
    raise exception 'Недостаточно прав для перевода' using errcode = '42501';
  end if;

  -- Which transfer is being changed (and whether the viewer may) is settled
  -- before the new values are validated.
  if p_link_id is null then
    v_exp_id := 'record-' || gen_random_uuid()::text;
    v_inc_id := 'record-' || gen_random_uuid()::text;
    select coalesce(e.published_version, 1) into v_schema_version
    from public.entities e where e.id = v_ops_entity;
  else
    select l.source_record_id, l.target_record_id into v_exp_id, v_inc_id
    from public.dds_operation_links l
    where l.id = p_link_id and l.kind = 'transfer';
    if v_exp_id is null then
      raise exception 'Перевод не найден';
    end if;
    if not public.dds_operations_allowed(v_ctx, 'update', array[v_exp_id, v_inc_id]) then
      raise exception 'Недостаточно прав для изменения этого перевода' using errcode = '42501';
    end if;
    -- A transfer is changed in place only by the level that entered it, like
    -- any record; the legs are written under the flag that stops the guard.
    if public.dds_caller_level() is not null
       and public.dds_caller_level() <> public.dds_level(v_exp_id) then
      raise exception
        'Изменить перевод на месте может только уровень, который его создал';
    end if;
  end if;

  for v_leg in
    select e.expected, e.vals, public.dds_operation_facts(e.vals) as facts
    from (values
      ('Выбытие'::text, public.dds_text_values(p_expense -> 'values')),
      ('Поступление'::text, public.dds_text_values(p_income -> 'values'))) e(expected, vals)
  loop
    v_values := v_leg.vals;
    v_facts := v_leg.facts;
    if v_facts ->> 'movement' is distinct from v_leg.expected then
      raise exception 'У операции перевода направление должно быть «%»', v_leg.expected;
    end if;
    if nullif(v_facts ->> 'wallet', '') is null
       or not ((v_facts ->> 'wallet') = any(v_wallet_ids)) then
      raise exception 'Кошелёк перевода не указан или недоступен';
    end if;
    -- Checked here and not left to the guard: the legs of a changed transfer
    -- are written under the guard's flag.
    perform public.dds_check_operation_wallet(v_values);
    if v_facts ->> 'date' is null then
      raise exception 'Укажите дату перевода';
    end if;
    if v_facts ->> 'amount' is null or (v_facts ->> 'amount')::numeric <= 0 then
      raise exception 'Сумма перевода должна быть больше нуля';
    end if;
    if nullif(v_facts ->> 'article', '') is null
       or (v_facts ->> 'article') <> all(v_transfer_articles) then
      raise exception 'Статьёй перевода должна быть статья вида «Перевод между счетами»';
    end if;

    if v_leg_key is not null then
      select w.legal_id into v_wallet_legal
      from public.dds_visible_wallets(v_ctx) w
      where w.id = v_facts ->> 'wallet';
      if v_wallet_legal is not null then
        v_values := jsonb_set(v_values, array[v_leg_key], to_jsonb(v_wallet_legal));
      end if;
    end if;

    v_legs := v_legs || jsonb_build_array(
      jsonb_build_object('values', v_values, 'facts', v_facts));
  end loop;
  v_exp_values := v_legs -> 0 -> 'values';
  v_exp_facts := v_legs -> 0 -> 'facts';
  v_inc_values := v_legs -> 1 -> 'values';
  v_inc_facts := v_legs -> 1 -> 'facts';

  if v_exp_facts ->> 'wallet' = v_inc_facts ->> 'wallet' then
    raise exception 'Кошельки перевода должны различаться';
  end if;
  if (v_exp_facts ->> 'amount')::numeric <> (v_inc_facts ->> 'amount')::numeric
     or v_exp_facts ->> 'date' <> v_inc_facts ->> 'date' then
    raise exception 'Сумма и дата у двух операций перевода должны совпадать';
  end if;


  if p_link_id is null then
    insert into public.entity_records
      (id, entity_id, field_values, created_by, schema_version, updated_at)
    values
      (v_exp_id, v_ops_entity, v_exp_values, v_creator,
       coalesce(v_schema_version, 1), now()),
      (v_inc_id, v_ops_entity, v_inc_values, v_creator,
       coalesce(v_schema_version, 1), now());
    insert into public.dds_operation_links
      (kind, source_record_id, target_record_id, created_by)
    values ('transfer', v_exp_id, v_inc_id, v_creator);
  else
    -- The same merge RPC the record form saves through. The guard lets the
    -- legs change together only while the flag is up, so it is dropped right
    -- after the second leg instead of living to the end of the transaction.
    perform set_config('dds.links.writing', 'on', true);
    perform public.update_entity_record_values(v_exp_id, v_exp_values);
    perform public.update_entity_record_values(v_inc_id, v_inc_values);
    perform set_config('dds.links.writing', '', true);
  end if;

  select l.id into v_link
  from public.dds_operation_links l
  where l.kind = 'transfer' and l.source_record_id = v_exp_id;

  return jsonb_build_object(
    'linkId', v_link,
    'records', (
      select coalesce(jsonb_agg(to_jsonb(er) order by er.id), '[]'::jsonb)
      from public.entity_records er
      where er.id in (v_exp_id, v_inc_id)));
end;
$$;

-- One transfer as stored, both legs with their full field values (what the
-- dialog edits). Visible under the register's own rule.
create or replace function public.dds_transfer_get(
  p_viewer jsonb default '{}'::jsonb,
  p_link_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_exp_id text;
  v_inc_id text;
begin
  select l.source_record_id, l.target_record_id into v_exp_id, v_inc_id
  from public.dds_operation_links l
  where l.id = p_link_id and l.kind = 'transfer';
  if v_exp_id is null then
    raise exception 'Перевод не найден';
  end if;
  if (select count(*) from public.dds_registry_rows(
        p_viewer, '{"includeArchived":true}'::jsonb) r
      where r.op_id in (v_exp_id, v_inc_id)) <> 2 then
    raise exception 'Недостаточно прав для просмотра этого перевода'
      using errcode = '42501';
  end if;
  return jsonb_build_object(
    'linkId', p_link_id,
    'expense', (select jsonb_build_object('id', er.id, 'values', er.field_values)
                from public.entity_records er where er.id = v_exp_id),
    'income', (select jsonb_build_object('id', er.id, 'values', er.field_values)
               from public.entity_records er where er.id = v_inc_id));
end;
$$;

-- ============================================================================
-- «Разбить сумму»: parts replace their source operation
-- ============================================================================

-- Create or re-create the split of one operation atomically. Each part is a
-- full operation (values prepared by the client) on the source's wallet and
-- date — article, counterparty, direction and the other details may differ,
-- as in the legacy «Разбить сумму»; the amounts must add up to the source
-- amount. The source stays in the database, linked to its parts, and leaves
-- the journal, totals and balances while any part exists. An archived
-- operation is not split: it has left the journal.
-- A part may be split in its turn, any level deep, by the same rule: the
-- journal then shows the leaves of the tree and their sum is the top source.
-- Re-creating a split removes its earlier parts together with everything
-- they were split into.
create or replace function public.dds_split_save(
  p_viewer jsonb default '{}'::jsonb,
  p_source_id text default null,
  p_parts jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops_entity text := nullif(v_config #>> '{operations,entityId}', '');
  v_transfer_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_config #> '{articles,kinds,internalTransfer}'),
    array[]::text[]);

  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_creator text := nullif(v_ctx ->> 'auth', '');
  v_wallet_ids text[] := coalesce(
    (select array(select w.id from public.dds_visible_wallets(v_ctx) w)),
    array[]::text[]);

  v_source_facts jsonb;
  v_level int := public.dds_caller_level();
  v_part record;
  v_values jsonb;
  v_facts jsonb;
  v_amount numeric := 0;
  v_parts jsonb := '[]'::jsonb;
  v_part_id text;
  v_old_parts text[];
  v_deleted jsonb := '[]'::jsonb;
  v_old text;
  v_schema_version int;
begin
  if jsonb_typeof(p_parts) <> 'array'
     or jsonb_array_length(p_parts) < 2 or jsonb_array_length(p_parts) > 20 then
    raise exception 'Операцию можно разбить на 2–20 частей';
  end if;
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, 'create')
     or not public.dds_entity_allowed(v_ctx, v_ops_entity, 'update')
     or not public.dds_operations_allowed(v_ctx, 'read', array[p_source_id]) then
    raise exception 'Недостаточно прав для разбивки операции' using errcode = '42501';
  end if;

  -- A leg of a transfer is not split: a transfer is changed as a whole by
  -- dds_transfer_save. A part of a split may well be.
  if exists (
    select 1 from public.dds_operation_links l
    where l.kind = 'transfer'
      and (l.source_record_id = p_source_id or l.target_record_id = p_source_id)) then
    raise exception 'Связанную операцию нельзя разбить';
  end if;

  -- Visible to the viewer, not in the archive, with nothing but its own
  -- split standing on it (a split is re-created by saving it again).
  perform public.dds_replacement_target(p_viewer, p_source_id, 'split');
  -- Only a record below the caller's own level is split; a role without a
  -- level splits any.
  if v_level is not null and v_level <= public.dds_level(p_source_id) then
    raise exception 'Разбивать можно только операции нижнего уровня';
  end if;

  select public.dds_operation_facts(er.field_values)
  into v_source_facts
  from public.entity_records er
  where er.id = p_source_id and er.entity_id = v_ops_entity;
  if v_source_facts is null then
    raise exception 'Операция не найдена';
  end if;
  if v_source_facts ->> 'amount' is null or (v_source_facts ->> 'amount')::numeric <= 0 then
    raise exception 'У операции нет суммы для разбивки';
  end if;
  if nullif(v_source_facts ->> 'wallet', '') is not null
     and not ((v_source_facts ->> 'wallet') = any(v_wallet_ids)) then
    raise exception 'Кошелёк операции недоступен' using errcode = '42501';
  end if;

  for v_part in
    select p.position_in_parts as pos,
      public.dds_text_values(p.value -> 'values') as vals
    from jsonb_array_elements(p_parts) with ordinality as p(value, position_in_parts)
  loop
    v_values := v_part.vals;
    v_facts := public.dds_operation_facts(v_values);
    v_amount := v_amount + coalesce((v_facts ->> 'amount')::numeric, 0);
    if v_facts ->> 'amount' is null or (v_facts ->> 'amount')::numeric <= 0 then
      raise exception 'Сумма части % должна быть больше нуля', v_part.pos;
    end if;
    if nullif(v_facts ->> 'article', '') is null then
      raise exception 'Укажите статью у части %', v_part.pos;
    end if;
    if (v_facts ->> 'article') = any(v_transfer_articles) then
      raise exception 'Часть разбивки не может быть переводом между счетами';
    end if;
    if v_facts ->> 'movement' is null then
      raise exception 'У части % не указано направление', v_part.pos;
    end if;
    if v_facts ->> 'wallet' is distinct from v_source_facts ->> 'wallet'
       or v_facts ->> 'date' is distinct from v_source_facts ->> 'date' then
      raise exception
        'Часть % должна иметь тот же кошелёк и дату, что и исходная операция',
        v_part.pos;
    end if;
    v_parts := v_parts || jsonb_build_array(v_values);
  end loop;
  if v_amount <> (v_source_facts ->> 'amount')::numeric then
    raise exception 'Сумма частей (%) не совпадает с суммой операции (%)',
      v_amount, v_source_facts ->> 'amount';
  end if;

  select array_agg(l.target_record_id) into v_old_parts
  from public.dds_operation_links l
  where l.kind = 'split' and l.source_record_id = p_source_id;
  if v_old_parts is not null then
    -- With everything the earlier parts were split into (see the comment above).
    v_old_parts := v_old_parts || public.dds_split_descendants(v_old_parts);
    if not public.dds_operations_allowed(v_ctx, 'update', v_old_parts) then
      raise exception 'Недостаточно прав для изменения этой разбивки' using errcode = '42501';
    end if;
    perform public.dds_check_level(v_old_parts);
    v_deleted := public.dds_cascade_ids(v_old_parts);
    -- Under the flag: the guard would stop at a part split in its turn.
    perform set_config('dds.links.writing', 'on', true);
    foreach v_old in array v_old_parts loop
      perform public.delete_entity_record_cascade(v_old);
    end loop;
    perform set_config('dds.links.writing', '', true);
  end if;

  select coalesce(e.published_version, 1) into v_schema_version
  from public.entities e where e.id = v_ops_entity;
  for v_part in
    select p.value, p.position_in_parts as pos
    from jsonb_array_elements(v_parts) with ordinality as p(value, position_in_parts)
  loop
    v_part_id := 'record-' || gen_random_uuid()::text;
    insert into public.entity_records
      (id, entity_id, field_values, created_by, schema_version, updated_at)
    values (v_part_id, v_ops_entity, v_part.value, v_creator,
      coalesce(v_schema_version, 1), now());
    insert into public.dds_operation_links
      (kind, source_record_id, target_record_id, position, created_by)
    values ('split', p_source_id, v_part_id, v_part.pos, v_creator);
    -- A part never sits below the operation it replaces.
    perform public.dds_raise_level(v_part_id, public.dds_level(p_source_id));
  end loop;

  return jsonb_build_object(
    'sourceId', p_source_id,
    'deleted', v_deleted,
    'records', (
      select coalesce(jsonb_agg(to_jsonb(er) order by l.position), '[]'::jsonb)
      from public.dds_operation_links l
      join public.entity_records er on er.id = l.target_record_id
      where l.kind = 'split' and l.source_record_id = p_source_id));
end;
$$;

-- One operation and, when it is split, its parts — full field values for the
-- dialog — with the source as the register shows it (`display`), so the
-- dialog needs no records in the browser. `partCount` of a part is how many
-- parts it has of its own: re-creating the split removes them. The source and
-- every part must be visible to the viewer under the register's own rule —
-- the dialog never shows an operation the register hides.
create or replace function public.dds_split_get(
  p_viewer jsonb default '{}'::jsonb,
  p_source_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ops jsonb := coalesce(public.dds_config() -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_part_ids text[];
  v_visible text[];
  v_parts jsonb;
begin
  select coalesce(array_agg(l.target_record_id), array[]::text[])
  into v_part_ids
  from public.dds_operation_links l
  where l.kind = 'split' and l.source_record_id = p_source_id;

  select coalesce(array_agg(r.op_id), array[]::text[])
  into v_visible
  from public.dds_registry_rows(
    p_viewer, '{"includeArchived":true,"includeReplacedSources":true}'::jsonb) r
  where r.op_id = p_source_id or r.op_id = any(v_part_ids);
  if cardinality(v_visible) < 1 + cardinality(v_part_ids) then
    raise exception 'Недостаточно прав для просмотра этой разбивки'
      using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', er.id, 'position', l.position, 'values', er.field_values,
      'partCount', (select count(*) from public.dds_operation_links s
                    where s.kind = 'split' and s.source_record_id = er.id))
      order by l.position), '[]'::jsonb)
  into v_parts
  from public.dds_operation_links l
  join public.entity_records er on er.id = l.target_record_id
  where l.kind = 'split' and l.source_record_id = p_source_id;
  return jsonb_build_object(
    'sourceId', p_source_id,
    'source', (select jsonb_build_object('id', er.id, 'values', er.field_values)
               from public.entity_records er where er.id = p_source_id),
    'display', (
      select jsonb_strip_nulls(jsonb_build_object(
        'entryDate', public.dds_date_part(public.pts_resolve_leaf(
          v_ops_entity, er.field_values, v_ops #> '{date,path}')),
        'legalEntityName', public.pts_resolve_display(
          v_ops_entity, er.field_values, v_ops #> '{legalEntity,path}'),
        'walletName', public.pts_resolve_display(
          v_ops_entity, er.field_values, v_ops #> '{wallet,path}'),
        'amount', coalesce(
          public.dds_num(public.pts_resolve_leaf(
            v_ops_entity, er.field_values, v_ops #> '{amountWithVat,path}')),
          public.dds_num(public.pts_resolve_leaf(
            v_ops_entity, er.field_values, v_ops #> '{amountWithoutVat,path}')))))
      from public.entity_records er where er.id = p_source_id),
    'parts', v_parts);
end;
$$;

-- Cancel a split: the parts are removed, the source operation returns. A part
-- may be split in its turn — everything below the source goes with the parts.
create or replace function public.dds_split_delete(
  p_viewer jsonb default '{}'::jsonb,
  p_source_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_parts text[];
  v_deleted jsonb;
  v_part text;
begin
  select array_agg(l.target_record_id) into v_parts
  from public.dds_operation_links l
  where l.kind = 'split' and l.source_record_id = p_source_id;

  if v_parts is null then
    raise exception 'Разбивка не найдена';
  end if;
  v_parts := v_parts || public.dds_split_descendants(v_parts);
  if not public.dds_operations_allowed(v_ctx, 'delete', v_parts) then
    raise exception 'Недостаточно прав для отмены разбивки' using errcode = '42501';
  end if;
  perform public.dds_check_level(v_parts);

  v_deleted := public.dds_cascade_ids(v_parts);
  -- Under the flag: the guard would stop at a part split in its turn.
  perform set_config('dds.links.writing', 'on', true);
  foreach v_part in array v_parts loop
    perform public.delete_entity_record_cascade(v_part);
  end loop;
  perform set_config('dds.links.writing', '', true);
  return jsonb_build_object('sourceId', p_source_id, 'deleted', v_deleted);
end;
$$;

-- ============================================================================
-- Dashboards on the register's core
-- ============================================================================
-- The two dashboard RPCs read the operations through dds_registry_rows, so a
-- dashboard counts what the register shows: a split source or a corrected
-- record gives way to what stands in for it, an archived operation is out,
-- and a viewer sees the levels of their own role. The rest of both functions
-- is unchanged.

create or replace function public.dds_dashboard_slices(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := coalesce(
    (select ds.config from public.dds_settings ds where ds.id = 'default'),
    '{}'::jsonb);

  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_wal jsonb := coalesce(v_config -> 'wallets', '{}'::jsonb);
  v_leg jsonb := coalesce(v_config -> 'legalEntities', '{}'::jsonb);
  v_prj jsonb := coalesce(v_config -> 'projects', '{}'::jsonb);
  v_pr  jsonb := coalesce(v_config -> 'plannedReceipts', '{}'::jsonb);
  v_po  jsonb := coalesce(v_config -> 'plannedOutflows', '{}'::jsonb);

  -- Operations (DDS register): entity + path refs.
  v_ops_entity   text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p   jsonb := v_ops #> '{date,path}';

  v_art_entity   text := nullif(v_art ->> 'entityId', '');
  v_art_name_p   jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';
  -- Explicit article-record → kind mapping (receipt breakdown + internal transfer).
  v_art_kinds    jsonb := coalesce(v_art -> 'kinds', '{}'::jsonb);
  v_art_clients  text[] := coalesce(public.pts_jsonb_text_array(v_art_kinds -> 'clients'), array[]::text[]);
  v_art_vat      text[] := coalesce(public.pts_jsonb_text_array(v_art_kinds -> 'vat'), array[]::text[]);
  v_art_deposit  text[] := coalesce(public.pts_jsonb_text_array(v_art_kinds -> 'depositInterest'), array[]::text[]);
  v_art_returns  text[] := coalesce(public.pts_jsonb_text_array(v_art_kinds -> 'returnsAndSales'), array[]::text[]);
  v_art_transfer text[] := coalesce(public.pts_jsonb_text_array(v_art_kinds -> 'internalTransfer'), array[]::text[]);

  v_wal_entity text := nullif(v_wal ->> 'entityId', '');
  v_wal_name_p jsonb := v_wal #> '{name,path}';
  v_wal_leg_p  jsonb := v_wal #> '{legalEntity,path}';
  v_wal_bal_p  jsonb := v_wal #> '{startingBalance,path}';
  v_wal_over_p jsonb := v_wal #> '{overdraftLimit,path}';
  v_wal_fact_p jsonb := v_wal #> '{factoringLimit,path}';

  v_leg_entity text := nullif(v_leg ->> 'entityId', '');
  v_leg_name_p jsonb := v_leg #> '{name,path}';
  v_prj_entity text := nullif(v_prj ->> 'entityId', '');
  v_prj_name_p jsonb := v_prj #> '{name,path}';

  v_entries jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_wallets jsonb := '[]'::jsonb;
  v_legal jsonb := '[]'::jsonb;
  v_projects jsonb := '[]'::jsonb;

  -- Viewer context: legal-entity scope (empty = unrestricted) applied to every
  -- row that carries a legal entity (operations, wallets, planned, the legal
  -- dictionary), plus the role's data-scope (own/department/filter) applied to
  -- the fact entities below. Articles / projects stay shared reference data —
  -- scoping a name catalog by own/department would just empty the labels.
  v_access jsonb := coalesce(v_config -> 'access', '{}'::jsonb);
  v_user_dept_p jsonb := v_access #> '{userDepartment,path}';
  v_ctx jsonb := public.dds_viewer_context(p_viewer, v_user_dept_p);
  v_all boolean := coalesce((v_ctx ->> 'allAccess')::boolean, false);
  v_vuser text := nullif(v_ctx ->> 'userId', '');
  v_vauth text := nullif(v_ctx ->> 'auth', '');
  v_vvals jsonb := v_ctx -> 'values';
  v_perms jsonb := v_ctx -> 'perms';
  v_legal_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'legalIds');
  v_dept_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'deptIds');

  v_wal_scope jsonb := public.dds_entity_scope(v_all, v_perms, v_wal_entity);
  v_wal_urf jsonb := public.dds_user_relation_fields(v_wal_entity);
  v_wal_dept_p jsonb := v_wal #> '{department,path}';
begin
  -- Operations: the ones effective for the viewer, read through the
  -- register's core — the same set the DDS register shows (the replaced
  -- records, the archive and the levels left out; a transfer only together
  -- with both its wallets).
  if v_ops_entity is not null and coalesce(jsonb_array_length(v_ops_date_p), 0) > 0 then
    v_entries := coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', r.op_id,
          'entry_date', r.entry_date,
          'amount', abs(amt.amount),
          'legal_entity_id', r.row_obj ->> 'legalEntityId',
          'wallet_id', r.wallet_id,
          'category_id', r.row_obj ->> 'articleId',
          'project_id', r.row_obj ->> 'projectId',
          'project_title', null,
          'movement', r.movement,
          'is_done', r.is_done)
        order by r.op_id)
      from public.dds_registry_rows(p_viewer, '{}'::jsonb) r
      cross join lateral (
        select coalesce((r.row_obj ->> 'amountWithVat')::numeric,
                        (r.row_obj ->> 'amountWithoutVat')::numeric) as amount
      ) amt
      where amt.amount is not null and amt.amount <> 0
    ), '[]'::jsonb);
  end if;

  -- Articles (categories). activity_type / wallet_part stay null for parity.
  if v_art_entity is not null then
    v_categories := coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', er.id,
        'name', coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_name_p), '')), ''), 'Без названия'),
        'parent_id', public.pts_first_id(
          public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_parent_p)),
        'is_active', true,
        'wallet_part', null,
        'activity_type', null,
        -- Receipt-breakdown kind from the explicit record→kind mapping (direct
        -- membership; children inherit the root's kind on the client).
        'kind', case
          when er.id = any(v_art_clients)  then 'clients'
          when er.id = any(v_art_vat)      then 'vat'
          when er.id = any(v_art_deposit)  then 'depositInterest'
          when er.id = any(v_art_returns)  then 'returnsAndSales'
          else null end,
        'is_internal_transfer', er.id = any(v_art_transfer)
      ))
      from public.entity_records er
      where er.entity_id = v_art_entity
    ), '[]'::jsonb);
  end if;

  -- Wallets.
  if v_wal_entity is not null then
    v_wallets := coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', er.id,
        'name', coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_name_p), '')), ''), 'Без названия'),
        'legal_entity_id', public.pts_first_id(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_leg_p)),
        'is_active', true,
        'starting_balance', coalesce(public.dds_num(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_bal_p)), 0),
        'overdraft_limit', coalesce(public.dds_num(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_over_p)), 0),
        'factoring_limit', coalesce(public.dds_num(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_fact_p)), 0)
      ))
      from public.entity_records er
      where er.entity_id = v_wal_entity
        and (cardinality(v_legal_ids) = 0
             or public.pts_first_id(
               public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_leg_p)) = any(v_legal_ids))
        and public.dds_record_visible(
              v_wal_scope ->> 'scope', v_wal_scope -> 'filter', v_wal_scope -> 'ownFields',
              v_wal_entity, er.field_values, er.id, er.created_by,
              er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
              v_wal_urf, v_wal_dept_p, v_dept_ids)
        -- A wallet of a DDS level is for the levels not below it, here as in
        -- the register.
        and public.dds_wallet_open_to(er.id, nullif(v_ctx ->> 'ddsLevel', '')::int)
    ), '[]'::jsonb);
  end if;

  -- Legal entities.
  if v_leg_entity is not null then
    v_legal := coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', er.id,
        'name', coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_leg_entity, er.field_values, v_leg_name_p), '')), ''), 'Без названия')
      ))
      from public.entity_records er
      where er.entity_id = v_leg_entity
        and (cardinality(v_legal_ids) = 0 or er.id = any(v_legal_ids))
    ), '[]'::jsonb);
  end if;

  -- Projects.
  if v_prj_entity is not null then
    v_projects := coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', er.id,
        'name', coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_prj_entity, er.field_values, v_prj_name_p), '')), ''), 'Без названия')
      ))
      from public.entity_records er
      where er.entity_id = v_prj_entity
    ), '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'entries', v_entries,
    'categories', v_categories,
    'wallets', v_wallets,
    'legalEntities', v_legal,
    'projects', v_projects,
    -- The plan of a wallet follows the wallet's DDS level, as its operations do.
    'plannedReceipts', public.dds_plan_open_to(
      public.dds_planned_slice(v_pr, v_ctx), nullif(v_ctx ->> 'ddsLevel', '')::int),
    'plannedOutflows', public.dds_plan_open_to(
      public.dds_planned_slice(v_po, v_ctx), nullif(v_ctx ->> 'ddsLevel', '')::int),
    'meta', jsonb_build_object(
      'hasOperations', v_ops_entity is not null,
      'hasArticles', v_art_entity is not null,
      'hasWallets', v_wal_entity is not null,
      'legalScoped', cardinality(v_legal_ids) > 0
    )
  );
end;
$$;

create or replace function public.opiu_report_slices(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := coalesce(
    (select ds.config from public.dds_settings ds where ds.id = 'default'),
    '{}'::jsonb);

  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_act jsonb := coalesce(v_config -> 'acts', '{}'::jsonb);

  -- Operations (DDS register).
  v_ops_entity  text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p  jsonb := v_ops #> '{date,path}';

  -- Articles (categories) + the article's own movement (fallback classifier).
  v_art_entity   text := nullif(v_art ->> 'entityId', '');
  v_art_name_p   jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';

  -- Acts (revenue, net of VAT).
  v_act_entity  text := nullif(v_act ->> 'entityId', '');
  v_act_date_p  jsonb := v_act #> '{date,path}';
  v_act_novat_p jsonb := v_act #> '{amountWithoutVat,path}';
  v_act_wvat_p  jsonb := v_act #> '{amountWithVat,path}';
  v_act_vat_p   jsonb := v_act #> '{vat,path}';
  v_act_leg_p   jsonb := v_act #> '{legalEntity,path}';

  v_acts jsonb := '[]'::jsonb;
  v_entries jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;

  -- Viewer context: legal-entity scope (empty = unrestricted) + the role's
  -- data-scope (own/department/filter), applied to acts (revenue) and operations
  -- (cashflow). Categories are shared reference data and stay unscoped.
  v_access jsonb := coalesce(v_config -> 'access', '{}'::jsonb);
  v_user_dept_p jsonb := v_access #> '{userDepartment,path}';
  v_ctx jsonb := public.dds_viewer_context(p_viewer, v_user_dept_p);
  v_all boolean := coalesce((v_ctx ->> 'allAccess')::boolean, false);
  v_vuser text := nullif(v_ctx ->> 'userId', '');
  v_vauth text := nullif(v_ctx ->> 'auth', '');
  v_vvals jsonb := v_ctx -> 'values';
  v_perms jsonb := v_ctx -> 'perms';
  v_legal_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'legalIds');
  v_dept_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'deptIds');

  v_act_scope jsonb := public.dds_entity_scope(v_all, v_perms, v_act_entity);
  v_act_urf jsonb := public.dds_user_relation_fields(v_act_entity);
  v_act_dept_p jsonb := v_act #> '{department,path}';
begin
  -- Acts → { act_date, amount_without_vat }.
  if v_act_entity is not null and coalesce(jsonb_array_length(v_act_date_p), 0) > 0 then
    v_acts := coalesce((
      select jsonb_agg(jsonb_build_object(
        'act_date', a.act_date,
        'amount_without_vat', a.amount
      ))
      from public.entity_records er
      cross join lateral (
        select
          public.dds_date_part(
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_date_p)) as act_date,
          public.dds_num(
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_novat_p)) as net,
          coalesce(public.dds_num(
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_wvat_p)), 0)
          - coalesce(public.dds_num(
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_vat_p)), 0) as gross
      ) raw
      cross join lateral (
        select raw.act_date,
          case when raw.net is not null then raw.net else raw.gross end as amount
      ) a
      where er.entity_id = v_act_entity
        and a.act_date is not null
        -- A present net amount keeps the row (incl. 0); otherwise only nonzero
        -- (withVat - vat) survives — matches the old adapter's branch skip.
        and (raw.net is not null or a.amount <> 0)
        and (cardinality(v_legal_ids) = 0
             or public.pts_first_id(
               public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_leg_p)) = any(v_legal_ids))
        and public.dds_record_visible(
              v_act_scope ->> 'scope', v_act_scope -> 'filter', v_act_scope -> 'ownFields',
              v_act_entity, er.field_values, er.id, er.created_by,
              er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
              v_act_urf, v_act_dept_p, v_dept_ids)
    ), '[]'::jsonb);
  end if;

  -- Entries (DDS cashflow) → { entry_date, category_id, movement, amount, rbp_months }.
  -- The ones effective for the viewer, read through the register's core (the
  -- replaced records, the archive and the levels left out).
  if v_ops_entity is not null and coalesce(jsonb_array_length(v_ops_date_p), 0) > 0 then
    v_entries := coalesce((
      select jsonb_agg(jsonb_build_object(
        'entry_date', r.entry_date,
        'category_id', r.row_obj ->> 'articleId',
        'movement', r.movement,
        -- Net-of-VAT first (P&L), unlike DDS cashflow which prefers with-VAT.
        'amount', amt.amount,
        'rbp_months', case
          when (r.row_obj ->> 'rbpMonths') is null then null
          when (r.row_obj ->> 'rbpMonths')::numeric > 0
          then round((r.row_obj ->> 'rbpMonths')::numeric)
          else null end
      ) order by r.op_id)
      from public.dds_registry_rows(p_viewer, '{}'::jsonb) r
      cross join lateral (
        select coalesce((r.row_obj ->> 'amountWithoutVat')::numeric,
                        (r.row_obj ->> 'amountWithVat')::numeric) as amount
      ) amt
      where r.movement is not null
        and amt.amount is not null and amt.amount <> 0
    ), '[]'::jsonb);
  end if;

  -- Categories (ДДС articles) → { id, name, parent_id, is_active }.
  if v_art_entity is not null then
    v_categories := coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', er.id,
        'name', coalesce(nullif(btrim(coalesce(
          public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_name_p), '')), ''), 'Без названия'),
        'parent_id', public.pts_first_id(
          public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_parent_p)),
        'is_active', true
      ))
      from public.entity_records er
      where er.entity_id = v_art_entity
    ), '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'acts', v_acts,
    'entries', v_entries,
    'categories', v_categories,
    'meta', jsonb_build_object(
      'hasActs', v_act_entity is not null,
      'hasOperations', v_ops_entity is not null,
      'hasArticles', v_art_entity is not null,
      'legalScoped', cardinality(v_legal_ids) > 0
    )
  );
end;
$$;

-- ============================================================================
-- Replacements shared by the linking functions
-- ============================================================================

-- Everything the given records were replaced by, every level down: the parts
-- of a split, the parts of those parts, the corrections, the corrections of
-- the corrections, and so on. The records themselves are not included.
create or replace function public.dds_replacement_descendants(p_ids text[])
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with recursive tree as (
    select l.target_record_id as id
    from public.dds_operation_links l
    where l.kind in ('split', 'correction')
      and l.source_record_id = any(coalesce(p_ids, array[]::text[]))
    union
    select l.target_record_id
    from public.dds_operation_links l
    join tree t on l.source_record_id = t.id
    where l.kind in ('split', 'correction')
  )
  select coalesce(array(select id from tree), array[]::text[]);
$$;

-- Raises when an operation above the caller's own level is among the records.
-- A role without a level (and a caller without a user JWT) is not bound.
create or replace function public.dds_check_level(p_ids text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level int := public.dds_caller_level();
begin
  if v_level is not null and exists (
       select 1 from public.dds_operation_levels ol
       where ol.record_id = any(coalesce(p_ids, array[]::text[]))
         and ol.level > v_level) then
    raise exception 'Нельзя изменять операции уровнем выше вашего';
  end if;
end;
$$;

-- Checks the record a split or a correction is about to be written on, for
-- the viewer writing it.
--   * the record acts for the viewer — nothing they see stands on it. The two
--     exceptions are the saves over a replacement of the caller's own: a
--     split, over the source it replaces for its author, and a correction of
--     the caller's level standing on the record (saving again updates it);
--   * the record is not in the archive;
--   * a split is saved again only by the level that made it;
--   * nothing stands on the replacements of the levels below the caller's own
--     one: the new replacement puts those in the shade for its level and
--     above, and anything standing on them would show beside it.
create or replace function public.dds_replacement_target(
  p_viewer jsonb, p_source_id text, p_kind text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_archived_key text := public.dds_leaf_key(
    public.dds_config() #> '{operations,archived,path}');
  v_own int := greatest(
    coalesce(public.dds_caller_level(), 1), public.dds_level(p_source_id));
  v_all jsonb := '{"includeArchived":true,"includeReplacedSources":true}'::jsonb;
  v_resave boolean := exists (
    select 1 from public.dds_operation_links l
    where l.source_record_id = p_source_id
      and ((p_kind = 'split' and l.kind = 'split')
        or (p_kind = 'correction' and l.kind = 'correction'
          and public.dds_level(l.target_record_id) = v_own)));
begin
  if not exists (
       select 1 from public.dds_registry_rows(
         p_viewer,
         case when v_resave then v_all
              else '{"includeArchived":true}'::jsonb end) r
       where r.op_id = p_source_id) then
    -- Visible, but something the viewer sees already stands on the record.
    if exists (
         select 1 from public.dds_registry_rows(p_viewer, v_all) r
         where r.op_id = p_source_id) then
      raise exception
        'На записи уже стоит действующая для вас замена — измените её или отмените';
    end if;
    raise exception 'Недостаточно прав для работы с этой операцией'
      using errcode = '42501';
  end if;
  if exists (
       select 1 from public.entity_records er
       where er.id = p_source_id
         and public.dds_flag(er.field_values ->> v_archived_key)) then
    raise exception 'Архивную операцию сначала верните из архива';
  end if;
  -- A split is saved again only by the level that made it: a higher level
  -- would lift the parts to its own level and so take the lower level's
  -- version away. It splits or corrects the parts instead. (A correction of
  -- another level standing on the record shades the parts for that level —
  -- see dds_registry_rows — so the parts stay the version of their level.)
  if p_kind = 'split' and exists (
       select 1 from public.dds_operation_links l
       where l.kind = 'split' and l.source_record_id = p_source_id
         and public.dds_level(l.target_record_id) <> v_own) then
    raise exception
      'Разбивка сделана другим уровнем — измените или исправьте её части';
  end if;
  if exists (
       select 1 from public.dds_operation_links low
       join public.dds_operation_links up
         on up.kind in ('split', 'correction')
        and up.source_record_id = low.target_record_id
       where low.kind in ('split', 'correction')
         and low.source_record_id = p_source_id
         and public.dds_level(low.target_record_id) < v_own) then
    raise exception
      'Версия операции уровнем ниже переработана сверху — сначала отмените те правки';
  end if;
end;
$$;

-- ============================================================================
-- «Исправить»: a correction stands in for the record it replaces
-- ============================================================================

-- Save a correction of one operation atomically: a new operation with the
-- corrected values, linked to the record it replaces. The record itself is
-- not touched — it stays as its own level entered it and is shown to the
-- levels below the correction. Any field may differ, the wallet and the date
-- included.
-- A level corrects a record once: saving again updates that correction. A
-- correction may be corrected in its turn from a higher level, and the
-- corrections of two levels may stand side by side on one record (whichever
-- level came first): every viewer is shown the highest version up to their
-- own level (see `dds_registry_rows`).
create or replace function public.dds_correction_save(
  p_viewer jsonb default '{}'::jsonb,
  p_source_id text default null,
  p_values jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops_entity text := nullif(v_config #>> '{operations,entityId}', '');
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_creator text := nullif(v_ctx ->> 'auth', '');
  v_level int := public.dds_caller_level();
  -- The level the correction gets: the caller's own, never below the record's.
  v_own int := greatest(
    coalesce(v_level, 1), public.dds_level(p_source_id));
  v_values jsonb := public.dds_text_values(p_values);
  v_source_values jsonb;
  v_link_id uuid;
  v_corr_id text;
  v_schema_version int;
begin
  if jsonb_typeof(v_values) <> 'object' then
    raise exception 'Ожидаются значения полей операции';
  end if;
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, 'create')
     or not public.dds_entity_allowed(v_ctx, v_ops_entity, 'update')
     or not public.dds_operations_allowed(v_ctx, 'read', array[p_source_id]) then
    raise exception 'Недостаточно прав для исправления операции' using errcode = '42501';
  end if;
  -- Only a record below the caller's own level is corrected; a role without a
  -- level corrects any.
  if v_level is not null and v_level <= public.dds_level(p_source_id) then
    raise exception
      'Исправляют операции нижнего уровня; запись своего уровня редактируется на месте';
  end if;
  perform public.dds_replacement_target(p_viewer, p_source_id, 'correction');
  if exists (
       select 1 from public.dds_operation_links l
       where l.kind = 'transfer'
         and (l.source_record_id = p_source_id or l.target_record_id = p_source_id)) then
    raise exception 'Связанную операцию нельзя исправить';
  end if;

  select er.field_values into v_source_values
  from public.entity_records er
  where er.id = p_source_id and er.entity_id = v_ops_entity;
  if v_values = v_source_values then
    raise exception 'Исправление не отличается от исходника';
  end if;
  -- Checked here and not left to the guard: a correction saved again is
  -- written under the guard's flag.
  perform public.dds_check_operation_wallet(v_values);

  select l.id, l.target_record_id
  into v_link_id, v_corr_id
  from public.dds_operation_links l
  where l.kind = 'correction' and l.source_record_id = p_source_id
    and public.dds_level(l.target_record_id) = v_own;

  if v_corr_id is null then
    v_corr_id := 'record-' || gen_random_uuid()::text;
    select coalesce(e.published_version, 1) into v_schema_version
    from public.entities e where e.id = v_ops_entity;
    insert into public.entity_records
      (id, entity_id, field_values, created_by, schema_version, updated_at)
    values (v_corr_id, v_ops_entity, v_values, v_creator,
      coalesce(v_schema_version, 1), now());
    insert into public.dds_operation_links
      (kind, source_record_id, target_record_id, created_by)
    values ('correction', p_source_id, v_corr_id, v_creator);
    perform public.dds_raise_level(v_corr_id, v_own);
    select l.id into v_link_id
    from public.dds_operation_links l
    where l.kind = 'correction' and l.target_record_id = v_corr_id;
  else
    -- The same merge RPC the record form saves through, under the flag that
    -- lets the fields of a standing correction change.
    perform set_config('dds.links.writing', 'on', true);
    perform public.update_entity_record_values(v_corr_id, v_values);
    perform set_config('dds.links.writing', '', true);
  end if;

  return jsonb_build_object(
    'sourceId', p_source_id,
    'linkId', v_link_id,
    'correctionId', v_corr_id,
    'records', (
      select coalesce(jsonb_agg(to_jsonb(er)), '[]'::jsonb)
      from public.entity_records er where er.id = v_corr_id));
end;
$$;

-- One correction as the register shows it and the record it is compared
-- with: two registry rows, for the «как было / как стало» comparison. That is
-- the record the correction stands in for — or, for a record listed under
-- «Показать исходники» (`p_source_id`), that record itself: an earlier link
-- of the correction's own chain. Both must be visible to the viewer — the
-- dialog never shows a record the register hides.
drop function if exists public.dds_correction_get(jsonb, text);
create or replace function public.dds_correction_get(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null,
  p_source_id text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_own text;
  v_from text := nullif(p_source_id, '');
  v_rows jsonb;
begin
  select l.source_record_id into v_own
  from public.dds_operation_links l
  where l.kind = 'correction' and l.target_record_id = p_record_id;
  if v_own is null then
    raise exception 'Исправление не найдено';
  end if;
  -- The requested record must be the one the correction stands in for or an
  -- earlier link of its chain: only then is the correction what replaced it.
  if v_from is not null and v_from <> v_own and not exists (
       with recursive down as (
         select l.target_record_id as id
         from public.dds_operation_links l
         where l.kind = 'correction' and l.source_record_id = v_from
         union
         select l.target_record_id
         from public.dds_operation_links l
         join down d on d.id = l.source_record_id
         where l.kind = 'correction')
       select 1 from down d where d.id = v_own) then
    raise exception 'Запись не входит в цепочку этого исправления';
  end if;
  v_from := coalesce(v_from, v_own);

  select coalesce(jsonb_object_agg(r.op_id, r.row_obj), '{}'::jsonb)
  into v_rows
  from public.dds_registry_rows(
    p_viewer, '{"includeArchived":true,"includeReplacedSources":true}'::jsonb) r
  where r.op_id in (v_from, p_record_id);
  if not (v_rows ? v_from) or not (v_rows ? p_record_id) then
    raise exception 'Недостаточно прав для просмотра этого исправления'
      using errcode = '42501';
  end if;

  return jsonb_build_object(
    'sourceId', v_from,
    'sourceRow', v_rows -> v_from,
    'correctionRow', v_rows -> p_record_id);
end;
$$;

-- Cancel a correction: it goes, together with everything replaced by it and
-- by those, and the record it stood in for returns. `deleted` lists every
-- removed record for the caller's local copy.
create or replace function public.dds_correction_delete(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_source_id text;
  v_ids text[] := array[p_record_id];
  v_deleted jsonb;
  v_id text;
begin
  select l.source_record_id into v_source_id
  from public.dds_operation_links l
  where l.kind = 'correction' and l.target_record_id = p_record_id;
  if v_source_id is null then
    raise exception 'Исправление не найдено';
  end if;

  v_ids := v_ids || public.dds_replacement_descendants(v_ids);
  if not public.dds_operations_allowed(v_ctx, 'delete', v_ids) then
    raise exception 'Недостаточно прав для отмены исправления' using errcode = '42501';
  end if;
  perform public.dds_check_level(v_ids);

  v_deleted := public.dds_cascade_ids(v_ids);
  -- Under the flag: the guard would stop at a correction corrected in its turn.
  perform set_config('dds.links.writing', 'on', true);
  foreach v_id in array v_ids loop
    perform public.delete_entity_record_cascade(v_id);
  end loop;
  perform set_config('dds.links.writing', '', true);

  return jsonb_build_object(
    'sourceId', v_source_id, 'correctionId', p_record_id, 'deleted', v_deleted);
end;
$$;

-- ============================================================================
-- «Удалить»: an operation leaves the journal for the archive
-- ============================================================================

-- Drafts of this migration had a transfer deleted for good by its own
-- function; a transfer leaves by the archive like any other operation now.
drop function if exists public.dds_transfer_delete(jsonb, uuid);

-- Archive or restore an operation — what the old journal did instead of
-- deleting: with everything it is linked to (every version of the record,
-- the parts of its split, both legs of its transfer). They leave and return
-- to the journal together. Only a level not below the highest one of the
-- group may; a role without a level may always. The flag is the boolean
-- field the settings map to `operations.archived`. `records` are the
-- records of the group as stored, for the caller's local copy.
create or replace function public.dds_archive_save(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null,
  p_archived boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops_entity text := nullif(v_config #>> '{operations,entityId}', '');
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_ids text[];
begin
  if v_ops_entity is null
     or public.dds_leaf_key(v_config #> '{operations,archived,path}') is null then
    raise exception 'В настройках ДДС не привязано поле «Архив»';
  end if;
  v_ids := public.dds_linked_records(array[p_record_id]);
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, 'update')
     or not public.dds_operations_allowed(v_ctx, 'update', v_ids) then
    raise exception 'Недостаточно прав для работы с этой операцией'
      using errcode = '42501';
  end if;
  -- The record itself must be one the register shows the viewer — the
  -- archive and the replaced records included.
  if not exists (
       select 1 from public.dds_registry_rows(
         p_viewer, '{"includeArchived":true,"includeReplacedSources":true}'::jsonb) r
       where r.op_id = p_record_id) then
    raise exception 'Недостаточно прав для работы с этой операцией'
      using errcode = '42501';
  end if;
  perform public.dds_check_group_level(
    v_ids,
    case when p_archived then 'архивировать её' else 'вернуть её из архива' end);

  perform public.dds_group_archive(v_ids, coalesce(p_archived, true));

  return jsonb_build_object(
    'recordId', p_record_id,
    'archived', coalesce(p_archived, true),
    'records', (
      select coalesce(jsonb_agg(to_jsonb(er) order by er.id), '[]'::jsonb)
      from public.entity_records er
      where er.id = any(v_ids) and er.entity_id = v_ops_entity));
end;
$$;

-- Delete an archived operation for good, with everything archived it is
-- linked to (see dds_archive_save). A working operation is archived first,
-- never deleted; the guard keeps both rules on the generic record paths as
-- well. A record its own level edited sends only the versions above to the
-- archive and stays in the journal itself: for good goes that archived part,
-- by a level not below the highest one among the deleted records.
-- `deleted` lists every removed record for the caller's local copy.
create or replace function public.dds_archive_delete(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops_entity text := nullif(v_config #>> '{operations,entityId}', '');
  v_ctx jsonb := public.dds_viewer_context(p_viewer, null);
  v_ids text[];
  v_deleted jsonb;
begin
  if v_ops_entity is null
     or public.dds_leaf_key(v_config #> '{operations,archived,path}') is null then
    raise exception 'В настройках ДДС не привязано поле «Архив»';
  end if;
  -- The rights are checked on the record together with what goes with it.
  v_ids := public.dds_archived_records(array[p_record_id]);
  if not public.dds_entity_allowed(v_ctx, v_ops_entity, 'delete')
     or not public.dds_operations_allowed(
           v_ctx, 'delete', v_ids || array[p_record_id]) then
    raise exception 'Недостаточно прав для удаления этой операции'
      using errcode = '42501';
  end if;
  if not (p_record_id = any(v_ids)) then
    raise exception 'Окончательно удалить можно только архивную операцию';
  end if;
  perform public.dds_check_group_level(v_ids, 'окончательно удалить её');

  v_deleted := public.dds_cascade_ids(v_ids);
  perform public.dds_group_delete(v_ids);
  return jsonb_build_object('recordId', p_record_id, 'deleted', v_deleted);
end;
$$;

-- ============================================================================
-- What the generic views of the operations entity leave out
-- ============================================================================

-- The operations of the bound entity the register never shows the viewer:
-- above their level, on a wallet they cannot see, without a date the journal
-- reads. The generic views of the entity (the kanban) drop these, so a record
-- never shows there while the register hides it. The archive and the
-- «Показать исходники» switch stay the viewer's own choice and are not here.
create or replace function public.dds_registry_hidden(p_viewer jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with shown as materialized (
    select r.op_id
    from public.dds_registry_rows(
      p_viewer, '{"includeArchived":true,"includeReplacedSources":true}'::jsonb) r)
  select coalesce(jsonb_agg(er.id), '[]'::jsonb)
  from public.entity_records er
  where er.entity_id = nullif(public.dds_config() #>> '{operations,entityId}', '')
    and not exists (select 1 from shown s where s.op_id = er.id);
$$;

-- The first field of a settings path that no longer exists (a hop that is
-- not a relation counts as a missing field). Null when the path resolves or
-- is not mapped.
create or replace function public.dds_ref_missing_field(
  p_entity text, p_path jsonb
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity text := p_entity;
  v_len int := jsonb_array_length(p_path);
  v_field jsonb;
begin
  if p_entity is null or not public.dds_has_path(p_path) then
    return null;
  end if;
  for i in 0 .. v_len - 1 loop
    v_field := public.pts_field_def(v_entity, p_path ->> i);
    if v_field is null then
      return p_path ->> i;
    end if;
    if i < v_len - 1 then
      v_entity := v_field ->> 'relationEntityId';
      if v_entity is null then
        return p_path ->> (i + 1);
      end if;
    end if;
  end loop;
  return null;
end;
$$;

-- Superseded by 20261209150000_dds_register_operation_name.sql (no
-- `operations.purpose` slot).
--
-- The settings validator of 20261129140000, with one more mapped entity (the
-- safes) and with the slots the register, the balances and the report read:
-- every field of their paths must exist, an option they name must be one of
-- the options of its field, and a flag slot («Архив» — what «Удалить» writes;
-- «Проверено») must be a boolean field of the operations entity.
create or replace function public.dds_settings_validate()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with cfg as (
    select coalesce(
      (select config from public.dds_settings where id = 'default'),
      '{}'::jsonb) as config
  ),
  ent as (
    select coalesce(array_agg(e.id), array[]::text[]) as ids from public.entities e
  ),
  refs as (
    select 'operations.entityId' as path, (config -> 'operations') ->> 'entityId' as ref from cfg
    union all select 'articles.entityId', (config -> 'articles') ->> 'entityId' from cfg
    union all select 'wallets.entityId', (config -> 'wallets') ->> 'entityId' from cfg
    union all select 'legalEntities.entityId', (config -> 'legalEntities') ->> 'entityId' from cfg
    union all select 'projects.entityId', (config -> 'projects') ->> 'entityId' from cfg
    union all select 'plannedReceipts.entityId', (config -> 'plannedReceipts') ->> 'entityId' from cfg
    union all select 'plannedOutflows.entityId', (config -> 'plannedOutflows') ->> 'entityId' from cfg
    union all select 'acts.entityId', (config -> 'acts') ->> 'entityId' from cfg
    union all select 'access.deptEntityId', (config -> 'access') ->> 'deptEntityId' from cfg
    union all select 'safes.entityId', (config -> 'safes') ->> 'entityId' from cfg
  ),
  entity_issues as (
    select r.path, r.ref, 'entity' as kind
    from refs r, ent
    where r.ref is not null and r.ref <> '' and not (r.ref = any(ent.ids))
  ),
  -- Article-kind mapping references RECORDS (not schema): flag ids whose record
  -- was deleted. Only meaningful when the articles entity itself is mapped.
  art as (
    select nullif((config -> 'articles') ->> 'entityId', '') as art_entity from cfg
  ),
  rec_refs as (
    select 'articles.kinds.' || k.kind as path, rid as ref
    from cfg,
      lateral jsonb_each(coalesce((config -> 'articles') -> 'kinds', '{}'::jsonb)) k(kind, ids),
      lateral jsonb_array_elements_text(
        case when jsonb_typeof(k.ids) = 'array' then k.ids else '[]'::jsonb end) rid
    where nullif(rid, '') is not null
  ),
  record_issues as (
    select rr.path, rr.ref, 'record' as kind
    from rec_refs rr, art
    where art.art_entity is not null
      and not exists (
        select 1 from public.entity_records er
        where er.entity_id = art.art_entity and er.id = rr.ref)
  ),
  -- Field paths of the slots that came with the register. Checked only on a
  -- mapped entity: a missing entity is already reported above.
  slot_refs as (
    select s.section || '.' || s.slot as path,
      nullif(config #>> array[s.section, 'entityId'], '') as entity_id,
      config #> array[s.section, s.slot, 'path'] as ref
    from cfg,
      (values
        ('operations', 'counterparty'), ('operations', 'purpose'),
        ('operations', 'verified'), ('operations', 'archived'),
        ('operations', 'vatRate'), ('operations', 'safe'),
        ('safes', 'name'), ('safes', 'wallet'),
        ('safes', 'startingBalance'),
        ('articles', 'walletPart'), ('articles', 'activity'),
        ('wallets', 'startingBalances.main'),
        ('wallets', 'startingBalances.deposit'),
        ('wallets', 'startingBalances.overdraft'),
        ('wallets', 'startingBalances.factoring'),
        ('wallets', 'level')
      ) s(section, slot)
  ),
  field_issues as (
    select r.path, public.dds_ref_missing_field(r.entity_id, r.ref) as ref,
      'field' as kind
    from slot_refs r, ent
    where r.entity_id = any(ent.ids)
      and public.dds_ref_missing_field(r.entity_id, r.ref) is not null
  ),
  -- Flag slots must point at a boolean field of the operations entity. `ref`
  -- is the type the field really has.
  type_issues as (
    select 'operations.' || s.slot as path, f.type as ref, 'type' as kind
    from cfg,
      unnest(array['archived', 'verified']) s(slot),
      lateral (
        select public.pts_field_def(
          nullif(config #>> '{operations,entityId}', ''),
          (config #> array['operations', s.slot, 'path']) ->> 0) ->> 'type' as type
      ) f
    where public.dds_has_path(config #> array['operations', s.slot, 'path'])
      and f.type is not null
      and f.type <> 'boolean'
  ),
  -- Options the settings name: each must be an option of its list field.
  option_refs as (
    select 'articles.walletPartOptions.' || p.part as path, o as ref,
      case when public.dds_has_path(config #> '{articles,walletPart,path}')
        then (config #> '{articles,walletPart,path}') ->> (
          jsonb_array_length(config #> '{articles,walletPart,path}') - 1) end as field_id
    from cfg,
      unnest(array['main', 'deposit', 'overdraft', 'factoring']) p(part),
      lateral unnest(public.pts_jsonb_text_array(
        case when jsonb_typeof(coalesce(
            config #> array['articles', 'walletPartOptions', p.part], '[]'::jsonb)) = 'array'
          then config #> array['articles', 'walletPartOptions', p.part]
          else '[]'::jsonb end)) o
    union all
    select 'articles.technicalActivityOptions', o,
      case when public.dds_has_path(config #> '{articles,activity,path}')
        then (config #> '{articles,activity,path}') ->> (
          jsonb_array_length(config #> '{articles,activity,path}') - 1) end as field_id
    from cfg,
      lateral unnest(public.pts_jsonb_text_array(
        case when jsonb_typeof(coalesce(
            config #> '{articles,technicalActivityOptions}', '[]'::jsonb)) = 'array'
          then config #> '{articles,technicalActivityOptions}'
          else '[]'::jsonb end)) o
  ),
  option_issues as (
    select r.path, r.ref, 'option' as kind
    from option_refs r
    where nullif(btrim(coalesce(r.ref, '')), '') is not null
      and public.dds_field_def_any(r.field_id) is not null
      and not exists (
        select 1 from jsonb_array_elements(public.dds_list_options(r.field_id)) opt
        where opt ->> 'id' = r.ref)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('path', i.path, 'ref', i.ref, 'kind', i.kind)
    order by i.path), '[]'::jsonb)
  from (
    select * from entity_issues
    union all
    select * from record_issues
    union all
    select * from field_issues
    union all
    select * from type_issues
    union all
    select * from option_issues
  ) i;
$$;

-- ============================================================================
-- Grants. First every function of the file is closed to all three API roles,
-- whatever an earlier state of the database gave them; then the functions the
-- client calls are opened to signed-in users alone — each of them binds the
-- caller to the JWT, and the write functions additionally check the role's
-- rights on the entity.
-- ============================================================================

revoke execute on function public.dds_has_path(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_field_def_any(text) from public, anon, authenticated;
revoke execute on function public.dds_list_options(text) from public, anon, authenticated;
revoke execute on function public.dds_list_option_name(text, text) from public, anon, authenticated;
revoke execute on function public.dds_wallet_part(text, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_leaf_key(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_flag(text) from public, anon, authenticated;
revoke execute on function public.dds_text_values(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_config() from public, anon, authenticated;
revoke execute on function public.dds_ref_missing_field(text, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_cascade_ids(text[]) from public, anon, authenticated;
revoke execute on function public.dds_split_descendants(text[]) from public, anon, authenticated;
revoke execute on function public.dds_caller_viewer(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_entity_allowed(jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_visible_wallets(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_operations_allowed(jsonb, text, text[]) from public, anon, authenticated;
revoke execute on function public.dds_operation_facts(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_registry_rows(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_registry_catalogs(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_safe_levels() from public, anon, authenticated;
revoke execute on function public.dds_shown_safes(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_registry_columns(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_relation_options(jsonb, text, text, text[], int) from public, anon, authenticated;
revoke execute on function public.dds_balance_postings(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_wallet_period_balances(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_registry_page(jsonb, jsonb, int, int) from public, anon, authenticated;
revoke execute on function public.dds_registry_group(jsonb, text) from public, anon, authenticated;
revoke execute on function public.dds_picker_options(jsonb, text, text, text[], boolean, int, text) from public, anon, authenticated;
revoke execute on function public.dds_wallet_parts(jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_safes(jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_safe_balances(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_report_catalogs(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_report(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_registry_export(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_wallet_balances(jsonb, jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_transfer_get(jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.dds_split_get(jsonb, text) from public, anon, authenticated;
revoke execute on function public.dds_transfer_save(jsonb, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_split_save(jsonb, text, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_split_delete(jsonb, text) from public, anon, authenticated;
revoke execute on function public.dds_level(text) from public, anon, authenticated;
revoke execute on function public.dds_raise_level(text, int) from public, anon, authenticated;
revoke execute on function public.dds_role_level(text) from public, anon, authenticated;
revoke execute on function public.dds_user_role_level(text) from public, anon, authenticated;
revoke execute on function public.dds_caller_level() from public, anon, authenticated;
revoke execute on function public.dds_chain_root(text) from public, anon, authenticated;
revoke execute on function public.dds_linked_records(text[]) from public, anon, authenticated;
revoke execute on function public.dds_archived_records(text[]) from public, anon, authenticated;
revoke execute on function public.dds_replacement_descendants(text[]) from public, anon, authenticated;
revoke execute on function public.dds_check_level(text[]) from public, anon, authenticated;
revoke execute on function public.dds_wallet_level(text) from public, anon, authenticated;
revoke execute on function public.dds_wallet_open_to(text, int) from public, anon, authenticated;
revoke execute on function public.dds_plan_open_to(jsonb, int) from public, anon, authenticated;
revoke execute on function public.dds_safe_wallet(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_wallet_keeps_safes(text) from public, anon, authenticated;
revoke execute on function public.dds_check_operation_wallet(jsonb) from public, anon, authenticated;
revoke execute on function public.dds_check_group_level(text[], text) from public, anon, authenticated;
revoke execute on function public.dds_is_user_call() from public, anon, authenticated;
revoke execute on function public.dds_check_group_rights(text[], text, text) from public, anon, authenticated;
revoke execute on function public.dds_group_archive(text[], boolean) from public, anon, authenticated;
revoke execute on function public.dds_group_delete(text[]) from public, anon, authenticated;
revoke execute on function public.dds_replacement_target(jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_correction_save(jsonb, text, jsonb) from public, anon, authenticated;
revoke execute on function public.dds_correction_get(jsonb, text, text) from public, anon, authenticated;
revoke execute on function public.dds_correction_delete(jsonb, text) from public, anon, authenticated;
revoke execute on function public.dds_archive_save(jsonb, text, boolean) from public, anon, authenticated;
revoke execute on function public.dds_archive_delete(jsonb, text) from public, anon, authenticated;
revoke execute on function public.dds_registry_hidden(jsonb) from public, anon, authenticated;

-- The helpers stay internal: they check, write and resolve for the RPCs above
-- and answer for record ids a viewer may not see. Only the trusted server
-- role may call them; signed-in users get exactly what the client calls and
-- dds_registry_rows — the viewer's effective operations, for other readers.
grant execute on function public.dds_archived_records to service_role;
grant execute on function public.dds_balance_postings to service_role;
grant execute on function public.dds_caller_level to service_role;
grant execute on function public.dds_caller_viewer to service_role;
grant execute on function public.dds_cascade_ids to service_role;
grant execute on function public.dds_chain_root to service_role;
grant execute on function public.dds_check_group_level to service_role;
grant execute on function public.dds_check_level to service_role;
grant execute on function public.dds_check_operation_wallet to service_role;
grant execute on function public.dds_config to service_role;
grant execute on function public.dds_is_user_call to service_role;
grant execute on function public.dds_check_group_rights(text[], text, text) to service_role;
grant execute on function public.dds_entity_allowed to service_role;
grant execute on function public.dds_field_def_any to service_role;
grant execute on function public.dds_flag to service_role;
grant execute on function public.dds_has_path to service_role;
grant execute on function public.dds_leaf_key to service_role;
grant execute on function public.dds_level to service_role;
grant execute on function public.dds_linked_records to service_role;
grant execute on function public.dds_list_option_name to service_role;
grant execute on function public.dds_list_options to service_role;
grant execute on function public.dds_operation_facts to service_role;
grant execute on function public.dds_operations_allowed to service_role;
grant execute on function public.dds_plan_open_to to service_role;
grant execute on function public.dds_raise_level to service_role;
grant execute on function public.dds_ref_missing_field to service_role;
grant execute on function public.dds_registry_catalogs to service_role;
grant execute on function public.dds_registry_columns to service_role;
grant execute on function public.dds_replacement_descendants to service_role;
grant execute on function public.dds_replacement_target to service_role;
grant execute on function public.dds_role_level to service_role;
grant execute on function public.dds_safe_balances to service_role;
grant execute on function public.dds_safe_levels to service_role;
grant execute on function public.dds_safe_wallet to service_role;
grant execute on function public.dds_safes to service_role;
grant execute on function public.dds_shown_safes to service_role;
grant execute on function public.dds_split_descendants to service_role;
grant execute on function public.dds_text_values to service_role;
grant execute on function public.dds_user_role_level to service_role;
grant execute on function public.dds_visible_wallets to service_role;
grant execute on function public.dds_wallet_keeps_safes to service_role;
grant execute on function public.dds_wallet_level to service_role;
grant execute on function public.dds_wallet_open_to to service_role;
grant execute on function public.dds_wallet_part to service_role;
grant execute on function public.dds_wallet_parts to service_role;
grant execute on function public.dds_registry_rows(jsonb, jsonb) to authenticated, service_role;
grant execute on function public.dds_relation_options(jsonb, text, text, text[], int) to authenticated, service_role;
grant execute on function public.dds_wallet_period_balances(jsonb, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.dds_registry_page(jsonb, jsonb, int, int) to authenticated, service_role;
grant execute on function public.dds_registry_group(jsonb, text) to authenticated, service_role;
grant execute on function public.dds_picker_options(jsonb, text, text, text[], boolean, int, text) to authenticated, service_role;
grant execute on function public.dds_report_catalogs(jsonb) to authenticated, service_role;
grant execute on function public.dds_report(jsonb, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.dds_registry_export(jsonb, jsonb) to authenticated, service_role;
grant execute on function public.dds_wallet_balances(jsonb, jsonb, text, text) to authenticated, service_role;
grant execute on function public.dds_transfer_get(jsonb, uuid) to authenticated, service_role;
grant execute on function public.dds_split_get(jsonb, text) to authenticated, service_role;
grant execute on function public.dds_transfer_save(jsonb, uuid, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.dds_split_save(jsonb, text, jsonb) to authenticated, service_role;
grant execute on function public.dds_split_delete(jsonb, text) to authenticated, service_role;
grant execute on function public.dds_correction_save(jsonb, text, jsonb) to authenticated, service_role;
grant execute on function public.dds_correction_get(jsonb, text, text) to authenticated, service_role;
grant execute on function public.dds_correction_delete(jsonb, text) to authenticated, service_role;
grant execute on function public.dds_archive_save(jsonb, text, boolean) to authenticated, service_role;
grant execute on function public.dds_archive_delete(jsonb, text) to authenticated, service_role;
grant execute on function public.dds_registry_hidden(jsonb) to authenticated, service_role;
