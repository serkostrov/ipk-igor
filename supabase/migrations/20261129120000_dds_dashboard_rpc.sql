-- Finance dashboards (DDS + OPIU): server-side data formation (hybrid RPCs).
--
-- Mirrors the project-timesheet pattern: instead of loading every finance record
-- into the browser store, these RPCs prepare the normalized source arrays on the
-- backend from the generic `entity_records` JSONB model. The client passes only
-- { userId } and reuses the pure calculation cores (dds-calculations.ts for DDS,
-- opiu/model/calculation.ts for OPIU) to build each dashboard.
--
-- Both dashboards share ONE admin config — the `dds_settings` singleton. The DDS
-- dashboard reads operations/articles/wallets/… ; OPIU reuses the same
-- operations + articles blocks and adds two OPIU-only slots (operations.rbpMonths
-- and an `acts` block). Every field slot is a typed PATH ref (`{path:[fieldId,…]}`)
-- — a single-hop path reads a field directly, a longer one traverses relation
-- hops to a field on a nested entity (resolved by `pts_resolve_leaf`). Refs are
-- stored server-side; the client never sends schema.
--
-- DDS is behaviour-preserving: it returns exactly the shapes the old client-side
-- `adapt-dds-dashboard.ts` produced (activity_type / wallet_part are returned as
-- null). Data-scope by role/legal is intentionally NOT enforced yet.
--
-- This single migration defines, in order: the `dds_settings` store, the shared
-- helpers (dds_num / dds_date_part / dds_movement / dds_planned_slice), the DDS
-- RPC (dds_dashboard_slices) and the OPIU RPC (opiu_report_slices).
--
-- Reuses helpers created by the timesheet migration (applied earlier by
-- filename order): pts_first_id, pts_ids, pts_jsonb_text_array, pts_resolve_leaf.

-- Server-side config store for the DDS dashboard (singleton). Admin-managed.
create table if not exists public.dds_settings (
  id          text primary key default 'default',
  config      jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  constraint dds_settings_singleton check (id = 'default')
);

insert into public.dds_settings (id, config)
values ('default', '{}'::jsonb)
on conflict (id) do nothing;

grant select, insert, update on public.dds_settings to anon, authenticated, service_role;

-- Row level security, mirroring the project convention (permissive policies for
-- anon/authenticated, cf. entity_records in the baseline). Enabling RLS silences
-- the "RLS disabled in public" lint; access stays identical. Idempotent via
-- drop-if-exists so the migration can be re-applied.
alter table public.dds_settings enable row level security;
drop policy if exists "dds_settings_select" on public.dds_settings;
create policy "dds_settings_select" on public.dds_settings
  for select to anon, authenticated using (true);
drop policy if exists "dds_settings_insert" on public.dds_settings;
create policy "dds_settings_insert" on public.dds_settings
  for insert to anon, authenticated with check (true);
drop policy if exists "dds_settings_update" on public.dds_settings;
create policy "dds_settings_update" on public.dds_settings
  for update to anon, authenticated using (true) with check (true);

-- Retro-fit the same RLS onto timesheet_settings (created without RLS in
-- 20261124150000_project_timesheet_rpc.sql), closing the same lint for the
-- sibling settings table in one place.
alter table public.timesheet_settings enable row level security;
drop policy if exists "timesheet_settings_select" on public.timesheet_settings;
create policy "timesheet_settings_select" on public.timesheet_settings
  for select to anon, authenticated using (true);
drop policy if exists "timesheet_settings_insert" on public.timesheet_settings;
create policy "timesheet_settings_insert" on public.timesheet_settings
  for insert to anon, authenticated with check (true);
drop policy if exists "timesheet_settings_update" on public.timesheet_settings;
create policy "timesheet_settings_update" on public.timesheet_settings
  for update to anon, authenticated using (true) with check (true);

