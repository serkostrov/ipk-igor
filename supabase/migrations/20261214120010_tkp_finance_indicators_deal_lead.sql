-- Плановые показатели из расчёта ТКП:
-- 1) Сделка: себестоимость/часы → number, рентабельность от выручки (не от себестоимости).
-- 2) Лид: те же плановые поля + группа «Плановые показатели».
-- Публикует новые версии схем и поднимает schema_version у существующих записей.

do $$
declare
  deal_entity constant text := 'entity-6a8d74cf-db2d-4374-84ae-0946f385f79e';
  lead_entity constant text := 'entity-92b11740-64de-40bc-9687-3194f33fdba0';

  deal_amount constant text := 'field-651d6463-5738-496b-9689-84fd19fc774d';
  deal_plan_cost constant text := 'field-b80701ef-6ef3-45a7-996b-73924359d13b';
  deal_fact_cost constant text := 'field-13232682-ab2a-455c-94e0-d7a3d54fb09d';
  deal_plan_hours constant text := 'field-d5652e73-e0fa-46a1-934c-219e102b4767';
  deal_fact_hours constant text := 'field-49d739c9-ad55-4bd7-9443-e33e40bfc5c8';
  deal_plan_rent constant text := 'field-a3799bed-2e12-4337-9afc-8075a2f5d728';
  deal_fact_rent constant text := 'field-f6ef3c7e-4467-41b7-ba68-8f3b7b4b4b5e';

  lead_amount constant text := 'field-lead-tkp-amount-without-vat';
  lead_plan_cost constant text := 'field-lead-tkp-planned-cost';
  lead_plan_profit constant text := 'field-lead-tkp-planned-profit';
  lead_plan_hours constant text := 'field-lead-tkp-planned-hours';
  lead_plan_rent constant text := 'field-lead-tkp-planned-rent';

  deal_def jsonb;
  lead_def jsonb;
  next_def jsonb;
  next_version int;
  lead_fields jsonb;
begin
  -- ── Deal: number types + rent from revenue ──────────────────────────────
  select definition into deal_def
  from public.entities
  where id = deal_entity
  for update;

  if deal_def is not null then
    select jsonb_set(
      deal_def,
      '{fields}',
      jsonb_agg(
        case f->>'id'
          when deal_plan_rent then
            jsonb_set(
              f,
              '{formula,expression}',
              to_jsonb(format(
                '({{%s}}-{{%s}})/{{%s}}*100',
                deal_amount, deal_plan_cost, deal_amount
              ))
            )
          when deal_fact_rent then
            jsonb_set(
              f,
              '{formula,expression}',
              to_jsonb(format(
                '({{%s}}-{{%s}})/{{%s}}*100',
                deal_amount, deal_fact_cost, deal_amount
              ))
            )
          when deal_plan_cost then
            f || '{"type":"number","unitSuffix":"₽","decimals":2}'::jsonb
          when deal_fact_cost then
            f || '{"type":"number","unitSuffix":"₽","decimals":2}'::jsonb
          when deal_plan_hours then
            f || '{"type":"number","unitSuffix":"ч","decimals":2}'::jsonb
          when deal_fact_hours then
            f || '{"type":"number","unitSuffix":"ч","decimals":2}'::jsonb
          else f
        end
        order by ord
      )
    )
    into next_def
    from jsonb_array_elements(deal_def->'fields') with ordinality as t(f, ord);

    if next_def is not null and next_def is distinct from deal_def then
      update public.entities
      set definition = next_def, updated_at = now()
      where id = deal_entity;

      select greatest(
        coalesce((select published_version from public.entities where id = deal_entity), 1),
        coalesce((select max(version) from public.entity_schema_versions where entity_id = deal_entity), 0)
      ) + 1
      into next_version;

      insert into public.entity_schema_versions (entity_id, version, definition, message)
      values (
        deal_entity,
        next_version,
        next_def,
        'ТКП → сделка: плановые показатели, рентабельность от выручки'
      );

      update public.entities
      set published_version = next_version
      where id = deal_entity;

      update public.entity_records
      set schema_version = next_version
      where entity_id = deal_entity;
    end if;
  end if;

  -- ── Lead: planned metrics parity with deal ──────────────────────────────
  select definition into lead_def
  from public.entities
  where id = lead_entity
  for update;

  if lead_def is null then
    return;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(lead_def->'fields') f
    where f->>'id' = lead_plan_cost
  ) then
    return;
  end if;

  lead_fields := jsonb_build_array(
    jsonb_build_object(
      'id', lead_amount,
      'name', 'Сумма (без НДС)',
      'type', 'number',
      'group', 'Плановые показатели',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'unitSuffix', '₽',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'hint', 'Из версии цены ТКП',
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', lead_plan_cost,
      'name', 'Плановая себестоимость',
      'type', 'number',
      'group', 'Плановые показатели',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'unitSuffix', '₽',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'hint', 'Из расчёта ГИПа / ТКП',
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', lead_plan_profit,
      'name', 'Плановая прибыль',
      'type', 'formula',
      'group', 'Плановые показатели',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'unitSuffix', '₽',
      'numberSignColor', 'positiveGreen',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'formula', jsonb_build_object(
        'decimals', 2,
        'expression', format('{{%s}}-{{%s}}', lead_amount, lead_plan_cost)
      ),
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', lead_plan_hours,
      'name', 'Плановые часы',
      'type', 'number',
      'group', 'Плановые показатели',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'unitSuffix', 'ч',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'hint', 'Из расчёта ГИПа / ТКП',
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    ),
    jsonb_build_object(
      'id', lead_plan_rent,
      'name', 'Плановая рентабельность',
      'type', 'formula',
      'group', 'Плановые показатели',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'unitSuffix', '%',
      'numberSignColor', 'positiveGreen',
      'showInTable', false,
      'showOnCreate', false,
      'showOnRecord', true,
      'showInFilters', false,
      'formula', jsonb_build_object(
        'decimals', 2,
        'expression', format(
          '({{%s}}-{{%s}})/{{%s}}*100',
          lead_amount, lead_plan_cost, lead_amount
        )
      ),
      'listOptions', '[]'::jsonb,
      'sumFieldIds', '[]'::jsonb,
      'visibilityConditions', '[]'::jsonb
    )
  );

  next_def := lead_def || jsonb_build_object(
    'fields', (lead_def->'fields') || lead_fields,
    'fieldGroups', (coalesce(lead_def->'fieldGroups', '[]'::jsonb)) || (
      case when exists (
        select 1 from jsonb_array_elements(coalesce(lead_def->'fieldGroups', '[]'::jsonb)) g
        where g->>'name' = 'Плановые показатели' and g->>'tabId' = 'overview'
      ) then '[]'::jsonb
      else jsonb_build_array(
        jsonb_build_object(
          'area', 'tab',
          'name', 'Плановые показатели',
          'tabId', 'overview',
          'colSpan', 1,
          'display', 'metrics'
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
    'ТКП → лид: плановые финансовые показатели'
  );

  update public.entities
  set published_version = next_version
  where id = lead_entity;

  update public.entity_records
  set schema_version = next_version
  where entity_id = lead_entity;
end;
$$;
