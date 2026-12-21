-- C-08: entity/field bindings of the TKP and department-calculation modules,
-- resolved from `entities.definition` by the same name rules as the client.
-- Module SQL (C-05, C-06) reads ids from these helpers instead of literal
-- `entity-…` / `field-…` ids, so it works on any stand (TEST and PROD ids differ).
--
-- Entities come from the kernel's `er_system_entities()` (tkpAnalysis,
-- deptCalculations, departments). Field rules mirror
-- src/entities/entity/lib/hardcode-tkp-gip.ts:
--   - findTkpAnalysisStageField           → tkp.stageFieldId
--   - findTkpGipUserField                 → tkp.gipUserFieldId
--   - findTkpLeadRelationField            → tkp.leadFieldId (kernel er_tkp_lead_relation_field)
--   - findDeptCalculationsGroupsField     → deptcalc.groupsFieldId
--   - findDeptCalculationUserFields       → deptcalc.managerFieldId / performerFieldId
--   - findDeptCalculationParentLinkFields → deptcalc.parentLinkFieldIds (parent = «Разбор ТКП»)
-- Parity test: src/entities/entity/lib/module-bindings.sql.test.ts.

-- Stored field behind a chain of lookups (resolveEntityFieldSource, field-value.ts).
-- Returns { entityId, field } or null when the chain breaks or is deeper than 4.
create or replace function public.module_field_source(p_entity_id text, p_field jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_id text := p_entity_id;
  v_field jsonb := p_field;
  v_target jsonb;
  v_depth int;
begin
  for v_depth in 0..3 loop
    if coalesce(v_field ->> 'type', '') <> 'lookup' then
      return jsonb_build_object('entityId', v_entity_id, 'field', v_field);
    end if;
    v_target := public.er_lookup_target(v_entity_id, v_field);
    if v_target is null then
      return null;
    end if;
    v_entity_id := v_target ->> 'entityId';
    v_field := v_target -> 'field';
  end loop;
  if coalesce(v_field ->> 'type', '') = 'lookup' then
    return null;
  end if;
  return jsonb_build_object('entityId', v_entity_id, 'field', v_field);
end;
$$;

-- { entityId, stageFieldId, gipUserFieldId, leadFieldId } of «Разбор ТКП»; nulls when absent.
create or replace function public.tkp_resolve_bindings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_gip_keys constant text[] := array['ГИП', 'Гип'];
  v_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_def jsonb;
  v_kanban jsonb;
  v_stage jsonb;
  v_gip jsonb;
  v_source jsonb;
  v_field jsonb;
begin
  if v_entity_id is null then
    return jsonb_build_object(
      'entityId', null,
      'stageFieldId', null,
      'gipUserFieldId', null,
      'leadFieldId', null
    );
  end if;
  v_def := public.er_entity_def(v_entity_id);

  -- Stage: the kanban list field, else the first list named «Стадия».
  v_kanban := public.er_field_def(
    v_def,
    nullif(btrim(coalesce(v_def ->> 'kanbanFieldId', '')), '')
  );
  if v_kanban ->> 'type' = 'list' then
    v_stage := v_kanban;
  else
    select f into v_stage
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' = 'list'
      and public.er_norm_name_e(public.er_field_display_name(f)) = 'стадия'
    order by n
    limit 1;
  end if;

  -- ГИП: Users relation named «ГИП», else any relation named «ГИП»,
  -- else a lookup named «ГИП» whose stored source is a relation.
  select f into v_gip
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where public.er_field_relation_target(f) = 'entity-system-users'
    and public.er_field_name_matches_ru(f, v_gip_keys)
  order by n
  limit 1;

  if v_gip is null then
    select f into v_gip
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' in ('relation', 'belonging')
      and public.er_field_name_matches_ru(f, v_gip_keys)
    order by n
    limit 1;
  end if;

  if v_gip is null then
    for v_field in
      select f
      from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
      where f ->> 'type' = 'lookup'
        and public.er_field_name_matches_ru(f, v_gip_keys)
      order by n
    loop
      v_source := public.module_field_source(v_entity_id, v_field);
      if v_source -> 'field' ->> 'type' in ('relation', 'belonging') then
        v_gip := v_field;
        exit;
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'entityId', v_entity_id,
    'stageFieldId', v_stage ->> 'id',
    'gipUserFieldId', v_gip ->> 'id',
    'leadFieldId', public.er_tkp_lead_relation_field(v_def) ->> 'id'
  );
