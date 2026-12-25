-- Payment registry queue: distribution rows with a desired date before today
-- go to the first kanban column «Просроченные платежи».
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
  v_queue text;
  v_queue_formula text;
  v_field jsonb;
  v_options jsonb := '[]'::jsonb;
  v_opt jsonb;
  v_opt_overdue text;
  v_opt_15 text;
  v_opt_30 text;
  v_opt_next text;
  v_opt_wait text;
  v_seen text[] := array[]::text[];
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry overdue column: request or registry not found, skipped';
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
    raise notice 'payment registry overdue column: queue, status or desired date missing, skipped';
    return;
  end if;

  for v_opt in
    select value
    from jsonb_array_elements(
      coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
    )
  loop
    if public.prp_norm(v_opt ->> 'name') = 'просроченные платежи' then
      v_opt_overdue := v_opt ->> 'id';
    elsif public.prp_norm(v_opt ->> 'name') = 'оплатить до 15 числа текущего месяца' then
      v_opt_15 := v_opt ->> 'id';
    elsif public.prp_norm(v_opt ->> 'name') = 'оплатить до 30 числа текущего месяца' then
      v_opt_30 := v_opt ->> 'id';
    elsif public.prp_norm(v_opt ->> 'name') = 'оплатить до 15 числа следующего месяца' then
      v_opt_next := v_opt ->> 'id';
    elsif public.prp_norm(v_opt ->> 'name') = 'ожидает оплаты' then
      v_opt_wait := v_opt ->> 'id';
    end if;
  end loop;

  v_opt_overdue := coalesce(v_opt_overdue, 'list-' || gen_random_uuid()::text);
  v_opt_15 := coalesce(v_opt_15, 'list-' || gen_random_uuid()::text);
  v_opt_30 := coalesce(v_opt_30, 'list-' || gen_random_uuid()::text);
  v_opt_next := coalesce(v_opt_next, 'list-' || gen_random_uuid()::text);
  v_opt_wait := coalesce(v_opt_wait, 'list-' || gen_random_uuid()::text);

  v_options := jsonb_build_array(
    jsonb_build_object('id', v_opt_overdue, 'name', 'Просроченные платежи'),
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
  v_seen := array[v_opt_overdue, v_opt_15, v_opt_30, v_opt_next, v_opt_wait];

  for v_opt in
    select value
    from jsonb_array_elements(
      coalesce(public.prp_field(v_pay_def, v_queue) -> 'listOptions', '[]'::jsonb)
    )
  loop
    if coalesce(v_opt ->> 'id', '') <> ''
      and not (v_opt ->> 'id' = any (v_seen))
    then
      v_options := v_options || jsonb_build_array(v_opt);
    end if;
  end loop;

  v_queue_formula :=
    'IF({{' || v_status || '}}="Ожидает оплаты";"Ожидает оплаты";'
    || 'IF({{' || v_desired || '}}="";"Ожидает оплаты";'
    || 'IF({{' || v_status || '}}="На распределении" AND {{' || v_desired || '}}<TODAY();'
    || '"Просроченные платежи";'
    || 'IF({{' || v_desired || '}}<=DATE(YEAR(TODAY());MONTH(TODAY());15);'
    || '"Оплатить до 15 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=EOMONTH(TODAY());'
    || '"Оплатить до 30 числа текущего месяца";'
    || 'IF({{' || v_desired || '}}<=DATE('
    || 'IF(MONTH(TODAY())=12;YEAR(TODAY())+1;YEAR(TODAY()));'
    || 'IF(MONTH(TODAY())=12;1;MONTH(TODAY())+1);15);'
    || '"Оплатить до 15 числа следующего месяца";'
    || '"Ожидает оплаты"))))))';

  v_field := public.prp_field(v_pay_def, v_queue)
    || jsonb_build_object(
      'listOptions', v_options,
      'formula', jsonb_build_object(
        'expression', v_queue_formula,
        'decimals', 0,
        'resultType', 'text'
      )
    );
  v_pay_def := public.prp_replace_fields(v_pay_def, v_queue, v_field);

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — колонка просроченных платежей'
    );
  end if;
end;
$schema$;
