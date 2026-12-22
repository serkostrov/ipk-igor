-- Create the payment-registry row when a request enters «Распределение платежей».
-- The founder decision no longer creates that row on «В оплату» / «В распределение».
-- Ids are resolved from contract_payment_settings / names — never hard-coded stands.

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
  v_req_date text;
  v_req_desired text;
  v_req_name text;
  v_req_number text;
  v_pay_link text;
  v_pay_net text;
  v_pay_date text;
  v_pay_desired text;
  v_pay_name text;
  v_pay_stage text;
  v_draft_opt text;
  v_title text;
  v_amount text;
  v_due text;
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
  v_pay_date := coalesce(
    nullif(btrim(v_cfg #>> '{payment,date}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_pay_desired := public.prp_field_id(
    v_pay_def,
    array['Желаемая дата платежа', 'Дата платежа'],
    array['datetime']
  );
  v_pay_name := public.prp_field_id(v_pay_def, array['Название'], array['text']);
  v_pay_stage := coalesce(
    nullif(btrim(v_cfg #>> '{payment,stage}'), ''),
    public.prp_field_id(v_pay_def, array['Стадия', 'Статус'], array['list'])
  );

  if v_pay_link is null then
    raise exception 'Не настроено поле связи реестра с заявкой';
  end if;

  v_title := coalesce(
    case when v_req_name is not null then nullif(btrim(v_req.field_values ->> v_req_name), '') end,
    case when v_req_number is not null then nullif(btrim(v_req.field_values ->> v_req_number), '') end,
    'Оплата'
  );
  v_amount := case when v_req_net is not null then v_req.field_values ->> v_req_net else null end;
  v_due := coalesce(
    case when v_req_date is not null then nullif(btrim(v_req.field_values ->> v_req_date), '') end,
    case when v_req_desired is not null then nullif(btrim(v_req.field_values ->> v_req_desired), '') end
  );

  v_values := jsonb_build_object(v_pay_link, p_request_id);
  if v_pay_name is not null then
    v_values := v_values || jsonb_build_object(v_pay_name, v_title);
  end if;
  if v_pay_net is not null and v_amount is not null then
    v_values := v_values || jsonb_build_object(v_pay_net, v_amount);
  end if;
  if v_pay_date is not null and v_due is not null then
    v_values := v_values || jsonb_build_object(v_pay_date, v_due);
  end if;
  if v_pay_desired is not null and v_req_desired is not null
     and nullif(btrim(v_req.field_values ->> v_req_desired), '') is not null then
    v_values := v_values || jsonb_build_object(
      v_pay_desired,
      v_req.field_values ->> v_req_desired
    );
  end if;

  if v_pay_stage is not null then
    select opt ->> 'id'
    into v_draft_opt
    from jsonb_array_elements(
      coalesce(public.prp_field(v_pay_def, v_pay_stage) -> 'listOptions', '[]'::jsonb)
    ) opt
    where public.prp_norm(opt ->> 'name') = 'черновик'
    limit 1;
    if v_draft_opt is null then
      select opt ->> 'id'
      into v_draft_opt
      from jsonb_array_elements(
        coalesce(
          public.prp_field(
            v_req_def,
            public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
          ) -> 'listOptions',
          '[]'::jsonb
        )
      ) opt
      where public.prp_norm(opt ->> 'name') = 'черновик'
      limit 1;
    end if;
    if v_draft_opt is not null then
      v_values := v_values || jsonb_build_object(v_pay_stage, v_draft_opt);
    end if;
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

  return v_id;
end;
$$;

revoke all on function public.prp_ensure_payment_for_request(text) from public;
do $grants$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.prp_ensure_payment_for_request(text)
      to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.prp_ensure_payment_for_request(text)
      to service_role;
  end if;
end;
$grants$;

create or replace function public.prp_ensure_payment_on_distribution()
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
  v_stage_name text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null or NEW.entity_id is distinct from v_request_entity then
    return NEW;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    return NEW;
  end if;

  v_stage_name := public.prp_option_name(
    public.prp_field(v_req_def, v_stage_id),
    public.prp_first_id(NEW.field_values ->> v_stage_id)
  );
  if public.prp_norm(v_stage_name) is distinct from 'распределение платежей' then
    return NEW;
  end if;

  perform public.prp_ensure_payment_for_request(NEW.id);
  return NEW;
end;
$$;

drop trigger if exists entity_records_prp_distribution_payment on public.entity_records;
create trigger entity_records_prp_distribution_payment
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.prp_ensure_payment_on_distribution();

-- Backfill requests already on the distribution stage.
do $backfill$
declare
  v_request_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_stage_field jsonb;
  v_opt_dist text;
  v_id text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    return;
  end if;

  v_stage_field := public.prp_field(v_req_def, v_stage_id);
  select opt ->> 'id'
  into v_opt_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  if v_opt_dist is null then
    return;
  end if;

  for v_id in
    select r.id
    from public.entity_records r
    where r.entity_id = v_request_entity
      and public.prp_first_id(r.field_values ->> v_stage_id) = v_opt_dist
  loop
    perform public.prp_ensure_payment_for_request(v_id);
  end loop;
end;
$backfill$;

-- Decision buttons only move / spawn; the registry already exists.
do $automation$
declare
  v_decision_id constant text := 'atpl-prp-distribution-decision';
  v_outcomes jsonb;
  v_outcome jsonb;
  v_new_outcomes jsonb := '[]'::jsonb;
  v_action jsonb;
  v_new_actions jsonb;
begin
  if to_regclass('public.automation_task_templates') is null then
    return;
  end if;

  select outcomes into v_outcomes
  from public.automation_task_templates
  where id = v_decision_id;
  if v_outcomes is null then
    return;
  end if;

  for v_outcome in select value from jsonb_array_elements(v_outcomes)
  loop
    v_new_actions := '[]'::jsonb;
    for v_action in
      select value from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb))
    loop
      if v_action ->> 'kind' = 'createRecord' then
        continue;
      end if;
      v_new_actions := v_new_actions || jsonb_build_array(v_action);
    end loop;
    v_outcome := jsonb_set(v_outcome, '{actions}', v_new_actions);
    v_new_outcomes := v_new_outcomes || jsonb_build_array(v_outcome);
  end loop;

  update public.automation_task_templates
  set outcomes = v_new_outcomes, updated_at = now()
  where id = v_decision_id;

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set
      config = jsonb_set(coalesce(t.config, '{}'::jsonb), '{outcomes}', v_new_outcomes),
      updated_at = now()
    where t.template_id = v_decision_id
      and t.status in ('pending', 'returned');
  end if;
end;
$automation$;
