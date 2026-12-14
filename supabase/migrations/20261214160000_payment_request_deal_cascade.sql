-- Заявка на оплату: каскад из сделки, фильтры договор/проект по сделке,
-- вкладка «Заявки на оплату» на сделке.

do $migration$
declare
  request_id constant text := 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070';
  contract_id constant text := 'entity-6359af7a-689d-483a-9913-0246302afb08';
  deal_id constant text := 'entity-6a8d74cf-db2d-4374-84ae-0946f385f79e';
  project_id constant text := 'entity-809a36de-97f7-4c32-9379-20dd8a8120c7';

  req_counterparty constant text := 'field-06b36e6f-ce50-4003-bf1b-19e74e8e5695';
  req_legal_entity constant text := 'field-ad2db42e-bf73-49b9-9d6b-121ae4660329';
  req_contract constant text := 'field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b';
  req_deal constant text := 'field-e5598e3f-cdf3-4fd9-802d-8db1e640a529';
  req_project constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';

  contract_deal constant text := 'field-0b223721-5cfc-4066-967c-433dff2b0955';
  contract_counterparty constant text := 'field-424e8948-b21a-46cf-9077-211fea5bb604';

  deal_counterparty constant text := 'field-e6222363-30cf-4e84-83c9-fb29a6e22c44';
  deal_legal_entity constant text := 'field-12917e32-da21-468f-b436-2bf0f3c8d4a7';

  project_counterparty constant text := 'field-b5afd04d-238d-4a26-9659-446e237618dc';
  project_deal text;

  deal_tab_id constant text := 'tab-a1b2c3d4-5e6f-4789-a012-3456789abcde';

  v_tab jsonb;
  v_project_filter jsonb;
  v_contract_filter jsonb;
begin
  -- Поле «Сделка» на проекте (связь → сделки)
  select f ->> 'id'
  into project_deal
  from public.entities e,
       jsonb_array_elements(e.definition -> 'fields') f
  where e.id = project_id
    and f ->> 'type' in ('relation', 'belonging')
    and f ->> 'relationEntityId' = deal_id
  order by
    case
      when lower(f ->> 'name') in ('сделка', 'сделки') then 0
      else 1
    end,
    (f ->> 'name')
  limit 1;

  v_contract_filter := jsonb_build_object(
    'matches', jsonb_build_array(
      jsonb_build_object(
        'sourceFieldId', req_deal,
        'targetFieldId', contract_deal
      ),
      jsonb_build_object(
        'sourceFieldId', req_counterparty,
        'targetFieldId', contract_counterparty
      )
    ),
    'conditions', '[]'::jsonb
  );

  if project_deal is not null then
    v_project_filter := jsonb_build_object(
      'matches', jsonb_build_array(
        jsonb_build_object(
          'sourceFieldId', req_counterparty,
          'targetFieldId', project_counterparty
        ),
        jsonb_build_object(
          'sourceFieldId', req_deal,
          'targetFieldId', project_deal
        )
      ),
      'conditions', '[]'::jsonb
    );
  else
    v_project_filter := jsonb_build_object(
      'matches', jsonb_build_array(
        jsonb_build_object(
          'sourceFieldId', req_counterparty,
          'targetFieldId', project_counterparty
        )
      ),
      'conditions', '[]'::jsonb
    );
  end if;

  -- 1) Автозаполнение из сделки + фильтры договора/проекта
  update public.entities
  set
    definition = jsonb_set(
      definition,
      '{fields}',
      (
        select coalesce(jsonb_agg(
          case
            when f ->> 'id' = req_deal then
              jsonb_set(
                f,
                '{relationAutofill}',
                jsonb_build_object(
                  'mappings', jsonb_build_array(
                    jsonb_build_object(
                      'sourceFieldId', deal_counterparty,
                      'targetFieldId', req_counterparty
                    ),
                    jsonb_build_object(
                      'sourceFieldId', deal_legal_entity,
                      'targetFieldId', req_legal_entity
                    )
                  )
                ),
                true
              )
            when f ->> 'id' = req_contract then
              jsonb_set(f, '{relationFilter}', v_contract_filter, true)
            when f ->> 'id' = req_project then
              jsonb_set(f, '{relationFilter}', v_project_filter, true)
            else f
          end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements(definition -> 'fields') with ordinality as t(f, ord)
      )
    ),
    updated_at = now()
  where id = request_id;

  -- 2) Вкладка «Заявки на оплату» на сделке
  if exists (select 1 from public.entities where id = deal_id)
     and not exists (
       select 1
       from public.entities e,
            jsonb_array_elements(e.definition -> 'tabs') tab
       where e.id = deal_id
         and tab ->> 'kind' = 'entity'
         and tab ->> 'linkedEntityId' = request_id
     )
  then
    v_tab := jsonb_build_object(
      'id', deal_tab_id,
      'name', 'Заявки на оплату',
      'locked', false,
      'kind', 'entity',
      'linkedEntityId', request_id,
      'parentLinkFieldId', req_deal,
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
    where id = deal_id;
  end if;
end;
$migration$;