-- Safe decimal parse: strips spaces / NBSP, treats comma as the decimal point,
-- returns null for anything non-numeric (never raises). Mirrors parseEntityDecimal.
create or replace function public.dds_num(p_value text)
returns numeric
language plpgsql
immutable
as $$
declare
  v text;
begin
  if p_value is null then return null; end if;
  v := replace(replace(replace(btrim(p_value), ' ', ''), chr(160), ''), ',', '.');
  if v ~ '^-?\d+(\.\d+)?$' then
    return v::numeric;
  end if;
  return null;
end;
$$;

-- Extract the leading ISO date (YYYY-MM-DD) out of a stored datetime value.
create or replace function public.dds_date_part(p_value text)
returns text
language sql
immutable
as $$
  select (regexp_match(coalesce(p_value, ''), '\d{4}-\d{2}-\d{2}'))[1];
$$;

-- Map a stored list value to inflow / outflow via the shared option ids.
-- Resolves to a direction only when the value carries EXACTLY one of the two
-- options (a value holding both — VAT / transfer articles — yields null,
-- matching getCategoryFallbackMovement in the old project).
create or replace function public.dds_movement(
  p_value text, p_income text, p_expense text
)
returns text
language sql
immutable
as $$
  with v as (select public.pts_ids(p_value) as ids)
  select case
    when p_income is null or p_expense is null then null
    when (p_income = any(v.ids)) and not (p_expense = any(v.ids)) then 'Поступление'
    when (p_expense = any(v.ids)) and not (p_income = any(v.ids)) then 'Выбытие'
    else null
  end
  from v;
$$;

-- Viewer's allowed legal-entity ids, resolved server-side from the stored roles
-- config (app_documents key 'roles') — the client never sends scope/legal, so
-- there is nothing to tamper with. Mirrors the timesheet resolution exactly:
-- read the viewer's Users record → role id → permissions; an admin / unknown
-- role / "all entities" role is UNRESTRICTED (returns an empty array, meaning
-- "no filter"). Otherwise returns the role's legalEntityIds (empty = sees all).
-- Reuses pts_role_permissions / pts_jsonb_text_array / pts_first_id (timesheet).
create or replace function public.dds_viewer_legal_ids(p_viewer jsonb)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer_user text := nullif(p_viewer ->> 'userId', '');
  v_roles jsonb := coalesce(
    (select ad.value from public.app_documents ad where ad.key = 'roles'),
    '{}'::jsonb);
  v_viewer_values jsonb;
  v_role_id text;
  v_perms jsonb;
begin
  if v_viewer_user is not null then
    select er.field_values into v_viewer_values
    from public.entity_records er
    where er.entity_id = 'entity-system-users' and er.id = v_viewer_user
    limit 1;
  end if;
  v_role_id := nullif(
    public.pts_first_id(v_viewer_values ->> 'field-system-users-role'), '');
  -- Empty role → least-privilege employee (mirrors resolveCurrentRole()).
  if v_role_id is null then v_role_id := 'role-system-employee'; end if;
  v_perms := public.pts_role_permissions(v_roles, v_role_id);
  -- Admin / unknown role / "all entities" role → no legal restriction.
  if v_role_id = 'role-system-admin'
     or v_perms is null
     or (v_perms -> 'entities') = '"*"'::jsonb then
    return array[]::text[];
  end if;
  return coalesce(public.pts_jsonb_text_array(v_perms -> 'legalEntityIds'),
                  array[]::text[]);
end;
$$;

-- ---------------------------------------------------------------------------
-- Data-scope layer (own / department / filter), module-local to the finance
-- dashboards. Mirrors the client predicate filterVisibleEntityRecords so a
-- dashboard never sums rows the lists would hide — but server-side, by explicit
-- config refs (no Russian-name heuristics, no record load into the browser).
--   * all       → every row.
--   * own        → viewer created it / is the record / a user-relation field
--                  points at the viewer. Narrowed by the role's ownFieldIds.
--   * filter     → the role's scopeFilter conditions pass (pts_eval_conditions).
--   * department → the record's mapped «Отдел» ref intersects the viewer's
--                  departments (resolved via dds_settings.access.userDepartment).
-- Legal-entity scope stays separate (applied alongside in each query).
-- ---------------------------------------------------------------------------

