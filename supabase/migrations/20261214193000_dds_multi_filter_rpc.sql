-- Multi-select filters for DDS register, wallet balances, DDS report and OPIU
-- (SCRUM-126).
--
-- Every filter RPC stays backwards-compatible with the old scalar keys
-- (`walletId`, `legalId`, `articleId`, ...) and also accepts array keys
-- (`walletIds`, `legalIds`, `articleIds`, `projectIds`, `movements`,
-- `statusIds`, `safeIds`, `counterpartyIds`).
--
-- `opiu_report_slices` additionally returns `legal_entity_id` on acts and
-- entries plus the viewer's `legalEntities` catalog so OPIU can filter by
-- multiple legal entities client-side without extra round-trips.

-- ============================================================================
-- Helpers
-- ============================================================================

-- Resolve a multi-select filter slot from `p_filter`: prefers the non-empty
-- JSON string array under `p_array_key`, falling back to a single scalar
-- string under `p_single_key`. Returns an empty array when unconstrained.
create or replace function public.dds_filter_ids(
  p_filter jsonb,
  p_array_key text,
  p_single_key text
)
returns text[]
language sql
immutable
as $$
  select case
    when jsonb_typeof(coalesce(p_filter, '{}'::jsonb) -> p_array_key) = 'array' then
      coalesce(
        (select array(
          select distinct nullif(btrim(v), '')
          from jsonb_array_elements_text(p_filter -> p_array_key) as t(v)
          where nullif(btrim(v), '') is not null
        )),
        array[]::text[]
      )
    when nullif(btrim(coalesce(p_filter ->> p_single_key, '')), '') is not null then
      array[btrim(p_filter ->> p_single_key)]
    else array[]::text[]
  end
$$;