end;
$$;

-- { entityId, tkpEntityId, departmentsEntityId, groupsFieldId, managerFieldId,
--   performerFieldId, parentLinkFieldIds } of «Расчёт отдела»; nulls / [] when absent.
create or replace function public.deptcalc_resolve_bindings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_manager_keys constant text[] := array['Руководитель', 'Руководители'];
  v_performer_keys constant text[] := array['Исполнитель', 'Исполнители'];
  v_system jsonb := public.er_system_entities();
  v_entity_id text := v_system ->> 'deptCalculations';
  v_tkp_id text := v_system ->> 'tkpAnalysis';
  v_def jsonb;
  v_own_parent_id text;
  v_parent_id text;
  v_owned_link_id text;
  v_groups_id text;
  v_manager_id text;
  v_performer_id text;
  v_link_ids text[];
begin
  if v_entity_id is null then
    return jsonb_build_object(
      'entityId', null,
      'tkpEntityId', v_tkp_id,
      'departmentsEntityId', v_system ->> 'departments',
      'groupsFieldId', null,
      'managerFieldId', null,
      'performerFieldId', null,
      'parentLinkFieldIds', '[]'::jsonb
    );
  end if;
  v_def := public.er_entity_def(v_entity_id);

  -- «Стадия/отделы»: the first relationGroups field with configured levels.
  select f ->> 'id' into v_groups_id
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where f ->> 'type' = 'relationGroups'
    and jsonb_typeof(f -> 'relationGroups' -> 'levels') = 'array'
    and jsonb_array_length(f -> 'relationGroups' -> 'levels') > 0
  order by n
  limit 1;

  -- Руководитель / исполнитель: first Users relation matching each name.
  select f ->> 'id' into v_manager_id
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where public.er_field_relation_target(f) = 'entity-system-users'
    and public.er_field_name_matches_ru(f, v_manager_keys)
  order by n
  limit 1;

  select f ->> 'id' into v_performer_id
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where public.er_field_relation_target(f) = 'entity-system-users'
    and public.er_field_name_matches_ru(f, v_performer_keys)
  order by n
  limit 1;

  -- Links to the parent «Разбор ТКП»: the owned parent link, any belonging,
  -- or a relation to the parent entity (TKP, else the definition's parent).
  v_own_parent_id := nullif(btrim(coalesce(v_def ->> 'parentEntityId', '')), '');
  v_parent_id := coalesce(nullif(btrim(coalesce(v_tkp_id, '')), ''), v_own_parent_id);

  if v_own_parent_id is not null then
    select f ->> 'id' into v_owned_link_id
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' = 'relation'
      and public.er_field_relation_target(f) = v_own_parent_id
    order by n
    limit 1;
  end if;

  select coalesce(array_agg(f ->> 'id' order by n), array[]::text[]) into v_link_ids
  from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
  where public.er_field_relation_target(f) is not null
    and (
      f ->> 'id' = v_owned_link_id
      or f ->> 'type' = 'belonging'
      or public.er_field_relation_target(f) = v_parent_id
    );

  return jsonb_build_object(
    'entityId', v_entity_id,
    'tkpEntityId', v_tkp_id,
    'departmentsEntityId', v_system ->> 'departments',
    'groupsFieldId', v_groups_id,
    'managerFieldId', v_manager_id,
    'performerFieldId', v_performer_id,
    'parentLinkFieldIds', to_jsonb(v_link_ids)
  );
end;
$$;

-- Helpers for module SQL: signed-in users only (ids of fields, no record data).
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.module_field_source(text, jsonb)',
    'public.tkp_resolve_bindings()',
    'public.deptcalc_resolve_bindings()'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end $$;
