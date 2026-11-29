-- A1: de-hardcode the DDS receipt-breakdown kinds + internal-transfer exclusion.
-- Replaces the client-side name guessing (classifyCategoryName /
-- isInternalTransferCategory) with an explicit article-record -> kind mapping
-- stored in dds_settings (articles.kinds). The base function definitions live in
-- 20261129120000_dds_dashboard_rpc.sql, which is already merged/applied and must
-- stay immutable, so this migration create-or-replaces the two affected fns:
--   * dds_dashboard_slices  — emits category.kind + is_internal_transfer
--   * dds_settings_validate — also flags deleted article-kind RECORD refs
-- Idempotent (create or replace); grants are preserved across replacement.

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
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('path', i.path, 'ref', i.ref, 'kind', i.kind)
    order by i.path), '[]'::jsonb)
  from (
    select * from entity_issues
    union all
    select * from record_issues
  ) i;
$$;
