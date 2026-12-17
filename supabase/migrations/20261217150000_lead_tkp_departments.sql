-- Лид: технические поля отделов из разбора ТКП
-- (снимок «Стадия/отделы», который ГИП заполнил на шаге выбора отделов).
-- 1) relationGroups «Стадия/отделы» — то же дерево, что в задании.
-- 2) multi-relation «Отделы для расчёта» — уникальные отделы (фильтры/списки).
-- Конфиг уровней копируется с поля «Стадия/отделы» на «Разбор ТКП».

do $$
declare
  lead_entity constant text := 'entity-92b11740-64de-40bc-9687-3194f33fdba0';
  tkp_entity constant text := 'entity-33de9416-88f2-4360-9f96-9c71d0886fbc';
  dept_entity constant text := 'entity-8e7a618c-64f8-4385-a8d7-302e29161701';
  lead_stage_depts constant text := 'field-lead-tkp-stage-departments';
  lead_departments constant text := 'field-lead-tkp-departments';

  lead_def jsonb;
  tkp_def jsonb;
  next_def jsonb;
  next_version int;
  lead_fields jsonb := '[]'::jsonb;
  tkp_groups jsonb;
  stages_entity_id text;
  dept_display_ids jsonb := '[]'::jsonb;
begin
  select definition into lead_def
  from public.entities
  where id = lead_entity
  for update;

  if lead_def is null then
    return;
  end if;

  -- Already applied (stage tree field present).
  if exists (
    select 1
    from jsonb_array_elements(lead_def->'fields') f
    where f->>'id' = lead_stage_depts
  ) then
    return;
  end if;

  select definition into tkp_def
  from public.entities
  where id = tkp_entity;

  -- Prefer the live «Стадия/отделы» levels from Разбор ТКП.
  select f->'relationGroups'
  into tkp_groups
  from jsonb_array_elements(coalesce(tkp_def->'fields', '[]'::jsonb)) f
  where f->>'type' = 'relationGroups'
    and (
      f->>'id' = 'field-tkp-stage-departments-seed'
      or lower(replace(coalesce(f->>'name', ''), 'ё', 'е')) like '%стадия%отдел%'
    )
  order by case when f->>'id' = 'field-tkp-stage-departments-seed' then 0 else 1 end
  limit 1;

  if tkp_groups is not null
     and jsonb_typeof(tkp_groups->'levels') = 'array'
     and jsonb_array_length(tkp_groups->'levels') >= 2 then
    stages_entity_id := nullif(
      btrim(tkp_groups->'levels'->0->'source'->>'entityId'),
      ''
    );
    dept_display_ids := coalesce(
      tkp_groups->'levels'->1->'displayFieldIds',
      '[]'::jsonb
    );
  end if;

  -- Fallback if TKP field is missing (seed ids).
  if stages_entity_id is null then
    stages_entity_id := 'entity-project-stages-seed';
  end if;
  if tkp_groups is null
     or jsonb_typeof(tkp_groups->'levels') is distinct from 'array'
     or jsonb_array_length(coalesce(tkp_groups->'levels', '[]'::jsonb)) < 2 then
    tkp_groups := jsonb_build_object(
      'levels', jsonb_build_array(
        jsonb_build_object(
          'id', 'rgl-lead-stages',
          'source', jsonb_build_object(
            'kind', 'entity',
            'entityId', stages_entity_id,
            'limitFieldId', null
          ),
          'displayFieldIds', '[]'::jsonb,
          'defaultIds', '[]'::jsonb,
          'layout', 'column'
        ),
        jsonb_build_object(
          'id', 'rgl-lead-depts',
          'source', jsonb_build_object(
            'kind', 'entity',
            'entityId', dept_entity,
            'limitFieldId', null
          ),
          'displayFieldIds', dept_display_ids,
          'defaultIds', '[]'::jsonb,
          'layout', 'column'
        )
      )
    );
  else
    -- Stable level ids for the lead copy; keep sources/displays from TKP.
    tkp_groups := jsonb_build_object(
      'levels', jsonb_build_array(
        jsonb_build_object(
          'id', 'rgl-lead-stages',
          'source', tkp_groups->'levels'->0->'source',
          'displayFieldIds', coalesce(
            tkp_groups->'levels'->0->'displayFieldIds',
            '[]'::jsonb
          ),
          'defaultIds', '[]'::jsonb,
          'layout', coalesce(tkp_groups->'levels'->0->>'layout', 'column')
        ),
        jsonb_build_object(
          'id', 'rgl-lead-depts',
          'source', tkp_groups->'levels'->1->'source',
          'displayFieldIds', coalesce(
            tkp_groups->'levels'->1->'displayFieldIds',
            '[]'::jsonb
          ),
          'defaultIds', '[]'::jsonb,
          'layout', coalesce(tkp_groups->'levels'->1->>'layout', 'column')
        )
      )
    );
  end if;

  lead_fields := lead_fields || jsonb_build_array(
    jsonb_build_object(
      'id', lead_stage_depts,
      'name', 'Стадия/отделы',
      'type', 'relationGroups',
      'group', 'Расчёт ТКП',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 2,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'hint', 'Из задания ГИПа «Выбрать руководителей отделов…»',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'relationGroups', tkp_groups,
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    )
  );

  -- Flat unique departments (filters / lists). Skip if an older draft field exists.
  if not exists (
    select 1
    from jsonb_array_elements(lead_def->'fields') f
    where f->>'id' = lead_departments
  ) then
    lead_fields := lead_fields || jsonb_build_array(
      jsonb_build_object(
        'id', lead_departments,
        'name', 'Отделы для расчёта',
        'type', 'relation',
        'group', 'Расчёт ТКП',
        'tabId', 'overview',
        'locked', false,
        'colSpan', 1,
        'rowSpan', 1,
        'decimals', 2,
        'required', false,
        'hint', 'Уникальные отделы из «Стадия/отделы» (без ГИП)',
        'showInTable', false,
        'showOnCreate', false,
        'showOnRecord', true,
        'showInFilters', true,
        'relationEntityId', dept_entity,
        'relationMultiple', true,
        'relationSpawnPerUser', false,
        'relationCascadeDelete', false,
        'listOptions', '[]'::jsonb,
        'sumFieldIds', '[]'::jsonb,
        'visibilityConditions', '[]'::jsonb
      )
    );
  end if;

  next_def := lead_def || jsonb_build_object(
    'fields', (lead_def->'fields') || lead_fields,
    'fieldGroups', (coalesce(lead_def->'fieldGroups', '[]'::jsonb)) || (
      case when exists (
        select 1 from jsonb_array_elements(coalesce(lead_def->'fieldGroups', '[]'::jsonb)) g
        where g->>'name' = 'Расчёт ТКП' and g->>'tabId' = 'overview'
      ) then '[]'::jsonb
      else jsonb_build_array(
        jsonb_build_object(
          'area', 'tab',
          'name', 'Расчёт ТКП',
          'tabId', 'overview',
          'colSpan', 1
        )
      )
      end
    )
  );

  update public.entities
  set definition = next_def, updated_at = now()
  where id = lead_entity;

  select greatest(
    coalesce((select published_version from public.entities where id = lead_entity), 1),
    coalesce((select max(version) from public.entity_schema_versions where entity_id = lead_entity), 0)
  ) + 1
  into next_version;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (
    lead_entity,
    next_version,
    next_def,
    'ТКП → лид: Стадия/отделы и отделы для расчёта'
  );

  update public.entities
  set published_version = next_version
  where id = lead_entity;

  update public.entity_records
  set schema_version = next_version
  where entity_id = lead_entity;
end;
$$;
