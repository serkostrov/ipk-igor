-- Журнал ДДС: остатки кошельков из одного прогона проводок.
--
-- `dds_wallet_balances` приводил в движение ядро реестра трижды за запрос:
-- обороты кошельков (`op_totals` через `dds_registry_rows`), части
-- (`dds_wallet_period_balances` → `dds_balance_postings` → ядро) и сейфы
-- (`dds_safe_balances` → тот же путь). На выросшей базе это секунды на
-- каждый прогон, и запрос падал по statement timeout (57014).
--
-- Новая `dds_wallet_postings_balances` считает `dds_balance_postings` один
-- раз и отдаёт построчные балансы и частей, и сейфов (агрегации перенесены
-- из обеих функций дословно). Оборотные итоги кошелька считаются из тех же
-- частей: строка части `deposit` несёт инвертированную сторону проводки
-- депозита, собственная сторона операции депозита стоит в её `main`
-- зеркале — поэтому итог по кошельку это сумма частей, кроме `deposit`,
-- как и раньше (каждая операция один раз своей стороной).
--
-- `dds_wallet_period_balances` и `dds_safe_balances` остаются без изменений:
-- первый — отдельный RPC клиента, второй — публичный контракт.
--
-- Restates dds_wallet_balances (20261215110000) whole; grants stay as they are.

create or replace function public.dds_wallet_postings_balances(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_periods jsonb default '[]'::jsonb
)
returns table(
  is_safe boolean,
  wallet_id text,
  wallet_name text,
  legal_id text,
  legal_name text,
  wallet_part text,
  safe_id text,
  safe_name text,
  idx int,
  opening numeric,
  income numeric,
  expense numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with flt as (
    select
      public.dds_filter_ids(p_filter, 'walletIds', 'walletId') as wallets,
      public.dds_filter_ids(p_filter, 'legalIds', 'legalId') as legals
  ),
  per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  post as materialized (
    select pp.*
    from flt
    cross join lateral public.dds_balance_postings(
      p_viewer,
      jsonb_build_object(
        'walletIds', to_jsonb(flt.wallets),
        'legalIds', to_jsonb(flt.legals)
      )
    ) pp
  ),
  -- Балансы частей: дословно из dds_wallet_period_balances.
  part_moved as (
    select pp.wallet_id, pp.wallet_part, per.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense
    from post pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    where nullif(per.p_from, '') is not null
      and nullif(per.p_to, '') is not null
    group by pp.wallet_id, pp.wallet_part, per.idx
  ),
  part_daily as (
    select pp.wallet_id, pp.wallet_part, pp.entry_date, sum(pp.signed_amt) as signed
    from post pp
    group by pp.wallet_id, pp.wallet_part, pp.entry_date
  ),
  part_before as (
    select d.wallet_id, d.wallet_part, per.idx, sum(d.signed) as signed
    from part_daily d
    join per on d.entry_date < per.p_from
    where nullif(per.p_from, '') is not null
      and nullif(per.p_to, '') is not null
    group by d.wallet_id, d.wallet_part, per.idx
  ),
  -- Балансы сейфов: дословно из dds_safe_balances.
  bounds as (
    select min(p_from) as v_from, max(p_to) as v_to, count(*) as n from per
  ),
  safe_post as materialized (
    select pp.*
    from post pp
    cross join bounds
    where pp.wallet_part = 'main'
      and pp.safe_id is not null
      and pp.entry_date <= bounds.v_to
  ),
  safe_moved as (
    select pp.wallet_id, pp.safe_id, per.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense
    from safe_post pp
    join per on pp.entry_date >= per.p_from and pp.entry_date <= per.p_to
    group by pp.wallet_id, pp.safe_id, per.idx
  ),
  safe_before as (
    select pp.wallet_id, pp.safe_id, sum(pp.signed_amt) as signed
    from safe_post pp
    where pp.entry_date < (select v_from from bounds)
    group by pp.wallet_id, pp.safe_id
  )
  -- Части.
  select false as is_safe,
    wp.wallet_id, wp.wallet_name, wp.legal_id, wp.legal_name, wp.part,
    null::text as safe_id, null::text as safe_name, per.idx,
    wp.starting_balance + coalesce(b.signed, 0),
    coalesce(m.income, 0),
    coalesce(m.expense, 0)
  from flt
  cross join lateral public.dds_wallet_parts_filter(
    p_viewer, flt.wallets, flt.legals) wp
  cross join per
  left join part_moved m
    on m.wallet_id = wp.wallet_id and m.wallet_part = wp.part and m.idx = per.idx
  left join part_before b
    on b.wallet_id = wp.wallet_id and b.wallet_part = wp.part and b.idx = per.idx
  where nullif(per.p_from, '') is not null
    and nullif(per.p_to, '') is not null
  union all
  -- Сейфы.
  select true,
    s.wallet_id, null::text, null::text, null::text, null::text,
    s.safe_id, s.safe_name, per.idx,
    s.starting_balance + coalesce(b.signed, 0)
      + coalesce(sum(m.signed) over (partition by s.wallet_id, s.safe_id
          order by per.idx rows between unbounded preceding and 1 preceding), 0),
    coalesce(m.income, 0),
    coalesce(m.expense, 0)
  from flt
  cross join lateral public.dds_safes_filter(p_viewer, flt.wallets, flt.legals) s
  cross join per
  left join safe_moved m
    on m.wallet_id = s.wallet_id and m.safe_id = s.safe_id and m.idx = per.idx
  left join safe_before b
    on b.wallet_id = s.wallet_id and b.safe_id = s.safe_id
  where (select n from bounds) > 0
  order by is_safe, wallet_id, idx
$$;

revoke execute on function public.dds_wallet_postings_balances(jsonb, jsonb, jsonb)
  from public, anon, authenticated;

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
      with balances_rows as materialized (
        select b.*
        from public.dds_wallet_postings_balances(
          p_viewer, v_base_filter, v_periods) b
      ),
      side as (
        select * from balances_rows where not is_safe
      ),
      wallets as (
        select distinct wallet_id, wallet_name, legal_id, legal_name from side
      ),
      -- Оборот кошелька: части, кроме депозита (его инвертированная сторона —
      -- движение по депозиту; собственная сторона операции депозита стоит в
      -- её main-зеркале). Каждая операция один раз своей стороной.
      op_totals as materialized (
        select s.wallet_id,
          coalesce(sum(s.income), 0) as income,
          coalesce(sum(s.expense), 0) as expense
        from side s
        where s.wallet_part <> 'deposit'
        group by s.wallet_id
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
            'closing', pp.opening + pp.income - pp.expense))
          from side pp where pp.wallet_id = w.wallet_id),
        'safes', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'id', sb.safe_id, 'name', sb.safe_name,
              'opening', sb.opening,
              'income', sb.income,
              'expense', sb.expense,
              'closing', sb.opening + sb.income - sb.expense)
              order by sb.safe_name, sb.safe_id), '[]'::jsonb)
          from balances_rows sb
          where sb.is_safe and sb.wallet_id = w.wallet_id)
      ) order by w.wallet_name, w.wallet_id)
      from wallets w
    ), '[]'::jsonb)
  );
end;
$$;
