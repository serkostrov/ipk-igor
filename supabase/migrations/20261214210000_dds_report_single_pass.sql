-- The DDS report in one pass.
--
-- The report of 20261207200000 re-ran the registry core (dds_registry_rows)
-- 5 + N_wallets times per call: the article turnover ran it once, the wallet
-- balances ran it through dds_balance_postings twice more (their own run and
-- the one inside dds_wallet_period_balances), the metrics a fourth time — and
-- dds_safe_balances, sitting in a correlated per-wallet subquery, ran it once
-- per visible wallet on top. With a lot of operations and a lot of periods
-- (the day scale sends hundreds) that did not fit the statement timeout on
-- prod (57014).
--
-- This version states the whole report as ONE statement over ONE materialized
-- run of the core:
--   * rows0    — dds_registry_rows once, flattened to the scalar columns the
--                consumers need (no row_obj kept in memory);
--   * postings — dds_balance_postings inlined (the signed posting on the
--                wallet part + the deposit mirror on р/с), clipped to the
--                window once;
--   * the article turnover, transfers, signs and vat reuse the old block
--                (arts / closure / kinds / vat_targets / ops / split);
--   * cells    — dds_wallet_period_balances inlined (moved / daily / before);
--   * safe_cells — dds_safe_balances inlined (safe_bounds / safe_moved /
--                safe_before with its window opening), computed ONCE for all
--                wallets and joined by wallet_id instead of a call per wallet;
--   * wallet_parts — dds_wallet_parts inlined over the visible wallets
--                (dds_visible_wallets) of one viewer context;
--   * metrics  — the totals of all wallets per period, as before.
--
-- The window is pushed down into the core as `dateTo` alone (dds_registry_rows
-- of 20261210190300 reads it in its final WHERE): `dateTo` = the latest `to`
-- of all periods. There is deliberately no lower bound — the opening balances
-- (`before`) are summed from the operations BEFORE the first period, so the
-- history below the window still has to come through.
--
-- Parity with the old report, period edge cases included:
--   * the turnover and the metrics slice by the periods AS SENT (no date
--     filtering of the list), the wallet and safe balances only by the
--     periods carrying both dates — the same split the old composition made
--     (dds_wallet_period_balances filtered, its callers did not);
--   * the postings clip at max(to) of all periods — equal to the old clips
--     (the last period's end) for the ordered periods the client sends;
--   * the wallet and legal filters follow v_base_filter (jsonb_strip_nulls'd)
--     exactly as dds_wallet_parts received them.
--
-- Signature, grants (20261207200000) and the response contract are unchanged;
-- the client and every other function stay as they are.
-- Rollback: supabase/snippets/dds_report_prev_20261214.sql.
create or replace function public.dds_report(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_periods jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_art jsonb := coalesce(v_config -> 'articles', '{}'::jsonb);
  v_art_entity text := nullif(v_art ->> 'entityId', '');
  v_inc text := nullif(v_ops ->> 'movementIncomeOption', '');
  v_exp text := nullif(v_ops ->> 'movementExpenseOption', '');
  v_clients text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,clients}'), array[]::text[]);
  v_vat text[] := coalesce(
    public.pts_jsonb_text_array(v_art #> '{kinds,vat}'), array[]::text[]);
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_base_filter jsonb := jsonb_strip_nulls(jsonb_build_object(
    'walletId', nullif(v_filter ->> 'walletId', ''),
    'legalId', nullif(v_filter ->> 'legalId', '')));
  v_wallet text := v_base_filter ->> 'walletId';
  v_legal text := v_base_filter ->> 'legalId';
  v_count int := case when jsonb_typeof(p_periods) = 'array'
    then jsonb_array_length(p_periods) else 0 end;
  v_from text := p_periods -> 0 ->> 'from';
  v_to text := p_periods -> (v_count - 1) ->> 'to';
  -- The report window's upper bound: the latest `to` of all periods. The
  -- registry core prunes everything after it; the history before the first
  -- period stays (the opening balances need it).
  v_push_to text := case when jsonb_typeof(p_periods) = 'array' then (
    select max(per ->> 'to') from jsonb_array_elements(p_periods) per) end;
  v_report_filter jsonb := case
    when v_push_to is not null
      then v_base_filter || jsonb_build_object('dateTo', v_push_to)
    else v_base_filter end;

  -- Wallet slots (dds_wallet_parts) and safe slots (dds_safes), read once.
  v_wal jsonb := coalesce(v_config -> 'wallets', '{}'::jsonb);
  v_wal_entity text := nullif(v_wal ->> 'entityId', '');
  v_wal_leg_p jsonb := v_wal #> '{legalEntity,path}';
  v_wal_bal_p jsonb := v_wal #> '{startingBalance,path}';
  v_wal_part_bals jsonb := v_wal -> 'startingBalances';
  v_safe jsonb := coalesce(v_config -> 'safes', '{}'::jsonb);
  v_safe_entity text := nullif(v_safe ->> 'entityId', '');
  v_safe_name_p jsonb := v_safe #> '{name,path}';
  v_safe_wallet_p jsonb := v_safe #> '{wallet,path}';
  v_safe_bal_p jsonb := v_safe #> '{startingBalance,path}';

  v_empty jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  if v_count = 0 or v_from is null or v_to is null or v_from > v_to then
    return jsonb_build_object(
      'periodCount', 0,
      'wallets', v_empty,
      'articles', v_empty,
      'transfers', v_empty,
      'metrics', jsonb_build_object(
        'income', v_empty, 'expense', v_empty,
        'incomeIds', v_empty, 'expenseIds', v_empty),
      'vat', jsonb_build_object(
        'receiptArticleId', 'vat:receipt', 'outflowArticleId', 'vat:outflow'),
      'signs', '{}'::jsonb);
  end if;

  with recursive
  -- The periods as sent (the turnover and the metrics slice by them as is).
  per as (
    select ord - 1 as idx, per ->> 'from' as p_from, per ->> 'to' as p_to
    from jsonb_array_elements(p_periods) with ordinality as t(per, ord)
  ),
  -- The balances only count periods carrying both dates (as
  -- dds_wallet_period_balances did).
  per_valid as (
    select idx, p_from, p_to from per
    where nullif(p_from, '') is not null and nullif(p_to, '') is not null
  ),
  -- The viewer context once: the wallets, the safes and the registry core
  -- (inside dds_registry_rows) all resolve it the same way.
  ctx as (
    select public.dds_viewer_context(
      p_viewer, v_config #> '{access,userDepartment,path}') as v
  ),
  wallets_scope as (
    select w.id, w.name, w.legal_id
    from ctx cross join lateral public.dds_visible_wallets(ctx.v) w
  ),
  -- dds_wallet_parts inline: every visible wallet with the starting balance
  -- of each part (the part's own balance, else the wallet's «начальный
  -- баланс» for р/с, else 0), narrowed by the wallet and legal filters the
  -- old composition passed to it.
  wallet_parts as (
    select vw.id as wallet_id, vw.name as wallet_name, vw.legal_id,
      public.pts_resolve_display(v_wal_entity, er.field_values, v_wal_leg_p)
        as legal_name,
      pt.part,
      coalesce(
        public.dds_num(public.pts_resolve_leaf(v_wal_entity, er.field_values,
          v_wal_part_bals #> ('{' || pt.part || ',path}')::text[])),
        case when pt.part = 'main' then coalesce(public.dds_num(
          public.pts_resolve_leaf(v_wal_entity, er.field_values, v_wal_bal_p)), 0)
        else 0 end,
        0) as starting_balance
    from wallets_scope vw
    join public.entity_records er on er.id = vw.id
    cross join (values ('main', 1), ('deposit', 2), ('overdraft', 3), ('factoring', 4))
      as pt(part, ord)
    where (v_wallet is null or vw.id = v_wallet)
      and (v_legal is null or vw.legal_id = v_legal)
  ),
  -- dds_safes inline: the safes of the wallets the viewer may see, shown
  -- only to the levels the settings name (dds_shown_safes reads the level
  -- alone, so the one shared context is enough).
  safes_list as (
    select er.id as safe_id,
      coalesce(nullif(btrim(coalesce(
        public.pts_resolve_leaf(v_safe_entity, er.field_values, v_safe_name_p), '')), ''),
        'Без названия') as safe_name,
      public.pts_first_id(public.pts_resolve_leaf(
        v_safe_entity, er.field_values, v_safe_wallet_p)) as wallet_id,
      coalesce(public.dds_num(public.pts_resolve_leaf(
        v_safe_entity, er.field_values, v_safe_bal_p)), 0) as starting_balance
    from public.entity_records er cross join ctx
    where v_safe_entity is not null
      and er.entity_id = v_safe_entity
      and public.dds_has_path(v_safe_wallet_p)
      and public.dds_shown_safes(ctx.v)
      and public.pts_first_id(public.pts_resolve_leaf(
            v_safe_entity, er.field_values, v_safe_wallet_p))
          in (select wp.wallet_id from wallet_parts wp)
  ),
  -- The registry core, ONCE, flattened to what the consumers read.
  rows0 as materialized (
    select r.op_id, r.entry_date, r.wallet_id, r.wallet_part, r.movement,
      r.signed_amt, r.is_done, r.is_transfer, r.safe_id,
      coalesce(r.row_obj ->> 'articleId', 'no-article') as article_id,
      coalesce((r.row_obj ->> 'amountWithVat')::numeric,
               (r.row_obj ->> 'amountWithoutVat')::numeric, 0) as gross,
      (r.row_obj ->> 'amountWithoutVat')::numeric as net,
      coalesce((r.row_obj ->> 'vat')::numeric, 0) as vat
    from public.dds_registry_rows(p_viewer, v_report_filter) r
  ),
  done0 as materialized (
    select * from rows0 where is_done
  ),
  -- dds_balance_postings inline: a signed posting per done operation on its
  -- wallet part, a deposit movement mirrored on р/с. Clipped to the window
  -- once (the history below it stays for the opening balances).
  post as materialized (
    select d.wallet_id, d.wallet_part, d.signed_amt, d.entry_date, d.op_id,
      case when d.wallet_part = 'main' then d.safe_id end as safe_id
    from done0 d
    where d.entry_date <= v_push_to
    union all
    select d.wallet_id, 'main', -d.signed_amt, d.entry_date, d.op_id, null::text
    from done0 d
    where d.wallet_part = 'deposit'
      and d.entry_date <= v_push_to
  ),

  -- ==========================================================================
  -- Article turnover, transfers, signs and vat — the old block over rows0.
  -- ==========================================================================
  arts as (
    select er.id,
      public.pts_first_id(public.pts_resolve_leaf(
        v_art_entity, er.field_values, v_art #> '{parent,path}')) as parent_id,
      public.pts_ids(public.pts_resolve_leaf(
        v_art_entity, er.field_values, v_art #> '{movement,path}')) as movements
    from public.entity_records er
    where v_art_entity is not null and er.entity_id = v_art_entity
  ),
  -- Every article with each of its ancestors.
  closure as (
    select a.id, a.id as ancestor from arts a
    union
    select c.id, p.parent_id
    from closure c
    join arts p on p.id = c.ancestor
    where p.parent_id is not null
  ),
  kinds as (
    select distinct c.id,
      exists (select 1 from closure c2
              where c2.id = c.id and c2.ancestor = any(v_clients)) as is_client,
      exists (select 1 from closure c2
              where c2.id = c.id and c2.ancestor = any(v_vat)) as is_vat
    from closure c
  ),
  vat_targets as (
    select
      coalesce((select min(a.id) from arts a
        where a.id = any(v_vat) and v_inc = any(a.movements)), 'vat:receipt')
        as receipt_article,
      coalesce((select min(a.id) from arts a
        where a.id = any(v_vat) and v_exp = any(a.movements)), 'vat:outflow')
        as outflow_article
  ),
  ops as (
    select o.*, per.idx
    from done0 o
    join per on o.entry_date >= per.p_from and o.entry_date <= per.p_to
  ),
  -- An operation whose VAT is posted separately.
  split as (
    select o.* from ops o
    left join kinds k on k.id = o.article_id
    where o.vat > 0 and o.movement is not null
      and not coalesce(k.is_vat, false)
      and (o.movement = 'Выбытие'
        or (o.movement = 'Поступление' and coalesce(k.is_client, false)))
  ),
  turnover_postings as (
    select o.idx, o.op_id, o.movement, o.article_id, o.gross as amount
    from ops o
    left join kinds k on k.id = o.article_id
    where not (o.vat > 0 and o.movement is not null
      and not coalesce(k.is_vat, false)
      and (o.movement = 'Выбытие'
        or (o.movement = 'Поступление' and coalesce(k.is_client, false))))
    union all
    select s.idx, s.op_id, s.movement, s.article_id,
      coalesce(s.net, s.gross - s.vat)
    from split s
    union all
    select s.idx, s.op_id, s.movement,
      case when s.movement = 'Выбытие' then t.outflow_article else t.receipt_article end,
      s.vat
    from split s
    cross join vat_targets t
  ),

  -- ==========================================================================
  -- dds_wallet_period_balances inline: a cell per wallet, part and period.
  -- ==========================================================================
  moved as (
    select pp.wallet_id, pp.wallet_part, pv.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from post pp
    join per_valid pv on pp.entry_date >= pv.p_from and pp.entry_date <= pv.p_to
    group by pp.wallet_id, pp.wallet_part, pv.idx
  ),
  -- Postings summed per day: the opening joins every day with every later
  -- period, and a sum of daily sums is the same sum.
  daily as (
    select pp.wallet_id, pp.wallet_part, pp.entry_date, sum(pp.signed_amt) as signed
    from post pp
    group by pp.wallet_id, pp.wallet_part, pp.entry_date
  ),
  -- Everything before a period starts, whatever lies between the periods.
  before as (
    select d.wallet_id, d.wallet_part, pv.idx, sum(d.signed) as signed
    from daily d
    join per_valid pv on d.entry_date < pv.p_from
    group by d.wallet_id, d.wallet_part, pv.idx
  ),
  cells as materialized (
    select wp.wallet_id, wp.wallet_name, wp.legal_id, wp.legal_name, wp.part,
      pv.idx,
      wp.starting_balance + coalesce(b.signed, 0) as opening,
      coalesce(m.income, 0) as income,
      coalesce(m.expense, 0) as expense,
      coalesce(m.ids, '[]'::jsonb) as ids
    from wallet_parts wp
    cross join per_valid pv
    left join moved m
      on m.wallet_id = wp.wallet_id and m.wallet_part = wp.part and m.idx = pv.idx
    left join before b
      on b.wallet_id = wp.wallet_id and b.wallet_part = wp.part and b.idx = pv.idx
  ),

  -- ==========================================================================
  -- dds_safe_balances inline, ONCE for all wallets: the bounds of the
  -- periods as sent (as the old function read them), the р/с postings that
  -- name a safe.
  -- ==========================================================================
  safe_bounds as (
    select min(p.p_from) as bound_from, max(p.p_to) as bound_to from per p
  ),
  safe_post as materialized (
    select pp.* from post pp
    where pp.wallet_part = 'main'
      and pp.safe_id is not null
      and pp.entry_date <= (select bound_to from safe_bounds)
  ),
  safe_moved as (
    select pp.wallet_id, pp.safe_id, p.idx,
      sum(pp.signed_amt) as signed,
      sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end) as income,
      sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end) as expense,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from safe_post pp
    join per p on pp.entry_date >= p.p_from and pp.entry_date <= p.p_to
    group by pp.wallet_id, pp.safe_id, p.idx
  ),
  safe_before as (
    select pp.wallet_id, pp.safe_id, sum(pp.signed_amt) as signed
    from safe_post pp
    where pp.entry_date < (select bound_from from safe_bounds)
    group by pp.wallet_id, pp.safe_id
  ),
  -- Materialized: the assembly below reads these per wallet, and without it
  -- the planner would re-run them once per wallet — the old pathology.
  safe_cells as materialized (
    select s.wallet_id, s.safe_id, s.safe_name, p.idx,
      s.starting_balance + coalesce(b.signed, 0)
        + coalesce(sum(m.signed) over (partition by s.wallet_id, s.safe_id
            order by p.idx rows between unbounded preceding and 1 preceding), 0)
        as opening,
      coalesce(m.income, 0) as income,
      coalesce(m.expense, 0) as expense,
      coalesce(m.ids, '[]'::jsonb) as ids
    from safes_list s
    cross join per p
    left join safe_moved m
      on m.wallet_id = s.wallet_id and m.safe_id = s.safe_id and m.idx = p.idx
    left join safe_before b
      on b.wallet_id = s.wallet_id and b.safe_id = s.safe_id
  ),

  -- The operations of every wallet and period, all parts together. One entry
  -- per period, empty ones included, so they line up with the columns.
  wallet_ops as materialized (
    select w.wallet_id, p.idx,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.op_id is not null), '[]'::jsonb) as ids
    from (select distinct wallet_id from wallet_parts) w
    cross join per p
    left join post pp
      on pp.wallet_id = w.wallet_id
      and pp.entry_date >= p.p_from and pp.entry_date <= p.p_to
    group by w.wallet_id, p.idx
  ),
  -- Operations of р/с that sit in no safe: together with the starting
  -- balances they make up the difference between р/с and its safes.
  loose as materialized (
    select pp.wallet_id, pv.idx,
      jsonb_agg(distinct pp.op_id order by pp.op_id) as ids
    from post pp
    join per pv on pp.entry_date >= pv.p_from and pp.entry_date <= pv.p_to
    where pp.wallet_part = 'main' and pp.safe_id is null
    group by pp.wallet_id, pv.idx
  ),
  -- Income and expense of all wallets per period.
  totals as materialized (
    select pv.idx,
      coalesce(sum(case when pp.signed_amt > 0 then pp.signed_amt else 0 end), 0) as income,
      coalesce(sum(case when pp.signed_amt < 0 then -pp.signed_amt else 0 end), 0) as expense,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.signed_amt > 0), '[]'::jsonb) as income_ids,
      coalesce(jsonb_agg(distinct pp.op_id order by pp.op_id)
        filter (where pp.signed_amt < 0), '[]'::jsonb) as expense_ids
    from post pp
    join per pv on pp.entry_date >= pv.p_from and pp.entry_date <= pv.p_to
    group by pv.idx
  )

  select jsonb_build_object(
    'periodCount', v_count,
    'wallets', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'id', w.wallet_id,
          'name', w.wallet_name,
          'legalEntityId', w.legal_id,
          'legalEntityName', w.legal_name,
          'parts', (
            select jsonb_object_agg(x.part, jsonb_build_object(
                'opening', x.opening, 'income', x.income, 'expense', x.expense,
                'closing', x.closing, 'ids', x.ids))
            from (
              select c.part,
                jsonb_agg(c.opening order by c.idx) as opening,
                jsonb_agg(c.income order by c.idx) as income,
                jsonb_agg(c.expense order by c.idx) as expense,
                jsonb_agg(c.opening + c.income - c.expense order by c.idx) as closing,
                jsonb_agg(c.ids order by c.idx) as ids
              from cells c
              where c.wallet_id = w.wallet_id
              group by c.part
            ) x),
          'ids', (
            select jsonb_agg(coalesce(o.ids, '[]'::jsonb) order by p.idx)
            from per p
            left join wallet_ops o on o.wallet_id = w.wallet_id and o.idx = p.idx),
          'safes', (
            select coalesce(jsonb_agg(jsonb_build_object(
                'id', x.safe_id, 'name', x.safe_name,
                'opening', x.opening, 'closing', x.closing, 'ids', x.ids)
                order by x.safe_name, x.safe_id), '[]'::jsonb)
            from (
              select c.safe_id, c.safe_name,
                jsonb_agg(c.opening order by c.idx) as opening,
                jsonb_agg(c.opening + c.income - c.expense order by c.idx) as closing,
                jsonb_agg(c.ids order by c.idx) as ids
              from safe_cells c
              where c.wallet_id = w.wallet_id
              group by c.safe_id, c.safe_name
            ) x),
          'looseSafeIds', (
            select jsonb_agg(coalesce(l.ids, '[]'::jsonb) order by p.idx)
            from per p
            left join loose l on l.wallet_id = w.wallet_id and l.idx = p.idx))
        order by w.wallet_name, w.wallet_id), '[]'::jsonb)
      from (
        select distinct wallet_id, wallet_name, legal_id, legal_name
        from wallet_parts
      ) w),
    'articles', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'articleId', p.article_id, 'movement', p.movement, 'idx', p.idx,
          'amount', p.amount, 'ids', p.ids)
          order by p.movement, p.article_id, p.idx), '[]'::jsonb)
      from (
        select p.article_id, p.movement, p.idx, sum(p.amount) as amount,
          jsonb_agg(distinct p.op_id order by p.op_id) as ids
        from turnover_postings p
        where p.movement is not null
        group by p.article_id, p.movement, p.idx
      ) p),
    'transfers', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'idx', t.idx, 'amount', t.amount, 'ids', t.ids) order by t.idx), '[]'::jsonb)
      from (
        select o.idx,
          sum(case when o.movement = 'Поступление' then o.gross else -o.gross end)
            as amount,
          jsonb_agg(distinct o.op_id order by o.op_id) as ids
        from ops o
        where o.is_transfer and o.movement is not null
        group by o.idx
      ) t),
    'metrics', (
      select jsonb_build_object(
        'income', t.income, 'expense', t.expense,
        'incomeIds', t.income_ids, 'expenseIds', t.expense_ids)
      from (
        select jsonb_agg(coalesce(tt.income, 0) order by p.idx) as income,
          jsonb_agg(coalesce(tt.expense, 0) order by p.idx) as expense,
          jsonb_agg(coalesce(tt.income_ids, '[]'::jsonb) order by p.idx) as income_ids,
          jsonb_agg(coalesce(tt.expense_ids, '[]'::jsonb) order by p.idx) as expense_ids
        from per p
        left join totals tt on tt.idx = p.idx
      ) t),
    'vat', jsonb_build_object(
      'receiptArticleId', (select receipt_article from vat_targets),
      'outflowArticleId', (select outflow_article from vat_targets)),
    'signs', (
      select coalesce(jsonb_object_agg(s.op_id, s.sgn), '{}'::jsonb)
      from (
        -- An operation without a direction is on neither side, as in the
        -- wallets' balances.
        select op_id, case when movement = 'Поступление' then 1 else -1 end as sgn
        from ops
        where movement is not null
        group by op_id, movement
      ) s)
  )
  into v_result;

  return v_result;
end;
$$;
