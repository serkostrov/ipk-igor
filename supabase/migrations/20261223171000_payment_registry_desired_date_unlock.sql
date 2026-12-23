-- The desired-date lookup must stay a lookup on the client.
-- Locked fields are normalized to text, which turns the registry filter into
-- a plain text box. Field ids are resolved by name.

do $schema$
declare
  v_request_id text;
  v_payment_id text;
  v_req_def jsonb;
  v_pay_def jsonb;
  v_before jsonb;
  v_cfg jsonb;
  v_link text;
  v_req_desired text;
  v_pay_desired text;
  v_field jsonb;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry desired date: request or registry not found, skipped';
    return;
  end if;

  select definition into v_req_def from public.entities where id = v_request_id;
  select definition into v_pay_def
  from public.entities
  where id = v_payment_id
  for update;
  if v_req_def is null or v_pay_def is null then
    return;
  end if;
  v_before := v_pay_def;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  v_link := coalesce(
    nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  v_req_desired := public.prp_field_id(
    v_req_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
  );
  v_pay_desired := public.prp_field_id(
    v_pay_def,
    array['Желаемая дата платежа'],
    array['lookup', 'datetime', 'text']
  );
  if v_pay_desired is null or v_link is null or v_req_desired is null then
    return;
  end if;

  v_field := public.prp_field(v_pay_def, v_pay_desired)
    || jsonb_build_object(
      'type', 'lookup',
      'lookup', jsonb_build_object(
        'relationFieldId', v_link,
        'targetFieldId', v_req_desired
      ),
      'locked', false,
      'showOnCreate', false,
      'showInTable', true,
      'showInFilters', true,
      'showOnRecord', true
    );
  v_pay_def := public.prp_replace_fields(v_pay_def, v_pay_desired, v_field);

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — желаемая дата остаётся lookup'
    );
  end if;
end;
$schema$;
