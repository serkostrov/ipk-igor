-- Payment registry:
-- a row «На распределении» has no agreed payment date;
-- the date is written when the row becomes «Ожидает оплаты» or «Оплачено»;
-- copied lookup slots are refreshed from the linked request.
-- Ids come from contract_payment_settings / names — never hard-coded stands.

create or replace function public.prp_sync_registry_agreed_date(p_request_id text)
returns void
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
  v_req_desired text;
  v_pay_date text;
  v_stage_name text;
  v_req_vals jsonb;
  v_payment_id text;
  v_pay_vals jsonb;
  v_current text;
  v_due text;
begin
  if nullif(btrim(p_request_id), '') is null then
    return;
  end if;
  if coalesce(current_setting('prp.registry_date_sync', true), '') = '1' then
    return;
  end if;
  perform set_config('prp.registry_date_sync', '1', true);

  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  if v_payment_entity is not null then
    select definition into v_pay_def from public.entities where id = v_payment_entity;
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
  v_req_desired := public.prp_field_id(
    v_req_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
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
  end if;

  select field_values into v_req_vals
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if v_req_vals is null or v_req_stage is null then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;

  v_stage_name := public.prp_option_name(
    public.prp_field(v_req_def, v_req_stage),
    public.prp_first_id(v_req_vals ->> v_req_stage)
  );

  v_payment_id := public.prp_find_payment_for_request(p_request_id);
  if v_payment_id is not null then
    select field_values into v_pay_vals
    from public.entity_records
    where id = v_payment_id
    for update;
  end if;

  if public.prp_norm(v_stage_name) = 'распределение платежей' then
    if v_req_date is not null
       and nullif(btrim(v_req_vals ->> v_req_date), '') is not null then
      update public.entity_records
      set
        field_values = jsonb_set(
          coalesce(field_values, '{}'::jsonb),
          array[v_req_date],
          '""'::jsonb,
          true
        ),
        updated_at = now()
      where id = p_request_id;
    end if;

    if v_payment_id is not null
       and v_pay_date is not null
       and nullif(btrim(v_pay_vals ->> v_pay_date), '') is not null then
      update public.entity_records
      set
        field_values = jsonb_set(
          coalesce(field_values, '{}'::jsonb),
          array[v_pay_date],
          '""'::jsonb,
          true
        ),
        updated_at = now()
      where id = v_payment_id;
    end if;
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;

  if public.prp_norm(v_stage_name) not in ('в оплате', 'оплачено') then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;
  if v_payment_id is null or v_pay_date is null then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;

  v_current := nullif(btrim(v_pay_vals ->> v_pay_date), '');
  if v_current is not null then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;

  v_due := coalesce(
    case when v_req_date is not null then nullif(btrim(v_req_vals ->> v_req_date), '') end,
    case when v_req_desired is not null then nullif(btrim(v_req_vals ->> v_req_desired), '') end
  );
  if v_due is null then
    perform set_config('prp.registry_date_sync', '', true);
    return;
  end if;

  update public.entity_records
  set
    field_values = jsonb_set(
      coalesce(field_values, '{}'::jsonb),
      array[v_pay_date],
      to_jsonb(v_due),
      true
    ),
    updated_at = now()
  where id = v_payment_id;

  perform set_config('prp.registry_date_sync', '', true);
exception
  when others then
    perform set_config('prp.registry_date_sync', '', true);
    raise;
end;
$$;

revoke all on function public.prp_sync_registry_agreed_date(text) from public;

create or replace function public.prp_sync_registry_status(p_request_id text)
returns void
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
  v_pay_stage text;
  v_pay_link text;
  v_stage_name text;
  v_status_name text;
  v_status_id text;
  v_payment_id text;
  v_current text;
begin
  if nullif(btrim(p_request_id), '') is null then
    return;
  end if;
  if coalesce(current_setting('prp.registry_status_sync', true), '') = '1' then
    return;
  end if;
  perform set_config('prp.registry_status_sync', '1', true);

  perform public.prp_sync_registry_agreed_date(p_request_id);

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_request_entity is null or v_payment_entity is null then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  select definition into v_pay_def from public.entities where id = v_payment_entity;

  v_req_stage := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  v_pay_stage := public.prp_registry_status_field(v_pay_def);
  v_pay_link := coalesce(
    nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  if v_req_stage is null or v_pay_stage is null or v_pay_link is null then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  select public.prp_option_name(
    public.prp_field(v_req_def, v_req_stage),
    public.prp_first_id(field_values ->> v_req_stage)
  )
  into v_stage_name
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity;

  v_status_name := public.prp_registry_status_name(v_stage_name);
  if v_status_name is null then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  v_status_id := public.prp_registry_option_id(v_pay_def, v_status_name);
  if v_status_id is null then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  v_payment_id := public.prp_find_payment_for_request(p_request_id);
  if v_payment_id is null then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  select public.prp_first_id(field_values ->> v_pay_stage)
  into v_current
  from public.entity_records
  where id = v_payment_id;

  if v_current is not distinct from v_status_id then
    perform set_config('prp.registry_status_sync', '', true);
    return;
  end if;

  update public.entity_records
  set
    field_values = jsonb_set(
      coalesce(field_values, '{}'::jsonb),
      array[v_pay_stage],
      to_jsonb(v_status_id),
      true
    ),
    updated_at = now()
  where id = v_payment_id;

  perform set_config('prp.registry_status_sync', '', true);
exception
  when others then
    perform set_config('prp.registry_status_sync', '', true);
    raise;
end;
$$;

revoke all on function public.prp_sync_registry_status(text) from public;

create or replace function public.prp_ensure_payment_for_request(p_request_id text)
returns text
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
  v_req public.entity_records%rowtype;
  v_existing text;
  v_req_net text;
  v_req_desired text;
  v_req_name text;
  v_req_number text;
  v_pay_link text;
  v_pay_net text;
  v_pay_desired text;
  v_pay_name text;
  v_title text;
  v_amount text;
  v_values jsonb;
  v_published int;
  v_id text;
begin
  if nullif(btrim(p_request_id), '') is null then
    return null;
  end if;

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_request_entity is null or v_payment_entity is null then
    return null;
  end if;

  select * into v_req
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if not found then
    return null;
  end if;

  v_existing := public.prp_find_payment_for_request(p_request_id);
  if v_existing is not null then
    perform public.prp_sync_registry_status(p_request_id);
    return v_existing;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  select definition, published_version
  into v_pay_def, v_published
  from public.entities
  where id = v_payment_entity;

  v_req_net := coalesce(
    nullif(btrim(v_cfg #>> '{request,net}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
      array['number', 'formula', 'text']
    )
  );
  v_req_desired := public.prp_field_id(
    v_req_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
  );
  v_req_name := public.prp_field_id(v_req_def, array['Название'], array['text']);
  v_req_number := coalesce(
    (
      select f ->> 'id'
      from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'systemKey' = 'recordNumber'
      limit 1
    ),
    public.prp_field_id(v_req_def, array['Номер'], array['text'])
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
  v_pay_desired := public.prp_field_id(
    v_pay_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
  );
  v_pay_name := public.prp_field_id(v_pay_def, array['Название'], array['text']);

  if v_pay_link is null then
    raise exception 'Не настроено поле связи реестра с заявкой';
  end if;

  v_title := coalesce(
    case when v_req_name is not null then nullif(btrim(v_req.field_values ->> v_req_name), '') end,
    case when v_req_number is not null then nullif(btrim(v_req.field_values ->> v_req_number), '') end,
    'Оплата'
  );
  v_amount := case when v_req_net is not null then v_req.field_values ->> v_req_net else null end;

  v_values := jsonb_build_object(v_pay_link, p_request_id);
  if v_pay_name is not null then
    v_values := v_values || jsonb_build_object(v_pay_name, v_title);
  end if;
  if v_pay_net is not null and v_amount is not null then
    v_values := v_values || jsonb_build_object(v_pay_net, v_amount);
  end if;
  if v_pay_desired is not null and v_req_desired is not null
     and nullif(btrim(v_req.field_values ->> v_req_desired), '') is not null then
    v_values := v_values || jsonb_build_object(
      v_pay_desired,
      v_req.field_values ->> v_req_desired
    );
  end if;

  v_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by
  ) values (
    v_id,
    v_payment_entity,
    v_values,
    coalesce(v_published, 1),
    v_req.created_by
  );

  perform public.prp_sync_registry_status(p_request_id);
  return v_id;
end;
$$;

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
  v_req_desired text;
  v_req_number text;
  v_req_source text;
  v_pay_link text;
  v_pay_net text;
  v_pay_date text;
  v_pay_name text;
  v_pay_source text;
  v_dist text;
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
  v_req_desired := public.prp_field_id(
    v_req_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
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

  select * into v_r0
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if not found then
    raise exception 'Заявка на оплату не найдена';
  end if;

  if public.prp_first_id(v_r0.field_values ->> v_req_stage) is distinct from v_dist then
    raise exception 'Отделять сумму можно только на стадии «Распределение платежей»';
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

  for v_field in
    select value from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
  loop
    v_fid := v_field ->> 'id';
    v_type := v_field ->> 'type';
    if v_fid is null then
      continue;
    end if;
    if v_fid in (
      v_req_stage,
      v_req_net,
      v_req_number,
      coalesce(v_req_source, ''),
      coalesce(v_req_date, '')
    ) then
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
    v_date := coalesce(
      nullif(btrim(p_payment_date), ''),
      nullif(btrim(v_r0.field_values ->> v_req_date), ''),
      case
        when v_req_desired is not null
          then nullif(btrim(v_r0.field_values ->> v_req_desired), '')
      end
    );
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

  -- «В оплате» already creates the registry row. Reuse it instead of inserting
  -- a second payment against the same request ceiling.
  v_p1_id := public.prp_ensure_payment_for_request(v_r1_id);
  if v_p1_id is null then
    raise exception 'Не удалось создать запись реестра для отделённой части';
  end if;

  v_p1_values := jsonb_build_object(v_pay_net, v_split::text);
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

  update public.entity_records
  set
    field_values = field_values || v_p1_values,
    updated_at = now()
  where id = v_p1_id;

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

  perform public.prp_sync_request_gross(p_request_id);
  perform public.prp_sync_request_gross(v_r1_id);
  perform public.prp_sync_registry_status(p_request_id);
  perform public.prp_sync_registry_status(v_r1_id);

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

-- Refresh copied lookup slots from the linked request.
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
    raise notice 'payment registry lookups: request or registry not found, skipped';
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

-- Existing distribution rows lose the copied agreed date; waiting/paid rows
-- keep theirs, and an empty waiting date is filled from the request.
do $backfill$
declare
  v_request_id text;
  v_row record;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    return;
  end if;

  for v_row in
    select id
    from public.entity_records
    where entity_id = v_request_id
  loop
    perform public.prp_sync_registry_status(v_row.id);
  end loop;
end;
$backfill$;
