-- Payment calendar server-side DDS fact & correction allocation carry-over.
--
-- Pure schema/logic migration: NO stand-specific UUIDs, safe even on stands
-- where `dds_register_rpc` is not installed (`available: false` fallback).
--
-- 1. `payment_calendar_dds_fact(p_viewer)` — reads effective DDS operations
--    from `dds_registry_rows` (levels 1–3, wallets, safes, legal entities,
--    splits, corrections, archive) and returns:
--    - `effectiveIds`: all effective visible DDS record IDs (for PaymentGraph)
--    - `receipts`: strictly conducted (`is_done`), non-transfer incoming
--      operations with configured calendar links (`deal`, `contract`, `stage`,
--      `legal`, `counterparty`)
--    - `hasStatusField`: whether `dds_settings.operations.status` is mapped.
-- 2. `payment_allocations_carry_over_on_correction()` — trigger on
--    `dds_operation_links` (`kind = 'correction'`) that copies valid manual
--    `payment_allocations` and `payment_receipt_manual_mode` from the source
--    record to the new correction record in the same transaction (leaving the
--    source intact for lower-level viewers and rollback/archive).
-- 3. `payment_allocations_drop_on_expense()` — clears manual receipt links if
--    an allocated DDS record is switched to expense.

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
    raise exception 'Требуется авторизация' using errcode = '42501';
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
        then public.payment_calendar_parse_amount(er.field_values ->> v_rate_field) end as raw_rate,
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
    where r.movement = 'Поступление'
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

-- Helper: resolve movement ('income' | 'expense' | null) and gross amount for one
-- DDS entity_record using configured IDs (contract_payment_settings + dds_settings).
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
        then public.payment_calendar_parse_amount(p_values ->> v_rate_field) end;
      gross_amount := round(
        v_net + coalesce(v_vat, round(v_net * coalesce(v_rate, 0) / 100, 2)),
        2
      );
    end if;
  end if;
end;
$$;

-- Carry over manual allocations when a higher-level correction replaces a
-- source operation, inside the same transaction as `dds_correction_save`.
create or replace function public.payment_allocations_carry_over_on_correction()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_has_manual boolean;
  v_alloc_total numeric;
  v_target_vals jsonb;
  v_dir text;
  v_amount numeric;
  v_is_transfer boolean;
begin
  if new.kind <> 'correction' then
    return new;
  end if;

  select exists (
    select 1 from public.payment_receipt_manual_mode m
    where m.dds_record_id = new.source_record_id
  ) into v_has_manual;

  select coalesce(sum(pa.amount), 0) into v_alloc_total
  from public.payment_allocations pa
  where pa.dds_record_id = new.source_record_id;

  if not v_has_manual and v_alloc_total <= 0 then
    return new;
  end if;

  select er.field_values into v_target_vals
  from public.entity_records er
  where er.id = new.target_record_id;

  if v_target_vals is null then
    return new;
  end if;

  select s.direction, s.gross_amount, s.is_transfer_article
  into v_dir, v_amount, v_is_transfer
  from public.payment_calendar_dds_record_summary(v_target_vals) s;

  -- Preserve manual mode so a manually handled operation never silently auto-matches.
  if v_has_manual or v_alloc_total > 0 then
    insert into public.payment_receipt_manual_mode (dds_record_id)
    values (new.target_record_id)
    on conflict do nothing;
  end if;

  -- Copy allocations only when the corrected version stays a non-transfer income
  -- whose amount still covers the allocated total.
  if v_alloc_total > 0
     and v_dir = 'income'
     and not coalesce(v_is_transfer, false)
     and v_amount is not null
     and round(v_amount, 2) >= round(v_alloc_total, 2) then
    insert into public.payment_allocations
      (dds_record_id, stage_id, part_kind, amount, created_by)
    select
      new.target_record_id,
      pa.stage_id,
      pa.part_kind,
      pa.amount,
      coalesce(auth.uid(), pa.created_by)
    from public.payment_allocations pa
    where pa.dds_record_id = new.source_record_id
    on conflict (dds_record_id, stage_id, part_kind) do nothing;
  end if;

  return new;
end;
$$;

-- If an already-allocated DDS record is edited in-place into an expense or
-- internal transfer, drop its stale receipt allocations automatically.
create or replace function public.payment_allocations_drop_on_non_income()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dir text;
  v_amount numeric;
  v_is_transfer boolean;
begin
  if new.field_values is not distinct from old.field_values then
    return new;
  end if;

  if not exists (
    select 1 from public.payment_allocations pa
    where pa.dds_record_id = new.id
  ) then
    return new;
  end if;

  select s.direction, s.gross_amount, s.is_transfer_article
  into v_dir, v_amount, v_is_transfer
  from public.payment_calendar_dds_record_summary(new.field_values) s;

  if v_dir = 'expense' or coalesce(v_is_transfer, false) then
    delete from public.payment_allocations
    where dds_record_id = new.id;
  end if;

  return new;
end;
$$;

do $triggers$
begin
  if to_regclass('public.dds_operation_links') is not null then
    drop trigger if exists trg_payment_allocations_on_correction on public.dds_operation_links;
    create trigger trg_payment_allocations_on_correction
      after insert on public.dds_operation_links
      for each row
      when (new.kind = 'correction')
      execute function public.payment_allocations_carry_over_on_correction();
  end if;

  drop trigger if exists trg_payment_allocations_drop_on_non_income on public.entity_records;
  create trigger trg_payment_allocations_drop_on_non_income
    after update of field_values on public.entity_records
    for each row
    execute function public.payment_allocations_drop_on_non_income();
end;
$triggers$;

-- Strict permissions: internal helpers locked down, RPC for authenticated + service_role only (no anon).
revoke all on function public.payment_calendar_dds_record_summary(jsonb) from public, anon, authenticated;
grant execute on function public.payment_calendar_dds_record_summary(jsonb) to service_role;

revoke all on function public.payment_allocations_carry_over_on_correction() from public, anon, authenticated;
grant execute on function public.payment_allocations_carry_over_on_correction() to service_role;

revoke all on function public.payment_allocations_drop_on_non_income() from public, anon, authenticated;
grant execute on function public.payment_allocations_drop_on_non_income() to service_role;

revoke all on function public.payment_calendar_dds_fact(jsonb) from public, anon;
grant execute on function public.payment_calendar_dds_fact(jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';