-- Field ids on an entity that are relations/belongings to the system Users
-- entity — the candidate «own» fields (исполнитель, наблюдатель, …).
create or replace function public.dds_user_relation_fields(p_entity text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(f ->> 'id'), '[]'::jsonb)
  from public.entities e,
    lateral jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end) f
  where e.id = p_entity
    and (f ->> 'type') in ('relation', 'belonging')
    and (f ->> 'relationEntityId') = 'entity-system-users';
$$;

-- {scope, filter, ownFields} for one entity under a (non-admin) role's perms.
-- Missing entry → 'own' (mirrors entityScope()). p_all short-circuits to 'all'
-- for admins / "*"-entities / all-entities roles.
create or replace function public.dds_entity_scope(
  p_all boolean, p_perms jsonb, p_entity text
)
returns jsonb
language sql
immutable
as $$
  select case
    when p_all or p_entity is null then
      jsonb_build_object('scope', 'all', 'filter', null, 'ownFields', null)
    else coalesce((
      select jsonb_build_object(
        'scope', coalesce(e ->> 'scope', 'own'),
        'filter', case when (e ->> 'scope') = 'filter'
          then coalesce(e -> 'scopeFilter', '[]'::jsonb) else null end,
        'ownFields', case when coalesce(e ->> 'scope', 'own') = 'own'
          then e -> 'ownFieldIds' else null end)
      from jsonb_array_elements(
        case when jsonb_typeof(p_perms -> 'entities') = 'array'
          then p_perms -> 'entities' else '[]'::jsonb end) e
      where e ->> 'entityId' = p_entity
      limit 1
    ), jsonb_build_object('scope', 'own', 'filter', null, 'ownFields', null))
  end;
$$;

