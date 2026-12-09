-- Support list-typed VAT rate fields (e.g. «Ставка НДС, %» with options «без НДС», «0», «5», «7», «10», «22»)
-- in addition to numeric/formula VAT rate fields across all payment calendar RPCs.
--
-- Pure schema/logic migration: NO stand-specific entity/field/option UUIDs.

create or replace function public.payment_calendar_parse_rate(
  p_entity_id text,
  p_field_id text,
  p_raw text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trim text := nullif(btrim(coalesce(p_raw, '')), '');
  v_direct numeric;
  v_opt_id text;
  v_field jsonb;
  v_source_id text;
  v_options jsonb;
  v_label text;
begin
  if v_trim is null then
    return null;
  end if;

  -- Direct numeric value (number/formula field or legacy stored number before list conversion).
  v_direct := public.payment_calendar_parse_amount(replace(v_trim, '%', ''));
  if v_direct is not null then
    return v_direct;
  end if;
  if lower(v_trim) ~ 'без\s*ндс' then
    return 0;
  end if;

  -- Resolve list option ID (including shared `listSourceFieldId` options).
  if nullif(btrim(coalesce(p_field_id, '')), '') is null then
    return null;
  end if;
  v_opt_id := public.pts_first_id(v_trim);
  if v_opt_id is null then
    return null;
  end if;

  select f into v_field
  from public.entities e,
    lateral jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end
    ) as f
  where (p_entity_id is null or e.id = p_entity_id)
    and f ->> 'id' = p_field_id
  limit 1;

  if v_field is null then
    return null;
  end if;

  v_source_id := nullif(btrim(coalesce(v_field ->> 'listSourceFieldId', '')), '');
  if v_source_id is not null then
    select f -> 'listOptions' into v_options
    from public.entities e,
      lateral jsonb_array_elements(
        case when jsonb_typeof(e.definition -> 'fields') = 'array'
          then e.definition -> 'fields' else '[]'::jsonb end
      ) as f
    where f ->> 'id' = v_source_id
    limit 1;
  else
    v_options := v_field -> 'listOptions';
  end if;

  if v_options is null or jsonb_typeof(v_options) <> 'array' then
    return null;
  end if;

  select opt ->> 'name' into v_label
  from jsonb_array_elements(v_options) as opt
  where opt ->> 'id' = v_opt_id
  limit 1;

  if v_label is null then
    return null;
  end if;
  if lower(v_label) ~ 'без\s*ндс' then
    return 0;
  end if;
  return public.payment_calendar_parse_amount(replace(v_label, '%', ''));
end;
$$;

revoke all on function public.payment_calendar_parse_rate(text, text, text) from public, anon, authenticated;
grant execute on function public.payment_calendar_parse_rate(text, text, text) to service_role;
create or replace function public.replace_payment_allocations(
  p_dds_record_id text,
  p_operation_amount numeric,
  p_allocations jsonb
)
returns setof public.payment_allocations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_dds_cfg jsonb := coalesce(
    (select config from public.dds_settings where id = 'default'),
    '{}'::jsonb
  );
  v_dds_entity_id text := coalesce(
    nullif(btrim(v_cfg ->> 'ddsEntityId'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,entityId}'), '')
  );
  v_stage_entity_id text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_gross_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,gross}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithVat,path,0}'), '')
  );
  v_net_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,net}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithoutVat,path,0}'), '')
  );
  v_vat_field text := nullif(btrim(v_cfg #>> '{dds,vat}'), '');
  v_rate_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,rate}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,vatRate,path,0}'), '')
  );
  v_receipt public.entity_records%rowtype;
  v_op_amount numeric;
  v_net numeric;
  v_vat numeric;
  v_rate numeric;
  v_total numeric;
  v_count int;
  v_distinct int;
  v_invalid int;
  v_service boolean := coalesce(auth.role() = 'service_role', false);
begin
  if v_dds_entity_id is null or v_stage_entity_id is null then
    raise exception 'РќР°СЃС‚СЂРѕР№РєРё РїР»Р°С‚С‘Р¶РЅРѕРіРѕ РєР°Р»РµРЅРґР°СЂСЏ РЅРµ Р·Р°РїРѕР»РЅРµРЅС‹';
  end if;

  if not v_service and not public.payment_allocation_record_access(p_dds_record_id, 'update') then
    raise exception 'РќРµРґРѕСЃС‚Р°С‚РѕС‡РЅРѕ РїСЂР°РІ РґР»СЏ СЂР°СЃРїСЂРµРґРµР»РµРЅРёСЏ РїРѕСЃС‚СѓРїР»РµРЅРёСЏ' using errcode = '42501';
  end if;

  select * into v_receipt
  from public.entity_records
  where id = p_dds_record_id
  for update;

  if not found or v_receipt.entity_id <> v_dds_entity_id then
    raise exception 'РћРїРµСЂР°С†РёСЏ Р”Р”РЎ РЅРµ РЅР°Р№РґРµРЅР°';
  end if;

  if jsonb_typeof(p_allocations) is distinct from 'array' then
    raise exception 'РћР¶РёРґР°РµС‚СЃСЏ СЃРїРёСЃРѕРє СЂР°СЃРїСЂРµРґРµР»РµРЅРёР№';
  end if;

  select count(*), count(distinct (i."stageId", i."partKind")),
    count(*) filter (where i."stageId" is null or i."partKind" is null
      or i."partKind" not in ('advance', 'postpay') or i.amount is null or round(i.amount, 2) <= 0),
    coalesce(sum(round(i.amount, 2)), 0)
  into v_count, v_distinct, v_invalid, v_total
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric);

  if v_invalid > 0 or v_count <> v_distinct then
    raise exception 'РџСЂРѕРІРµСЂСЊС‚Рµ СЃСѓРјРјС‹ Рё РїРѕРІС‚РѕСЂСЏСЋС‰РёРµСЃСЏ РїР»Р°РЅРѕРІС‹Рµ РїР»Р°С‚РµР¶Рё';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_allocations) as i("stageId" text)
    where not exists (
      select 1
      from public.entity_records stage
      where stage.id = i."stageId"
        and stage.entity_id = v_stage_entity_id
        and (v_service or public.payment_allocation_record_access(stage.id, 'read'))
    )
  ) or (not v_service and exists (
    select 1
    from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id
      and not public.payment_allocation_record_access(pa.stage_id, 'read')
  )) then
    raise exception 'РќРµС‚ РґРѕСЃС‚СѓРїР° Рє РѕРґРЅРѕРјСѓ РёР· СЌС‚Р°РїРѕРІ СЂР°СЃРїСЂРµРґРµР»РµРЅРёСЏ' using errcode = '42501';
  end if;

  if v_count > 0 then
    v_op_amount := case
      when v_gross_field is not null
        then public.payment_calendar_parse_amount(v_receipt.field_values ->> v_gross_field)
      else null
    end;

    -- Fallback when gross is an unpersisted formula: derive from net + vat/rate.
    if v_op_amount is null and v_net_field is not null then
      v_net := public.payment_calendar_parse_amount(v_receipt.field_values ->> v_net_field);
      if v_net is not null then
        v_vat := case
          when v_vat_field is not null
            then public.payment_calendar_parse_amount(v_receipt.field_values ->> v_vat_field)
          else null
        end;
        v_rate := case
          when v_rate_field is not null
            then public.payment_calendar_parse_rate(v_dds_entity_id, v_rate_field, v_receipt.field_values ->> v_rate_field)
          else null
        end;
        v_op_amount := round(
          v_net + coalesce(v_vat, round(v_net * coalesce(v_rate, 0) / 100, 2)),
          2
        );
      end if;
    end if;

    if v_op_amount is null or v_op_amount <= 0 then
      raise exception 'Р”Р»СЏ СЂР°СЃРїСЂРµРґРµР»РµРЅРёСЏ Сѓ РѕРїРµСЂР°С†РёРё Р”Р”РЎ РЅСѓР¶РЅР° РїРѕР»РѕР¶РёС‚РµР»СЊРЅР°СЏ СЃСѓРјРјР°';
    end if;
    if v_total > round(v_op_amount, 2) then
      raise exception 'РЎСѓРјРјР° СЂР°СЃРїСЂРµРґРµР»РµРЅРёСЏ Р±РѕР»СЊС€Рµ СЃСѓРјРјС‹ РѕРїРµСЂР°С†РёРё Р”Р”РЎ';
    end if;
  end if;

  insert into public.payment_receipt_manual_mode (dds_record_id)
  values (p_dds_record_id) on conflict do nothing;

  delete from public.payment_allocations pa
  where pa.dds_record_id = p_dds_record_id
    and not exists (
      select 1 from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text)
      where i."stageId" = pa.stage_id and i."partKind" = pa.part_kind
    );

  insert into public.payment_allocations (dds_record_id, stage_id, part_kind, amount)
  select p_dds_record_id, i."stageId", i."partKind", round(i.amount, 2)
  from jsonb_to_recordset(p_allocations) as i("stageId" text, "partKind" text, amount numeric)
  on conflict (dds_record_id, stage_id, part_kind) do update
    set amount = excluded.amount, updated_at = now()
    where public.payment_allocations.amount is distinct from excluded.amount;

  return query
    select * from public.payment_allocations pa
    where pa.dds_record_id = p_dds_record_id;
