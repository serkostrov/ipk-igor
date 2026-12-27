-- Split payment requests into owned child payments («Оплаты»).
--
-- Request stays the approval ceiling and keeps its kanban. Each payment has its
-- own amount, date and stage. Counterparty, legal entity, article, contract,
-- deal, project and VAT rate stay on the request; payments read them.
--
-- Pure schema/logic migration: request and field IDs are resolved from
-- contract_payment_settings or entity/field names. No stand-specific UUIDs.

-- ─── Helpers ────────────────────────────────────────────────────────────────

create or replace function public.prp_norm(p_value text)
returns text
language sql
immutable
as $$
  select replace(lower(btrim(coalesce(p_value, ''))), 'ё', 'е');
$$;

create or replace function public.prp_first_id(p_value text)
returns text
language sql
immutable
as $$
  select nullif(btrim(split_part(translate(coalesce(p_value, ''), '[]"', ''), ',', 1)), '');
$$;

create or replace function public.prp_amount(p_raw text)
returns numeric
language plpgsql
immutable
as $$
declare
  v_clean text;
begin
  if p_raw is null then
    return null;
  end if;
  v_clean := replace(replace(btrim(p_raw), ' ', ''), ',', '.');
  if v_clean = '' or v_clean !~ '^-?[0-9]+(\.[0-9]+)?$' then
    return null;
  end if;
  return v_clean::numeric;
end;
$$;

create or replace function public.prp_field_id(
  p_def jsonb,
  p_names text[],
  p_types text[] default null
)
returns text
language sql
stable
as $$
  select f ->> 'id'
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields' else '[]'::jsonb end
  ) f
  where public.prp_norm(f ->> 'name') = any (
      select public.prp_norm(n) from unnest(p_names) n
    )
    and (
      p_types is null
      or (f ->> 'type') = any (p_types)
    )
  order by array_position(
    (select array_agg(public.prp_norm(n)) from unnest(p_names) n),
    public.prp_norm(f ->> 'name')
  )
  limit 1;
$$;

create or replace function public.prp_field(p_def jsonb, p_field_id text)
returns jsonb
language sql
stable
as $$
  select f
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields' else '[]'::jsonb end
  ) f
  where f ->> 'id' = p_field_id
  limit 1;
$$;

create or replace function public.prp_base_field(
  p_id text,
  p_name text,
  p_type text
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_id,
    'name', p_name,
    'type', p_type,
    'hint', '',
    'group', '',
    'tabId', 'overview',
    'required', false,
    'locked', false,
    'systemKey', null,
    'showInTable', true,
    'showInFilters', true,
    'showOnRecord', true,
    'showOnCreate', true,
    'visibilityConditions', '[]'::jsonb,
    'includeInTotal', false,
    'tableOrder', 0,
    'tableWidthPercent', null,
    'relationEntityId', null,
    'relationMultiple', false,
    'relationSpawnPerUser', false,
    'relationCascadeDelete', false,
    'unitSuffix', null,
    'decimals', 2,
    'sumFieldIds', '[]'::jsonb,
    'listOptions', '[]'::jsonb,
    'listSourceFieldId', null,
    'listFixed', false,
    'listMultiple', false,
    'listAllowOther', false,
    'listDependsOnFieldId', null,
    'listUseColors', true,
    'listShowEmptyValue', true,
    'datetimeWithTime', false,
    'booleanInline', false,
    'colSpan', 4,
    'rowSpan', 1
  );
$$;

create or replace function public.prp_publish(
  p_entity_id text,
  p_def jsonb,
  p_message text
)
returns void
language plpgsql
as $$
declare
  v_next int;
begin
  update public.entities
  set definition = p_def, updated_at = now()
  where id = p_entity_id;

  select greatest(
           coalesce(e.published_version, 1),
           coalesce(
             (select max(v.version) from public.entity_schema_versions v where v.entity_id = p_entity_id),
             0
           )
         ) + 1
  into v_next
  from public.entities e
  where e.id = p_entity_id;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (p_entity_id, v_next, p_def, p_message);

  update public.entities
  set published_version = v_next
  where id = p_entity_id;

  update public.entity_records
  set schema_version = v_next
  where entity_id = p_entity_id;
end;
$$;

create or replace function public.prp_ensure_field(
  p_def jsonb,
  p_field jsonb
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_id text := p_field ->> 'id';
  v_name text := p_field ->> 'name';
begin
  if exists (
    select 1
    from jsonb_array_elements(
      case when jsonb_typeof(p_def -> 'fields') = 'array'
        then p_def -> 'fields' else '[]'::jsonb end
    ) f
    where f ->> 'id' = v_id
       or public.prp_norm(f ->> 'name') = public.prp_norm(v_name)
  ) then
    return p_def;
  end if;
  return jsonb_set(
    p_def,
    '{fields}',
    coalesce(p_def -> 'fields', '[]'::jsonb) || jsonb_build_array(p_field)
  );
end;
$$;

create or replace function public.prp_remap_text(p_text text, p_map jsonb)
returns text
language plpgsql
immutable
as $$
declare
  v_key text;
  v_out text := coalesce(p_text, '');
begin
  if p_text is null or p_map is null then
    return p_text;
  end if;
  for v_key in
    select key from jsonb_object_keys(p_map) as key
    order by length(key) desc
  loop
    if v_key <> '' then
      v_out := replace(v_out, v_key, p_map ->> v_key);
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.prp_find_request_entity()
returns text
language plpgsql
stable
as $$
declare
  v_id text;
begin
  select nullif(btrim(value ->> 'requestEntityId'), '')
  into v_id
  from public.app_documents
  where key = 'contract_payment_settings';

  if v_id is not null and exists (select 1 from public.entities where id = v_id) then
    return v_id;
  end if;

  select e.id
  into v_id
  from public.entities e
  where nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '') is null
    and (
      public.prp_norm(e.definition ->> 'name') in ('заявка на оплату', 'заявки на оплату')
      or public.prp_norm(e.definition ->> 'namePlural') in ('заявка на оплату', 'заявки на оплату')
    )
  order by e.id
  limit 1;

  return v_id;