-- Whether one record is visible to the viewer under a resolved {scope, filter,
-- ownFields}. `p_user_rel_fields` is dds_user_relation_fields(entity); a null
-- `p_own_fields` means every such field counts, `[]` means none (createdBy /
-- self only). `p_dept_path` is this entity's department ref; `p_viewer_dept_ids`
-- the viewer's departments.
create or replace function public.dds_record_visible(
  p_scope text, p_filter jsonb, p_own_fields jsonb,
  p_entity text, p_values jsonb, p_record_id text,
  p_created_by text, p_auth_user_id text,
  p_viewer_user text, p_viewer_auth text, p_viewer_values jsonb,
  p_user_rel_fields jsonb, p_dept_path jsonb, p_viewer_dept_ids text[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_viewer_ids text[];
  v_allowed text[];
  v_fid text;
begin
  if p_scope = 'all' then return true; end if;

  if p_scope = 'filter' then
    return public.pts_eval_conditions(
      p_filter, p_values, p_viewer_values, p_viewer_user);
  end if;

  if p_scope = 'department' then
    if coalesce(cardinality(p_viewer_dept_ids), 0) = 0 then return false; end if;
    if p_dept_path is null or jsonb_typeof(p_dept_path) <> 'array'
       or jsonb_array_length(p_dept_path) = 0 then return false; end if;
    return public.pts_ids(
      public.pts_resolve_leaf(p_entity, p_values, p_dept_path)
    ) && p_viewer_dept_ids;
  end if;

  -- 'own' (also the default for an unmapped entity).
  v_viewer_ids := array(
    select x from unnest(array[p_viewer_user, p_viewer_auth]) x
    where x is not null and x <> '');
  if coalesce(cardinality(v_viewer_ids), 0) = 0 then return false; end if;

  if p_created_by is not null and p_created_by = any(v_viewer_ids) then
    return true;
  end if;
  if p_auth_user_id is not null and p_auth_user_id = any(v_viewer_ids) then
    return true;
  end if;
  if p_record_id is not null and p_viewer_user is not null
     and p_record_id = p_viewer_user then
    return true;
  end if;

  v_allowed := case when p_own_fields is null then null
    else public.pts_jsonb_text_array(p_own_fields) end;

  for v_fid in
    select value from jsonb_array_elements_text(
      coalesce(p_user_rel_fields, '[]'::jsonb))
  loop
    if v_allowed is not null and not (v_fid = any(v_allowed)) then continue; end if;
    if public.pts_ids(p_values ->> v_fid) && v_viewer_ids then return true; end if;
  end loop;

  return false;
end;
$$;

-- Resolve the viewer once: role permissions, whether they bypass ACL, legal and
-- department ids. `p_user_dept_path` is dds_settings.access.userDepartment (a
-- path on the Users entity). deptIds empty when unmapped. Supersedes
-- dds_viewer_legal_ids inside the slice functions (kept for back-compat).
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
  v_user text := nullif(p_viewer ->> 'userId', '');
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
    'deptIds', to_jsonb(v_dept)
  );
end;
$$;

-- Build the normalized planned-item array (receipts or outflows) from a planned
-- config block. All slots are path refs resolved against the planned entity.
-- `p_ctx` is dds_viewer_context(...) — the row is kept only when it passes both
-- the viewer's legal scope and the role's data-scope for the planned entity.
drop function if exists public.dds_planned_slice(jsonb);
drop function if exists public.dds_planned_slice(jsonb, text[]);
create or replace function public.dds_planned_slice(p_cfg jsonb, p_ctx jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity   text := nullif(p_cfg ->> 'entityId', '');
  v_date_p   jsonb := p_cfg #> '{date,path}';
  v_amount_p jsonb := p_cfg #> '{amount,path}';
  v_remain_p jsonb := p_cfg #> '{remaining,path}';
  v_wallet_p jsonb := p_cfg #> '{wallet,path}';
  v_legal_p  jsonb := p_cfg #> '{legalEntity,path}';
  v_art_p    jsonb := p_cfg #> '{article,path}';
  v_prj_p    jsonb := p_cfg #> '{project,path}';
  v_dept_p   jsonb := p_cfg #> '{department,path}';

  v_legal_ids text[] := public.pts_jsonb_text_array(p_ctx -> 'legalIds');
  v_dept_ids  text[] := public.pts_jsonb_text_array(p_ctx -> 'deptIds');
  v_vuser text := nullif(p_ctx ->> 'userId', '');
  v_vauth text := nullif(p_ctx ->> 'auth', '');
  v_vvals jsonb := p_ctx -> 'values';
  v_scope jsonb := public.dds_entity_scope(
    coalesce((p_ctx ->> 'allAccess')::boolean, false), p_ctx -> 'perms', v_entity);
  v_urf jsonb := public.dds_user_relation_fields(v_entity);
begin
  if v_entity is null
     or coalesce(jsonb_array_length(v_date_p), 0) = 0
     or coalesce(jsonb_array_length(v_amount_p), 0) = 0 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(row_obj) from (
      select jsonb_build_object(
        'id', er.id,
        'entry_date', public.dds_date_part(
          public.pts_resolve_leaf(v_entity, er.field_values, v_date_p)),
        'amount', abs(amt.amount),
        'remaining', case
          when rem.remaining is not null and rem.remaining >= 0 then rem.remaining
          else abs(amt.amount) end,
        'wallet_id', public.pts_first_id(
          public.pts_resolve_leaf(v_entity, er.field_values, v_wallet_p)),
        'legal_entity_id', public.pts_first_id(
          public.pts_resolve_leaf(v_entity, er.field_values, v_legal_p)),
        'category_id', public.pts_first_id(
          public.pts_resolve_leaf(v_entity, er.field_values, v_art_p)),
        'project_id', public.pts_first_id(
          public.pts_resolve_leaf(v_entity, er.field_values, v_prj_p)),
        'project_title', null
      ) as row_obj
      from public.entity_records er
      cross join lateral (
        select public.dds_num(
          public.pts_resolve_leaf(v_entity, er.field_values, v_amount_p)) as amount
      ) amt
      cross join lateral (
        select public.dds_num(
          public.pts_resolve_leaf(v_entity, er.field_values, v_remain_p)) as remaining
      ) rem
      where er.entity_id = v_entity
        and public.dds_date_part(
          public.pts_resolve_leaf(v_entity, er.field_values, v_date_p)) is not null
        and amt.amount is not null
        and amt.amount <> 0
        and (cardinality(v_legal_ids) = 0
             or public.pts_first_id(
               public.pts_resolve_leaf(v_entity, er.field_values, v_legal_p)) = any(v_legal_ids))
        and public.dds_record_visible(
              v_scope ->> 'scope', v_scope -> 'filter', v_scope -> 'ownFields',
              v_entity, er.field_values, er.id, er.created_by,
              er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
              v_urf, v_dept_p, v_dept_ids)
    ) rows
  ), '[]'::jsonb);