end;
$$;

create or replace function public.payment_calendar_dds_fact(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_dds_cfg jsonb;
  v_ops_entity text;
  v_cfg_dds_entity text;
  v_has_status boolean;
  v_name_field text;
  v_gross_field text;
  v_net_field text;
  v_vat_field text;
  v_rate_field text;
  v_deal_field text;
  v_contract_field text;
  v_stage_field text;
  v_legal_field text;
  v_counterparty_field text;
  v_effective_ids jsonb;
  v_receipts jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'РўСЂРµР±СѓРµС‚СЃСЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ' using errcode = '42501';
  end if;

  if to_regprocedure('public.dds_registry_rows(jsonb,jsonb)') is null
     or to_regclass('public.dds_settings') is null then
    return jsonb_build_object('available', false);
  end if;

  v_cfg := public.payment_calendar_config();
  select coalesce(config, '{}'::jsonb) into v_dds_cfg
  from public.dds_settings
  where id = 'default';

  v_ops_entity := nullif(btrim(v_dds_cfg #>> '{operations,entityId}'), '');
  v_cfg_dds_entity := nullif(btrim(v_cfg ->> 'ddsEntityId'), '');

  -- Only serve from DDS registry when the operations entity matches the calendar.
  if v_ops_entity is null
     or (v_cfg_dds_entity is not null and v_cfg_dds_entity <> v_ops_entity) then
    return jsonb_build_object('available', false);
  end if;

  v_has_status := public.dds_has_path(v_dds_cfg #> '{operations,status,path}');

  -- Resolve title field on the DDS entity (locked name field first, then first text field).
  select f ->> 'id' into v_name_field
  from public.entities e,
    lateral jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end
    ) with ordinality as fields(f, ord)
  where e.id = v_ops_entity
  order by
    case
      when coalesce((f ->> 'locked')::boolean, false) then 0
      when f ->> 'type' = 'text' then 1
      else 2
    end,
    ord
  limit 1;

  v_gross_field := coalesce(
    nullif(btrim(v_cfg #>> '{dds,gross}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithVat,path,0}'), '')
  );
  v_net_field := coalesce(
    nullif(btrim(v_cfg #>> '{dds,net}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithoutVat,path,0}'), '')
  );
  v_vat_field := nullif(btrim(v_cfg #>> '{dds,vat}'), '');
  v_rate_field := coalesce(
    nullif(btrim(v_cfg #>> '{dds,rate}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,vatRate,path,0}'), '')
  );
  v_deal_field := nullif(btrim(v_cfg #>> '{dds,deal}'), '');
  v_contract_field := nullif(btrim(v_cfg #>> '{dds,contract}'), '');
  v_stage_field := nullif(btrim(v_cfg #>> '{dds,stage}'), '');
  v_legal_field := coalesce(
    nullif(btrim(v_cfg #>> '{dds,legal}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,legalEntity,path,0}'), '')
  );
  v_counterparty_field := coalesce(
    nullif(btrim(v_cfg #>> '{dds,counterparty}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,counterparty,path,0}'), '')
  );

  with rows as materialized (
    select *
    from public.dds_registry_rows(p_viewer, '{}'::jsonb)
  ),
  receipt_candidates as (
    select
      r.op_id,
      r.entry_date,
      coalesce(
        nullif(btrim(case when v_name_field is not null then er.field_values ->> v_name_field end), ''),
        r.op_id
      ) as title,
      coalesce(
        (r.row_obj ->> 'amountWithVat')::numeric,
        case when v_gross_field is not null
          then public.payment_calendar_parse_amount(er.field_values ->> v_gross_field) end
      ) as raw_gross,
      coalesce(
        (r.row_obj ->> 'amountWithoutVat')::numeric,
        case when v_net_field is not null
          then public.payment_calendar_parse_amount(er.field_values ->> v_net_field) end
      ) as raw_net,
      case when v_vat_field is not null
        then public.payment_calendar_parse_amount(er.field_values ->> v_vat_field) end as raw_vat,
      case when v_rate_field is not null
        then public.payment_calendar_parse_rate(v_ops_entity, v_rate_field, er.field_values ->> v_rate_field) end as raw_rate,
      case when v_deal_field is not null
        then public.pts_first_id(er.field_values ->> v_deal_field) end as deal_id,
      case when v_contract_field is not null
        then public.pts_first_id(er.field_values ->> v_contract_field) end as contract_id,
      case when v_stage_field is not null
        then public.pts_first_id(er.field_values ->> v_stage_field) end as stage_id,
      coalesce(
        nullif(btrim(r.row_obj ->> 'legalEntityId'), ''),
        case when v_legal_field is not null
          then public.pts_first_id(er.field_values ->> v_legal_field) end
      ) as legal_id,
      case when v_counterparty_field is not null
        then public.pts_first_id(er.field_values ->> v_counterparty_field) end as counterparty_id
    from rows r
    join public.entity_records er on er.id = r.op_id
    where r.movement = 'РџРѕСЃС‚СѓРїР»РµРЅРёРµ'
      and coalesce(r.is_done, false) = true
      and not coalesce(r.is_transfer, false)
      and nullif(btrim(r.row_obj ->> 'transferId'), '') is null
      and r.entry_date is not null
  ),
  resolved as (
    select
      c.op_id,
      c.title,
      c.entry_date,
      coalesce(
        c.raw_gross,
        case
          when c.raw_net is not null then
            round(
              c.raw_net + coalesce(c.raw_vat, round(c.raw_net * coalesce(c.raw_rate, 0) / 100, 2)),
              2
            )
          else null
        end
      ) as amount,
      c.raw_net,
      c.raw_vat,
      c.raw_rate,
      c.deal_id,
      c.contract_id,
      c.stage_id,
      c.legal_id,
      c.counterparty_id
    from receipt_candidates c
  ),
  final_receipts as (
    select
      x.op_id,
      x.title,
      x.entry_date,
      round(x.amount, 2) as amount,
      case
        when x.raw_net is not null then round(x.raw_net, 2)
        when x.raw_vat is not null then round(x.amount - x.raw_vat, 2)
        when x.raw_rate is not null and x.raw_rate >= 0
          then round(x.amount / (1 + x.raw_rate / 100), 2)
        else null
      end as amount_without_vat,
      x.deal_id,
      x.contract_id,
      x.stage_id,
      x.legal_id,
      x.counterparty_id
    from resolved x
    where x.amount is not null and x.amount > 0
  )
  select
    coalesce((select jsonb_agg(r.op_id) from rows r), '[]'::jsonb),
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', f.op_id,
            'title', f.title,
            'date', f.entry_date,
            'amount', f.amount,
            'amountWithoutVat', f.amount_without_vat,
            'dealId', f.deal_id,
            'contractId', f.contract_id,
            'stageId', f.stage_id,
            'legalId', f.legal_id,
            'counterpartyId', f.counterparty_id
          )
          order by f.entry_date, f.op_id
        )
        from final_receipts f
      ),
      '[]'::jsonb
    )
  into v_effective_ids, v_receipts;

  return jsonb_build_object(
    'available', true,
    'hasStatusField', v_has_status,
    'effectiveIds', v_effective_ids,
    'receipts', v_receipts
  );
end;
$$;

create or replace function public.payment_calendar_dds_record_summary(
  p_values jsonb,
  out direction text,
  out gross_amount numeric,
  out is_transfer_article boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_dds_cfg jsonb := coalesce(
    (select config from public.dds_settings where id = 'default'),
    '{}'::jsonb
  );
  v_dir_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,direction}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,movement,path,0}'), '')
  );
  v_art_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,article}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,article,path,0}'), '')
  );
  v_art_dir_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,articleDirection}'), ''),
    nullif(btrim(v_dds_cfg #>> '{articles,movement,path,0}'), '')
  );
  v_art_parent_field text := nullif(btrim(v_dds_cfg #>> '{articles,parent,path,0}'), '');
  v_income_opt text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,income}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,movementIncomeOption}'), '')
  );
  v_expense_opt text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,expense}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,movementExpenseOption}'), '')
  );
  v_gross_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,gross}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithVat,path,0}'), '')
  );
  v_net_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,net}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,amountWithoutVat,path,0}'), '')
  );
  v_vat_field text := nullif(btrim(v_cfg #>> '{dds,vat}'), '');
  v_rate_field text := coalesce(
    nullif(btrim(v_cfg #>> '{dds,rate}'), ''),
    nullif(btrim(v_dds_cfg #>> '{operations,vatRate,path,0}'), '')
  );
  v_transfer_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_dds_cfg #> '{articles,kinds,internalTransfer}'),
    array[]::text[]
  );
  v_dir_opt text;
  v_art_id text;
  v_art_vals jsonb;
  v_art_parent text;
  v_net numeric;
  v_vat numeric;
  v_rate numeric;
begin
  direction := null;
  gross_amount := null;
  is_transfer_article := false;

  if v_dir_field is not null then
    v_dir_opt := public.pts_first_id(p_values ->> v_dir_field);
  end if;

  if v_art_field is not null then
    v_art_id := public.pts_first_id(p_values ->> v_art_field);
    if v_art_id is not null then
      select er.field_values into v_art_vals
      from public.entity_records er
      where er.id = v_art_id;

      if v_art_vals is not null then
        if v_dir_opt is null and v_art_dir_field is not null then
          v_dir_opt := public.pts_first_id(v_art_vals ->> v_art_dir_field);
        end if;
        if v_art_parent_field is not null then
          v_art_parent := public.pts_first_id(v_art_vals ->> v_art_parent_field);
        end if;
      end if;

      if cardinality(v_transfer_articles) > 0
         and (v_art_id = any(v_transfer_articles)
              or (v_art_parent is not null and v_art_parent = any(v_transfer_articles))) then
        is_transfer_article := true;
      end if;
    end if;
  end if;

  if v_dir_opt is not null and v_dir_opt = v_income_opt then
    direction := 'income';
  elsif v_dir_opt is not null and v_dir_opt = v_expense_opt then
    direction := 'expense';
  end if;

  if v_gross_field is not null then
    gross_amount := public.payment_calendar_parse_amount(p_values ->> v_gross_field);
  end if;
  if gross_amount is null and v_net_field is not null then
    v_net := public.payment_calendar_parse_amount(p_values ->> v_net_field);
    if v_net is not null then
      v_vat := case when v_vat_field is not null
        then public.payment_calendar_parse_amount(p_values ->> v_vat_field) end;
      v_rate := case when v_rate_field is not null
        then public.payment_calendar_parse_rate(coalesce(nullif(btrim(v_cfg ->> 'ddsEntityId'), ''), nullif(btrim(v_dds_cfg #>> '{operations,entityId}'), '')), v_rate_field, p_values ->> v_rate_field) end;
      gross_amount := round(
        v_net + coalesce(v_vat, round(v_net * coalesce(v_rate, 0) / 100, 2)),
        2
      );
    end if;
  end if;
end;
$$;

create or replace function public.payment_calendar_slice(
  p_viewer jsonb default '{}'::jsonb,
  p_scope jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.payment_calendar_config();
  v_cal jsonb := coalesce(
    (select value from public.app_documents where key = 'work-calendar'),
    '{}'::jsonb
  );
  v_dds_cfg jsonb := coalesce(
    (select config from public.dds_settings where id = 'default'),
    '{}'::jsonb
  );

  -- Core entities from `contract_payment_settings`
  v_deal_entity text := nullif(btrim(v_cfg ->> 'dealEntityId'), '');
  v_contract_entity text := nullif(btrim(v_cfg ->> 'contractEntityId'), '');
  v_stage_entity text := nullif(btrim(v_cfg ->> 'stageEntityId'), '');
  v_details_entity text := nullif(btrim(v_cfg ->> 'detailsEntityId'), '');
  v_dds_entity text := nullif(btrim(v_cfg ->> 'ddsEntityId'), '');
  v_article_entity text := nullif(btrim(v_cfg ->> 'articleEntityId'), '');
  v_legal_entity text := nullif(btrim(v_cfg ->> 'legalEntityId'), '');
  v_cpty_entity text := nullif(btrim(v_cfg ->> 'counterpartyEntityId'), '');

  -- Scope parameters
  v_scope_deal text := nullif(btrim(p_scope ->> 'dealId'), '');
  v_scope_stage text := nullif(btrim(p_scope ->> 'stageId'), '');
  v_scope_open_dds text := nullif(btrim(p_scope ->> 'openForDdsId'), '');
  v_include_effective boolean := coalesce((p_scope ->> 'includeEffectiveIds')::boolean, false);

  -- Project "today" in Europe/Moscow
  v_today date := (now() at time zone 'Europe/Moscow')::date;
  v_today_iso text := to_char(v_today, 'YYYY-MM-DD');

  -- Viewer & role access
  v_has_dds_reg boolean := to_regprocedure('public.dds_viewer_context(jsonb,jsonb)') is not null;
  v_ctx jsonb;
  v_vuser text;
  v_vauth text;
  v_vvals jsonb;
  v_all_access boolean := false;
  v_perms jsonb;
  v_legal_ids text[] := array[]::text[];
  v_dept_ids text[] := array[]::text[];
  v_stage_access jsonb;
  v_stage_read boolean := false;
  v_stage_scope text := 'own';
  v_stage_filter jsonb;
  v_stage_own_fields jsonb;
  v_stage_urf jsonb := '[]'::jsonb;
  v_stage_dept_p jsonb;

  -- Title field per entity (locked name field first, then first text field)
  v_title_fields jsonb := '{}'::jsonb;
  v_cluster_field text;

  -- Plan articles & activity mapping
  v_plan_articles text[] := coalesce(
    public.pts_jsonb_text_array(v_cfg -> 'planArticles'),
    array[]::text[]
  );
  v_default_article text := null;
  v_article_by_activity jsonb := '{}'::jsonb;
  v_art_movement_field text := nullif(btrim(v_cfg #>> '{dds,articleDirection}'), '');
  v_expense_opt text := nullif(btrim(v_cfg #>> '{dds,expense}'), '');

  -- Fact payload from `payment_calendar_dds_fact`
  v_fact jsonb;
  v_has_status boolean := false;
  v_effective_ids jsonb := null;
  v_require_date_le_today boolean := true;

  -- Working in-memory state for schedule matching
  v_parts jsonb := '[]'::jsonb;
  v_part_by_key jsonb := '{}'::jsonb;
  v_open jsonb := '{}'::jsonb;
  v_shares jsonb := '{}'::jsonb;
  v_receipts_arr jsonb := '[]'::jsonb;
  v_receipt_by_id jsonb := '{}'::jsonb;
  v_manual_rest jsonb := '{}'::jsonb;
  v_manual_ids text[] := array[]::text[];
  v_unallocated jsonb := '[]'::jsonb;

  -- Loop variables
  v_rec record;
  v_part jsonb;
  v_rcpt jsonb;
  v_key text;
  v_rest numeric;
  v_amt numeric;
  v_before numeric;
  v_share_net numeric;
  v_alloc_list jsonb;
  v_scope_kind text;
  v_cand_count int;
  v_exact_count int;
  v_cand_key text;
  v_exact_key text;
  v_p_open numeric;
  v_match_key text;

  -- Final output
  v_all_rows jsonb := '[]'::jsonb;
  v_out_rows jsonb := '[]'::jsonb;
  v_out_unallocated jsonb := '[]'::jsonb;
  v_out_receipts jsonb := '[]'::jsonb;
  v_used_receipt_ids text[] := array[]::text[];
  v_paid numeric;
  v_paid_net numeric;
  v_paid_net_ok boolean;
  v_remaining numeric;
  v_status text;
  v_overdue_days int;
  v_due_date date;
  v_share jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'РўСЂРµР±СѓРµС‚СЃСЏ Р°РІС‚РѕСЂРёР·Р°С†РёСЏ' using errcode = '42501';
  end if;

  if v_deal_entity is null or v_contract_entity is null
     or v_stage_entity is null or v_details_entity is null or v_dds_entity is null then
    return jsonb_build_object('available', false);
  end if;

  if not exists (select 1 from public.entities where id = v_stage_entity)
     or not exists (select 1 from public.entities where id = v_details_entity)
     or not exists (select 1 from public.entities where id = v_dds_entity) then
    return jsonb_build_object('available', false);
  end if;

  -- 1. Resolve viewer context & stage read permissions.
  if v_has_dds_reg then
    v_ctx := public.dds_viewer_context(
      p_viewer,
      v_dds_cfg #> '{access,userDepartment,path}'
    );
    v_vuser := nullif(v_ctx ->> 'userId', '');
    v_vauth := nullif(v_ctx ->> 'auth', '');
    v_vvals := v_ctx -> 'values';
    v_all_access := coalesce((v_ctx ->> 'allAccess')::boolean, false);
    v_perms := v_ctx -> 'perms';
    v_legal_ids := coalesce(public.pts_jsonb_text_array(v_ctx -> 'legalIds'), array[]::text[]);
    v_dept_ids := coalesce(public.pts_jsonb_text_array(v_ctx -> 'deptIds'), array[]::text[]);
  else
    select er.id, er.auth_user_id::text, er.field_values
    into v_vuser, v_vauth, v_vvals
    from public.entity_records er
    where er.entity_id = 'entity-system-users'
      and er.auth_user_id = auth.uid()
    limit 1;
    v_perms := public.pts_role_permissions(
      public.app_roles_document(),
      coalesce(public.app_current_user_role_id(), 'role-system-employee')
    );
    v_all_access := (
      public.app_current_user_role_id() = 'role-system-admin'
      or v_perms is null
      or (v_perms -> 'entities') = '"*"'::jsonb
    );
    if not v_all_access then
      v_legal_ids := coalesce(public.pts_jsonb_text_array(v_perms -> 'legalEntityIds'), array[]::text[]);
    end if;
  end if;

  if v_all_access then
    v_stage_read := true;
    v_stage_scope := 'all';
  else
    select entry into v_stage_access
    from jsonb_array_elements(
      case when jsonb_typeof(v_perms -> 'entities') = 'array'
        then v_perms -> 'entities' else '[]'::jsonb end
    ) entry
    where entry ->> 'entityId' = v_stage_entity
    limit 1;
    v_stage_read := coalesce((v_stage_access ->> 'read')::boolean, false);
    v_stage_scope := coalesce(nullif(v_stage_access ->> 'scope', ''), 'own');
    v_stage_filter := v_stage_access -> 'scopeFilter';
    v_stage_own_fields := nullif(v_stage_access -> 'ownFieldIds', 'null'::jsonb);
  end if;

  if v_has_dds_reg and to_regprocedure('public.dds_user_relation_fields(text)') is not null then
    v_stage_urf := public.dds_user_relation_fields(v_stage_entity);
  end if;

  -- 2. Resolve title field IDs for relevant entities (locked name field first, then first text).
  select coalesce(jsonb_object_agg(e.id, tf.field_id), '{}'::jsonb)
  into v_title_fields
  from public.entities e
  cross join lateral (
    select f ->> 'id' as field_id
    from jsonb_array_elements(
      case when jsonb_typeof(e.definition -> 'fields') = 'array'
        then e.definition -> 'fields' else '[]'::jsonb end
    ) with ordinality as fs(f, ord)
    order by
      case
        when coalesce((f ->> 'locked')::boolean, false) then 0
        when f ->> 'type' = 'text' then 1
        else 2
      end,
      ord
    limit 1
  ) tf
  where e.id in (
    v_deal_entity, v_contract_entity, v_stage_entity, v_details_entity,
    v_dds_entity, v_article_entity, v_legal_entity, v_cpty_entity
  );

  -- Timeline clusterFieldId on DDS entity (for clientArticlesByActivity).
  select nullif(btrim(e.definition #>> '{timelineSetup,clusterFieldId}'), '')
  into v_cluster_field
  from public.entities e
  where e.id = v_dds_entity;

  -- Resolve default plan article & activity -> planArticle map.
  if v_article_entity is not null and cardinality(v_plan_articles) > 0 then
    select case when count(*) = 1 then min(r.id) else null end
    into v_default_article
    from public.entity_records r
    where r.entity_id = v_article_entity
      and r.id = any(v_plan_articles);

    if v_cluster_field is not null then
      select coalesce(jsonb_object_agg(act_id, resolved_art), '{}'::jsonb)
      into v_article_by_activity
      from (
        select
          act_id,
          case when count(distinct r.id) = 1 then min(r.id) else null end as resolved_art
        from public.entity_records r,
          lateral unnest(public.pts_ids(r.field_values ->> v_cluster_field)) as act_id
        where r.entity_id = v_article_entity
          and r.id = any(v_plan_articles)
        group by act_id
      ) mapped;
    end if;
  end if;

  -- 3. Build planned parts from visible contract stages (1-to-1 with collect.ts + plan.ts).
  if v_stage_read then
    with stage_rows as (
      select
        st.id as stage_id,
        st.field_values as st_vals,
        st.created_by as st_created_by,
        st.auth_user_id as st_auth_user_id,
        coalesce(
          nullif(btrim(st.field_values ->> (v_title_fields ->> v_stage_entity)), ''),
          st.id
        ) as stage_name,
        ct.id as contract_id,
        ct.field_values as ct_vals,
        case when ct.id is not null then
          coalesce(
            nullif(btrim(ct.field_values ->> (v_title_fields ->> v_contract_entity)), ''),
            ct.id
          )
        end as contract_name,
        dl.id as deal_id,
        dl.field_values as dl_vals,
        dt.id as detail_id,
        dt.field_values as dt_vals
      from public.entity_records st
      left join public.entity_records ct
        on ct.entity_id = v_contract_entity
        and ct.id = public.pts_first_id(st.field_values ->> (v_cfg #>> '{stage,contract}'))
      left join public.entity_records dl
        on dl.entity_id = v_deal_entity
        and ct.id is not null
        and dl.id = public.pts_first_id(ct.field_values ->> (v_cfg #>> '{contract,deal}'))
      left join lateral (
        select d.id, d.field_values
        from public.entity_records d
        where d.entity_id = v_details_entity
          and st.id = any(public.pts_ids(d.field_values ->> (v_cfg #>> '{details,stage}')))
        order by d.created_at asc, d.id asc
        limit 1
      ) dt on true
      where st.entity_id = v_stage_entity
        and (
          v_stage_scope = 'all'
          or (
            v_has_dds_reg
            and public.dds_record_visible(
              v_stage_scope, v_stage_filter, v_stage_own_fields,
              v_stage_entity, st.field_values, st.id, st.created_by, st.auth_user_id::text,
              v_vuser, v_vauth, v_vvals,
              v_stage_urf, v_stage_dept_p, v_dept_ids
            )
          )
          or (
            not v_has_dds_reg
            and v_stage_scope = 'own'
            and (st.created_by = auth.uid()::text or st.auth_user_id = auth.uid())
          )
        )
    ),
    enriched as (
      select
        sr.*,
        -- Inherited legal entity (contract -> deal)
        coalesce(
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,legal}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,legal}')) end
        ) as legal_id,
        -- Inherited counterparty (contract -> deal)
        coalesce(
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,counterparty}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,counterparty}')) end
        ) as cpty_id,
        -- Inherited plan article (stage -> contract -> deal)
        coalesce(
          public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,planArticle}')),
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,planArticle}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,planArticle}')) end
        ) as raw_article_id,
        -- Inherited activity (stage -> contract -> deal)
        coalesce(
          public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,activity}')),
          case when sr.ct_vals is not null
            then public.pts_first_id(sr.ct_vals ->> (v_cfg #>> '{contract,activity}')) end,
          case when sr.dl_vals is not null
            then public.pts_first_id(sr.dl_vals ->> (v_cfg #>> '{deal,activity}')) end
        ) as raw_activity_id,
        -- Order condition
        case public.pts_first_id(sr.st_vals ->> (v_cfg #>> '{stage,order}'))
          when v_cfg #>> '{order,advance}' then 'advance'
          when v_cfg #>> '{order,mixed}' then 'advance-postpay'
          else 'postpay'
        end as condition,
        -- Stage numeric values
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,net}')) as st_net,
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,gross}')) as st_gross,
        public.payment_calendar_parse_amount(sr.st_vals ->> (v_cfg #>> '{stage,vat}')) as st_vat,
        public.payment_calendar_parse_rate(v_stage_entity, v_cfg #>> '{stage,rate}', sr.st_vals ->> (v_cfg #>> '{stage,rate}')) as st_rate,
        -- Details numeric & date values
        case when sr.dt_vals is not null
          then public.payment_calendar_parse_amount(sr.dt_vals ->> (v_cfg #>> '{details,advanceNet}')) end as det_adv_net,
        case when sr.dt_vals is not null
          then public.payment_calendar_parse_amount(sr.dt_vals ->> (v_cfg #>> '{details,advanceGross}')) end as det_adv_gross,
        case when sr.dt_vals is not null
          then nullif(btrim(sr.dt_vals ->> (v_cfg #>> '{details,advanceDate}')), '') end as det_adv_date,
        -- Periods (daysCount or legacy number + configured list option)
        coalesce(
          case when sr.dt_vals is not null then
            public.payment_calendar_parse_period(
              sr.dt_vals ->> (v_cfg #>> '{details,acceptance}'),
              sr.dt_vals ->> (v_cfg #>> '{details,acceptanceKind}'),
              v_cfg #>> '{details,businessAcceptance}'
            )
          end,
          public.payment_calendar_parse_period(
            sr.st_vals ->> (v_cfg #>> '{stage,acceptance}'),
            sr.st_vals ->> (v_cfg #>> '{stage,acceptanceKind}'),
            v_cfg #>> '{stage,businessAcceptance}'
          )
        ) as acc_period,
        case when sr.dt_vals is not null then
          public.payment_calendar_parse_period(
            sr.dt_vals ->> (v_cfg #>> '{details,deferral}'),
            sr.dt_vals ->> (v_cfg #>> '{details,deferralKind}'),
            v_cfg #>> '{details,businessDays}'
          )
        end as def_period
      from stage_rows sr
    ),
    scoped_stages as (
      select
        en.*,
        leg.id as leg_found_id,
        case when leg.id is not null then
          coalesce(nullif(btrim(leg.field_values ->> (v_title_fields ->> v_legal_entity)), ''), leg.id)
        end as legal_name,
        cpty.id as cpty_found_id,
        case when cpty.id is not null then
          coalesce(nullif(btrim(cpty.field_values ->> (v_title_fields ->> v_cpty_entity)), ''), cpty.id)
        end as cpty_name,
        (
          art.id is not null
          and v_art_movement_field is not null
          and v_expense_opt is not null
          and v_expense_opt = any(public.pts_ids(art.field_values ->> v_art_movement_field))
        ) as art_is_outgoing
      from enriched en
      left join public.entity_records leg on leg.id = en.legal_id
      left join public.entity_records cpty on cpty.id = en.cpty_id
      left join public.entity_records art on art.id = en.raw_article_id
      where cardinality(v_legal_ids) = 0
         or (en.legal_id is not null and en.legal_id = any(v_legal_ids))
    ),
    computed_stages as (
      select
        ss.*,
        coalesce(
          ss.st_gross,
          case when ss.st_net is not null
            then round(ss.st_net + coalesce(ss.st_vat, round(ss.st_net * coalesce(ss.st_rate, 0) / 100, 2)), 2)
          end
        ) as cost,
        coalesce(
          ss.st_net,
          case
            when ss.st_gross is not null and ss.st_vat is not null then round(ss.st_gross - ss.st_vat, 2)
            when ss.st_gross is not null and ss.st_rate is not null and ss.st_rate >= 0
              then round(ss.st_gross / (1 + ss.st_rate / 100), 2)
            else null
          end
        ) as cost_net,
        case when ss.art_is_outgoing then null else ss.raw_activity_id end as activity_id,
        coalesce(
          case when ss.art_is_outgoing then null else ss.raw_article_id end,
          case
            when not ss.art_is_outgoing and ss.raw_activity_id is not null
              then nullif(v_article_by_activity ->> ss.raw_activity_id, '')
            else v_default_article
          end
        ) as resolved_article_id,
        coalesce((ss.acc_period ->> 'days')::int, 0) as acc_days,
        coalesce(ss.acc_period ->> 'kind', 'calendar') as acc_kind,
        coalesce((ss.def_period ->> 'days')::int, 0) as def_days,
        coalesce(ss.def_period ->> 'kind', 'calendar') as def_kind,
        nullif(btrim(ss.st_vals ->> (v_cfg #>> '{stage,start}')), '') as start_raw,
        nullif(btrim(ss.st_vals ->> (v_cfg #>> '{stage,end}')), '') as end_raw
      from scoped_stages ss
    ),
    stage_amounts as (
      select
        cs.*,
        -- If `details.advanceGross` is empty (unpersisted formula in entity_records),
        -- derive it from `advanceNet` + stage VAT rate capped to stage cost.
        case
          when cs.det_adv_net is null then null
          when cs.det_adv_gross is not null then round(cs.det_adv_gross, 2)
          else round(
            least(
              cs.cost,
              greatest(0, cs.det_adv_net)
              + least(
                  greatest(0, cs.cost - greatest(0, cs.det_adv_net)),
                  round(greatest(0, cs.det_adv_net) * coalesce(cs.st_rate, 0) / 100, 2)
                )
            ),
            2
          )
        end as adv_gross_resolved,
        public.payment_calendar_next_working_day(
          public.payment_calendar_iso_date(cs.det_adv_date),
          v_cal
        ) as adv_due,
        public.payment_calendar_next_working_day(
          public.payment_calendar_shift_days(
            public.payment_calendar_shift_days(
              public.payment_calendar_iso_date(cs.end_raw),
              cs.acc_days,
              cs.acc_kind,
              v_cal
            ),
            cs.def_days,
            cs.def_kind,
            v_cal
          ),
          v_cal
        ) as postpay_due
      from computed_stages cs
      where cs.cost is not null and cs.cost > 0
    ),
    stage_split as (
      select
        sa.*,
        case
          when sa.condition = 'postpay' then 0::numeric
          when sa.condition = 'advance' then round(sa.cost, 2)
          else round(least(sa.cost, greatest(0, coalesce(sa.adv_gross_resolved, 0))), 2)
        end as adv_amt,
        case
          when sa.condition = 'advance' then 0::numeric
          when sa.condition = 'postpay' then round(sa.cost, 2)
          else round(sa.cost - round(least(sa.cost, greatest(0, coalesce(sa.adv_gross_resolved, 0))), 2), 2)
        end as postpay_amt
      from stage_amounts sa
    ),
    stage_with_net as (
      select
        sp.*,
        case
          when sp.adv_amt = 0 then 0::numeric
          when sp.adv_amt = sp.cost then sp.cost_net
          when sp.adv_amt = sp.adv_gross_resolved and sp.det_adv_net is not null then
            greatest(0, least(coalesce(sp.cost_net, sp.det_adv_net), sp.det_adv_net))
          else public.payment_calendar_split_net(sp.cost, sp.cost_net, sp.adv_amt, 0)
        end as adv_net,
        jsonb_build_object(
          'id', sp.stage_id,
          'name', sp.stage_name,
          'articleId', sp.resolved_article_id,
          'activityId', sp.activity_id,
          'contract', case when sp.contract_id is not null then jsonb_build_object(
            'id', sp.contract_id, 'name', sp.contract_name, 'entityId', v_contract_entity
          ) else null end,
          'dealId', sp.deal_id,
          'legal', case when sp.legal_id is not null then jsonb_build_object(
            'id', sp.legal_id,
            'name', coalesce(sp.legal_name, 'Р—Р°РїРёСЃСЊ РЅРµ РЅР°Р№РґРµРЅР°'),
            'entityId', case when sp.leg_found_id is not null then v_legal_entity else null end
          ) else null end,
          'counterparty', case when sp.cpty_id is not null then jsonb_build_object(
            'id', sp.cpty_id,
            'name', coalesce(sp.cpty_name, 'Р—Р°РїРёСЃСЊ РЅРµ РЅР°Р№РґРµРЅР°'),
            'entityId', case when sp.cpty_found_id is not null then v_cpty_entity else null end
          ) else null end,
          'startDate', sp.start_raw,
          'endDate', sp.end_raw,
          'condition', sp.condition,
          'cost', sp.cost,
          'costWithoutVat', sp.cost_net,
          'advanceAmount', sp.adv_gross_resolved,
          'advanceAmountWithoutVat', sp.det_adv_net,
          'advancePercent', null,
          'advanceDate', sp.det_adv_date,
          'acceptanceDays', sp.acc_days,
          'acceptanceKind', sp.acc_kind,
          'deferralDays', sp.def_days,
          'deferralKind', sp.def_kind
        ) as stage_obj
      from stage_split sp
    ),
    unioned_parts as (
      select
        s.stage_id || ':advance' as part_key,
        s.stage_id,
        'advance'::text as kind,
        to_char(s.adv_due, 'YYYY-MM-DD') as due_date,
        s.adv_amt as amount,
        s.adv_net as amount_net,
        s.stage_obj,
        s.contract_id,
        s.deal_id,
        s.legal_id,
        s.cpty_id
      from stage_with_net s
      where s.adv_amt > 0
      union all
      select
        s.stage_id || ':postpay' as part_key,
        s.stage_id,
        'postpay'::text as kind,
        to_char(s.postpay_due, 'YYYY-MM-DD') as due_date,
        s.postpay_amt as amount,
        case
          when s.cost_net is null or s.adv_net is null then null
          else round(s.cost_net - s.adv_net, 2)
        end as amount_net,
        s.stage_obj,
        s.contract_id,
        s.deal_id,
        s.legal_id,
        s.cpty_id
      from stage_with_net s
      where s.postpay_amt > 0
    )
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'key', u.part_key,
          'stageId', u.stage_id,
          'kind', u.kind,
          'dueDate', u.due_date,
          'amount', u.amount,
          'amountWithoutVat', u.amount_net,
          'contractId', u.contract_id,
          'dealId', u.deal_id,
          'legalId', u.legal_id,
          'counterpartyId', u.cpty_id,
          'stage', u.stage_obj
        )
        order by u.due_date asc nulls last, u.stage_id asc, u.kind asc
      ),
      '[]'::jsonb
    )
    into v_parts
    from unioned_parts u;
  end if;

  -- Index parts and open balances.
  for v_part in select * from jsonb_array_elements(v_parts)
  loop
    v_key := v_part ->> 'key';
    v_part_by_key := jsonb_set(v_part_by_key, array[v_key], v_part, true);
    v_open := jsonb_set(v_open, array[v_key], v_part -> 'amount', true);
  end loop;

  -- 4. Load effective DDS fact receipts via `payment_calendar_dds_fact` (uses `dds_registry_rows`).
  v_fact := public.payment_calendar_dds_fact(p_viewer);
  if coalesce((v_fact ->> 'available')::boolean, false) then
    v_has_status := coalesce((v_fact ->> 'hasStatusField')::boolean, false);
    v_require_date_le_today := not v_has_status;
    v_receipts_arr := coalesce(v_fact -> 'receipts', '[]'::jsonb);
    if v_include_effective then
      v_effective_ids := coalesce(v_fact -> 'effectiveIds', '[]'::jsonb);
    end if;
  else
    -- Fallback when `dds_register_rpc` is not deployed on this stand.
    return jsonb_build_object('available', false);
  end if;

  for v_rcpt in select * from jsonb_array_elements(v_receipts_arr)
  loop
    v_receipt_by_id := jsonb_set(v_receipt_by_id, array[v_rcpt ->> 'id'], v_rcpt, true);
  end loop;

  -- 5. Apply manual allocations (1-to-1 with schedule.ts).
  select coalesce(array_agg(m.dds_record_id), array[]::text[])
  into v_manual_ids
  from public.payment_receipt_manual_mode m
  where v_receipt_by_id ? m.dds_record_id;

  for v_rec in
    select pa.dds_record_id, pa.stage_id, pa.part_kind, pa.amount
    from public.payment_allocations pa
    where v_receipt_by_id ? pa.dds_record_id
    order by pa.created_at asc, pa.id asc
  loop
    v_rcpt := v_receipt_by_id -> v_rec.dds_record_id;
    if (v_rcpt ->> 'amount')::numeric <= 0
       or (v_require_date_le_today and (v_rcpt ->> 'date') > v_today_iso) then
      continue;
    end if;

    v_rest := coalesce((v_manual_rest ->> v_rec.dds_record_id)::numeric, (v_rcpt ->> 'amount')::numeric);
    v_key := v_rec.stage_id || ':' || v_rec.part_kind;
    v_amt := least(v_rest, round(v_rec.amount, 2));

    if v_part_by_key ? v_key and v_amt > 0 then
      v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
      v_share_net := public.payment_calendar_split_net(
        (v_rcpt ->> 'amount')::numeric,
        case when v_rcpt ->> 'amountWithoutVat' is not null
          then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
        v_amt,
        v_before
      );
      v_alloc_list := coalesce(v_shares -> v_key, '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object(
          'receiptId', v_rec.dds_record_id,
          'amount', v_amt,
          'amountWithoutVat', v_share_net,
          'manual', true
        )
      );
      v_shares := jsonb_set(v_shares, array[v_key], v_alloc_list, true);
      v_open := jsonb_set(
        v_open,
        array[v_key],
        to_jsonb(round(coalesce((v_open ->> v_key)::numeric, 0) - v_amt, 2)),
        true
      );
      v_manual_rest := jsonb_set(
        v_manual_rest,
        array[v_rec.dds_record_id],
        to_jsonb(round(v_rest - v_amt, 2)),
        true
      );
    else
      v_manual_rest := jsonb_set(
        v_manual_rest,
        array[v_rec.dds_record_id],
        to_jsonb(v_rest),
        true
      );
    end if;
  end loop;

  -- 6. Auto-allocate remaining non-manual receipts + collect unallocated.
  for v_rcpt in
    select value
    from jsonb_array_elements(v_receipts_arr) value
    where (value ->> 'amount')::numeric > 0
      and (not v_require_date_le_today or (value ->> 'date') <= v_today_iso)
    order by value ->> 'date' asc, value ->> 'id' asc
  loop
    v_key := v_rcpt ->> 'id';
    v_rest := coalesce((v_manual_rest ->> v_key)::numeric, (v_rcpt ->> 'amount')::numeric);

    if not (v_manual_rest ? v_key) and not (v_key = any(v_manual_ids)) then
      v_scope_kind := case
        when nullif(v_rcpt ->> 'stageId', '') is not null then 'stage'
        when nullif(v_rcpt ->> 'contractId', '') is not null then 'contract'
        when nullif(v_rcpt ->> 'dealId', '') is not null then 'deal'
        when nullif(v_rcpt ->> 'legalId', '') is not null
             and nullif(v_rcpt ->> 'counterpartyId', '') is not null then 'party'
        else null
      end;

      if v_scope_kind is not null then
        v_cand_count := 0;
        v_exact_count := 0;
        v_cand_key := null;
        v_exact_key := null;

        for v_part in select * from jsonb_array_elements(v_parts)
        loop
          v_p_open := coalesce((v_open ->> (v_part ->> 'key'))::numeric, 0);
          if v_p_open <= 0 then
            continue;
          end if;
          if (nullif(v_rcpt ->> 'stageId', '') is not null and (v_part ->> 'stageId') is distinct from (v_rcpt ->> 'stageId'))
             or (nullif(v_rcpt ->> 'contractId', '') is not null and (v_part ->> 'contractId') is distinct from (v_rcpt ->> 'contractId'))
             or (nullif(v_rcpt ->> 'dealId', '') is not null and (v_part ->> 'dealId') is distinct from (v_rcpt ->> 'dealId'))
             or (nullif(v_rcpt ->> 'counterpartyId', '') is not null and (v_part ->> 'counterpartyId') is distinct from (v_rcpt ->> 'counterpartyId'))
             or (nullif(v_rcpt ->> 'legalId', '') is not null and (v_part ->> 'legalId') is distinct from (v_rcpt ->> 'legalId')) then
            continue;
          end if;

          v_cand_count := v_cand_count + 1;
          v_cand_key := v_part ->> 'key';
          if v_p_open = v_rest then
            v_exact_count := v_exact_count + 1;
            v_exact_key := v_part ->> 'key';
          end if;
        end loop;

        v_match_key := case
          when v_exact_count = 1 then v_exact_key
          when v_scope_kind <> 'party' and v_cand_count = 1 then v_cand_key
          else null
        end;

        if v_match_key is not null then
          v_amt := least(v_rest, coalesce((v_open ->> v_match_key)::numeric, 0));
          if v_amt > 0 then
            v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
            v_share_net := public.payment_calendar_split_net(
              (v_rcpt ->> 'amount')::numeric,
              case when v_rcpt ->> 'amountWithoutVat' is not null
                then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
              v_amt,
              v_before
            );
            v_alloc_list := coalesce(v_shares -> v_match_key, '[]'::jsonb) || jsonb_build_array(
              jsonb_build_object(
                'receiptId', v_key,
                'amount', v_amt,
                'amountWithoutVat', v_share_net,
                'manual', false
              )
            );
            v_shares := jsonb_set(v_shares, array[v_match_key], v_alloc_list, true);
            v_open := jsonb_set(
              v_open,
              array[v_match_key],
              to_jsonb(round(coalesce((v_open ->> v_match_key)::numeric, 0) - v_amt, 2)),
              true
            );
            v_rest := round(v_rest - v_amt, 2);
          end if;
        end if;
      end if;
    end if;

    if v_rest > 0 then
      v_before := round((v_rcpt ->> 'amount')::numeric - v_rest, 2);
      v_share_net := public.payment_calendar_split_net(
        (v_rcpt ->> 'amount')::numeric,
        case when v_rcpt ->> 'amountWithoutVat' is not null
          then (v_rcpt ->> 'amountWithoutVat')::numeric else null end,
        v_rest,
        v_before
      );
      v_unallocated := v_unallocated || jsonb_build_array(
        jsonb_build_object(
          'receipt', v_rcpt,
          'amount', v_rest,
          'amountWithoutVat', v_share_net
        )
      );
    end if;
  end loop;

  -- 7. Assemble PaymentRow objects with paid / remaining / status / overdueDays.
  for v_part in select * from jsonb_array_elements(v_parts)
  loop
    v_key := v_part ->> 'key';
    v_alloc_list := coalesce(v_shares -> v_key, '[]'::jsonb);
    v_paid := 0;
    v_paid_net := 0;
    v_paid_net_ok := true;

    for v_share in select * from jsonb_array_elements(v_alloc_list)
    loop
      v_paid := v_paid + coalesce((v_share ->> 'amount')::numeric, 0);
      if v_share ->> 'amountWithoutVat' is null then
        v_paid_net_ok := false;
      else
        v_paid_net := v_paid_net + (v_share ->> 'amountWithoutVat')::numeric;
      end if;
    end loop;

    v_paid := round(v_paid, 2);
    v_paid_net := case when v_paid_net_ok then round(v_paid_net, 2) else null end;
    v_amt := (v_part ->> 'amount')::numeric;
    v_remaining := round(greatest(0, v_amt - v_paid), 2);
    v_due_date := public.payment_calendar_iso_date(v_part ->> 'dueDate');

    v_status := case
      when v_paid = v_amt then 'paid'
      when v_paid > v_amt then 'overpaid'
      when v_due_date is not null and v_due_date < v_today then 'overdue'
      when v_paid > 0 then 'partial'
      else 'planned'
    end;
    v_overdue_days := case
      when v_status = 'overdue' and v_due_date is not null then (v_today - v_due_date)
      else 0
    end;

    v_all_rows := v_all_rows || jsonb_build_array(
      jsonb_build_object(
        'key', v_key,
        'stage', v_part -> 'stage',
        'kind', v_part ->> 'kind',
        'dueDate', v_part ->> 'dueDate',
        'amount', v_amt,
        'amountWithoutVat', v_part -> 'amountWithoutVat',
        'paid', v_paid,
        'paidWithoutVat', v_paid_net,
        'remaining', v_remaining,
        'overdueDays', v_overdue_days,
        'status', v_status,
        'receipts', v_alloc_list
      )
    );
  end loop;

  -- 8. Filter payload strictly by requested screen scope (`p_scope`).
  if v_scope_stage is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where r #>> '{stage,id}' = v_scope_stage;

    select coalesce(jsonb_agg(u), '[]'::jsonb) into v_out_unallocated
    from jsonb_array_elements(v_unallocated) u
    where u #>> '{receipt,stageId}' = v_scope_stage;
  elsif v_scope_deal is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where r #>> '{stage,dealId}' = v_scope_deal;

    select coalesce(jsonb_agg(u), '[]'::jsonb) into v_out_unallocated
    from jsonb_array_elements(v_unallocated) u
    where u #>> '{receipt,dealId}' = v_scope_deal;
  elsif v_scope_open_dds is not null then
    select coalesce(jsonb_agg(r), '[]'::jsonb) into v_out_rows
    from jsonb_array_elements(v_all_rows) r
    where (r ->> 'remaining')::numeric > 0
       or exists (
         select 1
         from jsonb_array_elements(r -> 'receipts') sh
         where sh ->> 'receiptId' = v_scope_open_dds
       );
    v_out_unallocated := '[]'::jsonb;
  else
    v_out_rows := v_all_rows;
    v_out_unallocated := v_unallocated;
  end if;

  -- Include only receipts referenced by the scoped slice (or all receipts for the main page).
  if v_scope_stage is not null or v_scope_deal is not null or v_scope_open_dds is not null then
    select coalesce(array_agg(distinct rid), array[]::text[])
    into v_used_receipt_ids
    from (
      select sh ->> 'receiptId' as rid
      from jsonb_array_elements(v_out_rows) r,
        lateral jsonb_array_elements(r -> 'receipts') sh
      union
      select u #>> '{receipt,id}' as rid
      from jsonb_array_elements(v_out_unallocated) u
    ) ids
    where rid is not null;

    select coalesce(jsonb_agg(rc), '[]'::jsonb) into v_out_receipts
    from jsonb_array_elements(v_receipts_arr) rc
    where (rc ->> 'id') = any(v_used_receipt_ids);
  else
    v_out_receipts := v_receipts_arr;
  end if;

  return jsonb_build_object(
    'available', true,
    'today', v_today_iso,
    'hasStatusField', v_has_status,
    'effectiveIds', v_effective_ids,
    'rows', v_out_rows,
    'receipts', v_out_receipts,
    'unallocated', v_out_unallocated
  );
end;
$$;
-- Preserve strict RPC permissions (no anon access).
revoke all on function public.payment_calendar_dds_record_summary(jsonb) from public, anon, authenticated;
grant execute on function public.payment_calendar_dds_record_summary(jsonb) to service_role;

revoke all on function public.replace_payment_allocations(text, numeric, jsonb) from public, anon;
grant execute on function public.replace_payment_allocations(text, numeric, jsonb) to authenticated, service_role;

revoke all on function public.payment_calendar_dds_fact(jsonb) from public, anon;
grant execute on function public.payment_calendar_dds_fact(jsonb) to authenticated, service_role;

revoke all on function public.payment_calendar_slice(jsonb, jsonb) from public, anon;
grant execute on function public.payment_calendar_slice(jsonb, jsonb) to authenticated, service_role;