end;
$$;

create or replace function public.prp_find_payment_entity(p_request_id text)
returns text
language plpgsql
stable
as $$
declare
  v_id text;
begin
  select nullif(btrim(value ->> 'paymentEntityId'), '')
  into v_id
  from public.app_documents
  where key = 'contract_payment_settings';

  if v_id is not null and exists (select 1 from public.entities where id = v_id) then
    return v_id;
  end if;

  if p_request_id is null then
    return null;
  end if;

  select e.id
  into v_id
  from public.entities e
  where nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '') = p_request_id
    and (
      public.prp_norm(e.definition ->> 'name') in ('оплата', 'оплаты', 'оплаты заявок')
      or public.prp_norm(e.definition ->> 'namePlural') in ('оплата', 'оплаты', 'оплаты заявок')
    )
  order by e.id
  limit 1;

  return v_id;
end;
$$;

create or replace function public.prp_option_name(
  p_stage_field jsonb,
  p_option_id text
)
returns text
language plpgsql
stable
as $$
declare
  v_source text;
  v_source_field jsonb;
  v_name text;
begin
  if p_option_id is null or p_stage_field is null then
    return null;
  end if;

  select opt ->> 'name'
  into v_name
  from jsonb_array_elements(
    case when jsonb_typeof(p_stage_field -> 'listOptions') = 'array'
      then p_stage_field -> 'listOptions' else '[]'::jsonb end
  ) opt
  where opt ->> 'id' = p_option_id
  limit 1;
  if v_name is not null then
    return v_name;
  end if;

  v_source := nullif(btrim(p_stage_field ->> 'listSourceFieldId'), '');
  if v_source is null then
    return null;
  end if;

  select f
  into v_source_field
  from public.entities e,
       jsonb_array_elements(
         case when jsonb_typeof(e.definition -> 'fields') = 'array'
           then e.definition -> 'fields' else '[]'::jsonb end
       ) f
  where f ->> 'id' = v_source
  limit 1;

  select opt ->> 'name'
  into v_name
  from jsonb_array_elements(
    case when jsonb_typeof(v_source_field -> 'listOptions') = 'array'
      then v_source_field -> 'listOptions' else '[]'::jsonb end
  ) opt
  where opt ->> 'id' = p_option_id
  limit 1;

  return v_name;
end;
$$;

create or replace function public.prp_stage_is_draft(p_name text)
returns boolean
language sql
immutable
as $$
  select public.prp_norm(p_name) in ('', 'черновик');
$$;

create or replace function public.prp_request_allows_payment(p_name text)
returns boolean
language sql
immutable
as $$
  select public.prp_norm(p_name) in ('в оплате', 'оплачено');
$$;

create or replace function public.prp_menu_insert(
  p_entries jsonb,
  p_request_id text,
  p_payment_id text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_entry jsonb;
begin
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    return coalesce(p_entries, '[]'::jsonb);
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries)
  loop
    if v_entry ->> 'type' = 'group' or jsonb_typeof(v_entry -> 'entries') = 'array' then
      v_entry := jsonb_set(
        v_entry,
        '{entries}',
        public.prp_menu_insert(v_entry -> 'entries', p_request_id, p_payment_id)
      );
    end if;
    v_out := v_out || jsonb_build_array(v_entry);
    if v_entry ->> 'id' = p_request_id then
      v_out := v_out || jsonb_build_array(
        jsonb_build_object(
          'type', 'item',
          'id', p_payment_id,
          'label', 'Оплаты заявок',
          'icon', 'banknote'
        )
      );
    end if;
  end loop;

  return v_out;
end;
$$;

