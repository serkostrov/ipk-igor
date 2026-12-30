-- Send the remainder of a payment request from «Распределение платежей»
-- to «В оплате». The only required input is the agreed payment date.
-- Field and option ids come from contract_payment_settings / names.

create or replace function public.prp_send_payment_request_to_pay(
  p_request_id text,
  p_payment_date text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_payment_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_pay_def jsonb;
  v_req_stage text;
  v_req_date text;
  v_req_net text;
  v_pay_date text;
  v_pay_link text;
  v_stage_field jsonb;
  v_dist text;
  v_in_pay text;
  v_date text;
  v_request public.entity_records%rowtype;
  v_amount numeric;
  v_payment_id text;
  v_blocking text;
  v_values jsonb;
begin
  if nullif(btrim(p_request_id), '') is null then
    raise exception 'Не указана заявка на оплату';
  end if;

  v_date := nullif(btrim(coalesce(p_payment_date, '')), '');
  if v_date is null or v_date !~ '^\d{4}-\d{2}-\d{2}' then
    raise exception 'Укажите дату платежа';
  end if;
  v_date := substr(v_date, 1, 10);

  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    raise exception 'Сущность заявки на оплату не найдена';
  end if;
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);

  select value into v_cfg
  from public.app_documents
  where key = 'contract_payment_settings';
  select definition into v_req_def
  from public.entities
  where id = v_request_entity;
  if v_payment_entity is not null then
    select definition into v_pay_def
    from public.entities
    where id = v_payment_entity;
  end if;

  v_req_stage := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  v_req_date := coalesce(
    nullif(btrim(v_cfg #>> '{request,date}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_req_net := coalesce(
    nullif(btrim(v_cfg #>> '{request,net}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
      array['number', 'formula', 'text']
    )
  );
  if v_pay_def is not null then
    v_pay_date := coalesce(
      nullif(btrim(v_cfg #>> '{payment,date}'), ''),
      public.prp_field_id(
        v_pay_def,
        array['Согласованная плановая дата', 'Плановая дата'],
        array['datetime']
      )
    );
    v_pay_link := coalesce(
      nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
      public.prp_field_id(
        v_pay_def,
        array['Заявка на оплату', 'Заявки на оплату'],
        array['relation']
      )
    );
  end if;

  if v_req_stage is null or v_req_date is null then
    raise exception 'Не настроены поля стадии или даты заявки';
  end if;

  v_stage_field := public.prp_field(v_req_def, v_req_stage);
  select opt ->> 'id'
  into v_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  select opt ->> 'id'
  into v_in_pay
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в оплате'
  limit 1;

  if v_dist is null or v_in_pay is null then
    raise exception 'Стадии «Распределение платежей» / «В оплате» не найдены';
  end if;

  select * into v_request
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if not found then
    raise exception 'Заявка на оплату не найдена';
  end if;

  if public.prp_first_id(v_request.field_values ->> v_req_stage) is distinct from v_dist then
    raise exception 'В оплату можно отправить только заявку на стадии «Распределение платежей»';
  end if;

  v_amount := coalesce(public.prp_amount(v_request.field_values ->> v_req_net), 0);
  if v_amount <= 0 then
    raise exception 'У заявки нет остатка для перевода в оплату';
  end if;

  v_payment_id := public.prp_find_payment_for_request(p_request_id);
  if v_payment_id is null then
    v_payment_id := public.prp_ensure_payment_for_request(p_request_id);
  end if;
  if v_payment_id is null then
    raise exception 'У заявки нет записи реестра платежей';
  end if;

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set
      status = 'completed',
      outcome_id = coalesce(
        (
          select o ->> 'id'
          from jsonb_array_elements(
            case
              when jsonb_typeof(t.config -> 'outcomes') = 'array'
                then t.config -> 'outcomes'
              else '[]'::jsonb
            end
          ) o
          where public.prp_norm(o ->> 'label') = 'остаток в оплату'
          limit 1
        ),
        t.outcome_id
      ),
      updated_at = now()
    where t.record_id = p_request_id
      and t.status in ('pending', 'returned')
      and (
        t.template_id = 'atpl-prp-distribution-split'
        or public.prp_norm(t.name) like '%дроблени%'
      );

    select string_agg(coalesce(nullif(btrim(t.name), ''), 'Задача'), ', ')
    into v_blocking
    from public.automation_tasks t
    where t.record_id = p_request_id
      and t.status in ('pending', 'returned')
      and t.is_blocking = true
      and coalesce(t.config ->> 'kind', '') not in ('autofill', 'actions');

    if v_blocking is not null and btrim(v_blocking) <> '' then
      raise exception 'Сначала выполните: %', v_blocking;
    end if;
  end if;

  -- Stage and date are written together: while the request is still on
  -- distribution the registry sync clears the agreed date.
  v_values := coalesce(v_request.field_values, '{}'::jsonb)
    || jsonb_build_object(v_req_stage, v_in_pay, v_req_date, v_date);

  update public.entity_records
  set field_values = v_values, updated_at = now()
  where id = p_request_id;

  perform public.prp_sync_registry_status(p_request_id);

  if v_pay_date is not null then
    update public.entity_records
    set
      field_values = jsonb_set(
        coalesce(field_values, '{}'::jsonb),
        array[v_pay_date],
        to_jsonb(v_date),
        true
      ),
      updated_at = now()
    where id = v_payment_id
      and (
        nullif(btrim(field_values ->> v_pay_date), '') is null
        or left(btrim(field_values ->> v_pay_date), 10) is distinct from v_date
      );
  end if;

  return jsonb_build_object(
    'requestId', p_request_id,
    'paymentId', v_payment_id,
    'paymentDate', v_date
  );
end;
$$;

revoke all on function public.prp_send_payment_request_to_pay(text, text) from public;
do $grants$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.prp_send_payment_request_to_pay(text, text)
      to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.prp_send_payment_request_to_pay(text, text)
      to service_role;
  end if;
end;
$grants$;