end;
$$;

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
  v_ops_mov_p    jsonb := v_ops #> '{movement,path}';
  v_ops_inc      text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_ops_exp      text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_ops_art_p    jsonb := v_ops #> '{article,path}';
  v_ops_wal_p    jsonb := v_ops #> '{wallet,path}';
  v_ops_leg_p    jsonb := v_ops #> '{legalEntity,path}';
  v_ops_prj_p    jsonb := v_ops #> '{project,path}';
  v_ops_wvat_p   jsonb := v_ops #> '{amountWithVat,path}';
  v_ops_novat_p  jsonb := v_ops #> '{amountWithoutVat,path}';
  v_ops_status_p jsonb := v_ops #> '{status,path}';
  v_ops_done     jsonb := coalesce(v_ops -> 'doneStatusOptions', '[]'::jsonb);

  v_art_entity   text := nullif(v_art ->> 'entityId', '');
  v_art_name_p   jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';
  v_art_mov_p    jsonb := v_art #> '{movement,path}';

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

  v_ops_scope jsonb := public.dds_entity_scope(v_all, v_perms, v_ops_entity);
  v_ops_urf jsonb := public.dds_user_relation_fields(v_ops_entity);
  v_ops_dept_p jsonb := v_ops #> '{department,path}';
  v_wal_scope jsonb := public.dds_entity_scope(v_all, v_perms, v_wal_entity);
  v_wal_urf jsonb := public.dds_user_relation_fields(v_wal_entity);
  v_wal_dept_p jsonb := v_wal #> '{department,path}';
