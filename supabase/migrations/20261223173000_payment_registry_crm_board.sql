-- Payment registry board from CRM settings: a computed payment queue,
-- a reserve formula, kanban columns, and the summary/filters page layout.
-- Field and option ids are resolved from contract_payment_settings or names.

do $schema$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_before jsonb;
  v_cfg jsonb;
  v_desired text;
  v_status text;
  v_gross text;
  v_legal text;
  v_queue text;
  v_reserve text := null;
  v_opt_15 text;
  v_opt_30 text;
  v_opt_next text;
  v_opt_wait text;
  v_queue_formula text;
  v_reserve_formula text;
  v_field jsonb;
  v_options jsonb;
  v_cards jsonb;
  v_card_id text;
  v_name text;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry crm board: request or registry not found, skipped';
    return;
  end if;

  select definition into v_pay_def
  from public.entities
  where id = v_payment_id
  for update;
  if v_pay_def is null then
    return;
  end if;
  v_before := v_pay_def;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';

  v_desired := public.prp_field_id(
    v_pay_def,
    array['Желаемая дата платежа'],
    array['lookup', 'datetime']
  );
  v_status := coalesce(
    nullif(btrim(v_cfg #>> '{payment,stage}'), ''),
    public.prp_field_id(v_pay_def, array['Статус', 'Стадия'], array['list'])
  );
  v_gross := public.prp_field_id(
    v_pay_def,
    array['Сумма с НДС', 'Сумма платежа (с НДС)'],
    array['formula', 'number']
  );
  v_legal := public.prp_field_id(
    v_pay_def,
    array['Юрлицо', 'Юридическое лицо'],
    array['lookup', 'relation']
  );

  if v_desired is null or v_status is null then
    raise notice 'payment registry crm board: desired date or status missing, skipped';
    return;
  end if;

  v_queue := public.prp_field_id(
    v_pay_def,
    array['Очередь оплаты'],
    array['list']
  );
  if v_queue is null then
    v_queue := 'field-' || gen_random_uuid()::text;
  end if;

  select opt ->> 'id' into v_opt_15
  from jsonb_array_elements(
    coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
  ) opt
  where public.prp_norm(opt ->> 'name') = 'оплатить до 15 числа текущего месяца'
  limit 1;
  select opt ->> 'id' into v_opt_30
  from jsonb_array_elements(
    coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
  ) opt
  where public.prp_norm(opt ->> 'name') = 'оплатить до 30 числа текущего месяца'
  limit 1;
  select opt ->> 'id' into v_opt_next
  from jsonb_array_elements(
    coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
  ) opt
  where public.prp_norm(opt ->> 'name') = 'оплатить до 15 числа следующего месяца'
  limit 1;
  select opt ->> 'id' into v_opt_wait
  from jsonb_array_elements(
    coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
  ) opt
  where public.prp_norm(opt ->> 'name') = 'ожидает оплаты'
  limit 1;

  v_opt_15 := coalesce(v_opt_15, 'list-' || gen_random_uuid()::text);
  v_opt_30 := coalesce(v_opt_30, 'list-' || gen_random_uuid()::text);
  v_opt_next := coalesce(v_opt_next, 'list-' || gen_random_uuid()::text);
  v_opt_wait := coalesce(v_opt_wait, 'list-' || gen_random_uuid()::text);

  v_options := jsonb_build_array(
    jsonb_build_object(
      'id', v_opt_15,
      'name', 'Оплатить до 15 числа текущего месяца'
    ),
    jsonb_build_object(
      'id', v_opt_30,
      'name', 'Оплатить до 30 числа текущего месяца'
    ),
    jsonb_build_object(
      'id', v_opt_next,
      'name', 'Оплатить до 15 числа следующего месяца'
    ),
    jsonb_build_object('id', v_opt_wait, 'name', 'Ожидает оплаты')
  );

  v_queue_formula :=
    'IF({{' || v_desired || '}}="";"Ожидает оплаты";'
    || 'IF({{' || v_desired || '}}<=DATE(YEAR(TODAY());MONTH(TODAY());15);'
    || '"Оплатить до 15 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=EOMONTH(TODAY());'
    || '"Оплатить до 30 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=DATE('
    || 'IF(MONTH(TODAY())=12;YEAR(TODAY())+1;YEAR(TODAY()));'
    || 'IF(MONTH(TODAY())=12;1;MONTH(TODAY())+1);15);'
    || '"Оплатить до 15 числа следующего месяца";'
    || '"Ожидает оплаты"))))';

  v_field := coalesce(public.prp_field(v_pay_def, v_queue), public.prp_base_field(v_queue, 'Очередь оплаты', 'list'))
    || jsonb_build_object(
      'id', v_queue,
      'name', 'Очередь оплаты',
      'type', 'list',
      'locked', false,
      'listFixed', true,
      'listMultiple', false,
      'listShowEmptyValue', false,
      'listOptions', v_options,
      'formula', jsonb_build_object(
        'expression', v_queue_formula,
        'decimals', 0,
        'resultType', 'text'
      ),
      'showInTable', true,
      'showInFilters', true,
      'showOnRecord', true,
      'showOnCreate', false
    );
  if public.prp_field(v_pay_def, v_queue) is null then
    v_pay_def := public.prp_ensure_field(v_pay_def, v_field);
  else
    v_pay_def := public.prp_replace_fields(v_pay_def, v_queue, v_field);
  end if;

  if v_gross is not null then
    v_reserve := public.prp_field_id(
      v_pay_def,
      array['Сумма в резерве'],
      array['formula']
    );
    if v_reserve is null then
      v_reserve := 'field-' || gen_random_uuid()::text;
    end if;
    v_reserve_formula :=
      'IF({{' || v_status || '}}="Ожидает оплаты";{{' || v_gross || '}};0)';
    v_field := coalesce(
      public.prp_field(v_pay_def, v_reserve),
      public.prp_base_field(v_reserve, 'Сумма в резерве', 'formula')
    ) || jsonb_build_object(
      'id', v_reserve,
      'name', 'Сумма в резерве',
      'type', 'formula',
      'locked', false,
      'formula', jsonb_build_object(
        'expression', v_reserve_formula,
        'decimals', 2
      ),
      'showInTable', false,
      'showInFilters', false,
      'showOnRecord', false,
      'showOnCreate', false,
      'includeInTotal', false
    );
    if public.prp_field(v_pay_def, v_reserve) is null then
      v_pay_def := public.prp_ensure_field(v_pay_def, v_field);
    else
      v_pay_def := public.prp_replace_fields(v_pay_def, v_reserve, v_field);
    end if;
  end if;

  v_cards := '[]'::jsonb;
  foreach v_name in array array[
    'Статус',
    'Контрагент',
    'Юрлицо',
    'Сумма с НДС',
    'Желаемая дата платежа',
    'Согласованная плановая дата'
  ]
  loop
    v_card_id := public.prp_field_id(v_pay_def, array[v_name], null);
    if v_card_id is not null then
      v_cards := v_cards || jsonb_build_array(v_card_id);
    end if;
  end loop;

  v_pay_def := v_pay_def
    || jsonb_build_object(
      'kanbanFieldId', v_queue,
      'kanbanSumFieldId', v_gross,
      'kanbanCardFieldIds', v_cards,
      'kanbanShowFilters', false,
      'pageLayout', jsonb_build_object(
        'panels', jsonb_build_array(
          jsonb_build_object(
            'id', 'panel-prp-reserve',
            'type', 'aggregate',
            'title', 'Зарезервировано в оплату',
            'groupFieldIds', case
              when v_legal is null then '[]'::jsonb
              else jsonb_build_array(v_legal)
            end,
            'valueFieldIds', case
              when v_reserve is null then '[]'::jsonb
              else jsonb_build_array(v_reserve)
            end,
            'showRecordCount', false,
            'ignoreFilters', true,
            'hideZeroRows', true
          ),
          jsonb_build_object(
            'id', 'panel-prp-filters',
            'type', 'filters',
            'title', 'Фильтры',
            'fieldIds', null,
            'placement', 'sidebar'
          ),
          jsonb_build_object(
            'id', 'panel-prp-records',
            'type', 'records',
            'title', null,
            'mode', 'kanban'
          )
        ),
        'rows', jsonb_build_array(
          jsonb_build_object(
            'id', 'row-prp-chrome',
            'columns', jsonb_build_array(2, 1),
            'panelIds', jsonb_build_array('panel-prp-reserve', 'panel-prp-filters')
          ),
          jsonb_build_object(
            'id', 'row-prp-records',
            'columns', jsonb_build_array(1),
            'panelIds', jsonb_build_array('panel-prp-records')
          )
        )
      )
    );

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — очередь, резерв и макет страницы'
    );
  end if;
end;
$schema$;
