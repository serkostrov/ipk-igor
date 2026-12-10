-- The order of the report's article rows follows the articles' «Сортировка»
-- field. The catalog brings every article's sort value (a number, `dds_num`
-- parsed — null when the slot is unmapped or the value is not a number), and
-- the client orders the tree by it: smaller first, the articles without a
-- value last, by name inside. Nothing else reads the catalog, and the client
-- re-sorts anyway, so the SQL `order by` stays by name.
--
-- The settings validator gains the `articles.sort` slot: when mapped, its
-- path must point at an existing field of the articles entity. The functions
-- are restated whole, as 20261209150000 restated the core ones; only
-- `create or replace`, so the grants of 20261207200000 and 20261129120000
-- stay as they are. They supersede the copies of `dds_report_catalogs` in
-- 20261207200000 and of `dds_settings_validate` in 20261209150000 — a change
-- to them goes here.

-- Reference data of the report: the wallets with their legal entities, the
-- legal entities of the filter, the articles with their tree, directions and
-- sort values, and the article activities in their catalog order. The
-- activities mapped in `articles.technicalActivityOptions` are marked: money
-- that only moves between own accounts, which the report leaves out.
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
  v_sort_p jsonb := v_art #> '{sort,path}';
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
          'sort', a.sort,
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
          public.dds_num(public.pts_resolve_leaf(
            v_art_entity, er.field_values, v_sort_p)) as sort,
          public.pts_ids(public.pts_resolve_leaf(
            v_art_entity, er.field_values, v_art #> '{movement,path}')) as movements
        from public.entity_records er
        where v_art_entity is not null and er.entity_id = v_art_entity
      ) a)
  );
end;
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
        ('articles', 'sort'),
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
