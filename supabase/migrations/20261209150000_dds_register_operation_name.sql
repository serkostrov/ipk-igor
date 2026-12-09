-- The title of an operation in the register, instead of the «Назначение» slot.
--
-- The register of 20261207200000 carried the payment purpose
-- (`operations.purpose`) as the journal of the old project did. There the
-- purpose was the only free text of an operation; here every record already
-- has its «Название», and a second text field for the same thing only
-- duplicates it. The slot is gone from the settings: a row now brings `name`
-- — the name field of its record, the platform's own field, with no slot
-- behind it — and the free-text search runs over the name. The parent article
-- (`articleParentName`) stays in the row for the comparison of versions and
-- the search; it is no longer a column of its own, so `parentArticle` leaves
-- dds_registry_columns as well.
--
-- The three functions are restated whole, as 20261129140000 restated the
-- dashboard ones; only `create or replace`, so the grants of
-- 20261207200000 and 20261129120000 stay as they are. They supersede the
-- copies in 20261207200000 — a change to them goes here.
--
-- A stored `operations.purpose` left in dds_settings is ignored everywhere.

-- ============================================================================
-- Core
-- ============================================================================

-- Every operation the viewer may see, scoped + filtered, with display values
-- resolved. Typed columns beside `row_obj` let totals and balances aggregate
-- over this same set, so page, export and balances cannot diverge.
--
-- `family_id` + `family_position` keep the legs of a transfer and the parts
-- of a split next to each other in date order.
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
  -- The title of an operation: the name field of its record — the
  -- platform's own field, no settings slot behind it.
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
      concat_ws(' ', s.name, s.article_name, s.article_parent_name,
        s.counterparty_name, s.wallet_name, s.safe_name, s.legal_name,
        s.wvat::text, s.novat::text)
      ilike f_search);
end;
$$;

-- Which optional register columns have a mapped slot behind them, and which
-- linked-operation features the settings make possible.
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
    'project', public.dds_has_path(v_config #> '{operations,project,path}'),
    'activity', public.dds_has_path(v_config #> '{articles,activity,path}'),
    'rbpMonths', public.dds_has_path(v_config #> '{operations,rbpMonths,path}'),
    'verified', public.dds_has_path(v_config #> '{operations,verified,path}'),
    'status', public.dds_has_path(v_config #> '{operations,status,path}'),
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
        ('operations', 'counterparty'),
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
