-- When a payment request becomes «Оплачено», create one DDS expense from the
-- request. The accountant fills payment date, wallet and, if the wallet keeps
-- safes, the safe on the payment task. Ids come from contract_payment_settings,
-- dds_settings and field names. Already paid requests are left untouched.

create or replace function public.prp_dds_ref_field(p_ref jsonb)
returns text
language sql
immutable
as $$
  select case
    when p_ref is null or jsonb_typeof(p_ref) <> 'object' then null
    when jsonb_typeof(p_ref -> 'path') = 'array'
      and jsonb_array_length(p_ref -> 'path') = 1
      then nullif(btrim(p_ref -> 'path' ->> 0), '')
    else null
  end;
$$;

create or replace function public.prp_dds_date(p_value text)
returns text
language sql
immutable
as $$
  select case
    when coalesce(p_value, '') ~ '^\d{4}-\d{2}-\d{2}'
      then substring(p_value from 1 for 10)
    else null
  end;
$$;

create or replace function public.prp_dds_amount_text(p_value text)
returns text
language plpgsql
immutable
as $$
declare
  v_amount numeric;
begin
  v_amount := public.prp_amount(p_value);
  if v_amount is null then
    return null;
  end if;
  return trim(to_char(v_amount, 'FM999999999990.00'));
end;
$$;

-- Settings IDs win only when the field still exists on the entity.
-- TEST keeps a stale counterparty id in contract_payment_settings.
create or replace function public.prp_def_field(
  p_def jsonb,
  p_cfg_id text,
  p_names text[],
  p_types text[] default null
)
returns text
language plpgsql
stable
as $$
declare
  v_id text := nullif(btrim(coalesce(p_cfg_id, '')), '');
  v_field jsonb;
begin
  if v_id is not null then
    v_field := public.prp_field(p_def, v_id);
    if v_field is not null
       and (
         p_types is null
         or (v_field ->> 'type') = any (p_types)
       ) then
      return v_id;
    end if;
  end if;
  return public.prp_field_id(p_def, p_names, p_types);
end;
$$;