-- Wallets visible to the viewer with the starting balance of every part,
-- narrowed by arrays of wallet ids and/or legal-entity ids (empty = all).
create or replace function public.dds_wallet_parts_filter(
  p_viewer jsonb default '{}'::jsonb,
  p_wallets text[] default array[]::text[],
  p_legals text[] default array[]::text[]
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
    where (coalesce(cardinality(p_wallets), 0) = 0 or vw.id = any(p_wallets))
      and (coalesce(cardinality(p_legals), 0) = 0 or public.pts_first_id(
        public.pts_resolve_leaf(cfg.entity_id, er.field_values, cfg.leg_p)) = any(p_legals))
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

-- Safes of the wallets visible to the viewer, narrowed by arrays of wallet ids
-- and/or legal-entity ids.
create or replace function public.dds_safes_filter(
  p_viewer jsonb default '{}'::jsonb,
  p_wallets text[] default array[]::text[],
  p_legals text[] default array[]::text[]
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
  where public.dds_shown_safes(public.dds_viewer_context(p_viewer, null))
    and s.wallet_id in (
      select wp.wallet_id
      from public.dds_wallet_parts_filter(p_viewer, p_wallets, p_legals) wp)
  order by s.name, s.id
$$;

-- ============================================================================
-- DDS register rows (multi-select filters)
-- ============================================================================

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
  v_ops_name_field text := public.pts_name_field(v_ops_entity);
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
  v_ops_ver_p jsonb := v_ops #> '{verified,path}';
  v_ops_rbp_p jsonb := v_ops #> '{rbpMonths,path}';
  v_ops_arch_key text := public.dds_leaf_key(v_ops #> '{archived,path}');
  v_ops_safe_p jsonb := v_ops #> '{safe,path}';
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

  v_ctx jsonb := public.dds_viewer_context(
    p_viewer, v_config #> '{access,userDepartment,path}');
  v_vuser text := nullif(v_ctx ->> 'userId', '');
  v_vauth text := nullif(v_ctx ->> 'auth', '');
  v_vvals jsonb := v_ctx -> 'values';
  v_legal_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'legalIds');
  v_dept_ids text[] := public.pts_jsonb_text_array(v_ctx -> 'deptIds');
  v_ops_scope jsonb := public.dds_entity_scope(
    coalesce((v_ctx ->> 'allAccess')::boolean, false), v_ctx -> 'perms', v_ops_entity);
  v_level int := nullif(v_ctx ->> 'ddsLevel', '')::int;
  v_no_safes boolean := not public.dds_shown_safes(v_ctx);
  v_ops_urf jsonb := public.dds_user_relation_fields(v_ops_entity);
  v_ops_dept_p jsonb := v_ops #> '{department,path}';

  v_wallet_ids text[] := coalesce(
    (select array(select w.id from public.dds_visible_wallets(v_ctx) w)),
    array[]::text[]);

  -- Display filters: array keys preferred, scalar keys kept as fallback.
  f_from text := nullif(p_filter ->> 'dateFrom', '');
  f_to text := nullif(p_filter ->> 'dateTo', '');
  f_wallets text[] := public.dds_filter_ids(p_filter, 'walletIds', 'walletId');
  f_articles text[] := public.dds_filter_ids(p_filter, 'articleIds', 'articleId');
  f_legals text[] := public.dds_filter_ids(p_filter, 'legalIds', 'legalId');
  f_projects text[] := public.dds_filter_ids(p_filter, 'projectIds', 'projectId');
  f_movs text[] := public.dds_filter_ids(p_filter, 'movements', 'movement');
  f_statuses text[] := public.dds_filter_ids(p_filter, 'statusIds', 'statusId');
  f_safes text[] := public.dds_filter_ids(p_filter, 'safeIds', 'safeId');
  f_counterparties text[] := public.dds_filter_ids(p_filter, 'counterpartyIds', 'counterpartyId');
  f_wvat_from numeric := public.dds_num(p_filter ->> 'amountWithVatFrom');
  f_wvat_to numeric := public.dds_num(p_filter ->> 'amountWithVatTo');
  f_archived boolean := coalesce((p_filter ->> 'includeArchived')::boolean, false);
  f_sources boolean := coalesce(
    (p_filter ->> 'includeReplacedSources')::boolean, false);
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
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_cpty_p)) as counterparty_id,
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
      nullif(btrim(coalesce(er.field_values ->> v_ops_name_field, '')), '') as name,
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
  visible as materialized (
    select l.*
    from with_pair l
    where (v_level is null or l.op_level <= v_level)
      and (
        v_wal_entity is null
        or l.wallet_id is null
        or l.wallet_id = any(v_wallet_ids)
      )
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
  replaced as (
    with recursive effective as (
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
  chain as materialized (
    select distinct on (id) id, ancestor as root_id
    from ancestry
    order by id, depth desc
  ),
  with_versions as materialized (
    select distinct a.ancestor as op_id
    from ancestry a
    join ops o on o.op_id = a.id
    where not o.is_archived
  ),
  split_parts as materialized (
    select l.source_record_id, count(*) as total
    from public.dds_operation_links l
    where l.kind = 'split'
    group by l.source_record_id
  ),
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
      'safeId', case when v_no_safes then null else s.safe_id end,
      'safeName', case when v_no_safes then null else s.safe_name end,
      'counterpartyId', s.counterparty_id,
      'counterpartyName', s.counterparty_name,
      'name', s.name,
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
      'isVerified', coalesce(origin.is_verified, s.is_verified),
      'isInternalTransfer', s.is_transfer,
      'isArchived', s.is_archived,
      'transferId', s.transfer_id,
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
      'isReplaced', s.replaced,
      'isSplitSource', s.replaced and s.standing_kind = 'split',
      'isCorrected', s.replaced and s.standing_kind = 'correction',
      'correctionId',
        case when s.standing_kind = 'correction' then s.standing_id end,
      'replacementLevel', s.replacement_level,
      'splitParts', sp.total,
      'isCorrection', s.correction_source_id is not null,
      'correctionOf', s.correction_source_id,
      'rootId', coalesce(ch.root_id, s.op_id),
      'level', s.op_level,
      'chainLevel', gl.chain_level,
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
    and (cardinality(f_wallets) = 0 or s.wallet_id = any(f_wallets))
    and (cardinality(f_articles) = 0 or s.article_id = any(f_articles)
         or s.article_parent_id = any(f_articles))
    and (cardinality(f_legals) = 0 or s.legal_id = any(f_legals))
    and (cardinality(f_projects) = 0 or s.project_id = any(f_projects))
    and (cardinality(f_movs) = 0 or s.movement = any(f_movs))
    and (cardinality(f_statuses) = 0 or s.status_id = any(f_statuses))
    and (cardinality(f_safes) = 0 or s.safe_id = any(f_safes))
    and (cardinality(f_counterparties) = 0 or s.counterparty_id = any(f_counterparties))
    and (f_wvat_from is null or s.wvat >= f_wvat_from)
    and (f_wvat_to is null or s.wvat <= f_wvat_to)
    and (f_search is null or
      concat_ws(' ', s.name, s.article_name, s.article_parent_name,
        s.counterparty_name, s.wallet_name, s.safe_name, s.legal_name,
        s.wvat::text, s.novat::text)
      ilike f_search);
end;
$$;

-- ============================================================================
-- Wallet & safe period balances (multi-select walletIds / legalIds)
-- ============================================================================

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
  with flt as (
    select
      public.dds_filter_ids(p_filter, 'walletIds', 'walletId') as wallets,
      public.dds_filter_ids(p_filter, 'legalIds', 'legalId') as legals
  ),
  per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
    where nullif(per ->> 'from', '') is not null
      and nullif(per ->> 'to', '') is not null
  ),
  post as materialized (
    select pp.*
    from flt
    cross join lateral public.dds_balance_postings(
      p_viewer,
      jsonb_build_object(
        'walletIds', to_jsonb(flt.wallets),
        'legalIds', to_jsonb(flt.legals)
      )
    ) pp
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
  daily as (
    select pp.wallet_id, pp.wallet_part, pp.entry_date, sum(pp.signed_amt) as signed
    from post pp
    group by pp.wallet_id, pp.wallet_part, pp.entry_date
  ),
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
  from flt
  cross join lateral public.dds_wallet_parts_filter(
    p_viewer, flt.wallets, flt.legals) wp
  cross join per
  left join moved m
    on m.wallet_id = wp.wallet_id and m.wallet_part = wp.part and m.idx = per.idx
  left join before b
    on b.wallet_id = wp.wallet_id and b.wallet_part = wp.part and b.idx = per.idx
$$;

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
  with flt as (
    select
      public.dds_filter_ids(p_filter, 'walletIds', 'walletId') as wallets,
      public.dds_filter_ids(p_filter, 'legalIds', 'legalId') as legals
  ),
  per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  bounds as (
    select min(p_from) as v_from, max(p_to) as v_to, count(*) as n from per
  ),
  post as materialized (
    select pp.*
    from flt
    cross join lateral public.dds_balance_postings(
      p_viewer,
      jsonb_build_object(
        'walletIds', to_jsonb(flt.wallets),
        'legalIds', to_jsonb(flt.legals)
      )
    ) pp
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
  from flt
  cross join lateral public.dds_safes_filter(p_viewer, flt.wallets, flt.legals) s
  cross join per
  left join moved m
    on m.wallet_id = s.wallet_id and m.safe_id = s.safe_id and m.idx = per.idx
  left join before b
    on b.wallet_id = s.wallet_id and b.safe_id = s.safe_id
  where (select n from bounds) > 0
  order by s.wallet_id, s.safe_name, s.safe_id, per.idx
$$;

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
  f_wallets text[] := public.dds_filter_ids(p_filter, 'walletIds', 'walletId');
  f_legals text[] := public.dds_filter_ids(p_filter, 'legalIds', 'legalId');
  v_from text := case
    when coalesce(p_from, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_from end;
  v_to text := case
    when coalesce(p_to, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_to end;
  v_periods jsonb := jsonb_build_array(jsonb_build_object(
    'from', coalesce(v_from, '0001-01-01'),
    'to', coalesce(v_to, '9999-12-31')));
  v_base_filter jsonb := jsonb_build_object(
    'walletIds', to_jsonb(f_wallets),
    'legalIds', to_jsonb(f_legals));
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
-- DDS report (multi-select walletIds / legalIds)
-- ============================================================================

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
  f_wallets text[] := public.dds_filter_ids(v_filter, 'walletIds', 'walletId');
  f_legals text[] := public.dds_filter_ids(v_filter, 'legalIds', 'legalId');
  v_base_filter jsonb := jsonb_build_object(
    'walletIds', to_jsonb(f_wallets),
    'legalIds', to_jsonb(f_legals));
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
        select op_id, case when movement = 'Поступление' then 1 else -1 end as sgn
        from ops
        where movement is not null
        group by op_id, movement
      ) s)
  )
  into v_turnover;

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
  wallet_ops as (
    select w.wallet_id, per.idx,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.op_id is not null), '[]'::jsonb) as ids
    from (
      select distinct wallet_id
      from public.dds_wallet_parts_filter(p_viewer, f_wallets, f_legals)
    ) w
    cross join per
    left join post pp
      on pp.wallet_id = w.wallet_id
      and pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by w.wallet_id, per.idx
  ),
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
    from public.dds_wallet_parts_filter(p_viewer, f_wallets, f_legals)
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
-- OPIU slices (expose legal_entity_id + legalEntities catalog for multi-select)
-- ============================================================================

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

  v_ops_entity  text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p  jsonb := v_ops #> '{date,path}';

  v_art_entity   text := nullif(v_art ->> 'entityId', '');
  v_art_name_p   jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';

  v_act_entity  text := nullif(v_act ->> 'entityId', '');
  v_act_date_p  jsonb := v_act #> '{date,path}';
  v_act_novat_p jsonb := v_act #> '{amountWithoutVat,path}';
  v_act_wvat_p  jsonb := v_act #> '{amountWithVat,path}';
  v_act_vat_p   jsonb := v_act #> '{vat,path}';
  v_act_leg_p   jsonb := v_act #> '{legalEntity,path}';

  v_acts jsonb := '[]'::jsonb;
  v_entries jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;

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
  if v_act_entity is not null and coalesce(jsonb_array_length(v_act_date_p), 0) > 0 then
    v_acts := coalesce((
      select jsonb_agg(jsonb_build_object(
        'act_date', a.act_date,
        'amount_without_vat', a.amount,
        'legal_entity_id', a.legal_entity_id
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
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_vat_p)), 0) as gross,
          public.pts_first_id(
            public.pts_resolve_leaf(v_act_entity, er.field_values, v_act_leg_p)) as legal_entity_id
      ) raw
      cross join lateral (
        select raw.act_date,
          case when raw.net is not null then raw.net else raw.gross end as amount,
          raw.legal_entity_id
      ) a
      where er.entity_id = v_act_entity
        and a.act_date is not null
        and (raw.net is not null or a.amount <> 0)
        and (cardinality(v_legal_ids) = 0 or a.legal_entity_id = any(v_legal_ids))
        and public.dds_record_visible(
              v_act_scope ->> 'scope', v_act_scope -> 'filter', v_act_scope -> 'ownFields',
              v_act_entity, er.field_values, er.id, er.created_by,
              er.auth_user_id::text, v_vuser, v_vauth, v_vvals,
              v_act_urf, v_act_dept_p, v_dept_ids)
    ), '[]'::jsonb);
  end if;

  if v_ops_entity is not null and coalesce(jsonb_array_length(v_ops_date_p), 0) > 0 then
    v_entries := coalesce((
      select jsonb_agg(jsonb_build_object(
        'entry_date', r.entry_date,
        'category_id', r.row_obj ->> 'articleId',
        'movement', r.movement,
        'amount', amt.amount,
        'rbp_months', case
          when (r.row_obj ->> 'rbpMonths') is null then null
          when (r.row_obj ->> 'rbpMonths')::numeric > 0
          then round((r.row_obj ->> 'rbpMonths')::numeric)
          else null end,
        'legal_entity_id', r.row_obj ->> 'legalEntityId'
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
    'legalEntities',
      coalesce(public.dds_registry_catalogs(p_viewer) -> 'legalEntities', '[]'::jsonb),
    'meta', jsonb_build_object(
      'hasActs', v_act_entity is not null,
      'hasOperations', v_ops_entity is not null,
      'hasArticles', v_art_entity is not null,
      'legalScoped', cardinality(v_legal_ids) > 0
    )
  );
end;
$$;

grant execute on function public.dds_filter_ids(jsonb, text, text)
  to anon, authenticated, service_role;
grant execute on function public.dds_wallet_parts_filter(jsonb, text[], text[])
  to anon, authenticated, service_role;
grant execute on function public.dds_safes_filter(jsonb, text[], text[])
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';