begin
  -- Operations.
  if v_ops_entity is not null and coalesce(jsonb_array_length(v_ops_date_p), 0) > 0 then
    v_entries := coalesce((
      select jsonb_agg(row_obj) from (
        select jsonb_build_object(
          'id', er.id,
          'entry_date', public.dds_date_part(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)),
          'amount', abs(amt.amount),
          'legal_entity_id', public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_leg_p)),
          'wallet_id', public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_wal_p)),
          'category_id', public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_art_p)),
          'project_id', public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_prj_p)),
          'project_title', null,
          -- Entry movement, falling back to the article's movement when the
          -- operation itself leaves it unset (mirrors the old project).
          'movement', coalesce(
            public.dds_movement(
              public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_mov_p),
              v_ops_inc, v_ops_exp),
            public.dds_movement(
              public.pts_resolve_leaf(v_art_entity, art.field_values, v_art_mov_p),
              v_ops_inc, v_ops_exp)
          ),
          'is_done', case
            when coalesce(jsonb_array_length(v_ops_status_p), 0) = 0 then true
            when jsonb_array_length(v_ops_done) > 0 then
              public.pts_ids(
                public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_status_p))
                && public.pts_jsonb_text_array(v_ops_done)
            else nullif(btrim(coalesce(
              public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_status_p), '')), '') is not null
          end
        ) as row_obj
        from public.entity_records er
        cross join lateral (
          select coalesce(
            public.dds_num(public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_wvat_p)),
            public.dds_num(public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_novat_p))
          ) as amount
        ) amt
        left join public.entity_records art
          on art.entity_id = v_art_entity
          and art.id = public.pts_first_id(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_art_p))
        where er.entity_id = v_ops_entity
          and public.dds_date_part(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)) is not null
          and amt.amount is not null
          and amt.amount <> 0
          and (cardinality(v_legal_ids) = 0
               or public.pts_first_id(
                 public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_leg_p)) = any(v_legal_ids))
          and public.dds_record_visible(
                v_ops_scope ->> 'scope', v_ops_scope -> 'filter', v_ops_scope -> 'ownFields',
                v_ops_entity, er.field_values, er.id, er.created_by,
                er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
                v_ops_urf, v_ops_dept_p, v_dept_ids)
      ) rows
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
        'activity_type', null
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
    'plannedReceipts', public.dds_planned_slice(v_pr, v_ctx),
    'plannedOutflows', public.dds_planned_slice(v_po, v_ctx),
    'meta', jsonb_build_object(
      'hasOperations', v_ops_entity is not null,
      'hasArticles', v_art_entity is not null,
      'hasWallets', v_wal_entity is not null,
      'legalScoped', cardinality(v_legal_ids) > 0
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- OPIU (P&L / ОПиУ) report RPC.
--
-- Twin of dds_dashboard_slices on the SAME `dds_settings` config: replaces the
-- old client-side opiu/match.ts + adapt-sources.ts (records loaded into the
-- browser, fields matched by Russian name heuristics). Prepares the three source
-- arrays the pure P&L core (opiu/model/calculation.ts) consumes: acts (revenue),
-- entries (DDS cashflow), categories (ДДС articles). Reuses the operations +
-- articles blocks already mapped for DDS, plus the OPIU-only `operations.rbpMonths`
-- ref and `acts` block.
--
-- Differences from the DDS dashboard, matching the old OPIU adapter:
--   * Amounts are net-of-VAT FIRST (coalesce(withoutVat, withVat)) — a P&L uses
--     amounts without VAT, whereas DDS cashflow prefers the with-VAT cash amount.
--     Acts fall back to (withVat - vat) when a net amount is absent.
--   * Entries with an unclassifiable movement are dropped (the P&L has no use for
--     a line that is neither income nor expense).
--   * rbp_months spreads a deferred expense across N months downstream.
-- Movement classification reuses dds_movement (operation field, then the
-- article's movement as fallback) — more robust than the old name-substring
-- heuristic, and consistent with the DDS dashboard.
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
  v_ops_mov_p   jsonb := v_ops #> '{movement,path}';
  v_ops_inc     text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_ops_exp     text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_ops_art_p   jsonb := v_ops #> '{article,path}';
  v_ops_wvat_p  jsonb := v_ops #> '{amountWithVat,path}';
  v_ops_novat_p jsonb := v_ops #> '{amountWithoutVat,path}';
  v_ops_rbp_p   jsonb := v_ops #> '{rbpMonths,path}';
  v_ops_leg_p   jsonb := v_ops #> '{legalEntity,path}';

  -- Articles (categories) + the article's own movement (fallback classifier).
  v_art_entity   text := nullif(v_art ->> 'entityId', '');
  v_art_name_p   jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';
  v_art_mov_p    jsonb := v_art #> '{movement,path}';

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
  v_ops_scope jsonb := public.dds_entity_scope(v_all, v_perms, v_ops_entity);
  v_ops_urf jsonb := public.dds_user_relation_fields(v_ops_entity);
  v_ops_dept_p jsonb := v_ops #> '{department,path}';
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
  if v_ops_entity is not null and coalesce(jsonb_array_length(v_ops_date_p), 0) > 0 then
    v_entries := coalesce((
      select jsonb_agg(jsonb_build_object(
        'entry_date', e.entry_date,
        'category_id', e.category_id,
        'movement', e.movement,
        'amount', e.amount,
        'rbp_months', e.rbp_months
      ))
      from public.entity_records er
      cross join lateral (
        select public.pts_first_id(
          public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_art_p)) as category_id
      ) cat
      left join public.entity_records art
        on art.entity_id = v_art_entity
        and art.id = cat.category_id
      cross join lateral (
        select
          public.dds_date_part(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)) as entry_date,
          cat.category_id,
          -- Net-of-VAT first (P&L), unlike DDS cashflow which prefers with-VAT.
          coalesce(
            public.dds_num(public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_novat_p)),
            public.dds_num(public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_wvat_p))
          ) as amount,
          coalesce(
            public.dds_movement(
              public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_mov_p),
              v_ops_inc, v_ops_exp),
            public.dds_movement(
              public.pts_resolve_leaf(v_art_entity, art.field_values, v_art_mov_p),
              v_ops_inc, v_ops_exp)
          ) as movement,
          case
            when coalesce(jsonb_array_length(v_ops_rbp_p), 0) = 0 then null
            when public.dds_num(
              public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_rbp_p)) > 0
            then round(public.dds_num(
              public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_rbp_p)))
            else null
          end as rbp_months
      ) e
      where er.entity_id = v_ops_entity
        and e.entry_date is not null
        and e.amount is not null
        and e.amount <> 0
        and e.movement is not null
        and (cardinality(v_legal_ids) = 0
             or public.pts_first_id(
               public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_leg_p)) = any(v_legal_ids))
        and public.dds_record_visible(
              v_ops_scope ->> 'scope', v_ops_scope -> 'filter', v_ops_scope -> 'ownFields',
              v_ops_entity, er.field_values, er.id, er.created_by,
              er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
              v_ops_urf, v_ops_dept_p, v_dept_ids)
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

