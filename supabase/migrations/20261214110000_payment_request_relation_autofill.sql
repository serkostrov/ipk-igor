-- Заявка на оплату: автозаполнение из договора / этапа, фильтры по контрагенту,
-- вкладки «Заявки на оплату» на договоре и проекте.

do $migration$
declare
  request_id constant text := 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070';
  contract_id constant text := 'entity-6359af7a-689d-483a-9913-0246302afb08';
  project_id constant text := 'entity-809a36de-97f7-4c32-9379-20dd8a8120c7';

  -- Заявка
  req_counterparty constant text := 'field-06b36e6f-ce50-4003-bf1b-19e74e8e5695';
  req_legal_entity constant text := 'field-ad2db42e-bf73-49b9-9d6b-121ae4660329';
  req_contract constant text := 'field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b';
  req_stage constant text := 'field-b9623954-4a4d-4c65-9b8e-ed9a0a094777';
  req_deal constant text := 'field-e5598e3f-cdf3-4fd9-802d-8db1e640a529';
  req_project constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';
  req_vat constant text := 'field-36a9f394-b286-402c-83a1-ddf732e5faaf';

  -- Договор
  contract_deal constant text := 'field-0b223721-5cfc-4066-967c-433dff2b0955';
  contract_counterparty constant text := 'field-424e8948-b21a-46cf-9077-211fea5bb604';
  contract_legal_entity constant text := 'field-30c59ea9-e111-4b2f-95e4-a389ceb9aace';
  contract_project constant text := 'field-034162ca-947a-44a5-8cb3-470b9eb8d6e3';

  -- Проект / сделка / этап
  project_counterparty constant text := 'field-b5afd04d-238d-4a26-9659-446e237618dc';
  deal_counterparty constant text := 'field-e6222363-30cf-4e84-83c9-fb29a6e22c44';
  stage_vat constant text := 'field-9f987b83-02ac-4d72-83b2-41c8856cc05b';

  contract_tab_id constant text := 'tab-7c2e9a1f-4b58-4d6e-9a12-8f3d5e6c1b70';
  project_tab_id constant text := 'tab-9d4f2b8e-6a71-4c3f-b5e0-1a8c7d9e2f45';

  v_tab jsonb;
begin
  -- 1) autofillFrom + фильтры на заявке
  update public.entities
  set
    definition = jsonb_set(
      definition,
      '{fields}',
      (
        select coalesce(jsonb_agg(
          case
            when f ->> 'id' = req_counterparty then
              jsonb_set(
                f,
                '{autofillFrom}',
                jsonb_build_object(
                  'relationFieldId', req_contract,
                  'sourceFieldId', contract_counterparty
                ),
                true
              )
            when f ->> 'id' = req_legal_entity then
              jsonb_set(
                f,
                '{autofillFrom}',
                jsonb_build_object(
                  'relationFieldId', req_contract,
                  'sourceFieldId', contract_legal_entity
                ),
                true
              )
            when f ->> 'id' = req_deal then
              jsonb_set(
                jsonb_set(
                  f,
                  '{autofillFrom}',
                  jsonb_build_object(
                    'relationFieldId', req_contract,
                    'sourceFieldId', contract_deal
                  ),
                  true
                ),
                '{relationFilter}',
                jsonb_build_object(
                  'matches', jsonb_build_array(
                    jsonb_build_object(
                      'sourceFieldId', req_counterparty,
                      'targetFieldId', deal_counterparty
                    )
                  ),
                  'conditions', '[]'::jsonb
                ),
                true
              )
            when f ->> 'id' = req_project then
              jsonb_set(
                jsonb_set(
                  f,
                  '{autofillFrom}',
                  jsonb_build_object(
                    'relationFieldId', req_contract,
                    'sourceFieldId', contract_project
                  ),
                  true
                ),
                '{relationFilter}',
                jsonb_build_object(
                  'matches', jsonb_build_array(
                    jsonb_build_object(
                      'sourceFieldId', req_counterparty,
                      'targetFieldId', project_counterparty
                    )
                  ),
                  'conditions', '[]'::jsonb
                ),
                true
              )
            when f ->> 'id' = req_vat then
              jsonb_set(
                f,
                '{autofillFrom}',
                jsonb_build_object(
                  'relationFieldId', req_stage,
                  'sourceFieldId', stage_vat
                ),
                true
              )
            else f
          end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements(definition -> 'fields') with ordinality as t(f, ord)
      )
    ),
    updated_at = now()
  where id = request_id;

  -- 2) Вкладка «Заявки на оплату» на договоре
  if exists (select 1 from public.entities where id = contract_id)
     and not exists (
       select 1
       from public.entities e,
            jsonb_array_elements(e.definition -> 'tabs') tab
       where e.id = contract_id
         and tab ->> 'kind' = 'entity'
         and tab ->> 'linkedEntityId' = request_id
     )
  then
    v_tab := jsonb_build_object(
      'id', contract_tab_id,
      'name', 'Заявки на оплату',
      'locked', false,
      'kind', 'entity',
      'linkedEntityId', request_id,
      'parentLinkFieldId', req_contract,
      'sourceRelationFieldId', null,
      'sourceTabId', null,
      'defaultFolders', '[]'::jsonb,
      'singleRecord', false,
      'tableFlat', false,
      'disableCreate', false,
      'showOnRecord', true
    );
    update public.entities
    set
      definition = jsonb_set(
        definition,
        '{tabs}',
        coalesce(definition -> 'tabs', '[]'::jsonb) || jsonb_build_array(v_tab)
      ),
      updated_at = now()
    where id = contract_id;
  end if;

  -- 3) Вкладка «Заявки на оплату» на проекте
  if exists (select 1 from public.entities where id = project_id)
     and not exists (
       select 1
       from public.entities e,
            jsonb_array_elements(e.definition -> 'tabs') tab
       where e.id = project_id
         and tab ->> 'kind' = 'entity'
         and tab ->> 'linkedEntityId' = request_id
     )
  then
    v_tab := jsonb_build_object(
      'id', project_tab_id,
      'name', 'Заявки на оплату',
      'locked', false,
      'kind', 'entity',
      'linkedEntityId', request_id,
      'parentLinkFieldId', req_project,
      'sourceRelationFieldId', null,
      'sourceTabId', null,
      'defaultFolders', '[]'::jsonb,
      'singleRecord', false,
      'tableFlat', false,
      'disableCreate', false,
      'showOnRecord', true
    );
    update public.entities
    set
      definition = jsonb_set(
        definition,
        '{tabs}',
        coalesce(definition -> 'tabs', '[]'::jsonb) || jsonb_build_array(v_tab)
      ),
      updated_at = now()
    where id = project_id;
  end if;
end;
$migration$;