create or replace function public.prp_ensure_payment_dds_schema()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_dds_entity text;
  v_wallet_entity text;
  v_safe_entity text;
  v_wallet_legal text;
  v_safe_wallet text;
  v_req_def jsonb;
  v_dds_def jsonb;
  v_legal_field text;
  v_before jsonb;
  v_field jsonb;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return;
  end if;

  select config into v_before from public.dds_settings where id = 'default';
  -- v_before reused below as config
  v_dds_entity := nullif(btrim(coalesce(v_before #>> '{operations,entityId}', '')), '');
  v_wallet_entity := nullif(btrim(coalesce(v_before #>> '{wallets,entityId}', '')), '');
  v_safe_entity := nullif(btrim(coalesce(v_before #>> '{safes,entityId}', '')), '');
  v_wallet_legal := public.prp_dds_ref_field(v_before #> '{wallets,legalEntity}');
  v_safe_wallet := public.prp_dds_ref_field(v_before #> '{safes,wallet}');

  if v_dds_entity is null or v_wallet_entity is null then
    return;
  end if;
  if not exists (select 1 from public.entities where id = v_dds_entity)
     or not exists (select 1 from public.entities where id = v_wallet_entity) then
    return;
  end if;

  select definition into v_req_def from public.entities where id = v_request_entity;
  select definition into v_dds_def from public.entities where id = v_dds_entity;
  v_legal_field := public.prp_def_field(
    v_req_def,
    (select value #>> '{request,legal}' from public.app_documents where key = 'contract_payment_settings'),
    array['Юрлицо'],
    array['relation']
  );

  v_before := v_req_def;
  v_field := public.prp_base_field('field-prp-pay-date', 'Дата оплаты', 'datetime')
    || jsonb_build_object(
      'showOnCreate', false,
      'showInTable', false,
      'hint', 'Фактическая дата оплаты. Заполняет бухгалтер в задании «Оплатить счет».'
    );
  v_req_def := public.prp_ensure_field(v_req_def, v_field);

  v_field := public.prp_base_field('field-prp-pay-wallet', 'Кошелёк оплаты', 'relation')
    || jsonb_build_object(
      'showOnCreate', false,
      'showInTable', false,
      'relationEntityId', v_wallet_entity,
      'hint', 'Кошелёк, с которого ушли деньги. Заполняет бухгалтер при оплате.'
    );
  if v_legal_field is not null and v_wallet_legal is not null then
    v_field := v_field || jsonb_build_object(
      'relationFilter', jsonb_build_object(
        'matches', jsonb_build_array(
          jsonb_build_object(
            'sourceFieldId', v_legal_field,
            'targetFieldId', v_wallet_legal
          )
        ),
        'conditions', '[]'::jsonb
      )
    );
  end if;
  v_req_def := public.prp_ensure_field(v_req_def, v_field);

  if v_safe_entity is not null
     and exists (select 1 from public.entities where id = v_safe_entity) then
    v_field := public.prp_base_field('field-prp-pay-safe', 'Сейф оплаты', 'relation')
      || jsonb_build_object(
        'showOnCreate', false,
        'showInTable', false,
        'relationEntityId', v_safe_entity,
        'hint', 'Нужен, если выбран кошелёк с сейфами.',
        'visibilityConditions', jsonb_build_array(
          jsonb_build_object(
            'id', 'condition-prp-pay-safe',
            'fieldId', coalesce(
              public.prp_field_id(v_req_def, array['Кошелёк оплаты'], array['relation']),
              'field-prp-pay-wallet'
            ),
            'operator', 'notEmpty'
          )
        )
      );
    if v_safe_wallet is not null then
      v_field := v_field || jsonb_build_object(
        'relationFilter', jsonb_build_object(
          'matches', jsonb_build_array(
            jsonb_build_object(
              'sourceFieldId', coalesce(
                public.prp_field_id(v_req_def, array['Кошелёк оплаты'], array['relation']),
                'field-prp-pay-wallet'
              ),
              'targetFieldId', v_safe_wallet
            )
          ),
          'conditions', '[]'::jsonb
        )
      );
    end if;
    v_req_def := public.prp_ensure_field(v_req_def, v_field);
  end if;

  if v_req_def is distinct from v_before then
    perform public.prp_publish(
      v_request_entity,
      v_req_def,
      'Поля оплаты заявки для операции ДДС'
    );
  end if;

  v_before := v_dds_def;
  v_field := public.prp_base_field('field-prp-dds-request', 'Заявка на оплату', 'relation')
    || jsonb_build_object(
      'showOnCreate', false,
      'showInTable', false,
      'locked', true,
      'relationEntityId', v_request_entity,
      'hint', 'Заявка, по оплате которой создана операция.'
    );
  v_dds_def := public.prp_ensure_field(v_dds_def, v_field);
  if v_dds_def is distinct from v_before then
    perform public.prp_publish(
      v_dds_entity,
      v_dds_def,
      'Связь операции ДДС с заявкой на оплату'
    );
  end if;
end;
$$;

create or replace function public.prp_wallet_keeps_safes(p_wallet text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_safe_entity text;
  v_safe_wallet text;
begin
  if p_wallet is null then
    return false;
  end if;
  select config into v_cfg from public.dds_settings where id = 'default';
  v_safe_entity := nullif(btrim(coalesce(v_cfg #>> '{safes,entityId}', '')), '');
  v_safe_wallet := public.prp_dds_ref_field(v_cfg #> '{safes,wallet}');
  if v_safe_entity is null or v_safe_wallet is null then
    return false;
  end if;
  return exists (
    select 1
    from public.entity_records er
    where er.entity_id = v_safe_entity
      and public.prp_first_id(er.field_values ->> v_safe_wallet) = p_wallet
  );
end;
$$;

create or replace function public.prp_dds_vat_option(p_dds_def jsonb, p_rate_field text, p_rate text)
returns text
language plpgsql
stable
as $$
declare
  v_field jsonb;
  v_norm text;
  v_id text;
begin
  v_norm := public.prp_norm(replace(coalesce(p_rate, ''), ',', '.'));
  if v_norm = '' or p_rate_field is null then
    return null;
  end if;
  -- 22.00 and 22 are the same rate.
  if v_norm ~ '^[0-9]+(\.0+)?$' then
    v_norm := split_part(v_norm, '.', 1);
  end if;
  v_field := public.prp_field(p_dds_def, p_rate_field);
  if v_field is null then
    return null;
  end if;
  if coalesce(v_field ->> 'type', '') <> 'list' then
    return p_rate;
  end if;

  select opt ->> 'id'
  into v_id
  from jsonb_array_elements(
    case when jsonb_typeof(v_field -> 'listOptions') = 'array'
      then v_field -> 'listOptions' else '[]'::jsonb end
  ) opt
  where public.prp_norm(opt ->> 'name') = v_norm
  limit 1;

  if v_id is null and v_norm in ('0', 'без ндс') then
    select opt ->> 'id'
    into v_id
    from jsonb_array_elements(
      case when jsonb_typeof(v_field -> 'listOptions') = 'array'
        then v_field -> 'listOptions' else '[]'::jsonb end
    ) opt
    where public.prp_norm(opt ->> 'name') in ('0', 'без ндс')
    order by case when public.prp_norm(opt ->> 'name') = '0' then 0 else 1 end
    limit 1;
  end if;
  return v_id;
end;
$$;

create or replace function public.prp_create_dds_for_paid_request(p_request_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_pay_cfg jsonb;
  v_req record;
  v_req_def jsonb;
  v_dds_def jsonb;
  v_wallet_def jsonb;
  v_safe_def jsonb;
  v_dds_entity text;
  v_wallet_entity text;
  v_safe_entity text;
  v_request_entity text;
  v_link_field text;
  v_existing text;
  v_date_field text;
  v_wallet_field text;
  v_safe_field text;
  v_pay_date text;
  v_wallet text;
  v_safe text;
  v_wallet_legal text;
  v_req_legal text;
  v_safe_wallet text;
  v_level int;
  v_wallet_level int;
  v_name text;
  v_article text;
  v_counterparty text;
  v_legal text;
  v_deal text;
  v_employee text;
  v_net text;
  v_gross text;
  v_vat text;
  v_rate text;
  v_rate_option text;
  v_values jsonb := '{}'::jsonb;
  v_id text;
  v_published int;
  v_ops jsonb;
begin
  v_request_entity := public.prp_find_request_entity();
  select * into v_req from public.entity_records where id = p_request_id;
  if v_req.id is null or v_req.entity_id is distinct from v_request_entity then
    return null;
  end if;

  select config into v_cfg from public.dds_settings where id = 'default';
  v_ops := coalesce(v_cfg -> 'operations', '{}'::jsonb);
  v_dds_entity := nullif(btrim(coalesce(v_ops ->> 'entityId', '')), '');
  v_wallet_entity := nullif(btrim(coalesce(v_cfg #>> '{wallets,entityId}', '')), '');
  v_safe_entity := nullif(btrim(coalesce(v_cfg #>> '{safes,entityId}', '')), '');
  if v_dds_entity is null or v_wallet_entity is null then
    return null;
  end if;

  select definition into v_req_def from public.entities where id = v_request_entity;
  select definition into v_dds_def from public.entities where id = v_dds_entity;
  select definition into v_wallet_def from public.entities where id = v_wallet_entity;
  if v_safe_entity is not null then
    select definition into v_safe_def from public.entities where id = v_safe_entity;
  end if;

  v_link_field := public.prp_field_id(v_dds_def, array['Заявка на оплату'], array['relation']);
  if v_link_field is not null then
    select er.id into v_existing
    from public.entity_records er
    where er.entity_id = v_dds_entity
      and public.prp_first_id(er.field_values ->> v_link_field) = p_request_id
    order by er.created_at
    limit 1;
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  select value into v_pay_cfg from public.app_documents where key = 'contract_payment_settings';

  v_date_field := public.prp_field_id(v_req_def, array['Дата оплаты'], array['datetime']);
  v_wallet_field := public.prp_field_id(v_req_def, array['Кошелёк оплаты', 'Кошелек оплаты'], array['relation']);
  v_safe_field := public.prp_field_id(v_req_def, array['Сейф оплаты'], array['relation']);

  v_pay_date := public.prp_dds_date(v_req.field_values ->> v_date_field);
  v_wallet := public.prp_first_id(v_req.field_values ->> v_wallet_field);
  v_safe := public.prp_first_id(v_req.field_values ->> v_safe_field);

  if v_pay_date is null then
    raise exception 'Укажите дату фактической оплаты';
  end if;
  if v_wallet is null then
    raise exception 'Укажите кошелёк оплаты';
  end if;

  v_req_legal := public.prp_first_id(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,legal}',
      array['Юрлицо'],
      array['relation']
    )
  );
  v_wallet_legal := public.prp_first_id(
    (select field_values from public.entity_records where id = v_wallet)
      ->> public.prp_dds_ref_field(v_cfg #> '{wallets,legalEntity}')
  );
  if v_req_legal is null then
    raise exception 'В заявке не указано юрлицо';
  end if;
  if v_wallet_legal is distinct from v_req_legal then
    raise exception 'Кошелёк должен принадлежать юрлицу заявки';
  end if;

  if to_regprocedure('public.dds_caller_level()') is not null
     and to_regprocedure('public.dds_wallet_level(text)') is not null then
    v_level := public.dds_caller_level();
    v_wallet_level := coalesce(public.dds_wallet_level(v_wallet), 1);
    if v_level is not null and v_wallet_level > v_level then
      raise exception 'Этот кошелёк недоступен для вашего уровня ДДС';
    end if;
  end if;

  if public.prp_wallet_keeps_safes(v_wallet) then
    if v_safe is null then
      raise exception 'У кошелька есть сейфы — укажите сейф оплаты';
    end if;
    v_safe_wallet := public.prp_first_id(
      (select field_values from public.entity_records where id = v_safe and entity_id = v_safe_entity)
        ->> public.prp_dds_ref_field(v_cfg #> '{safes,wallet}')
    );
    if v_safe_wallet is distinct from v_wallet then
      raise exception 'Сейф должен принадлежать кошельку оплаты';
    end if;
  else
    -- Bank wallets do not keep a safe. Ignore a leftover choice.
    v_safe := null;
  end if;

  v_name := nullif(btrim(v_req.field_values ->> public.prp_field_id(v_req_def, array['Название'], array['text'])), '');
  v_article := public.prp_first_id(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,article}',
      array['Статья затрат', 'Статья'],
      array['relation']
    )
  );
  v_counterparty := public.prp_first_id(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,counterparty}',
      array['Контрагент'],
      array['relation']
    )
  );
  v_legal := v_req_legal;
  v_deal := public.prp_first_id(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,deal}',
      array['Сделка'],
      array['relation']
    )
  );
  v_employee := public.prp_first_id(
    v_req.field_values ->> public.prp_field_id(v_req_def, array['Сотрудник'], array['relation'])
  );
  v_net := public.prp_dds_amount_text(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,net}',
      array['Сумма платежа (без НДС)']
    )
  );
  v_gross := public.prp_dds_amount_text(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,gross}',
      array['Сумма платежа  (с НДС)', 'Сумма платежа (с НДС)']
    )
  );
  v_vat := public.prp_dds_amount_text(
    v_req.field_values ->> public.prp_def_field(
      v_req_def,
      v_pay_cfg #>> '{request,vat}',
      array['НДС']
    )
  );
  v_rate := nullif(btrim(v_req.field_values ->> public.prp_def_field(
    v_req_def,
    v_pay_cfg #>> '{request,rate}',
    array['Ставка НДС']
  )), '');

  if v_vat is null
     and public.prp_amount(v_gross) is not null
     and public.prp_amount(v_net) is not null then
    v_vat := public.prp_dds_amount_text(
      (public.prp_amount(v_gross) - public.prp_amount(v_net))::text
    );
  end if;
  if v_net is null
     and public.prp_amount(v_gross) is not null
     and public.prp_amount(v_vat) is not null then
    v_net := public.prp_dds_amount_text(
      (public.prp_amount(v_gross) - public.prp_amount(v_vat))::text
    );
  end if;
  if v_gross is null
     and public.prp_amount(v_net) is not null
     and public.prp_amount(v_vat) is not null then
    v_gross := public.prp_dds_amount_text(
      (public.prp_amount(v_net) + public.prp_amount(v_vat))::text
    );
  end if;

  if v_name is null then
    raise exception 'В заявке не указано название';
  end if;
  if v_article is null then
    raise exception 'В заявке не указана статья затрат';
  end if;
  if v_counterparty is null then
    raise exception 'В заявке не указан контрагент';
  end if;
  if v_gross is null and v_net is null then
    raise exception 'В заявке не указана сумма платежа';
  end if;
  if v_rate is null then
    raise exception 'В заявке не указана ставка НДС';
  end if;

  v_rate_option := public.prp_dds_vat_option(
    v_dds_def,
    public.prp_dds_ref_field(v_ops -> 'vatRate'),
    v_rate
  );
  if v_rate_option is null then
    raise exception 'Ставка НДС заявки не найдена в операции ДДС';
  end if;

  if public.prp_dds_ref_field(v_ops -> 'date') is null
     or public.prp_dds_ref_field(v_ops -> 'wallet') is null
     or public.prp_dds_ref_field(v_ops -> 'article') is null
     or nullif(btrim(coalesce(v_ops ->> 'movementExpenseOption', '')), '') is null
     or public.prp_dds_ref_field(v_ops -> 'movement') is null then
    raise exception 'Не настроена операция ДДС';
  end if;

  v_values := jsonb_build_object(
    public.prp_field_id(v_dds_def, array['Название'], array['text']), v_name,
    public.prp_dds_ref_field(v_ops -> 'date'), v_pay_date,
    public.prp_dds_ref_field(v_ops -> 'wallet'), v_wallet,
    public.prp_dds_ref_field(v_ops -> 'article'), v_article,
    public.prp_dds_ref_field(v_ops -> 'movement'), v_ops ->> 'movementExpenseOption',
    public.prp_dds_ref_field(v_ops -> 'vatRate'), v_rate_option
  );

  if public.prp_dds_ref_field(v_ops -> 'legalEntity') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'legalEntity'), v_legal);
  end if;
  if public.prp_dds_ref_field(v_ops -> 'counterparty') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'counterparty'), v_counterparty);
  end if;
  if v_deal is not null and public.prp_field_id(v_dds_def, array['Сделка'], array['relation']) is not null then
    v_values := v_values || jsonb_build_object(
      public.prp_field_id(v_dds_def, array['Сделка'], array['relation']),
      v_deal
    );
  end if;
  if v_employee is not null and public.prp_field_id(v_dds_def, array['Сотрудник'], array['relation']) is not null then
    v_values := v_values || jsonb_build_object(
      public.prp_field_id(v_dds_def, array['Сотрудник'], array['relation']),
      v_employee
    );
  end if;
  if v_safe is not null and public.prp_dds_ref_field(v_ops -> 'safe') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'safe'), v_safe);
  end if;
  if v_link_field is not null then
    v_values := v_values || jsonb_build_object(v_link_field, p_request_id);
  end if;
  if v_gross is not null and public.prp_dds_ref_field(v_ops -> 'amountWithVat') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'amountWithVat'), v_gross);
  end if;
  if v_net is not null and public.prp_dds_ref_field(v_ops -> 'amountWithoutVat') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'amountWithoutVat'), v_net);
  end if;
  if v_vat is not null and public.prp_field_id(v_dds_def, array['НДС']) is not null then
    v_values := v_values || jsonb_build_object(public.prp_field_id(v_dds_def, array['НДС']), v_vat);
  end if;
  if public.prp_dds_ref_field(v_ops -> 'verified') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'verified'), 'false');
  end if;
  if public.prp_field_id(v_dds_def, array['Проверено'], array['boolean']) is not null then
    v_values := v_values || jsonb_build_object(
      public.prp_field_id(v_dds_def, array['Проверено'], array['boolean']),
      'false'
    );
  end if;
  if public.prp_dds_ref_field(v_ops -> 'archived') is not null then
    v_values := v_values || jsonb_build_object(public.prp_dds_ref_field(v_ops -> 'archived'), 'false');
  end if;

  -- Drop keys that resolved to null field ids.
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  into v_values
  from jsonb_each(v_values)
  where key is not null and btrim(key) <> '';

  if to_regprocedure('public.dds_check_operation_wallet(jsonb)') is not null then
    perform public.dds_check_operation_wallet(v_values);
  end if;

  v_id := 'record-' || gen_random_uuid()::text;
  select coalesce(published_version, 1) into v_published
  from public.entities where id = v_dds_entity;

  insert into public.entity_records (id, entity_id, field_values, schema_version, created_by)
  values (v_id, v_dds_entity, v_values, coalesce(v_published, 1), v_req.created_by);

  return v_id;
end;
$$;

create or replace function public.prp_dds_on_request_paid()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_old_stage text;
  v_new_stage text;
  v_dds_entity text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null or new.entity_id is distinct from v_request_entity then
    return new;
  end if;

  select config into v_cfg from public.dds_settings where id = 'default';
  v_dds_entity := nullif(btrim(coalesce(v_cfg #>> '{operations,entityId}', '')), '');
  if v_dds_entity is null then
    return new;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := public.prp_def_field(
    v_req_def,
    v_cfg #>> '{request,stage}',
    array['Стадия', 'Статус'],
    array['list']
  );
  if v_stage_id is null then
    return new;
  end if;

  v_new_stage := public.prp_option_name(
    public.prp_field(v_req_def, v_stage_id),
    public.prp_first_id(new.field_values ->> v_stage_id)
  );
  if public.prp_norm(v_new_stage) is distinct from 'оплачено' then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    v_old_stage := public.prp_option_name(
      public.prp_field(v_req_def, v_stage_id),
      public.prp_first_id(old.field_values ->> v_stage_id)
    );
    if public.prp_norm(v_old_stage) = 'оплачено' then
      return new;
    end if;
  else
    return new;
  end if;

  perform public.prp_create_dds_for_paid_request(new.id);
  return new;
end;
$$;

create or replace function public.prp_payment_task_access(
  p_access jsonb,
  p_date_field text,
  p_wallet_field text,
  p_safe_field text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_access jsonb := coalesce(p_access, '{}'::jsonb);
  v_visible jsonb;
  v_required jsonb;
  v_record jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(value) order by n), '[]'::jsonb)
  into v_visible
  from (
    select value, min(n) as n
    from (
      select value, n
      from jsonb_array_elements_text(coalesce(v_access -> 'visibleFieldIds', '[]'::jsonb)) with ordinality as t(value, n)
      union all
      select p_date_field, 1000
      union all
      select p_wallet_field, 1001
      union all
      select p_safe_field, 1002
    ) s
    where value is not null and btrim(value) <> ''
    group by value
  ) d;

  select coalesce(jsonb_agg(to_jsonb(value) order by n), '[]'::jsonb)
  into v_required
  from (
    select value, min(n) as n
    from (
      select value, n
      from jsonb_array_elements_text(coalesce(v_access -> 'requiredFieldIds', '[]'::jsonb)) with ordinality as t(value, n)
      union all
      select p_date_field, 1000
      union all
      select p_wallet_field, 1001
    ) s
    where value is not null and btrim(value) <> ''
    group by value
  ) d;

  select coalesce(jsonb_agg(to_jsonb(value) order by n), '[]'::jsonb)
  into v_record
  from (
    select value, min(n) as n
    from (
      select value, n
      from jsonb_array_elements_text(coalesce(v_access -> 'recordFieldIds', '[]'::jsonb)) with ordinality as t(value, n)
      union all
      select p_date_field, 1000
      union all
      select p_wallet_field, 1001
      union all
      select p_safe_field, 1002
    ) s
    where value is not null and btrim(value) <> ''
    group by value
  ) d;

  return v_access || jsonb_build_object(
    'visibleFieldIds', v_visible,
    'requiredFieldIds', v_required,
    'recordFieldIds', v_record
  );
end;
$$;

create or replace function public.prp_payment_task_outcomes(
  p_outcomes jsonb,
  p_stage_field text,
  p_paid_option text,
  p_dds_entity text,
  p_date_field text,
  p_wallet_field text,
  p_safe_field text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_outcome jsonb;
  v_actions jsonb;
  v_action jsonb;
  v_next jsonb := '[]'::jsonb;
  v_sets_paid boolean;
begin
  if jsonb_typeof(p_outcomes) <> 'array' then
    return p_outcomes;
  end if;

  for v_outcome in select value from jsonb_array_elements(p_outcomes)
  loop
    v_sets_paid := false;
    v_actions := '[]'::jsonb;
    for v_action in
      select value from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb))
    loop
      if v_action ->> 'kind' = 'createRecord'
         and v_action ->> 'entityId' = p_dds_entity then
        continue;
      end if;
      if v_action ->> 'kind' = 'setField'
         and v_action ->> 'fieldId' = p_stage_field
         and v_action ->> 'value' = p_paid_option then
        v_sets_paid := true;
      end if;
      v_actions := v_actions || jsonb_build_array(v_action);
    end loop;

    if v_sets_paid then
      v_outcome := jsonb_set(v_outcome, '{actions}', v_actions, true);
      v_outcome := jsonb_set(
        v_outcome,
        '{fieldAccess}',
        public.prp_payment_task_access(
          v_outcome -> 'fieldAccess',
          p_date_field,
          p_wallet_field,
          p_safe_field
        ),
        true
      );
    end if;
    v_next := v_next || jsonb_build_array(v_outcome);
  end loop;

  return v_next;
end;
$$;

create or replace function public.prp_configure_payment_dds_tasks()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_req_def jsonb;
  v_cfg jsonb;
  v_stage_field text;
  v_paid_option text;
  v_date_field text;
  v_wallet_field text;
  v_safe_field text;
  v_dds_entity text;
  v_row record;
  v_outcomes jsonb;
  v_access jsonb;
  v_sets_paid boolean;
begin
  if to_regclass('public.automation_task_templates') is null then
    return;
  end if;

  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return;
  end if;
  select definition into v_req_def from public.entities where id = v_request_entity;
  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  v_stage_field := public.prp_def_field(
    v_req_def,
    v_cfg #>> '{request,stage}',
    array['Стадия', 'Статус'],
    array['list']
  );
  select opt ->> 'id' into v_paid_option
  from jsonb_array_elements(coalesce(public.prp_field(v_req_def, v_stage_field) -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'оплачено'
  limit 1;

  v_date_field := public.prp_field_id(v_req_def, array['Дата оплаты'], array['datetime']);
  v_wallet_field := public.prp_field_id(v_req_def, array['Кошелёк оплаты', 'Кошелек оплаты'], array['relation']);
  v_safe_field := public.prp_field_id(v_req_def, array['Сейф оплаты'], array['relation']);
  select nullif(btrim(config #>> '{operations,entityId}'), '')
  into v_dds_entity
  from public.dds_settings
  where id = 'default';

  if v_stage_field is null or v_paid_option is null or v_date_field is null or v_wallet_field is null then
    return;
  end if;

  for v_row in
    select t.id, t.outcomes, t.field_access
    from public.automation_task_templates t
    join public.automation_scenarios s on s.id = t.scenario_id
    join public.automation_processes p on p.id = s.process_id
    where p.entity_id = v_request_entity
  loop
    v_outcomes := public.prp_payment_task_outcomes(
      v_row.outcomes,
      v_stage_field,
      v_paid_option,
      v_dds_entity,
      v_date_field,
      v_wallet_field,
      v_safe_field
    );
    select exists (
      select 1
      from jsonb_array_elements(coalesce(v_outcomes, '[]'::jsonb)) outcome,
           jsonb_array_elements(coalesce(outcome -> 'actions', '[]'::jsonb)) action
      where action ->> 'kind' = 'setField'
        and action ->> 'fieldId' = v_stage_field
        and action ->> 'value' = v_paid_option
    ) into v_sets_paid;
    v_access := case
      when v_sets_paid then public.prp_payment_task_access(
        v_row.field_access,
        v_date_field,
        v_wallet_field,
        v_safe_field
      )
      else v_row.field_access
    end;
    if v_outcomes is distinct from v_row.outcomes
       or v_access is distinct from v_row.field_access then
      update public.automation_task_templates
      set outcomes = v_outcomes,
          field_access = v_access,
          updated_at = now()
      where id = v_row.id;
    end if;
  end loop;

  for v_row in
    select id, config
    from public.automation_tasks
    where entity_id = v_request_entity
      and status is distinct from 'completed'
  loop
    v_outcomes := public.prp_payment_task_outcomes(
      v_row.config -> 'outcomes',
      v_stage_field,
      v_paid_option,
      v_dds_entity,
      v_date_field,
      v_wallet_field,
      v_safe_field
    );
    select exists (
      select 1
      from jsonb_array_elements(coalesce(v_outcomes, '[]'::jsonb)) outcome,
           jsonb_array_elements(coalesce(outcome -> 'actions', '[]'::jsonb)) action
      where action ->> 'kind' = 'setField'
        and action ->> 'fieldId' = v_stage_field
        and action ->> 'value' = v_paid_option
    ) into v_sets_paid;
    v_access := case
      when v_sets_paid then public.prp_payment_task_access(
        v_row.config -> 'fieldAccess',
        v_date_field,
        v_wallet_field,
        v_safe_field
      )
      else v_row.config -> 'fieldAccess'
    end;
    if v_outcomes is distinct from (v_row.config -> 'outcomes')
       or v_access is distinct from (v_row.config -> 'fieldAccess') then
      update public.automation_tasks
      set config = jsonb_set(
            jsonb_set(v_row.config, '{outcomes}', coalesce(v_outcomes, '[]'::jsonb), true),
            '{fieldAccess}',
            coalesce(v_access, '{}'::jsonb),
            true
          ),
          updated_at = now()
      where id = v_row.id;
    end if;
  end loop;
end;
$$;

select public.prp_ensure_payment_dds_schema();
select public.prp_configure_payment_dds_tasks();

drop trigger if exists entity_records_prp_dds_on_paid on public.entity_records;
create trigger entity_records_prp_dds_on_paid
  after update on public.entity_records
  for each row
  execute function public.prp_dds_on_request_paid();

-- Payroll marks a salary request paid after the payment task. Reuse the DDS
-- operation already created for that request instead of inserting a second one
-- without a wallet.
do $$
begin
  if to_regprocedure('public.payroll_mark_paid_from_request(text)') is null then
    return;
  end if;

  execute $fn$
create or replace function public.payroll_mark_paid_from_request(p_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  v_payout public.payroll_payouts;
  v_cfg jsonb := public.payroll_config();
  v_dds text := v_cfg ->> 'ddsEntityId';
  v_dds_id text;
  v_stage text;
  v_paid_opt text;
  v_req record;
  v_link text;
begin
  perform public.payroll_require_auth();
  select * into v_req from public.entity_records where id = p_request_id;
  if v_req.id is null then
    return jsonb_build_object('ok', false);
  end if;
  select opt ->> 'id' into v_paid_opt
  from public.entities e,
       jsonb_array_elements(e.definition -> 'fields') f,
       jsonb_array_elements(f -> 'listOptions') opt
  where e.id = v_req.entity_id
    and public.payroll_norm(f ->> 'name') = 'стадия'
    and public.payroll_norm(opt ->> 'name') = 'оплачено'
  limit 1;
  v_stage := v_req.field_values ->> public.payroll_field_id(v_req.entity_id, 'Стадия');
  if v_paid_opt is not null and v_stage is distinct from v_paid_opt then
    return jsonb_build_object('ok', false, 'reason', 'not_paid');
  end if;
  select * into v_payout from public.payroll_payouts where payment_request_id = p_request_id;
  if v_payout.id is null then
    return jsonb_build_object('ok', false);
  end if;
  if v_dds is not null and v_payout.dds_record_id is null then
    select public.prp_field_id(e.definition, array['Заявка на оплату'], array['relation'])
    into v_link
    from public.entities e
    where e.id = v_dds;
    if v_link is not null then
      select er.id into v_dds_id
      from public.entity_records er
      where er.entity_id = v_dds
        and public.prp_first_id(er.field_values ->> v_link) = p_request_id
      order by er.created_at
      limit 1;
    end if;
    if v_dds_id is null then
      v_dds_id := 'record-' || gen_random_uuid()::text;
      insert into public.entity_records (id, entity_id, field_values, created_by, schema_version)
      values (
        v_dds_id,
        v_dds,
        jsonb_strip_nulls(jsonb_build_object(
          public.payroll_field_id(v_dds, 'Название'), 'Выплата зарплаты',
          public.payroll_field_id(v_dds, 'Дата'), to_char(current_date, 'YYYY-MM-DD'),
          public.payroll_field_id(v_dds, 'Юрлицо'), public.payroll_user_value(v_payout.employee_id, 'legal'),
          public.payroll_field_id(v_dds, 'Статья'), v_req.field_values ->> public.payroll_field_id(v_req.entity_id, 'Статья затрат'),
          public.payroll_field_id(v_dds, 'Сотрудник'), v_payout.employee_id,
          public.payroll_field_id(v_dds, 'Всего с НДС'), v_payout.amount::text,
          public.payroll_field_id(v_dds, 'Сумма без НДС'), v_payout.amount::text
        )),
        public.payroll_viewer_user_id(),
        (select published_version from public.entities where id = v_dds)
      );
    end if;
  else
    v_dds_id := v_payout.dds_record_id;
  end if;
  update public.payroll_payouts
  set status = 'paid', paid_at = current_date, dds_record_id = v_dds_id
  where id = v_payout.id;
  return jsonb_build_object('ok', true, 'ddsId', v_dds_id);
end;
$body$;
  $fn$;
end;
$$;

revoke all on function public.prp_create_dds_for_paid_request(text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.prp_create_dds_for_paid_request(text) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.prp_create_dds_for_paid_request(text) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.prp_create_dds_for_paid_request(text) to service_role;
  end if;
end;
$$;