-- Admin health check: config refs (entities) that no longer exist in `entities`.
-- Returns [] when clean. Field/record deletions degrade gracefully in the RPCs
-- (null joins → null values), so only entity-level breakage is reported here;
-- dangling FIELD refs are surfaced client-side by findStaleDdsFieldRefs. Mirrors
-- timesheet_settings_validate.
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
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('path', r.path, 'ref', r.ref, 'kind', 'entity')
    order by r.path), '[]'::jsonb)
  from refs r, ent
  where r.ref is not null and r.ref <> '' and not (r.ref = any(ent.ids));
$$;

-- Grants. The dashboards are called via PostgREST RPC by authenticated users.
grant execute on function public.dds_num(text) to anon, authenticated, service_role;
grant execute on function public.dds_date_part(text) to anon, authenticated, service_role;
grant execute on function public.dds_movement(text, text, text) to anon, authenticated, service_role;
grant execute on function public.dds_viewer_legal_ids(jsonb) to anon, authenticated, service_role;
grant execute on function public.dds_user_relation_fields(text) to anon, authenticated, service_role;
grant execute on function public.dds_entity_scope(boolean, jsonb, text) to anon, authenticated, service_role;
grant execute on function public.dds_record_visible(text, jsonb, jsonb, text, jsonb, text, text, text, text, text, jsonb, jsonb, jsonb, text[]) to anon, authenticated, service_role;
grant execute on function public.dds_viewer_context(jsonb, jsonb) to anon, authenticated, service_role;
grant execute on function public.dds_planned_slice(jsonb, jsonb) to anon, authenticated, service_role;
grant execute on function public.dds_dashboard_slices(jsonb) to anon, authenticated, service_role;
grant execute on function public.opiu_report_slices(jsonb) to anon, authenticated, service_role;
grant execute on function public.dds_settings_validate() to anon, authenticated, service_role;
