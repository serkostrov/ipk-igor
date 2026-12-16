-- Заявка на оплату: гарантируем видимое поле «Сделка» и вкладку
-- «Заявки на оплату» на сделке. Идемпотентно, без потери данных:
--  - не создаём дубликат, если связь на сделку уже есть (другой id);
--  - не затираем заполненные значения «Сделка»;
--  - бэкфилл только пустых полей из договора.

do $migration$
declare
  request_id constant text := 'entity-2b29a77b-e6a5-491d-aed7-46b209f10070';
  deal_id constant text := 'entity-6a8d74cf-db2d-4374-84ae-0946f385f79e';
  contract_id constant text := 'entity-6359af7a-689d-483a-9913-0246302afb08';
  project_id constant text := 'entity-809a36de-97f7-4c32-9379-20dd8a8120c7';

  req_deal_canonical constant text := 'field-e5598e3f-cdf3-4fd9-802d-8db1e640a529';
  req_counterparty constant text := 'field-06b36e6f-ce50-4003-bf1b-19e74e8e5695';
  req_legal_entity constant text := 'field-ad2db42e-bf73-49b9-9d6b-121ae4660329';
  req_contract constant text := 'field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b';
  req_project constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';

  contract_deal constant text := 'field-0b223721-5cfc-4066-967c-433dff2b0955';
  contract_counterparty constant text := 'field-424e8948-b21a-46cf-9077-211fea5bb604';

  deal_counterparty constant text := 'field-e6222363-30cf-4e84-83c9-fb29a6e22c44';
  deal_legal_entity constant text := 'field-12917e32-da21-468f-b436-2bf0f3c8d4a7';

  project_counterparty constant text := 'field-b5afd04d-238d-4a26-9659-446e237618dc';

  deal_tab_id constant text := 'tab-a1b2c3d4-5e6f-4789-a012-3456789abcde';

  v_req_def jsonb;
  v_deal_def jsonb;
  v_req_deal text;
  v_project_deal text;
  v_field jsonb;
  v_tab jsonb;
  v_contract_filter jsonb;
  v_project_filter jsonb;
  v_next_version int;
  v_changed boolean := false;
  v_settings jsonb;
