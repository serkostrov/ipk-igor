-- Payment registry board: desired payment date on the registry, waiting rows
-- stay visible, paid rows stay out of the default registry.
--
-- Field and option ids are resolved from contract_payment_settings or names.
-- No stand-specific UUIDs.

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
  v_stage_id text;
  v_stage jsonb;
  v_options jsonb;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry board: request or registry not found, skipped';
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
    array['lookup', 'datetime']
  );
  if v_link is not null and v_req_desired is not null then
    if v_pay_desired is null then
      v_pay_desired := 'field-' || gen_random_uuid()::text;
      v_pay_def := public.prp_ensure_field(
        v_pay_def,
        public.prp_base_field(v_pay_desired, 'Желаемая дата платежа', 'lookup')
          || jsonb_build_object(
            'lookup', jsonb_build_object(
              'relationFieldId', v_link,
              'targetFieldId', v_req_desired
            ),
            'locked', false,
            'showOnCreate', false,
            'showInTable', true,
            'showInFilters', true,
            'showOnRecord', true
          )
      );
    else
      v_pay_def := public.prp_replace_fields(
        v_pay_def,
        v_pay_desired,
        public.prp_field(v_pay_def, v_pay_desired)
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
          )
      );
    end if;
  end if;

  v_stage_id := nullif(btrim(v_cfg #>> '{payment,stage}'), '');
  if v_stage_id is null or public.prp_field(v_pay_def, v_stage_id) is null then
    v_stage_id := public.prp_registry_status_field(v_pay_def);
  end if;
  if v_stage_id is not null then
    v_stage := public.prp_field(v_pay_def, v_stage_id);
    select coalesce(jsonb_agg(
      case
        when public.prp_norm(opt ->> 'name') = 'ожидает оплаты'
          then (opt - 'hiddenByDefault')
        when public.prp_norm(opt ->> 'name') = 'оплачено'
          then opt || jsonb_build_object('final', true, 'hiddenByDefault', true)
        else opt
      end
      order by ord
    ), '[]'::jsonb)
    into v_options
    from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb))
      with ordinality as t(opt, ord);
    v_stage := jsonb_set(v_stage, '{listOptions}', v_options);
    v_pay_def := public.prp_replace_fields(v_pay_def, v_stage_id, v_stage);
  end if;

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — желаемая дата и статусы доски'
    );
  end if;
end;
$schema$;

-- Refresh copied lookup slots, including the desired payment date.
do $lookups$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_link text;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    return;
  end if;

  select definition into v_pay_def from public.entities where id = v_payment_id;
  v_link := coalesce(
    (
      select nullif(btrim(value #>> '{payment,requestLink}'), '')
      from public.app_documents
      where key = 'contract_payment_settings'
    ),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  if v_link is null then
    return;
  end if;

  update public.entity_records pay
  set
    field_values = pay.field_values || coalesce((
      select jsonb_object_agg(
        f ->> 'id',
        coalesce(req.field_values -> (f #>> '{lookup,targetFieldId}'), '""'::jsonb)
      )
      from jsonb_array_elements(coalesce(v_pay_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'type' = 'lookup'
        and f #>> '{lookup,relationFieldId}' = v_link
        and nullif(btrim(f #>> '{lookup,targetFieldId}'), '') is not null
    ), '{}'::jsonb),
    updated_at = now()
  from public.entity_records req
  where pay.entity_id = v_payment_id
    and req.entity_id = v_request_id
    and req.id = public.prp_first_id(pay.field_values ->> v_link);
end;
$lookups$;