-- Copy request values onto payment lookup slots so SQL automation can read them.
create or replace function public.prp_sync_payment_lookups()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment_id text;
  v_request_id text;
  v_pay_def jsonb;
  v_link text;
  v_parent_id text;
  v_parent_vals jsonb;
  v_field jsonb;
  v_target text;
  v_lookup_rel text;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_payment_id is null then
    return coalesce(new, old);
  end if;

  if tg_op <> 'DELETE' and new.entity_id = v_payment_id then
    select definition into v_pay_def from public.entities where id = v_payment_id;
    v_link := public.prp_field_id(v_pay_def, array['Заявка на оплату', 'Заявки на оплату'], array['relation']);
    v_parent_id := public.prp_first_id(new.field_values ->> v_link);
    if v_parent_id is null then
      return new;
    end if;
    select field_values into v_parent_vals
    from public.entity_records
    where id = v_parent_id;
    if v_parent_vals is null then
      return new;
    end if;
    for v_field in
      select f from jsonb_array_elements(coalesce(v_pay_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'type' = 'lookup'
    loop
      v_lookup_rel := v_field #>> '{lookup,relationFieldId}';
      v_target := v_field #>> '{lookup,targetFieldId}';
      if v_lookup_rel = v_link and v_target is not null and v_parent_vals ? v_target then
        new.field_values := coalesce(new.field_values, '{}'::jsonb)
          || jsonb_build_object(v_field ->> 'id', v_parent_vals -> v_target);
      end if;
    end loop;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.entity_id = v_request_id then
    select definition into v_pay_def from public.entities where id = v_payment_id;
    v_link := public.prp_field_id(v_pay_def, array['Заявка на оплату', 'Заявки на оплату'], array['relation']);
    if v_link is null then
      return new;
    end if;
    update public.entity_records pay
    set field_values = pay.field_values || coalesce((
      select jsonb_object_agg(f ->> 'id', new.field_values -> (f #>> '{lookup,targetFieldId}'))
      from jsonb_array_elements(coalesce(v_pay_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'type' = 'lookup'
        and f #>> '{lookup,relationFieldId}' = v_link
        and f #>> '{lookup,targetFieldId}' is not null
        and new.field_values ? (f #>> '{lookup,targetFieldId}')
    ), '{}'::jsonb),
    updated_at = now()
    where pay.entity_id = v_payment_id
      and public.prp_first_id(pay.field_values ->> v_link) = new.id;
    return new;
  end if;

  return coalesce(new, old);
end;
$$;

create or replace function public.prp_payment_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_req_def jsonb;
  v_link text;
  v_net text;
  v_stage text;
  v_req_net text;
  v_req_stage text;
  v_parent_id text;
  v_parent_vals jsonb;
  v_amount numeric;
  v_ceiling numeric;
  v_sum numeric;
  v_stage_name text;
  v_old_stage text;
  v_req_stage_name text;
  v_migrating boolean;
  v_cfg jsonb;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    return new;
  end if;

  v_migrating := coalesce(current_setting('prp.migrating', true), '') = '1';
  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';

  if new.entity_id = v_payment_id then
    select definition into v_pay_def from public.entities where id = v_payment_id;
    select definition into v_req_def from public.entities where id = v_request_id;
    v_link := coalesce(
      nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
      public.prp_field_id(v_pay_def, array['Заявка на оплату', 'Заявки на оплату'], array['relation'])
    );
    v_net := coalesce(
      nullif(btrim(v_cfg #>> '{payment,net}'), ''),
      public.prp_field_id(v_pay_def, array['Сумма платежа (без НДС)', 'Сумма без НДС'], array['number'])
    );
    v_stage := coalesce(
      nullif(btrim(v_cfg #>> '{payment,stage}'), ''),
      public.prp_field_id(v_pay_def, array['Стадия', 'Статус'], array['list'])
    );
    v_req_net := coalesce(
      nullif(btrim(v_cfg #>> '{request,net}'), ''),
      public.prp_field_id(v_req_def, array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'], array['number', 'formula', 'text'])
    );
    v_req_stage := coalesce(
      nullif(btrim(v_cfg #>> '{request,stage}'), ''),
      public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
    );

    v_parent_id := public.prp_first_id(new.field_values ->> v_link);
    if v_parent_id is null then
      raise exception 'Укажите заявку на оплату';
    end if;

    select field_values into v_parent_vals
    from public.entity_records
    where id = v_parent_id and entity_id = v_request_id
    for update;
    if v_parent_vals is null then
      raise exception 'Заявка на оплату не найдена';
    end if;

    v_amount := public.prp_amount(new.field_values ->> v_net);
    if v_amount is not null and v_req_net is not null then
      v_ceiling := coalesce(public.prp_amount(v_parent_vals ->> v_req_net), 0);
      select coalesce(sum(public.prp_amount(r.field_values ->> v_net)), 0)
      into v_sum
      from public.entity_records r
      where r.entity_id = v_payment_id
        and r.id <> new.id
        and public.prp_first_id(r.field_values ->> v_link) = v_parent_id;
      if v_sum + v_amount > v_ceiling + 0.001 then
        raise exception 'Сумма оплат не может превышать сумму заявки';
      end if;
    end if;

    if not v_migrating and v_stage is not null then
      v_stage_name := public.prp_option_name(
        public.prp_field(v_pay_def, v_stage),
        public.prp_first_id(new.field_values ->> v_stage)
      );
      v_old_stage := case
        when tg_op = 'UPDATE' then public.prp_first_id(old.field_values ->> v_stage)
        else null
      end;
      if not public.prp_stage_is_draft(v_stage_name)
         and (tg_op = 'INSERT' or public.prp_first_id(new.field_values ->> v_stage) is distinct from v_old_stage) then
        v_req_stage_name := public.prp_option_name(
          public.prp_field(v_req_def, v_req_stage),
          public.prp_first_id(v_parent_vals ->> v_req_stage)
        );
        if not public.prp_request_allows_payment(v_req_stage_name) then
          raise exception 'Оплату можно согласовывать только после утверждения заявки';
        end if;
      end if;
    end if;
  end if;

  if new.entity_id = v_request_id and tg_op = 'UPDATE' then
    select definition into v_pay_def from public.entities where id = v_payment_id;
    select definition into v_req_def from public.entities where id = v_request_id;
    v_link := coalesce(
      nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
      public.prp_field_id(v_pay_def, array['Заявка на оплату', 'Заявки на оплату'], array['relation'])
    );
    v_net := coalesce(
      nullif(btrim(v_cfg #>> '{payment,net}'), ''),
      public.prp_field_id(v_pay_def, array['Сумма платежа (без НДС)', 'Сумма без НДС'], array['number'])
    );
    v_req_net := coalesce(
      nullif(btrim(v_cfg #>> '{request,net}'), ''),
      public.prp_field_id(v_req_def, array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'], array['number', 'formula', 'text'])
    );
    if v_link is not null and v_net is not null and v_req_net is not null then
      v_ceiling := coalesce(public.prp_amount(new.field_values ->> v_req_net), 0);
      select coalesce(sum(public.prp_amount(r.field_values ->> v_net)), 0)
      into v_sum
      from public.entity_records r
      where r.entity_id = v_payment_id
        and public.prp_first_id(r.field_values ->> v_link) = new.id;
      if v_sum > v_ceiling + 0.001 then
        raise exception 'Сумма заявки не может быть меньше суммы её оплат';
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- ─── Schema, numbering, menu, automation, backfill ──────────────────────────

do $migration$
declare
  v_request_id text;
  v_payment_id text;
  v_req_def jsonb;
  v_pay_def jsonb;
  v_req_before jsonb;
  v_pay_before jsonb;
  v_name_field text;
  v_link_field text;
  v_number_field text;
  v_stage_field text;
  v_net_field text;
  v_gross_field text;
  v_vat_field text;
  v_date_field text;
  v_desired_field text;
  v_rate_field text;
  v_req_stage text;
  v_req_net text;
  v_req_gross text;
  v_req_vat text;
  v_req_rate text;
  v_req_date text;
  v_req_desired text;
  v_req_name text;
  v_req_number text;
  v_src record;
  v_lookup_id text;
  v_field jsonb;
  v_draft_opt text;
  v_rollup_id text;
  v_remain_id text;
  v_tab_id text;
  v_cfg jsonb;
  v_req_cfg jsonb;
  v_pay_cfg jsonb;
  v_roles jsonb;
  v_role jsonb;
  v_role_list jsonb := '[]'::jsonb;
  v_role_entities jsonb;
  v_req_access jsonb;
  v_menu jsonb;
  v_process record;
  v_map jsonb;
  v_new_process text;
  v_scenario record;
  v_new_scenario text;
  v_template record;
  v_new_template text;
  v_rule record;
  v_request record;
  v_title text;
  v_amount text;
  v_due text;
  v_stage_val text;
  v_pay_values jsonb;
  v_published int;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'payment request payments: request entity not found, skipped';
    return;
  end if;

  select definition into v_req_def from public.entities where id = v_request_id for update;
  v_req_before := v_req_def;

  v_req_stage := public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list']);
  v_req_net := public.prp_field_id(
    v_req_def,
    array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
    array['number', 'formula', 'text']
  );
  v_req_gross := public.prp_field_id(
    v_req_def,
    array['Сумма платежа (с НДС)', 'Сумма с НДС'],
    array['number', 'formula', 'text']
  );
  v_req_vat := public.prp_field_id(v_req_def, array['НДС', 'Сумма НДС'], array['number', 'formula', 'text']);
  v_req_rate := public.prp_field_id(v_req_def, array['Ставка НДС'], null);
  v_req_date := public.prp_field_id(
    v_req_def,
    array['Согласованная плановая дата', 'Плановая дата'],
    array['datetime']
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

  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_payment_id is null then
    v_payment_id := 'entity-' || gen_random_uuid()::text;
    v_name_field := 'field-' || gen_random_uuid()::text;
    v_link_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := jsonb_build_object(
      'id', v_payment_id,
      'name', 'Оплата',
      'namePlural', 'Оплаты',
      'description', '',
      'nameTemplate', '',
      'views', jsonb_build_array('table', 'kanban'),
      'defaultView', 'kanban',
      'fields', jsonb_build_array(
        public.prp_base_field(v_name_field, 'Название', 'text')
          || jsonb_build_object('required', true, 'locked', true, 'showOnCreate', true),
        public.prp_base_field(v_link_field, 'Заявка на оплату', 'relation')
          || jsonb_build_object(
            'relationEntityId', v_request_id,
            'relationCascadeDelete', true,
            'showInTable', false,
            'showInFilters', false,
            'showOnCreate', true,
            'colSpan', 1
          )
      ),
      'headerFieldId', null,
      'kanbanFieldId', null,
      'kanbanCardFieldIds', null,
      'kanbanShowFilters', true,
      'kanbanSumFieldId', null,
      'tableMassSelection', false,
      'tableParentFieldId', null,
      'tableSubgroupFieldId', null,
      'tableNestedEntityId', null,
      'tabs', '[]'::jsonb,
      'fieldGroups', '[]'::jsonb,
      'systemKey', null,
      'locked', false,
      'parentEntityId', v_request_id,
      'recordColumns', 2,
      'recordsDisplay', 'table',
      'publishedVersion', 1,
      'timeTracking', null,
      'timeline', null,
      'pageLayout', null
    );
    insert into public.entities (id, definition, published_version)
    values (v_payment_id, v_pay_def, 1);
    insert into public.entity_schema_versions (entity_id, version, definition, message)
    values (v_payment_id, 1, v_pay_def, 'Подсущность оплат заявки');
  else
    select definition into v_pay_def from public.entities where id = v_payment_id for update;
    v_name_field := public.prp_field_id(v_pay_def, array['Название'], array['text']);
    v_link_field := public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    );
  end if;
  v_pay_before := v_pay_def;

  if v_name_field is null then
    v_name_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(v_name_field, 'Название', 'text')
        || jsonb_build_object('required', true, 'locked', true)
    );
  end if;

  if v_link_field is null then
    v_link_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(v_link_field, 'Заявка на оплату', 'relation')
        || jsonb_build_object(
          'relationEntityId', v_request_id,
          'relationCascadeDelete', true,
          'showInTable', false,
          'showInFilters', false
        )
    );
  end if;

  v_number_field := coalesce(
    (
      select f ->> 'id'
      from jsonb_array_elements(coalesce(v_pay_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'systemKey' = 'recordNumber'
      limit 1
    ),
    public.prp_field_id(v_pay_def, array['Номер'], array['text'])
  );
  if v_number_field is null then
    v_number_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(v_number_field, 'Номер', 'text')
        || jsonb_build_object(
          'autoNumber', true,
          'systemKey', 'recordNumber',
          'hint', 'Присваивается автоматически при создании',
          'showOnCreate', false
        )
    );
  end if;

  v_stage_field := public.prp_field_id(v_pay_def, array['Стадия', 'Статус'], array['list']);
  if v_stage_field is null then
    v_stage_field := 'field-' || gen_random_uuid()::text;
    v_field := public.prp_base_field(v_stage_field, 'Стадия', 'list')
      || jsonb_build_object('required', true, 'listSourceFieldId', v_req_stage);
    if v_req_stage is not null then
      select opt ->> 'id'
      into v_draft_opt
      from jsonb_array_elements(
        coalesce(public.prp_field(v_req_def, v_req_stage) -> 'listOptions', '[]'::jsonb)
      ) opt
      where public.prp_norm(opt ->> 'name') = 'черновик'
      limit 1;
      if v_draft_opt is not null then
        v_field := v_field || jsonb_build_object(
          'defaultValue', jsonb_build_object('kind', 'value', 'value', v_draft_opt)
        );
      end if;
    end if;
    v_pay_def := public.prp_ensure_field(v_pay_def, v_field);
  elsif v_req_stage is not null then
    v_pay_def := jsonb_set(
      v_pay_def,
      '{fields}',
      (
        select jsonb_agg(
          case
            when f ->> 'id' = v_stage_field
              then f || jsonb_build_object('listSourceFieldId', v_req_stage)
            else f
          end
        )
        from jsonb_array_elements(v_pay_def -> 'fields') f
      )
    );
  end if;

  v_net_field := public.prp_field_id(
    v_pay_def,
    array['Сумма платежа (без НДС)', 'Сумма без НДС'],
    array['number']
  );
  if v_net_field is null then
    v_net_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(
        v_net_field,
        coalesce(public.prp_field(v_req_def, v_req_net) ->> 'name', 'Сумма без НДС'),
        'number'
      ) || jsonb_build_object('required', true, 'includeInTotal', true, 'unitSuffix', '₽')
    );
  end if;

  if v_req_date is not null then
    v_date_field := public.prp_field_id(
      v_pay_def,
      array[public.prp_field(v_req_def, v_req_date) ->> 'name'],
      array['datetime']
    );
    if v_date_field is null then
      v_date_field := 'field-' || gen_random_uuid()::text;
      v_pay_def := public.prp_ensure_field(
        v_pay_def,
        public.prp_base_field(
          v_date_field,
          public.prp_field(v_req_def, v_req_date) ->> 'name',
          'datetime'
        )
      );
    end if;
  end if;

  if v_req_desired is not null then
    v_desired_field := public.prp_field_id(
      v_pay_def,
      array[public.prp_field(v_req_def, v_req_desired) ->> 'name'],
      array['datetime']
    );
    if v_desired_field is null then
      v_desired_field := 'field-' || gen_random_uuid()::text;
      v_pay_def := public.prp_ensure_field(
        v_pay_def,
        public.prp_base_field(
          v_desired_field,
          public.prp_field(v_req_def, v_req_desired) ->> 'name',
          'datetime'
        )
      );
    end if;
  end if;

  for v_src in
    select f
    from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
    where public.prp_norm(f ->> 'name') in (
      'ставка ндс', 'юрлицо', 'контрагент', 'договор', 'сделка',
      'статья затрат', 'статья', 'проект', 'этап по проекту', 'этап по договору'
    )
  loop
    v_lookup_id := public.prp_field_id(v_pay_def, array[v_src.f ->> 'name'], array['lookup']);
    if v_lookup_id is null then
      v_lookup_id := 'field-' || gen_random_uuid()::text;
      v_pay_def := public.prp_ensure_field(
        v_pay_def,
        public.prp_base_field(v_lookup_id, v_src.f ->> 'name', 'lookup')
          || jsonb_build_object(
            'showOnCreate', false,
            'lookup', jsonb_build_object(
              'relationFieldId', v_link_field,
              'targetFieldId', v_src.f ->> 'id'
            )
          )
      );
    end if;
    if public.prp_norm(v_src.f ->> 'name') = 'ставка ндс' then
      v_rate_field := v_lookup_id;
    end if;
  end loop;

  if v_rate_field is null then
    v_rate_field := public.prp_field_id(v_pay_def, array['Ставка НДС'], array['lookup']);
  end if;

  v_vat_field := public.prp_field_id(
    v_pay_def,
    array[coalesce(public.prp_field(v_req_def, v_req_vat) ->> 'name', 'НДС')],
    array['formula']
  );
  if v_vat_field is null and v_net_field is not null and v_rate_field is not null then
    v_vat_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(
        v_vat_field,
        coalesce(public.prp_field(v_req_def, v_req_vat) ->> 'name', 'НДС'),
        'formula'
      ) || jsonb_build_object(
        'showOnCreate', false,
        'formula', jsonb_build_object(
          'expression', '{{' || v_net_field || '}} * {{' || v_rate_field || '}} / 100',
          'decimals', 2
        )
      )
    );
  end if;

  v_gross_field := public.prp_field_id(
    v_pay_def,
    array[
      coalesce(public.prp_field(v_req_def, v_req_gross) ->> 'name', 'Сумма с НДС'),
      'Сумма платежа (с НДС)',
      'Сумма с НДС'
    ],
    array['formula']
  );
  if v_gross_field is null and v_net_field is not null and v_vat_field is not null then
    v_gross_field := 'field-' || gen_random_uuid()::text;
    v_pay_def := public.prp_ensure_field(
      v_pay_def,
      public.prp_base_field(
        v_gross_field,
        coalesce(public.prp_field(v_req_def, v_req_gross) ->> 'name', 'Сумма с НДС'),
        'formula'
      ) || jsonb_build_object(
        'showOnCreate', false,
        'formula', jsonb_build_object(
          'expression', '{{' || v_net_field || '}} + {{' || v_vat_field || '}}',
          'decimals', 2
        )
      )
    );
  end if;

  v_pay_def := jsonb_set(v_pay_def, '{parentEntityId}', to_jsonb(v_request_id));
  v_pay_def := jsonb_set(v_pay_def, '{views}', '["table","kanban"]'::jsonb);
  v_pay_def := jsonb_set(v_pay_def, '{defaultView}', '"kanban"'::jsonb);
  if v_stage_field is not null then
    v_pay_def := jsonb_set(v_pay_def, '{kanbanFieldId}', to_jsonb(v_stage_field));
  end if;
  if v_net_field is not null then
    v_pay_def := jsonb_set(v_pay_def, '{kanbanSumFieldId}', to_jsonb(v_net_field));
  end if;
  v_pay_def := jsonb_set(v_pay_def, '{recordsDisplay}', '"table"'::jsonb);

  v_rollup_id := public.prp_field_id(v_req_def, array['Сумма оплат'], array['rollup']);
  if v_rollup_id is null then
    v_rollup_id := 'field-' || gen_random_uuid()::text;
    v_req_def := public.prp_ensure_field(
      v_req_def,
      public.prp_base_field(v_rollup_id, 'Сумма оплат', 'rollup')
        || jsonb_build_object(
          'showOnCreate', false,
          'rollup', jsonb_build_object(
            'sourceEntityId', v_payment_id,
            'linkFieldId', v_link_field,
            'aggregation', 'sum',
            'valueFieldId', v_net_field,
            'conditions', '[]'::jsonb,
            'decimals', 2
          )
        )
    );
  end if;

  v_remain_id := public.prp_field_id(v_req_def, array['Остаток'], array['formula']);
  if v_remain_id is null and v_req_net is not null then
    v_remain_id := 'field-' || gen_random_uuid()::text;
    v_req_def := public.prp_ensure_field(
      v_req_def,
      public.prp_base_field(v_remain_id, 'Остаток', 'formula')
        || jsonb_build_object(
          'showOnCreate', false,
          'formula', jsonb_build_object(
            'expression', '{{' || v_req_net || '}} - {{' || v_rollup_id || '}}',
            'decimals', 2
          )
        )
    );
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(v_req_def -> 'tabs', '[]'::jsonb)) t
    where t ->> 'linkedEntityId' = v_payment_id
  ) then
    v_tab_id := 'tab-' || gen_random_uuid()::text;
    v_req_def := jsonb_set(
      v_req_def,
      '{tabs}',
      coalesce(v_req_def -> 'tabs', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object(
          'id', v_tab_id,
          'name', 'Оплаты',
          'locked', false,
          'kind', 'entity',
          'linkedEntityId', v_payment_id,
          'parentLinkFieldId', v_link_field
        )
      )
    );
  end if;

  if v_pay_def is distinct from (select definition from public.entities where id = v_payment_id) then
    perform public.prp_publish(v_payment_id, v_pay_def, 'Схема оплат заявки');
  end if;
  if v_req_def is distinct from v_req_before then
    perform public.prp_publish(v_request_id, v_req_def, 'Вкладка и суммы оплат заявки');
  end if;

  create table if not exists public.entity_record_numbering (
    entity_id text primary key references public.entities (id) on delete cascade,
    field_id text not null,
    prefix text not null,
    width int not null check (width between 1 and 18),
    last_value bigint not null default 0 check (last_value >= 0)
  );

  insert into public.entity_record_numbering (entity_id, field_id, prefix, width)
  values (v_payment_id, v_number_field, 'ОП', 6)
  on conflict (entity_id) do nothing;

  select coalesce(value, '{}'::jsonb) into v_cfg
  from public.app_documents
  where key = 'contract_payment_settings';
  if v_cfg is null then
    v_cfg := '{}'::jsonb;
  end if;

  v_req_cfg := coalesce(v_cfg -> 'request', '{}'::jsonb);
  v_req_cfg := v_req_cfg
    || jsonb_build_object(
      'date', coalesce(nullif(v_req_cfg ->> 'date', ''), v_req_date, ''),
      'stage', coalesce(nullif(v_req_cfg ->> 'stage', ''), v_req_stage, ''),
      'net', coalesce(nullif(v_req_cfg ->> 'net', ''), v_req_net, ''),
      'gross', coalesce(nullif(v_req_cfg ->> 'gross', ''), v_req_gross, ''),
      'vat', coalesce(nullif(v_req_cfg ->> 'vat', ''), v_req_vat, ''),
      'rate', coalesce(nullif(v_req_cfg ->> 'rate', ''), v_req_rate, '')
    );

  v_pay_cfg := jsonb_build_object(
    'requestLink', v_link_field,
    'date', coalesce(v_date_field, v_desired_field, ''),
    'stage', coalesce(v_stage_field, ''),
    'net', coalesce(v_net_field, ''),
    'gross', coalesce(v_gross_field, ''),
    'vat', coalesce(v_vat_field, ''),
    'planStages', coalesce(v_req_cfg -> 'planStages', '[]'::jsonb),
    'paidStages', coalesce(v_req_cfg -> 'paidStages', '[]'::jsonb)
  );

  v_cfg := v_cfg
    || jsonb_build_object(
      'requestEntityId', v_request_id,
      'paymentEntityId', v_payment_id,
      'request', v_req_cfg,
      'payment', v_pay_cfg
    );

  insert into public.app_documents (key, value, updated_at)
  values ('contract_payment_settings', v_cfg, now())
  on conflict (key) do update
    set value = excluded.value, updated_at = now();

  select value into v_menu from public.app_documents where key = 'menu' for update;
  if v_menu is not null and jsonb_typeof(v_menu -> 'entries') = 'array'
     and position(v_payment_id in v_menu::text) = 0 then
    v_menu := jsonb_set(
      v_menu,
      '{entries}',
      public.prp_menu_insert(v_menu -> 'entries', v_request_id, v_payment_id)
    );
    if position(v_payment_id in v_menu::text) = 0 then
      v_menu := jsonb_set(
        v_menu,
        '{entries}',
        (v_menu -> 'entries') || jsonb_build_array(
          jsonb_build_object(
            'type', 'item',
            'id', v_payment_id,
            'label', 'Оплаты заявок',
            'icon', 'banknote'
          )
        )
      );
    end if;
    update public.app_documents
    set value = v_menu, updated_at = now()
    where key = 'menu';
  end if;

  select value into v_roles from public.app_documents where key = 'roles' for update;
  if v_roles is not null and jsonb_typeof(v_roles -> 'roles') = 'array' then
    for v_role in select value from jsonb_array_elements(v_roles -> 'roles')
    loop
      v_role_entities := v_role #> '{permissions,entities}';
      if jsonb_typeof(v_role_entities) is distinct from 'array' then
        v_role_list := v_role_list || jsonb_build_array(v_role);
        continue;
      end if;
      if exists (
        select 1 from jsonb_array_elements(v_role_entities) a
        where a ->> 'entityId' = v_payment_id
      ) then
        v_role_list := v_role_list || jsonb_build_array(v_role);
        continue;
      end if;
      select a into v_req_access
      from jsonb_array_elements(v_role_entities) a
      where a ->> 'entityId' = v_request_id
      limit 1;
      if v_req_access is null then
        v_role_list := v_role_list || jsonb_build_array(v_role);
        continue;
      end if;
      v_role := jsonb_set(
        v_role,
        '{permissions,entities}',
        v_role_entities || jsonb_build_array(
          (v_req_access - 'fields' - 'tabs')
          || jsonb_build_object(
            'entityId', v_payment_id,
            'fields', to_jsonb('*'::text),
            'tabs', to_jsonb('*'::text)
          )
        )
      );
      v_role_list := v_role_list || jsonb_build_array(v_role);
    end loop;
    update public.app_documents
    set value = jsonb_set(v_roles, '{roles}', v_role_list), updated_at = now()
    where key = 'roles';
  end if;

  if to_regclass('public.automation_processes') is not null then
    if exists (
      select 1 from public.automation_processes where entity_id = v_payment_id
    ) then
      null;
    else
    v_map := jsonb_build_object(v_request_id, v_payment_id);
    for v_src in
      select rf ->> 'id' as req_field, pf ->> 'id' as pay_field
      from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) rf
      join jsonb_array_elements(coalesce(v_pay_def -> 'fields', '[]'::jsonb)) pf
        on public.prp_norm(rf ->> 'name') = public.prp_norm(pf ->> 'name')
    loop
      v_map := v_map || jsonb_build_object(v_src.req_field, v_src.pay_field);
    end loop;

    for v_process in
      select * from public.automation_processes where entity_id = v_request_id
    loop
      v_new_process := 'prp-' || v_process.id;
      insert into public.automation_processes (
        id, name, description, entity_id, trigger_field_id, trigger_kind, enabled, version
      ) values (
        v_new_process,
        replace(v_process.name, 'Заявка на оплату', 'Оплата заявки'),
        v_process.description,
        v_payment_id,
        coalesce(v_map ->> v_process.trigger_field_id, v_stage_field),
        v_process.trigger_kind,
        v_process.enabled,
        v_process.version
      )
      on conflict (id) do nothing;

      for v_scenario in
        select * from public.automation_scenarios where process_id = v_process.id
      loop
        v_new_scenario := 'prp-' || v_scenario.id;
        insert into public.automation_scenarios (
          id, process_id, name, is_default, entry_conditions, priority, canvas_layout
        ) values (
          v_new_scenario,
          v_new_process,
          v_scenario.name,
          v_scenario.is_default,
          public.prp_remap_text(v_scenario.entry_conditions::text, v_map)::jsonb,
          v_scenario.priority,
          public.prp_remap_text(v_scenario.canvas_layout::text, v_map)::jsonb
        )
        on conflict (id) do nothing;

        if exists (
          select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'automation_scenarios'
            and column_name = 'stage_transitions'
        ) then
          execute
            'update public.automation_scenarios set stage_transitions = $1 where id = $2'
            using public.prp_remap_text(coalesce(v_scenario.stage_transitions, '[]'::jsonb)::text, v_map)::jsonb,
                  v_new_scenario;
        end if;
        if exists (
          select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'automation_scenarios'
            and column_name = 'stage_task_release'
        ) then
          execute
            'update public.automation_scenarios set stage_task_release = $1 where id = $2'
            using public.prp_remap_text(coalesce(v_scenario.stage_task_release, '{}'::jsonb)::text, v_map)::jsonb,
                  v_new_scenario;
        end if;

        for v_template in
          select * from public.automation_task_templates where scenario_id = v_scenario.id
        loop
          v_new_template := 'prp-' || v_template.id;
          insert into public.automation_task_templates (
            id, scenario_id, name, name_template, trigger_option_id, step_order,
            is_blocking, kind, launch_conditions, assignee, watchers, outcomes, sla, materials
          ) values (
            v_new_template,
            v_new_scenario,
            v_template.name,
            public.prp_remap_text(v_template.name_template, v_map),
            v_template.trigger_option_id,
            v_template.step_order,
            v_template.is_blocking,
            v_template.kind,
            public.prp_remap_text(v_template.launch_conditions::text, v_map)::jsonb,
            public.prp_remap_text(v_template.assignee::text, v_map)::jsonb,
            public.prp_remap_text(v_template.watchers::text, v_map)::jsonb,
            public.prp_remap_text(v_template.outcomes::text, v_map)::jsonb,
            case when v_template.sla is null then null
              else public.prp_remap_text(v_template.sla::text, v_map)::jsonb end,
            public.prp_remap_text(v_template.materials::text, v_map)::jsonb
          )
          on conflict (id) do nothing;

          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='description') then
            execute 'update public.automation_task_templates set description = $1 where id = $2'
              using public.prp_remap_text(coalesce(v_template.description, ''), v_map), v_new_template;
          end if;
          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='launch_phase') then
            execute 'update public.automation_task_templates set launch_phase = $1 where id = $2'
              using v_template.launch_phase, v_new_template;
          end if;
          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='enabled') then
            execute 'update public.automation_task_templates set enabled = $1 where id = $2'
              using v_template.enabled, v_new_template;
          end if;
          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='view_fields_placement') then
            execute 'update public.automation_task_templates set view_fields_placement = $1 where id = $2'
              using v_template.view_fields_placement, v_new_template;
          end if;
          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='field_access') then
            execute 'update public.automation_task_templates set field_access = $1 where id = $2'
              using public.prp_remap_text(coalesce(v_template.field_access, '{}'::jsonb)::text, v_map)::jsonb, v_new_template;
          end if;
          if exists (select 1 from information_schema.columns where table_schema='public' and table_name='automation_task_templates' and column_name='actions') then
            execute 'update public.automation_task_templates set actions = $1 where id = $2'
              using public.prp_remap_text(coalesce(v_template.actions, '[]'::jsonb)::text, v_map)::jsonb, v_new_template;
          end if;

          for v_rule in
            select * from public.automation_notification_rules where template_id = v_template.id
          loop
            insert into public.automation_notification_rules (
              id, template_id, event, recipients, conditions, message_template
            ) values (
              'prp-' || v_rule.id,
              v_new_template,
              v_rule.event,
              public.prp_remap_text(v_rule.recipients::text, v_map)::jsonb,
              public.prp_remap_text(v_rule.conditions::text, v_map)::jsonb,
              public.prp_remap_text(v_rule.message_template, v_map)
            )
            on conflict (id) do nothing;
          end loop;
        end loop;
      end loop;
    end loop;
    end if;
  end if;

  perform set_config('automation.execution_depth', '1', true);
  perform set_config('prp.migrating', '1', true);

  select published_version into v_published from public.entities where id = v_payment_id;

  for v_request in
    select r.*
    from public.entity_records r
    where r.entity_id = v_request_id
      and not exists (
        select 1
        from public.entity_records p
        where p.entity_id = v_payment_id
          and public.prp_first_id(p.field_values ->> v_link_field) = r.id
      )
  loop
    v_title := coalesce(
      nullif(btrim(v_request.field_values ->> v_req_name), ''),
      nullif(btrim(v_request.field_values ->> v_req_number), ''),
      'Оплата'
    );
    v_amount := case when v_req_net is not null then v_request.field_values ->> v_req_net else null end;
    v_due := coalesce(
      case when v_req_date is not null then nullif(btrim(v_request.field_values ->> v_req_date), '') end,
      case when v_req_desired is not null then nullif(btrim(v_request.field_values ->> v_req_desired), '') end
    );
    v_stage_val := case when v_req_stage is not null then v_request.field_values ->> v_req_stage else null end;

    v_pay_values := jsonb_build_object(
      v_name_field, v_title,
      v_link_field, v_request.id
    );
    if v_amount is not null then
      v_pay_values := v_pay_values || jsonb_build_object(v_net_field, v_amount);
    end if;
    if v_date_field is not null and v_due is not null then
      v_pay_values := v_pay_values || jsonb_build_object(v_date_field, v_due);
    end if;
    if v_desired_field is not null and v_req_desired is not null
       and nullif(btrim(v_request.field_values ->> v_req_desired), '') is not null then
      v_pay_values := v_pay_values || jsonb_build_object(
        v_desired_field, v_request.field_values ->> v_req_desired
      );
    end if;
    if v_stage_val is not null then
      v_pay_values := v_pay_values || jsonb_build_object(v_stage_field, v_stage_val);
    end if;

    insert into public.entity_records (id, entity_id, field_values, schema_version, created_by)
    values (
      'record-' || gen_random_uuid()::text,
      v_payment_id,
      v_pay_values,
      coalesce(v_published, 1),
      v_request.created_by
    );
  end loop;
end;
$migration$;

drop trigger if exists entity_records_prp_sync on public.entity_records;
create trigger entity_records_prp_sync
  before insert or update of field_values on public.entity_records
  for each row
  execute function public.prp_sync_payment_lookups();

drop trigger if exists entity_records_prp_sync_request on public.entity_records;
create trigger entity_records_prp_sync_request
  after update of field_values on public.entity_records
  for each row
  execute function public.prp_sync_payment_lookups();

drop trigger if exists entity_records_prp_guard on public.entity_records;
create trigger entity_records_prp_guard
  before insert or update of field_values on public.entity_records
  for each row
  execute function public.prp_payment_guard();

-- Backfill ran before the lookup trigger existed. Touch payment rows so
-- request values are copied into lookup slots for SQL automation.
do $sync$
declare
  v_payment_id text;
begin
  v_payment_id := public.prp_find_payment_entity(public.prp_find_request_entity());
  if v_payment_id is null then
    return;
  end if;
  perform set_config('automation.execution_depth', '1', true);
  perform set_config('prp.migrating', '1', true);
  update public.entity_records
  set field_values = field_values
  where entity_id = v_payment_id;
end;
$sync$;