begin
  if not exists (select 1 from public.entities where id = request_id) then
    raise notice 'payment_request_deal_field_and_tab: request entity missing, skip';
    return;
  end if;

  select definition into v_req_def
  from public.entities
  where id = request_id
  for update;

  -- ── Resolve «Сделка» field (reuse existing link, else create canonical) ──
  select f ->> 'id'
  into v_req_deal
  from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
  where f ->> 'id' = req_deal_canonical
  limit 1;

  if v_req_deal is null then
    select f ->> 'id'
    into v_req_deal
    from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
    where f ->> 'type' in ('relation', 'belonging')
      and f ->> 'relationEntityId' = deal_id
    order by
      case
        when lower(replace(coalesce(f ->> 'name', ''), 'ё', 'е'))
          in ('сделка', 'сделки') then 0
        else 1
      end,
      case
        when coalesce((f ->> 'showOnRecord')::boolean, true)
          or coalesce((f ->> 'showOnCreate')::boolean, true) then 0
        else 1
      end,
      (f ->> 'name')
    limit 1;
  end if;

  if v_req_deal is null then
    v_req_deal := req_deal_canonical;
    v_field := jsonb_build_object(
      'id', v_req_deal,
      'name', 'Сделка',
      'type', 'relation',
      'hint', '',
      'group', '',
      'tabId', 'overview',
      'locked', false,
      'colSpan', 1,
      'rowSpan', 1,
      'decimals', 2,
      'required', false,
      'systemKey', null,
      'showInTable', true,
      'showInFilters', true,
      'showOnRecord', true,
      'showOnCreate', true,
      'visibilityConditions', '[]'::jsonb,
      'includeInTotal', false,
      'tableOrder', 40,
      'tableWidthPercent', null,
      'relationEntityId', deal_id,
      'relationMultiple', false,
      'relationSpawnPerUser', false,
      'relationCascadeDelete', false,
      'unitSuffix', null,
      'sumFieldIds', '[]'::jsonb,
      'listOptions', '[]'::jsonb,
      'listSourceFieldId', null,
      'listFixed', false,
      'listMultiple', false,
      'listAllowOther', false,
      'listDependsOnFieldId', null,
      'listUseColors', true,
      'listShowEmptyValue', true,
      'datetimeWithTime', false,
      'booleanInline', false
    );
    v_req_def := jsonb_set(
      v_req_def,
      '{fields}',
      coalesce(v_req_def -> 'fields', '[]'::jsonb) || jsonb_build_array(v_field),
      true
    );
    v_changed := true;
  end if;

  -- Make the resolved field user-facing on «Обзор» (keep custom name if set).
  select coalesce(jsonb_agg(
    case
      when f ->> 'id' = v_req_deal then
        f
        || jsonb_build_object(
          'type', 'relation',
          'relationEntityId', deal_id,
          'relationMultiple', false,
          'tabId', 'overview',
          'showOnRecord', true,
          'showOnCreate', true,
          'showInTable', coalesce((f ->> 'showInTable')::boolean, true),
          'showInFilters', coalesce((f ->> 'showInFilters')::boolean, true),
          'name', coalesce(
            nullif(btrim(f ->> 'name'), ''),
            'Сделка'
          )
        )
      else f
    end
    order by ord
  ), '[]'::jsonb)
  into v_field
  from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
    with ordinality as t(f, ord);

  if v_field is distinct from coalesce(v_req_def -> 'fields', '[]'::jsonb) then
    v_req_def := jsonb_set(v_req_def, '{fields}', v_field, true);
    v_changed := true;
  end if;

  -- Project → deal field (for filters), if present.
  select f ->> 'id'
  into v_project_deal
  from public.entities e,
       jsonb_array_elements(e.definition -> 'fields') f
  where e.id = project_id
    and f ->> 'type' in ('relation', 'belonging')
    and f ->> 'relationEntityId' = deal_id
  order by
    case
      when lower(replace(coalesce(f ->> 'name', ''), 'ё', 'е'))
        in ('сделка', 'сделки') then 0
      else 1
    end,
    (f ->> 'name')
  limit 1;

  v_contract_filter := jsonb_build_object(
    'matches', jsonb_build_array(
      jsonb_build_object(
        'sourceFieldId', v_req_deal,
        'targetFieldId', contract_deal
      ),
      jsonb_build_object(
        'sourceFieldId', req_counterparty,
        'targetFieldId', contract_counterparty
      )
    ),
    'conditions', '[]'::jsonb
  );

  if v_project_deal is not null then
    v_project_filter := jsonb_build_object(
      'matches', jsonb_build_array(
        jsonb_build_object(
          'sourceFieldId', req_counterparty,
          'targetFieldId', project_counterparty
        ),
        jsonb_build_object(
          'sourceFieldId', v_req_deal,
          'targetFieldId', v_project_deal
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

  -- Autofill / filters on request fields (merge, do not drop other keys).
  select coalesce(jsonb_agg(
    case
      when f ->> 'id' = v_req_deal then
        f
        || jsonb_build_object(
          'autofillFrom', jsonb_build_object(
            'relationFieldId', req_contract,
            'sourceFieldId', contract_deal
          ),
          'relationAutofill', jsonb_build_object(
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
          'relationFilter', jsonb_build_object(
            'matches', jsonb_build_array(
              jsonb_build_object(
                'sourceFieldId', req_counterparty,
                'targetFieldId', deal_counterparty
              )
            ),
            'conditions', '[]'::jsonb
          )
        )
      when f ->> 'id' = req_contract then
        f || jsonb_build_object('relationFilter', v_contract_filter)
      when f ->> 'id' = req_project then
        f || jsonb_build_object('relationFilter', v_project_filter)
      else f
    end
    order by ord
  ), '[]'::jsonb)
  into v_field
  from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
    with ordinality as t(f, ord);

  if v_field is distinct from coalesce(v_req_def -> 'fields', '[]'::jsonb) then
    v_req_def := jsonb_set(v_req_def, '{fields}', v_field, true);
    v_changed := true;
  end if;

  if v_changed then
    update public.entities
    set definition = v_req_def, updated_at = now()
    where id = request_id;

    select greatest(
             coalesce(e.published_version, 1),
             coalesce(
               (
                 select max(v.version)
                 from public.entity_schema_versions v
                 where v.entity_id = request_id
               ),
               0
             )
           ) + 1
    into strict v_next_version
    from public.entities e
    where e.id = request_id;

    insert into public.entity_schema_versions (entity_id, version, definition, message)
    values (
      request_id,
      v_next_version,
      v_req_def,
      'Заявка на оплату: видимое поле «Сделка»'
    );

    update public.entities
    set published_version = v_next_version
    where id = request_id;

    update public.entity_records
    set schema_version = v_next_version
    where entity_id = request_id;
  end if;

  -- ── Deal tab «Заявки на оплату» ─────────────────────────────────────────
  if exists (select 1 from public.entities where id = deal_id) then
    select definition into v_deal_def
    from public.entities
    where id = deal_id
    for update;

    if exists (
      select 1
      from jsonb_array_elements(coalesce(v_deal_def -> 'tabs', '[]'::jsonb)) tab
      where tab ->> 'kind' = 'entity'
        and tab ->> 'linkedEntityId' = request_id
    ) then
      select coalesce(jsonb_agg(
        case
          when tab ->> 'kind' = 'entity'
            and tab ->> 'linkedEntityId' = request_id
          then tab
            || jsonb_build_object(
              'name', 'Заявки на оплату',
              'parentLinkFieldId', v_req_deal,
              'showOnRecord', true,
              'disableCreate', false
            )
          else tab
        end
        order by ord
      ), '[]'::jsonb)
      into v_tab
      from jsonb_array_elements(coalesce(v_deal_def -> 'tabs', '[]'::jsonb))
        with ordinality as t(tab, ord);

      if v_tab is distinct from coalesce(v_deal_def -> 'tabs', '[]'::jsonb) then
        v_deal_def := jsonb_set(v_deal_def, '{tabs}', v_tab, true);

        update public.entities
        set definition = v_deal_def, updated_at = now()
        where id = deal_id;

        select greatest(
                 coalesce(e.published_version, 1),
                 coalesce(
                   (
                     select max(v.version)
                     from public.entity_schema_versions v
                     where v.entity_id = deal_id
                   ),
                   0
                 )
               ) + 1
        into strict v_next_version
        from public.entities e
        where e.id = deal_id;

        insert into public.entity_schema_versions (entity_id, version, definition, message)
        values (
          deal_id,
          v_next_version,
          v_deal_def,
          'Сделка: вкладка «Заявки на оплату» → поле «Сделка»'
        );

        update public.entities
        set published_version = v_next_version
        where id = deal_id;

        update public.entity_records
        set schema_version = v_next_version
        where entity_id = deal_id;
      end if;
    else
      v_tab := jsonb_build_object(
        'id', deal_tab_id,
        'name', 'Заявки на оплату',
        'locked', false,
        'kind', 'entity',
        'linkedEntityId', request_id,
        'parentLinkFieldId', v_req_deal,
        'sourceRelationFieldId', null,
        'sourceTabId', null,
        'defaultFolders', '[]'::jsonb,
        'singleRecord', false,
        'tableFlat', false,
        'disableCreate', false,
        'showOnRecord', true
      );
      v_deal_def := jsonb_set(
        v_deal_def,
        '{tabs}',
        coalesce(v_deal_def -> 'tabs', '[]'::jsonb) || jsonb_build_array(v_tab),
        true
      );

      update public.entities
      set definition = v_deal_def, updated_at = now()
      where id = deal_id;

      select greatest(
               coalesce(e.published_version, 1),
               coalesce(
                 (
                   select max(v.version)
                   from public.entity_schema_versions v
                   where v.entity_id = deal_id
                 ),
                 0
               )
             ) + 1
      into strict v_next_version
      from public.entities e
      where e.id = deal_id;

      insert into public.entity_schema_versions (entity_id, version, definition, message)
      values (
        deal_id,
        v_next_version,
        v_deal_def,
        'Сделка: вкладка «Заявки на оплату»'
      );

      update public.entities
      set published_version = v_next_version
      where id = deal_id;

      update public.entity_records
      set schema_version = v_next_version
      where entity_id = deal_id;
    end if;
  end if;

  -- ── Backfill empty «Сделка» from contract (never overwrite) ─────────────
  if exists (
    select 1
    from public.entities
    where id = contract_id
  ) then
    update public.entity_records r
    set
      field_values = jsonb_set(
        coalesce(r.field_values, '{}'::jsonb),
        array[v_req_deal],
        c.field_values -> contract_deal,
        true
      ),
      updated_at = now()
    from public.entity_records c
    where r.entity_id = request_id
      and public.pts_first_id(coalesce(r.field_values ->> v_req_deal, '')) is null
      and public.pts_first_id(coalesce(r.field_values ->> req_contract, '')) is not null
      and c.entity_id = contract_id
      and c.id = public.pts_first_id(coalesce(r.field_values ->> req_contract, ''))
      and public.pts_first_id(coalesce(c.field_values ->> contract_deal, '')) is not null;
  end if;

  -- ── Settings: bind request.deal when empty ──────────────────────────────
  select value into v_settings
  from public.app_documents
  where key = 'contract_payment_settings'
  for update;

  if v_settings is not null then
    if nullif(btrim(coalesce(v_settings ->> 'requestEntityId', '')), '') is null then
      v_settings := jsonb_set(
        v_settings,
        '{requestEntityId}',
        to_jsonb(request_id),
        true
      );
    end if;
    if nullif(btrim(coalesce(v_settings #>> '{request,deal}', '')), '') is null then
      v_settings := jsonb_set(
        v_settings,
        '{request,deal}',
        to_jsonb(v_req_deal),
        true
      );
    end if;

    update public.app_documents
    set value = v_settings, updated_at = now()
    where key = 'contract_payment_settings'
      and value is distinct from v_settings;
  end if;
end;
$migration$;
