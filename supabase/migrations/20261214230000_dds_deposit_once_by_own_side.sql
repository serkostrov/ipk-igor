-- Deposit movements counted once, by the operation's own side.
--
-- The client enters deposit operations from the settlement account's point of
-- view: «Поступление» on a deposit article = money came back to р/с (the
-- deposit shrinks), «Выбытие» = money left for the deposit. Three changes
-- over one accounting rule:
--   * dds_balance_postings — the deposit part's posting runs opposite to the
--     operation's own movement and the р/с mirror carries it as entered; the
--     per-part breakdown of the wallets (journal panel, report, balances)
--     then matches the client's checks («Поступление — в расход, Выбытие —
--     в приход» on the deposit row). Overdraft and factoring are credit
--     money: one posting each, as entered. Wallet totals stay unchanged —
--     the posting and its mirror still cancel inside the wallet.
--   * dds_registry_page — the journal turnover totals sum the OPERATIONS,
--     each once by its own side (deposit included), instead of the balance
--     postings: the postings carry a deposit movement on both its part and
--     the р/с mirror, and the totals counted it twice (239 520 instead of
--     219 520 on the client's sample).
--   * dds_report — the same two changes in the report: the inline postings
--     are inverted for the wallet cells, and the metrics (income / expense /
--     income ids / expense ids) sum the operations directly.
--
-- The turnover total of a done operation is its own signed amount, exactly
-- as the register lists it; opening and closing balances of wallets and
-- parts stay as they were. Nothing else reads the postings' signs.
--
-- Restates dds_balance_postings (20261207200000), dds_registry_page
-- (20261214200000) and dds_report (20261214220000) whole; grants stay.
-- Balance postings of the filtered operations: one signed posting per done
-- operation on its wallet part, and a mirror on р/с for a deposit movement.
-- The deposit part runs opposite to the operation's own movement (the client
-- enters deposit operations from the settlement account's side), so the р/с
-- mirror carries the movement as entered and the wallet total stays
-- unchanged. Each done operation therefore contributes exactly once to the
-- turnover totals — a deposit movement is income or expense, never both.
-- Each posting keeps its date and operation: the report runs the balances
-- through periods and opens the operations behind a cell. A posting on р/с
-- keeps the safe its operation sits in; the mirror of a deposit movement and
-- the other parts belong to no safe.
create or replace function public.dds_balance_postings(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb
)
returns table(
  wallet_id text,
  wallet_part text,
  signed_amt numeric,
  entry_date text,
  op_id text,
  safe_id text
)
language sql
stable
security definer
set search_path = public
as $$
  with done as materialized (
    select r.wallet_id, r.wallet_part, r.signed_amt, r.entry_date, r.op_id, r.safe_id
    from public.dds_registry_rows(p_viewer, p_filter) r
    where r.is_done
  )
  -- The deposit part runs OPPOSITE to the operation's own movement: the
  -- client enters deposit operations from the settlement account's point of
  -- view («Поступление» = money came back to р/с, «Выбытие» = money left for
  -- the deposit), so the deposit itself moves the other way and р/с carries
  -- the movement as entered. Overdraft and factoring are credit money: one
  -- posting each, as entered.
  select d.wallet_id, d.wallet_part,
    case when d.wallet_part = 'deposit' then -d.signed_amt else d.signed_amt end,
    d.entry_date, d.op_id,
    case when d.wallet_part = 'main' then d.safe_id end
  from done d
  union all
  select d.wallet_id, 'main', d.signed_amt, d.entry_date, d.op_id, null
    from done d
  where d.wallet_part = 'deposit'
$$;

create or replace function public.dds_registry_page(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb,
  p_offset int default 0,
  p_limit int default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_filter jsonb := coalesce(p_filter, '{}'::jsonb);
  v_active jsonb := v_filter - 'includeArchived' - 'includeReplacedSources';
  v_total int;
  v_income numeric := 0;
  v_expense numeric := 0;
  v_rows jsonb;
  v_prev_record_id text;
  v_next_record_id text;
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_limit int := greatest(coalesce(p_limit, 50), 1);
begin
  -- The turnover totals sum the OPERATIONS, each once by its own side — a
  -- deposit movement is income or expense, never both (the balance postings
  -- split a deposit movement between the parts and must not count twice
  -- here). Over the effective operations, as before: archived and replaced
  -- ones stay out.
  select coalesce(sum(case when r.signed_amt > 0 then r.signed_amt else 0 end), 0),
    coalesce(sum(case when r.signed_amt < 0 then -r.signed_amt else 0 end), 0)
  into v_income, v_expense
  from public.dds_registry_rows(p_viewer, v_active) r
  where r.is_done;

  with ordered as (
    select r.row_obj, r.op_id, r.row_obj ->> 'transferId' as transfer_id,
      row_number() over (order by
        ord.sort_order asc nulls last,
        r.entry_date desc nulls last,
        r.family_id desc,
        r.family_position nulls first,
        r.op_id desc) as rn
    from public.dds_registry_rows(p_viewer, v_filter) r
    left join public.dds_operation_order ord on ord.record_id = r.op_id
  ),
  line as (
    select
      coalesce(transfer_id, op_id) as line_id,
      min(rn) as first_rn,
      (array_agg(op_id order by rn))[1] as lead_op_id
    from ordered
    group by 1
  ),
  numbered_line as (
    select
      line_id,
      lead_op_id,
      row_number() over (order by first_rn) as line_rn
    from line
  )
  select
    (select count(*) from numbered_line),
    (select coalesce(jsonb_agg(o.row_obj order by o.rn), '[]'::jsonb)
     from ordered o
     join numbered_line l on l.line_id = coalesce(o.transfer_id, o.op_id)
     where l.line_rn > v_offset and l.line_rn <= v_offset + v_limit),
    (select l.lead_op_id from numbered_line l where l.line_rn = v_offset),
    (select l.lead_op_id from numbered_line l where l.line_rn = v_offset + v_limit + 1)
  into v_total, v_rows, v_prev_record_id, v_next_record_id;

  return jsonb_build_object(
    'rows', v_rows,
    'total', coalesce(v_total, 0),
    'prevRecordId', v_prev_record_id,
    'nextRecordId', v_next_record_id,
    'totals', jsonb_build_object(
      'income', v_income, 'expense', v_expense, 'net', v_income - v_expense),
    'catalogs', public.dds_registry_catalogs(p_viewer),
    'meta', jsonb_build_object(
      'hasOperations', exists (
        select 1
        from public.dds_settings ds
        where ds.id = 'default'
          and nullif(ds.config #>> '{operations,entityId}', '') is not null),
      'columns', public.dds_registry_columns(p_viewer)
    )
  );
end;
$$;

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
  -- The multi-filter API of 20261214193000: arrays of ids, the single keys
  -- stay as the fallback (dds_filter_ids).
  f_wallets text[] := public.dds_filter_ids(v_filter, 'walletIds', 'walletId');
  f_legals text[] := public.dds_filter_ids(v_filter, 'legalIds', 'legalId');
  v_base_filter jsonb := jsonb_build_object(
    'walletIds', to_jsonb(f_wallets),
    'legalIds', to_jsonb(f_legals));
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
  -- The wallets and the safes come from the multi-filter helpers of
  -- 20261214193000 — the same sources the old composition read. Materialized:
  -- the assembly below reads them per wallet, and without it the planner
  -- would re-run them once per wallet — the old pathology.
  wallet_parts as materialized (
    select wp.wallet_id, wp.wallet_name, wp.legal_id, wp.legal_name,
      wp.part, wp.starting_balance
    from public.dds_wallet_parts_filter(p_viewer, f_wallets, f_legals) wp
  ),
  safes_list as materialized (
    select sf.wallet_id, sf.safe_id, sf.safe_name, sf.starting_balance
    from public.dds_safes_filter(p_viewer, f_wallets, f_legals) sf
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
    -- The deposit part runs opposite to the operation's own movement (see
    -- dds_balance_postings); р/с carries the movement as entered.
    select d.wallet_id, d.wallet_part,
      case when d.wallet_part = 'deposit' then -d.signed_amt else d.signed_amt end,
      d.entry_date, d.op_id,
      case when d.wallet_part = 'main' then d.safe_id end as safe_id
    from done0 d
    where d.entry_date <= v_push_to
    union all
    select d.wallet_id, 'main', d.signed_amt, d.entry_date, d.op_id, null::text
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
    -- Income and expense of all wallets per period, over the OPERATIONS —
    -- each once by its own side, deposit included (the postings split a
    -- deposit movement between the parts and must not count twice here).
    select pv.idx,
      coalesce(sum(case when o.signed_amt > 0 then o.signed_amt else 0 end), 0) as income,
      coalesce(sum(case when o.signed_amt < 0 then -o.signed_amt else 0 end), 0) as expense,
      coalesce(jsonb_agg(distinct o.op_id order by o.op_id)
        filter (where o.signed_amt > 0), '[]'::jsonb) as income_ids,
      coalesce(jsonb_agg(distinct o.op_id order by o.op_id)
        filter (where o.signed_amt < 0), '[]'::jsonb) as expense_ids
    from done0 o
    join per pv on o.entry_date >= pv.p_from and o.entry_date <= pv.p_to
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
