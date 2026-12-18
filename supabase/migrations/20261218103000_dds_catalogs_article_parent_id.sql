-- SCRUM-150: include `parentId` on article catalog options returned by
-- `dds_registry_catalogs` so the DDS register article filter can select/deselect
-- parent articles together with their descendants while `dds_registry_rows`
-- keeps exact article ID matching.

begin;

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

  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_ops_status_p jsonb := v_ops #> '{status,path}';
  v_ops_status_field text := case
    when public.dds_has_path(v_ops_status_p)
      then v_ops_status_p ->> (jsonb_array_length(v_ops_status_p) - 1)
    else null end;
  -- The entity the operations' counterparty relation points at, with its
  -- name field — the same resolution dds_relation_options makes.
  v_cpty_target text := case
    when public.dds_has_path(v_ops #> '{counterparty,path}') then
      public.pts_field_def(v_ops_entity,
        public.dds_leaf_key(v_ops #> '{counterparty,path}'))
        ->> 'relationEntityId'
  end;
  v_cpty_name_field text := public.pts_name_field(v_cpty_target);
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_art_name_p jsonb := v_art #> '{name,path}';
  v_art_parent_p jsonb := v_art #> '{parent,path}';
  v_art_parent_name_p jsonb := case
    when public.dds_has_path(v_art_parent_p)
      then v_art_parent_p || v_art_name_p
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
  v_counterparties jsonb := '[]'::jsonb;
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
          'id', x.id, 'name', x.name, 'parentId', x.parent_id,
          'parentName', x.parent_name, 'isTransfer', x.is_transfer)
          order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(coalesce(
            public.pts_resolve_leaf(v_art_entity, er.field_values, v_art_name_p), '')), ''),
            'Без названия') as name,
          case
            when public.dds_has_path(v_art_parent_p) then
              public.pts_first_id(public.pts_resolve_leaf(
                v_art_entity, er.field_values, v_art_parent_p))
            else null end as parent_id,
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

  if v_cpty_target is not null and v_cpty_name_field is not null
     and public.dds_entity_allowed(v_ctx, v_cpty_target, 'read') then
    v_counterparties := (
      select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name)
                                order by x.name, x.id), '[]'::jsonb)
      from (
        select er.id,
          coalesce(nullif(btrim(er.field_values ->> v_cpty_name_field), ''),
            'Без названия') as name
        from public.entity_records er
        where er.entity_id = v_cpty_target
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
    'counterparties', v_counterparties,
    'safes', v_safes,
    'statuses', v_statuses
  );
end;
$$;

notify pgrst, 'reload schema';

commit;
