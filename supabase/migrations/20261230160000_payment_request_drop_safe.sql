-- Бухгалтер с 1 уровнем ДДС сейфы не видит и выплаты из сейфа не проводит.
-- Задание «Оплатить счет» оставляет дату и кошелёк. Кошельки с сейфами
-- в оплату заявки не попадают, поле «Сейф оплаты» с карточки снимается.

create or replace function public.prp_payment_picker_allows(
  p_target_entity text,
  p_candidate_id text,
  p_form_record_id text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_form_entity text;
  v_wallet_entity text;
begin
  if p_form_record_id is null or btrim(p_form_record_id) = '' then
    return true;
  end if;
  if to_regprocedure('public.prp_find_request_entity()') is null
     or to_regprocedure('public.prp_wallet_keeps_safes(text)') is null then
    return true;
  end if;

  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return true;
  end if;

  select er.entity_id
  into v_form_entity
  from public.entity_records er
  where er.id = p_form_record_id;
  if v_form_entity is distinct from v_request_entity then
    return true;
  end if;

  select nullif(btrim(coalesce(config #>> '{wallets,entityId}', '')), '')
  into v_wallet_entity
  from public.dds_settings
  where id = 'default';
  if v_wallet_entity is null or p_target_entity is distinct from v_wallet_entity then
    return true;
  end if;

  return not public.prp_wallet_keeps_safes(p_candidate_id);
end;
$$;

create or replace function public.prp_hide_payment_safe_field()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_req_def jsonb;
  v_before jsonb;
  v_safe_field text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return;
  end if;
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_safe_field := public.prp_field_id(v_req_def, array['Сейф оплаты'], array['relation']);
  if v_safe_field is null then
    return;
  end if;

  v_before := v_req_def;
  v_req_def := jsonb_set(
    v_req_def,
    '{fields}',
    (
      select coalesce(jsonb_agg(
        case
          when f ->> 'id' = v_safe_field then
            f || jsonb_build_object(
              'showOnRecord', false,
              'showOnCreate', false,
              'showInTable', false,
              'showInFilters', false,
              'hint', ''
            )
          when f ->> 'name' in ('Кошелёк оплаты', 'Кошелек оплаты') then
            f || jsonb_build_object(
              'hint', 'Кошелёк, с которого ушли деньги. Заполняет бухгалтер при оплате.'
            )
          else f
        end
        order by ord
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
        with ordinality as t(f, ord)
    )
  );

  if v_req_def is distinct from v_before then
    perform public.prp_publish(
      v_request_entity,
      v_req_def,
      'Оплата заявки без сейфа'
    );
  end if;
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
  v_dds_entity text;
  v_wallet_entity text;
  v_request_entity text;
  v_link_field text;
  v_existing text;
  v_date_field text;
  v_wallet_field text;
  v_pay_date text;
  v_wallet text;
  v_wallet_legal text;
  v_req_legal text;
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
  if v_dds_entity is null or v_wallet_entity is null then
    return null;
  end if;

  select definition into v_req_def from public.entities where id = v_request_entity;
  select definition into v_dds_def from public.entities where id = v_dds_entity;
  select definition into v_wallet_def from public.entities where id = v_wallet_entity;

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

  v_pay_date := public.prp_dds_date(v_req.field_values ->> v_date_field);
  v_wallet := public.prp_first_id(v_req.field_values ->> v_wallet_field);

  if v_pay_date is null then
    raise exception 'Укажите дату фактической оплаты';
  end if;
  if v_wallet is null then
    raise exception 'Укажите кошелёк оплаты';
  end if;
  if public.prp_wallet_keeps_safes(v_wallet) then
    raise exception 'Оплата из сейфа в этом задании недоступна';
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

create or replace function public.prp_task_fields_without(
  p_ids jsonb,
  p_drop text
)
returns jsonb
language sql
immutable
as $$
  select coalesce(jsonb_agg(to_jsonb(value) order by n), '[]'::jsonb)
  from jsonb_array_elements_text(coalesce(p_ids, '[]'::jsonb)) with ordinality as t(value, n)
  where p_drop is null
     or btrim(p_drop) = ''
     or value is distinct from p_drop;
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
  v_access := v_access || jsonb_build_object(
    'visibleFieldIds', public.prp_task_fields_without(v_access -> 'visibleFieldIds', p_safe_field),
    'requiredFieldIds', public.prp_task_fields_without(v_access -> 'requiredFieldIds', p_safe_field),
    'recordFieldIds', public.prp_task_fields_without(v_access -> 'recordFieldIds', p_safe_field)
  );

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

-- Relation picker: on a payment request, wallets that keep safes are omitted.
create or replace function public.er_record_options_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q jsonb := coalesce(p_query, '{}'::jsonb);
  v_def jsonb;
  v_search text;
  v_offset int := 0;
  v_limit int := 20;
  v_selected_ids text[] := array[]::text[];
  v_exclude_ids text[] := array[]::text[];
  v_relation_filter jsonb;
  v_form jsonb;
  v_source_entity_id text;
  v_source_def jsonb;
  v_source_values jsonb := '{}'::jsonb;
  v_form_record_id text;
  v_form_field_id text;
  v_belonging_field_id text;
  v_target_parent_entity_id text;
  v_nested_parent_field_id text;
  v_parent_link_field_id text;
  v_items jsonb := '[]'::jsonb;
  v_total int := 0;
  v_selected jsonb := '[]'::jsonb;
  v_missing_selected text[] := array[]::text[];
  v_sel_id text;
  v_sel_rec public.entity_records%rowtype;
begin
  if jsonb_typeof(v_q) <> 'object' then
    raise exception 'p_query must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  if v_q ? 'offset' and jsonb_typeof(v_q -> 'offset') <> 'null' then
    begin
      v_offset := (v_q ->> 'offset')::int;
    exception when others then
      raise exception 'Invalid offset'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_offset < 0 then
      raise exception 'offset must be >= 0'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  if v_q ? 'limit' and jsonb_typeof(v_q -> 'limit') <> 'null' then
    begin
      v_limit := (v_q ->> 'limit')::int;
    exception when others then
      raise exception 'Invalid limit'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_limit < 0 or v_limit > 100 then
      raise exception 'limit must be between 0 and 100'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  if jsonb_typeof(v_q -> 'selectedIds') = 'array' then
    select coalesce(array_agg(distinct btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_selected_ids
    from jsonb_array_elements_text(v_q -> 'selectedIds') as x;
  end if;

  if jsonb_typeof(v_q -> 'excludeIds') = 'array' then
    select coalesce(array_agg(btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_exclude_ids
    from jsonb_array_elements_text(v_q -> 'excludeIds') as x;
  end if;

  v_search := v_q ->> 'search';
  v_relation_filter := case when jsonb_typeof(v_q -> 'relationFilter') = 'object' then v_q -> 'relationFilter' else null end;
  v_form := case when jsonb_typeof(v_q -> 'form') = 'object' then v_q -> 'form' else null end;

  v_def := public.er_entity_def(p_entity_id);
  if v_def is null or not public.er_entity_may(p_viewer, p_entity_id, 'read') then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'selected', '[]'::jsonb,
      'missingSelectedIds', to_jsonb(v_selected_ids)
    );
  end if;

  if v_form is not null then
    v_form_record_id := nullif(btrim(coalesce(v_form ->> 'recordId', '')), '');
    v_form_field_id := nullif(btrim(coalesce(v_form ->> 'fieldId', '')), '');
    v_source_values := case when jsonb_typeof(v_form -> 'values') = 'object' then v_form -> 'values' else '{}'::jsonb end;
    v_source_entity_id := public.er_infer_form_entity_id(v_form, v_relation_filter);
    if v_source_entity_id is not null then
      v_source_def := public.er_entity_def(v_source_entity_id);
    end if;

    if v_form_record_id is not null then
      if v_form_field_id is not null and v_source_def is not null then
        if coalesce(public.er_field_def(v_source_def, v_form_field_id) ->> 'type', '') = 'belonging'
           and public.er_field_relation_target(public.er_field_def(v_source_def, v_form_field_id)) = p_entity_id then
          v_belonging_field_id := v_form_field_id;
        end if;
      end if;
      if v_belonging_field_id is null and coalesce(v_source_entity_id, p_entity_id) = p_entity_id then
        select f ->> 'id' into v_belonging_field_id
        from jsonb_array_elements(public.er_entity_fields(v_def)) as f
        where (f ->> 'type') = 'belonging'
          and public.er_field_relation_target(f) = p_entity_id
        limit 1;
      end if;
    end if;

    v_target_parent_entity_id := nullif(btrim(coalesce(v_def ->> 'parentEntityId', '')), '');
    if v_target_parent_entity_id is not null and v_source_def is not null then
      select f ->> 'id' into v_parent_link_field_id
      from jsonb_array_elements(public.er_entity_fields(v_def)) as f
      where (f ->> 'type') = 'relation'
        and public.er_field_relation_target(f) = v_target_parent_entity_id
      limit 1;

      if v_parent_link_field_id is not null then
        select f ->> 'id' into v_nested_parent_field_id
        from jsonb_array_elements(public.er_entity_fields(v_source_def)) as f
        where (f ->> 'type') = 'relation'
          and (v_form_field_id is null or (f ->> 'id') <> v_form_field_id)
          and public.er_field_relation_target(f) = v_target_parent_entity_id
        limit 1;
      end if;
    end if;
  end if;

  foreach v_sel_id in array v_selected_ids loop
    select r.* into v_sel_rec
    from public.entity_records r
    where r.id = v_sel_id and r.entity_id = p_entity_id
    limit 1;
    if found and public.er_record_visible(p_viewer, v_sel_rec) then
      v_selected := v_selected || jsonb_build_array(
        jsonb_build_object(
          'id', v_sel_rec.id,
          'entityId', v_sel_rec.entity_id,
          'label', public.er_record_label_text(v_sel_rec.entity_id, v_sel_rec.field_values, 0)
        )
      );
    else
      v_missing_selected := v_missing_selected || v_sel_id;
    end if;
  end loop;

  with matched as (
    select
      r.id,
      r.entity_id,
      public.er_record_label_text(r.entity_id, r.field_values, 0) as label
    from public.entity_records r
    where r.entity_id = p_entity_id
      and (cardinality(v_exclude_ids) = 0 or not (r.id = any(v_exclude_ids)))
      and public.er_record_visible(p_viewer, r)
      and public.er_option_candidate_matches(
        p_viewer,
        p_entity_id,
        v_def,
        r,
        v_relation_filter,
        v_source_entity_id,
        v_source_def,
        v_source_values,
        v_form_record_id,
        v_belonging_field_id,
        v_nested_parent_field_id,
        v_parent_link_field_id
      )
      and (
        to_regprocedure('public.prp_payment_picker_allows(text, text, text)') is null
        or public.prp_payment_picker_allows(p_entity_id, r.id, v_form_record_id)
      )
      and (
        v_search is null
        or public.er_formula_trim(v_search) = ''
        or public.er_search_match(p_viewer, v_def, r, '{}'::jsonb, v_search)
      )
  ),
  paged as (
    select
      m.id,
      m.entity_id,
      m.label,
      row_number() over (order by public.er_formula_lower(m.label) asc, m.id asc) as ord
    from matched m
    order by public.er_formula_lower(m.label) asc, m.id asc
    offset v_offset
    limit v_limit
  )
  select
    (select count(*)::int from matched),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object('id', p.id, 'entityId', p.entity_id, 'label', p.label)
          order by p.ord
        )
        from paged p
      ),
      '[]'::jsonb
    )
  into v_total, v_items;

  return jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'selected', v_selected,
    'missingSelectedIds', to_jsonb(v_missing_selected)
  );
end;
$$;

select public.prp_hide_payment_safe_field();
select public.prp_configure_payment_dds_tasks();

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
