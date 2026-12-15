-- The record number of a DDS operation («ДС00001») in the register.
--
-- 20261215100000_entity_record_numbering numbers the operations; the number
-- is the platform's own field like «Название» (no dds_settings slot): its
-- field comes from entity_record_numbering. A register row now brings
-- `number`, the free-text search runs over it too, and dds_registry_columns
-- tells the client the column exists (`number`) only when the operations are
-- numbered.
--
-- Both functions are restated whole from their latest versions
-- (dds_registry_rows of 20261214193000, dds_registry_columns of
-- 20261209150000); only `create or replace`, so their grants stay. The page,
-- the export, the balances and the report read dds_registry_rows and pick the
-- new key up as is. A change to them goes here.
--
-- Needs entity_record_numbering (20261215100000). One transaction: without
-- that table dds_registry_columns fails to create, and nothing is replaced —
-- the register never runs with a half-applied pair of functions.

begin;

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
  -- The record number (entity_record_numbering); null when not numbered.
  v_ops_number_field text := (
    select n.field_id from public.entity_record_numbering n
    where n.entity_id = v_ops_entity);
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
      nullif(btrim(coalesce(er.field_values ->> v_ops_number_field, '')), '') as record_number,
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
    )
    -- A function takes at most 100 arguments and the object above holds
    -- 49 pairs: further keys go in a second object.
    || jsonb_build_object('number', s.record_number),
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
      concat_ws(' ', s.record_number, s.name, s.article_name, s.article_parent_name,
        s.counterparty_name, s.wallet_name, s.safe_name, s.legal_name,
        s.wvat::text, s.novat::text)
      ilike f_search);
end;
$$;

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
    -- The operations are numbered (20261215100000_entity_record_numbering).
    'number', exists (
      select 1 from public.entity_record_numbering n
      where n.entity_id = nullif(v_config #>> '{operations,entityId}', '')),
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

commit;
