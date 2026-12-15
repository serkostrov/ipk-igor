-- The turnover of a wallet by its name: its operations, each once by its
-- side.
--
-- The journal's wallet table sums the part cells into the wallet's row — and
-- for a wallet with a deposit that double-counts every deposit movement
-- (the posting and its р/с mirror both land in the sums), so the row never
-- matched the report («Расходы по проектам» and similar sat in the wrong
-- column sums). The wallet row now carries `totals` — its operations from
-- dds_registry_rows, each once by its own side, period-scoped like the
-- parts. The expanded part rows keep the physical per-part movement (the
-- deposit mirrored on р/с), and opening/closing stay the physical own-cash
-- balances (р/с + депозит), so the row's income/expense deliberately does
-- not add up to the parts' — that is the client's model.
--
-- Restates dds_wallet_balances (20261214193000) whole; grants stay as they
-- are.
create or replace function public.dds_wallet_balances(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_from text default null,
  p_to text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  f_wallets text[] := public.dds_filter_ids(p_filter, 'walletIds', 'walletId');
  f_legals text[] := public.dds_filter_ids(p_filter, 'legalIds', 'legalId');
  v_from text := case
    when coalesce(p_from, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_from end;
  v_to text := case
    when coalesce(p_to, '') ~ '^\d{4}-\d{2}-\d{2}$' then p_to end;
  v_periods jsonb := jsonb_build_array(jsonb_build_object(
    'from', coalesce(v_from, '0001-01-01'),
    'to', coalesce(v_to, '9999-12-31')));
  v_base_filter jsonb := jsonb_build_object(
    'walletIds', to_jsonb(f_wallets),
    'legalIds', to_jsonb(f_legals));
begin
  return jsonb_build_object(
    'hasWallets',
      nullif(public.dds_config() -> 'wallets' ->> 'entityId', '') is not null,
    'wallets', coalesce((
      with parts as (
        select b.*,
          b.opening + b.income - b.expense as closing
        from public.dds_wallet_period_balances(p_viewer, v_base_filter, v_periods) b
      ),
      wallets as (
        select distinct wallet_id, wallet_name, legal_id, legal_name from parts
      ),
      -- The wallet's own turnover: its operations, each once by its own side —
      -- no part mirroring or inversion. The row by the wallet's name shows
      -- these figures; the expanded parts keep the physical per-part movement.
      op_totals as materialized (
        select r.wallet_id,
          coalesce(sum(case when r.signed_amt > 0 then r.signed_amt else 0 end), 0) as income,
          coalesce(sum(case when r.signed_amt < 0 then -r.signed_amt else 0 end), 0) as expense
        from public.dds_registry_rows(p_viewer, v_base_filter) r
        where r.is_done
          and r.entry_date >= coalesce(v_from, '0001-01-01')
          and r.entry_date <= coalesce(v_to, '9999-12-31')
        group by r.wallet_id
      )
      select jsonb_agg(jsonb_build_object(
        'id', w.wallet_id,
        'name', w.wallet_name,
        'legalEntityId', w.legal_id,
        'legalEntityName', w.legal_name,
        'totals', (
          select coalesce(
            jsonb_build_object('income', t.income, 'expense', t.expense),
            jsonb_build_object('income', 0, 'expense', 0))
          from op_totals t where t.wallet_id = w.wallet_id),
        'parts', (
          select jsonb_object_agg(pp.wallet_part, jsonb_build_object(
            'opening', pp.opening,
            'income', pp.income,
            'expense', pp.expense,
            'closing', pp.closing))
          from parts pp where pp.wallet_id = w.wallet_id),
        'safes', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'id', sb.safe_id, 'name', sb.safe_name,
              'opening', sb.opening,
              'income', sb.income,
              'expense', sb.expense,
              'closing', sb.opening + sb.income - sb.expense)
              order by sb.safe_name, sb.safe_id), '[]'::jsonb)
          from public.dds_safe_balances(p_viewer, v_base_filter, v_periods) sb
          where sb.wallet_id = w.wallet_id)
      ) order by w.wallet_name, w.wallet_id)
      from wallets w
    ), '[]'::jsonb)
  );
end;
$$;

-- ============================================================================
-- DDS report (multi-select walletIds / legalIds)
-- ============================================================================

