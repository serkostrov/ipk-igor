-- Payment request distribution: stage «В распределении», founder → distribution,
-- decision + split automation, allow-list, source-request field, atomic split RPC.
-- Ids are resolved from contract_payment_settings / names — never hard-coded stands.

-- ─── Allow registry rows once the request is past founder approval ───────────

create or replace function public.prp_request_allows_payment(p_name text)
returns boolean
language sql
immutable
as $$
  select public.prp_norm(p_name) in (
    'распределение платежей',
    'в распределении',
    'в оплате',
    'оплачено'
  );
$$;

-- ─── Helpers for stage options / source field ───────────────────────────────

create or replace function public.prp_ensure_list_option(
  p_field jsonb,
  p_option_id text,
  p_name text,
  p_color text,
  p_after_name text default null
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_options jsonb := coalesce(p_field -> 'listOptions', '[]'::jsonb);
  v_opt jsonb;
  v_after int := -1;
  v_i int := 0;
  v_item jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if p_field is null or nullif(btrim(p_option_id), '') is null or nullif(btrim(p_name), '') is null then
    return p_field;
  end if;

  for v_item in select value from jsonb_array_elements(v_options)
  loop
    if public.prp_norm(v_item ->> 'name') = public.prp_norm(p_name)
       or v_item ->> 'id' = p_option_id then
      return p_field;
    end if;
    if p_after_name is not null
       and public.prp_norm(v_item ->> 'name') = public.prp_norm(p_after_name) then
      v_after := v_i;
    end if;
    v_i := v_i + 1;
  end loop;

  v_opt := jsonb_build_object(
    'id', p_option_id,
    'name', p_name,
    'color', coalesce(nullif(btrim(p_color), ''), '#a855f7'),
    'parentOptionId', null
  );

  if v_after < 0 then
    return jsonb_set(p_field, '{listOptions}', v_options || jsonb_build_array(v_opt));
  end if;

  v_i := 0;
  for v_item in select value from jsonb_array_elements(v_options)
  loop
    v_out := v_out || jsonb_build_array(v_item);
    if v_i = v_after then
      v_out := v_out || jsonb_build_array(v_opt);
    end if;
    v_i := v_i + 1;
  end loop;

  return jsonb_set(p_field, '{listOptions}', v_out);
end;
$$;

create or replace function public.prp_replace_fields(
  p_def jsonb,
  p_field_id text,
  p_field jsonb
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_item jsonb;
  v_found boolean := false;
begin
  for v_item in
    select value from jsonb_array_elements(
      case when jsonb_typeof(p_def -> 'fields') = 'array'
        then p_def -> 'fields' else '[]'::jsonb end
    )
  loop
    if v_item ->> 'id' = p_field_id then
      v_out := v_out || jsonb_build_array(p_field);
      v_found := true;
    else
      v_out := v_out || jsonb_build_array(v_item);
    end if;
  end loop;
  if not v_found then
    v_out := v_out || jsonb_build_array(p_field);
  end if;
  return jsonb_set(p_def, '{fields}', v_out);
end;
$$;

create or replace function public.prp_empty_field_access()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'reasonFieldId', null,
    'recordFieldIds', '[]'::jsonb,
    'commentFieldIds', '[]'::jsonb,
    'fieldAskOptions', '{}'::jsonb,
    'relatedReasonId', null,
    'visibleFieldIds', '[]'::jsonb,
    'relatedRecordIds', '[]'::jsonb,
    'requiredFieldIds', '[]'::jsonb,
    'relatedCommentIds', '[]'::jsonb,
    'requireAttachment', false,
    'relatedRequiredIds', '[]'::jsonb,
    'relatedVisibleFields', '[]'::jsonb
  );
$$;

create or replace function public.prp_find_payment_for_request(p_request_id text)
returns text
language plpgsql
stable
as $$
declare
  v_request_entity text;
  v_payment_entity text;
  v_link text;
  v_cfg jsonb;
  v_pay_def jsonb;
  v_id text;
begin
  if nullif(btrim(p_request_id), '') is null then
    return null;
  end if;

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_payment_entity is null then
    return null;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_pay_def from public.entities where id = v_payment_entity;
  v_link := coalesce(
    nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  if v_link is null then
    return null;
  end if;

  select r.id
  into v_id
  from public.entity_records r
  where r.entity_id = v_payment_entity
    and public.prp_first_id(r.field_values ->> v_link) = p_request_id
  order by r.created_at asc, r.id asc
  limit 1;

  return v_id;
end;
$$;

-- ─── Atomic split: cut amount X into a new request+registry pair ─────────────

create or replace function public.prp_split_payment_request_part(
  p_request_id text,
  p_split_amount numeric,
  p_payment_date text default null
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
  v_req_net text;
  v_req_date text;
  v_req_number text;
  v_req_source text;
  v_pay_link text;
  v_pay_net text;
  v_pay_date text;
  v_pay_name text;
  v_pay_source text;
  v_in_dist text;
  v_in_pay text;
  v_stage_field jsonb;
  v_r0 public.entity_records%rowtype;
  v_p0 public.entity_records%rowtype;
  v_r0_amount numeric;
  v_p0_amount numeric;
  v_split numeric;
  v_remain numeric;
  v_r1_id text;
  v_p1_id text;
  v_r1_values jsonb := '{}'::jsonb;
  v_p1_values jsonb := '{}'::jsonb;
  v_field jsonb;
  v_type text;
  v_fid text;
  v_published int;
  v_title text;
  v_date text;
begin
  if nullif(btrim(p_request_id), '') is null then
    raise exception 'Не указана заявка на оплату';
  end if;

  v_split := round(coalesce(p_split_amount, 0), 2);
  if v_split is null or v_split <= 0 then
    raise exception 'Сумма отделения должна быть больше 0';
  end if;

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_request_entity is null or v_payment_entity is null then
    raise exception 'Сущности заявки/реестра платежей не найдены';
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition, published_version
  into v_req_def, v_published
  from public.entities
  where id = v_request_entity;
  select definition into v_pay_def from public.entities where id = v_payment_entity;

  v_req_stage := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  v_req_net := coalesce(
    nullif(btrim(v_cfg #>> '{request,net}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
      array['number', 'formula', 'text']
    )
  );
  v_req_date := coalesce(
    nullif(btrim(v_cfg #>> '{request,date}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_req_number := coalesce(
    (
      select f ->> 'id'
      from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'systemKey' = 'recordNumber'
      limit 1
    ),
    public.prp_field_id(v_req_def, array['Номер'], array['text'])
  );
  v_req_source := public.prp_field_id(
    v_req_def,
    array['Исходная заявка'],
    array['relation']
  );

  v_pay_link := coalesce(
    nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  v_pay_net := coalesce(
    nullif(btrim(v_cfg #>> '{payment,net}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Сумма платежа (без НДС)', 'Сумма без НДС'],
      array['number']
    )
  );
  v_pay_date := coalesce(
    nullif(btrim(v_cfg #>> '{payment,date}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_pay_name := public.prp_field_id(v_pay_def, array['Название'], array['text']);
  v_pay_source := public.prp_field_id(
    v_pay_def,
    array['Исходная запись реестра'],
    array['relation']
  );

  if v_req_stage is null or v_req_net is null or v_pay_link is null or v_pay_net is null then
    raise exception 'Не настроены поля стадии/суммы заявки или реестра';
  end if;

  v_stage_field := public.prp_field(v_req_def, v_req_stage);
  select opt ->> 'id'
  into v_in_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в распределении'
  limit 1;
  select opt ->> 'id'
  into v_in_pay
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в оплате'
  limit 1;

  if v_in_dist is null or v_in_pay is null then
    raise exception 'Стадии «В распределении» / «В оплате» не найдены';
  end if;

  select * into v_r0
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if not found then
    raise exception 'Заявка на оплату не найдена';
  end if;

  if public.prp_first_id(v_r0.field_values ->> v_req_stage) is distinct from v_in_dist then
    raise exception 'Отделять сумму можно только на стадии «В распределении»';
  end if;

  v_r0_amount := coalesce(public.prp_amount(v_r0.field_values ->> v_req_net), 0);
  if v_split >= v_r0_amount then
    raise exception 'Отделяемая сумма должна быть меньше остатка (для всего остатка нажмите «Остаток в оплату»)';
  end if;
  v_remain := round(v_r0_amount - v_split, 2);

  select * into v_p0
  from public.entity_records
  where id = public.prp_find_payment_for_request(p_request_id)
  for update;
  if not found then
    raise exception 'У заявки нет записи реестра платежей — сначала отправьте её в распределение';
  end if;

  v_p0_amount := coalesce(public.prp_amount(v_p0.field_values ->> v_pay_net), 0);
  if abs(v_p0_amount - v_r0_amount) > 0.001 then
    raise exception 'Сумма реестра не совпадает с суммой заявки — исправьте данные перед дроблением';
  end if;

  -- Copy scalar / relation values onto the new request (skip computed + number).
  for v_field in
    select value from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
  loop
    v_fid := v_field ->> 'id';
    v_type := v_field ->> 'type';
    if v_fid is null then
      continue;
    end if;
    if v_fid in (v_req_stage, v_req_net, v_req_number, coalesce(v_req_source, '')) then
      continue;
    end if;
    if v_type in ('formula', 'rollup', 'lookup') then
      continue;
    end if;
    if v_r0.field_values ? v_fid then
      v_r1_values := v_r1_values || jsonb_build_object(v_fid, v_r0.field_values -> v_fid);
    end if;
  end loop;

  v_r1_values := v_r1_values
    || jsonb_build_object(v_req_stage, v_in_pay)
    || jsonb_build_object(v_req_net, to_jsonb(v_split::text));
  if v_req_source is not null then
    v_r1_values := v_r1_values || jsonb_build_object(v_req_source, p_request_id);
  end if;
  if v_req_date is not null then
    v_date := nullif(btrim(coalesce(p_payment_date, v_r0.field_values ->> v_req_date)), '');
    if v_date is not null then
      v_r1_values := v_r1_values || jsonb_build_object(v_req_date, v_date);
    end if;
  end if;

  v_r1_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by
  ) values (
    v_r1_id,
    v_request_entity,
    v_r1_values,
    coalesce(v_published, v_r0.schema_version, 1),
    v_r0.created_by
  );

  v_title := coalesce(
    nullif(btrim(v_r1_values ->> public.prp_field_id(v_req_def, array['Название'], array['text'])), ''),
    nullif(btrim(v_r0.field_values ->> public.prp_field_id(v_req_def, array['Название'], array['text'])), ''),
    'Оплата'
  );

  v_p1_values := jsonb_build_object(
    v_pay_link, v_r1_id,
    v_pay_net, v_split::text
  );
  if v_pay_name is not null then
    v_p1_values := v_p1_values || jsonb_build_object(v_pay_name, v_title);
  end if;
  if v_pay_date is not null and v_req_date is not null
     and nullif(btrim(v_r1_values ->> v_req_date), '') is not null then
    v_p1_values := v_p1_values || jsonb_build_object(
      v_pay_date, v_r1_values ->> v_req_date
    );
  end if;
  if v_pay_source is not null then
    v_p1_values := v_p1_values || jsonb_build_object(v_pay_source, v_p0.id);
  end if;

  v_p1_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by
  ) values (
    v_p1_id,
    v_payment_entity,
    v_p1_values,
    coalesce(
      (select published_version from public.entities where id = v_payment_entity),
      v_p0.schema_version,
      1
    ),
    v_p0.created_by
  );

  update public.entity_records
  set
    field_values = field_values || jsonb_build_object(v_pay_net, v_remain::text),
    updated_at = now()
  where id = v_p0.id;

  update public.entity_records
  set
    field_values = field_values || jsonb_build_object(v_req_net, v_remain::text),
    updated_at = now()
  where id = v_r0.id;

  return jsonb_build_object(
    'requestId', p_request_id,
    'newRequestId', v_r1_id,
    'newPaymentId', v_p1_id,
    'splitAmount', v_split,
    'remainder', v_remain,
    'paymentId', v_p0.id
  );
end;
$$;

revoke all on function public.prp_split_payment_request_part(text, numeric, text) from public;
do $grants$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.prp_split_payment_request_part(text, numeric, text)
      to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.prp_split_payment_request_part(text, numeric, text)
      to service_role;
  end if;
end;
$grants$;

-- ─── Schema + automation wiring ─────────────────────────────────────────────

do $migration$
declare
  v_request_id text;
  v_payment_id text;
  v_req_def jsonb;
  v_pay_def jsonb;
  v_req_before jsonb;
  v_pay_before jsonb;
  v_stage_field_id text;
  v_stage_field jsonb;
  v_opt_dist text;
  v_opt_in_dist text;
  v_opt_in_pay text;
  v_source_field text;
  v_pay_source_field text;
  v_req_net text;
  v_req_date text;
  v_req_name text;
  v_pay_link text;
  v_pay_net text;
  v_pay_date text;
  v_pay_name text;
  v_process_id text;
  v_scenario_id text;
  v_founder record;
  v_assignee jsonb;
  v_actions jsonb;
  v_view_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_fname text;
  v_decision_id constant text := 'atpl-prp-distribution-decision';
  v_split_id constant text := 'atpl-prp-distribution-split';
  v_out_pay_id constant text := 'aout-prp-dist-to-pay';
  v_out_split_id constant text := 'aout-prp-dist-to-split';
  v_out_remain_id constant text := 'aout-prp-dist-remain-pay';
  v_create_pay_id constant text := 'aact-prp-dist-create-pay';
  v_create_split_id constant text := 'aact-prp-dist-create-split';
  v_outcomes jsonb;
  v_outcome jsonb;
  v_action jsonb;
  v_new_outcomes jsonb;
  v_empty_access jsonb := public.prp_empty_field_access();
  v_field_access jsonb;
  v_visible jsonb;
  v_mappings jsonb;
  v_name_tpl text;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'payment distribution: request entity not found, skipped';
    return;
  end if;

  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_payment_id is null then
    raise notice 'payment distribution: payment entity not found, skipped';
    return;
  end if;

  select definition into v_req_def from public.entities where id = v_request_id for update;
  select definition into v_pay_def from public.entities where id = v_payment_id for update;
  v_req_before := v_req_def;
  v_pay_before := v_pay_def;

  v_stage_field_id := public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list']);
  if v_stage_field_id is null then
    raise notice 'payment distribution: stage field missing, skipped';
    return;
  end if;

  v_stage_field := public.prp_field(v_req_def, v_stage_field_id);

  -- Ensure «Распределение платежей» then «В распределении».
  select opt ->> 'id' into v_opt_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  if v_opt_dist is null then
    v_opt_dist := 'list-prp-payment-distribution';
    v_stage_field := public.prp_ensure_list_option(
      v_stage_field,
      v_opt_dist,
      'Распределение платежей',
      '#a855f7',
      'Утверждение учредителем'
    );
  end if;

  select opt ->> 'id' into v_opt_in_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в распределении'
  limit 1;
  if v_opt_in_dist is null then
    v_opt_in_dist := 'list-prp-payment-in-distribution';
    v_stage_field := public.prp_ensure_list_option(
      v_stage_field,
      v_opt_in_dist,
      'В распределении',
      '#c084fc',
      'Распределение платежей'
    );
  end if;

  select opt ->> 'id' into v_opt_in_pay
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в оплате'
  limit 1;

  v_req_def := public.prp_replace_fields(v_req_def, v_stage_field_id, v_stage_field);

  -- «Исходная заявка» on request.
  v_source_field := public.prp_field_id(
    v_req_def,
    array['Исходная заявка'],
    array['relation']
  );
  if v_source_field is null then
    v_source_field := 'field-prp-request-source';
    v_req_def := public.prp_ensure_field(
      v_req_def,
      public.prp_base_field(v_source_field, 'Исходная заявка', 'relation')
        || jsonb_build_object(
          'relationEntityId', v_request_id,
          'hint', 'Заявка, от которой отделена эта часть',
          'showInTable', true,
          'showInFilters', true,
          'showOnCreate', false,
          'colSpan', 2
        )
    );
  end if;

  -- Optional audit link on registry.
  v_pay_source_field := public.prp_field_id(
    v_pay_def,
    array['Исходная запись реестра'],
    array['relation']
  );
  if v_pay_source_field is null then
    v_pay_source_field := 'field-prp-payment-source';
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(v_pay_source_field, 'Исходная запись реестра', 'relation')
        || jsonb_build_object(
          'relationEntityId', v_payment_id,
          'hint', 'Запись реестра, от которой отделена эта часть',
          'showInTable', false,
          'showInFilters', true,
          'showOnCreate', false,
          'colSpan', 2
        )
    );
  end if;

  if v_req_def is distinct from v_req_before then
    perform public.prp_publish(
      v_request_id,
      v_req_def,
      'Заявка на оплату — стадия «В распределении» и исходная заявка'
    );
  end if;
  if v_pay_def is distinct from v_pay_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — исходная запись реестра'
    );
  end if;

  -- Re-read after publish.
  select definition into v_req_def from public.entities where id = v_request_id;
  select definition into v_pay_def from public.entities where id = v_payment_id;

  v_req_net := public.prp_field_id(
    v_req_def,
    array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
    array['number', 'formula', 'text']
  );
  v_req_date := public.prp_field_id(
    v_req_def,
    array['Согласованная плановая дата', 'Плановая дата'],
    array['datetime']
  );
  v_req_name := public.prp_field_id(v_req_def, array['Название'], array['text']);
  v_pay_link := public.prp_field_id(
    v_pay_def,
    array['Заявка на оплату', 'Заявки на оплату'],
    array['relation']
  );
  v_pay_net := public.prp_field_id(
    v_pay_def,
    array['Сумма платежа (без НДС)', 'Сумма без НДС'],
    array['number']
  );
  v_pay_date := public.prp_field_id(
    v_pay_def,
    array['Согласованная плановая дата', 'Плановая дата'],
    array['datetime']
  );
  v_pay_name := public.prp_field_id(v_pay_def, array['Название'], array['text']);
  v_source_field := public.prp_field_id(
    v_req_def,
    array['Исходная заявка'],
    array['relation']
  );

  if to_regclass('public.automation_processes') is null
     or to_regclass('public.automation_task_templates') is null then
    raise notice 'payment distribution: automation tables missing, schema-only done';
    return;
  end if;

  if v_opt_in_pay is null then
    raise notice 'payment distribution: «В оплате» missing, automation skipped';
    return;
  end if;

  select p.id, s.id
  into v_process_id, v_scenario_id
  from public.automation_processes p
  join public.automation_scenarios s on s.process_id = p.id
  where p.entity_id = v_request_id
  order by s.is_default desc nulls last, s.priority asc nulls last, s.id
  limit 1;

  if v_process_id is null or v_scenario_id is null then
    raise notice 'payment distribution: process/scenario not found, skipped automation';
    return;
  end if;

  -- Founder «Согласовано» → «Распределение платежей» (not «В оплате»).
  for v_founder in
    select t.*
    from public.automation_task_templates t
    where t.scenario_id = v_scenario_id
      and t.trigger_option_id in (
        select opt ->> 'id'
        from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
        where public.prp_norm(opt ->> 'name') = 'утверждение учредителем'
      )
  loop
    v_assignee := v_founder.assignee;
    v_actions := coalesce(v_founder.actions, '[]'::jsonb);
    v_new_outcomes := '[]'::jsonb;
    for v_outcome in select value from jsonb_array_elements(coalesce(v_founder.outcomes, '[]'::jsonb))
    loop
      if public.prp_norm(v_outcome ->> 'label') = 'согласовано' then
        v_outcome := jsonb_set(
          v_outcome,
          '{actions}',
          (
            select coalesce(jsonb_agg(
              case
                when a ->> 'kind' = 'setField'
                     and a ->> 'fieldId' = v_stage_field_id
                then jsonb_set(a, '{value}', to_jsonb(v_opt_dist))
                else a
              end
            ), '[]'::jsonb)
            from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb)) a
          )
        );
      end if;
      v_new_outcomes := v_new_outcomes || jsonb_build_array(v_outcome);
    end loop;

    update public.automation_task_templates
    set outcomes = v_new_outcomes, updated_at = now()
    where id = v_founder.id;

    if to_regclass('public.automation_tasks') is not null then
      update public.automation_tasks t
      set
        config = jsonb_set(t.config, '{outcomes}', v_new_outcomes),
        updated_at = now()
      where t.template_id = v_founder.id
        and t.status in ('pending', 'returned');
    end if;
  end loop;

  if v_assignee is null then
    v_assignee := jsonb_build_object(
      'type', 'fixedUsers',
      'userIds', '[]'::jsonb,
      'completeWhen', 'all'
    );
  end if;

  -- View fields for distribution tasks (same useful set as founder when present).
  if jsonb_typeof(v_actions) = 'array' then
    null;
  else
    v_actions := '[]'::jsonb;
  end if;

  for v_fname in
    select unnest(array[
      'Название',
      'Контрагент',
      'Статья затрат',
      'Сумма платежа (без НДС)',
      'Ставка НДС',
      'НДС',
      'Сумма платежа  (с НДС)',
      'Сумма платежа (с НДС)',
      'Согласованная плановая дата',
      'Желаемая дата платежа',
      'Юрлицо',
      'Договор',
      'Проект',
      'Сделка',
      'Инициатор',
      'Комментарий к платежу'
    ])
  loop
    v_field := null;
    select f into v_field
    from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
    where public.prp_norm(f ->> 'name') = public.prp_norm(v_fname)
    limit 1;
    if v_field is not null then
      v_view_fields := v_view_fields || jsonb_build_array(v_field ->> 'id');
    end if;
  end loop;

  if jsonb_array_length(v_view_fields) > 0 then
    v_actions := jsonb_build_array(
      jsonb_build_object(
        'id', 'aact-prp-dist-view-fields',
        'kind', 'viewField',
        'fieldIds', v_view_fields,
        'entityFields', '[]'::jsonb,
        'relatedFields', '[]'::jsonb
      )
    );
  end if;

  v_visible := v_view_fields;
  v_field_access := v_empty_access || jsonb_build_object(
    'visibleFieldIds', v_visible,
    'recordFieldIds', case
      when v_req_date is not null then jsonb_build_array(v_req_date)
      else '[]'::jsonb
    end,
    'requiredFieldIds', case
      when v_req_date is not null then jsonb_build_array(v_req_date)
      else '[]'::jsonb
    end
  );

  v_mappings := '[]'::jsonb;
  if v_pay_name is not null and v_req_name is not null then
    v_mappings := v_mappings || jsonb_build_array(
      jsonb_build_object(
        'targetFieldId', v_pay_name,
        'source', '{{' || v_req_name || '}}'
      )
    );
  end if;
  if v_pay_net is not null and v_req_net is not null then
    v_mappings := v_mappings || jsonb_build_array(
      jsonb_build_object(
        'targetFieldId', v_pay_net,
        'source', '{{' || v_req_net || '}}'
      )
    );
  end if;
  if v_pay_date is not null and v_req_date is not null then
    v_mappings := v_mappings || jsonb_build_array(
      jsonb_build_object(
        'targetFieldId', v_pay_date,
        'source', '{{' || v_req_date || '}}'
      )
    );
  end if;

  v_name_tpl := case
    when v_req_name is not null then 'Заявка на оплату {{' || v_req_name || '}}'
    else 'Заявка на оплату'
  end;

  -- Decision on «Распределение платежей».
  insert into public.automation_task_templates (
    id, scenario_id, name, name_template, trigger_option_id, step_order,
    is_blocking, kind, launch_conditions, assignee, watchers, outcomes, sla, materials
  ) values (
    v_decision_id,
    v_scenario_id,
    'Распределить платежи по заявке ' || v_name_tpl,
    'Распределить платежи по заявке ' || v_name_tpl,
    v_opt_dist,
    0,
    true,
    'decision',
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    v_assignee,
    '[]'::jsonb,
    jsonb_build_array(
      jsonb_build_object(
        'id', v_out_pay_id,
        'label', 'В оплату',
        'color', '#84cc16',
        'isReturn', false,
        'buttonMode', 'auto',
        'keepFilledData', true,
        'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
        'fieldAccess', v_empty_access,
        'actions', jsonb_build_array(
          jsonb_build_object(
            'id', 'aact-prp-dist-set-pay',
            'kind', 'setField',
            'fieldId', v_stage_field_id,
            'value', v_opt_in_pay
          ),
          jsonb_build_object(
            'id', v_create_pay_id,
            'kind', 'createRecord',
            'entityId', v_payment_id,
            'mappings', v_mappings
          )
        )
      ),
      jsonb_build_object(
        'id', v_out_split_id,
        'label', 'В распределение',
        'color', '#a855f7',
        'isReturn', false,
        'buttonMode', 'auto',
        'keepFilledData', true,
        'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
        'fieldAccess', v_empty_access,
        'actions', jsonb_build_array(
          jsonb_build_object(
            'id', 'aact-prp-dist-set-split',
            'kind', 'setField',
            'fieldId', v_stage_field_id,
            'value', v_opt_in_dist
          ),
          jsonb_build_object(
            'id', v_create_split_id,
            'kind', 'createRecord',
            'entityId', v_payment_id,
            'mappings', v_mappings
          )
        )
      )
    ),
    null,
    '[]'::jsonb
  )
  on conflict (id) do update set
    scenario_id = excluded.scenario_id,
    name = excluded.name,
    name_template = excluded.name_template,
    trigger_option_id = excluded.trigger_option_id,
    step_order = excluded.step_order,
    is_blocking = excluded.is_blocking,
    kind = excluded.kind,
    launch_conditions = excluded.launch_conditions,
    assignee = excluded.assignee,
    outcomes = excluded.outcomes,
    updated_at = now();

  update public.automation_task_templates
  set
    actions = v_actions,
    field_access = v_field_access,
    view_fields_placement = 'afterSelect',
    enabled = true,
    description = 'Решение учредителя: отправить всю сумму в оплату или дробить.',
    updated_at = now()
  where id = v_decision_id;

  -- Split task on «В распределении».
  insert into public.automation_task_templates (
    id, scenario_id, name, name_template, trigger_option_id, step_order,
    is_blocking, kind, launch_conditions, assignee, watchers, outcomes, sla, materials
  ) values (
    v_split_id,
    v_scenario_id,
    'Дробление платежа по заявке ' || v_name_tpl,
    'Дробление платежа по заявке ' || v_name_tpl,
    v_opt_in_dist,
    0,
    true,
    'single',
    jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    v_assignee,
    '[]'::jsonb,
    jsonb_build_array(
      jsonb_build_object(
        'id', v_out_remain_id,
        'label', 'Остаток в оплату',
        'color', '#84cc16',
        'isReturn', false,
        'buttonMode', 'auto',
        'keepFilledData', true,
        'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
        'fieldAccess', v_empty_access,
        'actions', jsonb_build_array(
          jsonb_build_object(
            'id', 'aact-prp-dist-remain-set',
            'kind', 'setField',
            'fieldId', v_stage_field_id,
            'value', v_opt_in_pay
          )
        )
      )
    ),
    null,
    '[]'::jsonb
  )
  on conflict (id) do update set
    scenario_id = excluded.scenario_id,
    name = excluded.name,
    name_template = excluded.name_template,
    trigger_option_id = excluded.trigger_option_id,
    step_order = excluded.step_order,
    is_blocking = excluded.is_blocking,
    kind = excluded.kind,
    launch_conditions = excluded.launch_conditions,
    assignee = excluded.assignee,
    outcomes = excluded.outcomes,
    updated_at = now();

  update public.automation_task_templates
  set
    actions = v_actions,
    field_access = v_field_access,
    view_fields_placement = 'afterSelect',
    enabled = true,
    description = 'Отделите части в оплату, затем отправьте остаток.',
    updated_at = now()
  where id = v_split_id;

  -- Refresh open task snapshots for the new templates.
  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set
      config = jsonb_build_object(
        'id', tpl.id,
        'sla', tpl.sla,
        'kind', tpl.kind,
        'name', tpl.name,
        'actions', coalesce(tpl.actions, '[]'::jsonb),
        'enabled', coalesce(tpl.enabled, true),
        'assignee', tpl.assignee,
        'outcomes', tpl.outcomes,
        'watchers', coalesce(tpl.watchers, '[]'::jsonb),
        'materials', coalesce(tpl.materials, '[]'::jsonb),
        'stepOrder', tpl.step_order,
        'isBlocking', tpl.is_blocking,
        'scenarioId', tpl.scenario_id,
        'description', coalesce(tpl.description, ''),
        'fieldAccess', coalesce(tpl.field_access, '{}'::jsonb),
        'launchPhase', tpl.launch_phase,
        'nameTemplate', tpl.name_template,
        'triggerOptionId', tpl.trigger_option_id,
        'launchConditions', tpl.launch_conditions,
        'viewFieldsPlacement', tpl.view_fields_placement
      ),
      updated_at = now()
    from public.automation_task_templates tpl
    where t.template_id = tpl.id
      and tpl.id in (v_decision_id, v_split_id)
      and t.status in ('pending', 'returned');
  end if;
end;
$migration$;
