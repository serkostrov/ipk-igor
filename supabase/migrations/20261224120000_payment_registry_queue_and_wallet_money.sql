-- Payment registry queue follows the payment status: «Ожидает оплаты» stays
-- in the waiting column, and the due columns keep only rows on distribution.
-- The page layout drops the separate reserve summary: remainder, reserve and
-- unallocated money are shown together in the wallet table.
-- Field ids are resolved from contract_payment_settings or names.

do $schema$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_before jsonb;
  v_cfg jsonb;
  v_desired text;
  v_status text;
  v_queue text;
  v_queue_formula text;
  v_field jsonb;
  v_panels jsonb;
  v_filters_id text;
  v_records_id text;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry queue and wallet money: request or registry not found, skipped';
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
  v_queue := public.prp_field_id(
    v_pay_def,
    array['Очередь оплаты'],
    array['list']
  );

  if v_desired is null or v_status is null or v_queue is null then
    raise notice 'payment registry queue and wallet money: queue, status or desired date missing, skipped';
    return;
  end if;

  v_queue_formula :=
    'IF({{' || v_status || '}}="Ожидает оплаты";"Ожидает оплаты";'
    || 'IF({{' || v_desired || '}}="";"Ожидает оплаты";'
    || 'IF({{' || v_desired || '}}<=DATE(YEAR(TODAY());MONTH(TODAY());15);'
    || '"Оплатить до 15 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=EOMONTH(TODAY());'
    || '"Оплатить до 30 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=DATE('
    || 'IF(MONTH(TODAY())=12;YEAR(TODAY())+1;YEAR(TODAY()));'
    || 'IF(MONTH(TODAY())=12;1;MONTH(TODAY())+1);15);'
    || '"Оплатить до 15 числа следующего месяца";'
    || '"Ожидает оплаты")))))';

  v_field := public.prp_field(v_pay_def, v_queue)
    || jsonb_build_object(
      'formula', jsonb_build_object(
        'expression', v_queue_formula,
        'decimals', 0,
        'resultType', 'text'
      )
    );
  v_pay_def := public.prp_replace_fields(v_pay_def, v_queue, v_field);

  v_panels := coalesce(v_pay_def #> '{pageLayout,panels}', '[]'::jsonb);
  if jsonb_typeof(v_panels) = 'array' then
    select p ->> 'id' into v_filters_id
    from jsonb_array_elements(v_panels) p
    where p ->> 'type' = 'filters'
    limit 1;
    select p ->> 'id' into v_records_id
    from jsonb_array_elements(v_panels) p
    where p ->> 'type' = 'records'
    limit 1;

    if v_filters_id is not null and v_records_id is not null then
      v_pay_def := jsonb_set(
        v_pay_def,
        '{pageLayout}',
        jsonb_build_object(
          'panels', jsonb_build_array(
            jsonb_build_object(
              'id', v_filters_id,
              'type', 'filters',
              'title', 'Фильтры',
              'fieldIds', null,
              'placement', 'sidebar'
            ),
            jsonb_build_object(
              'id', v_records_id,
              'type', 'records',
              'title', null
            )
          ),
          'rows', jsonb_build_array(
            jsonb_build_object(
              'id', 'row-prp-chrome',
              'columns', jsonb_build_array(1),
              'panelIds', jsonb_build_array(v_filters_id)
            ),
            jsonb_build_object(
              'id', 'row-prp-records',
              'columns', jsonb_build_array(1),
              'panelIds', jsonb_build_array(v_records_id)
            )
          )
        ),
        true
      );
    end if;
  end if;

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — очередь по статусу и сводка остатков'
    );
  end if;
end;
$schema$;
