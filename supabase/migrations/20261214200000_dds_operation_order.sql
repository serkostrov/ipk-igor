-- Global manual ordering for DDS register rows (SCRUM-105).
--
-- Stored in a dedicated table `public.dds_operation_order` (beside
-- `dds_operation_levels` and `dds_operation_links`) so reordering never
-- mutates `entity_records.field_values`, never creates entity history noise
-- and never triggers formulas or automations.
--
-- Ordering uses a spaced `numeric` key (`1000, 2000, ...` top-to-bottom):
-- moving a line between two neighbors updates only that line (both legs for
-- a transfer) to `(before + after) / 2`. New operations get their initial
-- `sort_order` via an AFTER INSERT trigger placing them at the top of their
-- `entry_date` (matching the original `entry_date desc` order).

-- ============================================================================
-- Table
-- ============================================================================

create table if not exists public.dds_operation_order (
  record_id text primary key references public.entity_records(id) on delete cascade,
  sort_order numeric not null
);

create index if not exists dds_operation_order_sort_idx
  on public.dds_operation_order (sort_order);

alter table public.dds_operation_order enable row level security;

-- ============================================================================
-- Helpers
-- ============================================================================

-- Rebalance all `dds_operation_order` keys to clean `1000, 2000, ...` spacing
-- while keeping transfer legs on the same `sort_order` and preserving the
-- exact current relative order. Only called if a midpoint gap collapses.
create or replace function public.dds_rebalance_operation_order()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  with lines as (
    select
      coalesce(tr.id::text, o.record_id) as line_key,
      min(o.sort_order) as min_sort,
      min(o.record_id) as tie_id
    from public.dds_operation_order o
    left join public.dds_operation_links tr
      on tr.kind = 'transfer'
     and (tr.source_record_id = o.record_id or tr.target_record_id = o.record_id)
    group by 1
  ),
  ranked as (
    select line_key, (row_number() over (order by min_sort asc, tie_id desc)) * 1000::numeric as new_sort
    from lines
  ),
  mapped as (
    select o.record_id, r.new_sort
    from public.dds_operation_order o
    left join public.dds_operation_links tr
      on tr.kind = 'transfer'
     and (tr.source_record_id = o.record_id or tr.target_record_id = o.record_id)
    join ranked r on r.line_key = coalesce(tr.id::text, o.record_id)
  )
  update public.dds_operation_order o
  set sort_order = m.new_sort
  from mapped m
  where o.record_id = m.record_id;
end;
$$;

-- Assign an initial `sort_order` to a DDS operation based on its `entry_date`,
-- placing it right above the first existing operation with `entry_date <= date`
-- (i.e. at the top of its own date, matching the default `entry_date desc`
-- order). Returns the assigned (or existing) `sort_order`.
create or replace function public.dds_assign_operation_order(
  p_record_id text
)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing numeric;
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p jsonb := v_ops #> '{date,path}';
  v_values jsonb;
  v_date text;
  v_next_sort numeric;
  v_prev_sort numeric;
  v_max_sort numeric;
  v_min_sort numeric;
  v_new_sort numeric;
begin
  if p_record_id is null or v_ops_entity is null then
    return null;
  end if;

  select sort_order into v_existing
  from public.dds_operation_order
  where record_id = p_record_id;

  if v_existing is not null then
    return v_existing;
  end if;

  select er.field_values into v_values
  from public.entity_records er
  where er.id = p_record_id and er.entity_id = v_ops_entity;

  if v_values is null then
    return null;
  end if;

  if public.dds_has_path(v_ops_date_p) then
    v_date := public.dds_date_part(
      public.pts_resolve_leaf(v_ops_entity, v_values, v_ops_date_p));
  end if;

  select min(sort_order), max(sort_order)
  into v_min_sort, v_max_sort
  from public.dds_operation_order;

  if v_min_sort is null then
    v_new_sort := 1000;
  elsif v_date is null then
    v_new_sort := v_min_sort - 1000;
  else
    -- Top-most already-ordered operation whose date is <= new record's date.
    select min(o.sort_order) into v_next_sort
    from public.dds_operation_order o
    join public.entity_records er on er.id = o.record_id
    where er.entity_id = v_ops_entity
      and o.record_id <> p_record_id
      and public.dds_date_part(
            public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)
          ) <= v_date;

    if v_next_sort is null then
      -- Older than every existing operation → append to the bottom.
      v_new_sort := v_max_sort + 1000;
    else
      select max(o.sort_order) into v_prev_sort
      from public.dds_operation_order o
      where o.sort_order < v_next_sort;

      if v_prev_sort is null then
        -- Newer than (or top of) the top-most row → prepend to the top.
        v_new_sort := v_next_sort - 1000;
      else
        if abs(v_next_sort - v_prev_sort) < 0.000001 then
          perform public.dds_rebalance_operation_order();
          select min(o.sort_order) into v_next_sort
          from public.dds_operation_order o
          join public.entity_records er on er.id = o.record_id
          where er.entity_id = v_ops_entity
            and o.record_id <> p_record_id
            and public.dds_date_part(
                  public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)
                ) <= v_date;
          select max(o.sort_order) into v_prev_sort
          from public.dds_operation_order o
          where o.sort_order < v_next_sort;
        end if;
        v_new_sort := case
          when v_prev_sort is null then coalesce(v_next_sort, 1000) - 1000
          else (v_prev_sort + v_next_sort) / 2
        end;
      end if;
    end if;
  end if;

  insert into public.dds_operation_order (record_id, sort_order)
  values (p_record_id, v_new_sort)
  on conflict (record_id) do nothing;

  select sort_order into v_existing
  from public.dds_operation_order
  where record_id = p_record_id;

  return coalesce(v_existing, v_new_sort);
end;
$$;

-- Trigger: assign initial `sort_order` automatically when a new DDS operation
-- is inserted into `public.entity_records`.
create or replace function public.dds_entity_record_order_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ops_entity text := nullif(public.dds_config() #>> '{operations,entityId}', '');
begin
  if v_ops_entity is null or new.entity_id <> v_ops_entity then
    return new;
  end if;
  perform public.dds_assign_operation_order(new.id);
  return new;
end;
$$;

drop trigger if exists trg_dds_entity_record_order on public.entity_records;
create trigger trg_dds_entity_record_order
  after insert on public.entity_records
  for each row
  execute function public.dds_entity_record_order_trigger();

-- ============================================================================
-- Backfill existing DDS operations (idempotent, preserves current date order)
-- ============================================================================

do $$
declare
  v_config jsonb := public.dds_config();
  v_ops jsonb := coalesce(v_config -> 'operations', '{}'::jsonb);
  v_ops_entity text := nullif(v_ops ->> 'entityId', '');
  v_ops_date_p jsonb := v_ops #> '{date,path}';
  v_base numeric;
begin
  if v_ops_entity is null or not public.dds_has_path(v_ops_date_p) then
    return;
  end if;

  select coalesce(max(sort_order), 0) into v_base
  from public.dds_operation_order;

  with missing as (
    select
      er.id as op_id,
      public.dds_date_part(
        public.pts_resolve_leaf(v_ops_entity, er.field_values, v_ops_date_p)) as entry_date,
      coalesce(tr_out.id::text, tr_in.id::text) as transfer_id,
      coalesce(tr_out.source_record_id, tr_in.source_record_id, sp.source_record_id, er.id) as family_id,
      coalesce(
        case when tr_out.id is not null then 0 when tr_in.id is not null then 1 end,
        sp.position
      ) as family_position
    from public.entity_records er
    left join public.dds_operation_order existing on existing.record_id = er.id
    left join public.dds_operation_links tr_out
      on tr_out.kind = 'transfer' and tr_out.source_record_id = er.id
    left join public.dds_operation_links tr_in
      on tr_in.kind = 'transfer' and tr_in.target_record_id = er.id
    left join public.dds_operation_links sp
      on sp.kind = 'split' and sp.target_record_id = er.id
    where er.entity_id = v_ops_entity
      and existing.record_id is null
  ),
  ordered as (
    select
      m.op_id,
      coalesce(m.transfer_id, m.op_id) as line_key,
      row_number() over (order by
        m.entry_date desc nulls last,
        m.family_id desc,
        m.family_position nulls first,
        m.op_id desc) as rn
    from missing m
  ),
  line_rank as (
    select
      line_key,
      (row_number() over (order by min(rn))) * 1000::numeric + v_base as sort_order
    from ordered
    group by line_key
  )
  insert into public.dds_operation_order (record_id, sort_order)
  select o.op_id, lr.sort_order
  from ordered o
  join line_rank lr on lr.line_key = o.line_key
  on conflict (record_id) do nothing;
end;
$$;

-- ============================================================================
-- Move RPC
-- ============================================================================

-- Move a register line (`p_record_id`, plus its transfer leg if any) between
-- two optional neighbor lines: `p_before_id` (above) and `p_after_id` (below).
-- Updates only the moved line's row(s) using midpoint spacing.
create or replace function public.dds_move_operation(
  p_viewer jsonb default '{}'::jsonb,
  p_record_id text default null,
  p_before_id text default null,
  p_after_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_config jsonb := public.dds_config();
  v_ops_entity text := nullif(v_config #>> '{operations,entityId}', '');
  v_ctx jsonb := public.dds_viewer_context(
    p_viewer, v_config #> '{access,userDepartment,path}');
  v_target_ids text[];
  v_before_sort numeric;
  v_after_sort numeric;
  v_new_sort numeric;
begin
  if v_ops_entity is null or nullif(p_record_id, '') is null then
    raise exception 'Операция ДДС не указана';
  end if;

  if not public.dds_entity_allowed(v_ctx, v_ops_entity, 'update') then
    raise exception 'Недостаточно прав для изменения порядка операций ДДС';
  end if;

  if not exists (
    select 1 from public.entity_records er
    where er.id = p_record_id and er.entity_id = v_ops_entity
  ) then
    raise exception 'Операция ДДС не найдена';
  end if;

  -- Keep both legs of a transfer moving together as a single register line.
  select array(
    select distinct x.id
    from (
      select p_record_id as id
      union
      select l.source_record_id from public.dds_operation_links l
      where l.kind = 'transfer'
        and (l.source_record_id = p_record_id or l.target_record_id = p_record_id)
      union
      select l.target_record_id from public.dds_operation_links l
      where l.kind = 'transfer'
        and (l.source_record_id = p_record_id or l.target_record_id = p_record_id)
    ) x
    where x.id is not null
  ) into v_target_ids;

  -- Ensure neighbors have sort keys assigned before computing midpoint.
  if nullif(p_before_id, '') is not null then
    perform public.dds_assign_operation_order(p_before_id);
    select sort_order into v_before_sort
    from public.dds_operation_order
    where record_id = p_before_id;
  end if;

  if nullif(p_after_id, '') is not null then
    perform public.dds_assign_operation_order(p_after_id);
    select sort_order into v_after_sort
    from public.dds_operation_order
    where record_id = p_after_id;
  end if;

  -- If both neighbors collapsed to the same or inverted key, rebalance cleanly.
  if v_before_sort is not null and v_after_sort is not null
     and (v_before_sort >= v_after_sort or abs(v_after_sort - v_before_sort) < 0.000001) then
    perform public.dds_rebalance_operation_order();
    select sort_order into v_before_sort
    from public.dds_operation_order
    where record_id = p_before_id;
    select sort_order into v_after_sort
    from public.dds_operation_order
    where record_id = p_after_id;
  end if;

  if v_before_sort is not null and v_after_sort is not null then
    v_new_sort := (v_before_sort + v_after_sort) / 2;
  elsif v_after_sort is not null then
    v_new_sort := v_after_sort - 1000;
  elsif v_before_sort is not null then
    v_new_sort := v_before_sort + 1000;
  else
    v_new_sort := 1000;
  end if;

  insert into public.dds_operation_order (record_id, sort_order)
  select unnest(v_target_ids), v_new_sort
  on conflict (record_id) do update
  set sort_order = excluded.sort_order;

  return jsonb_build_object(
    'ok', true,
    'recordIds', to_jsonb(v_target_ids),
    'sortOrder', v_new_sort
  );
end;
$$;

-- ============================================================================
-- Update dds_registry_page & dds_registry_export to respect dds_operation_order
-- ============================================================================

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
  select coalesce(sum(case when p.signed_amt > 0 then p.signed_amt else 0 end), 0),
    coalesce(sum(case when p.signed_amt < 0 then -p.signed_amt else 0 end), 0)
  into v_income, v_expense
  from public.dds_balance_postings(p_viewer, v_active) p;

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

create or replace function public.dds_registry_export(
  p_viewer jsonb default '{}'::jsonb,
  p_filter jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(r.row_obj order by
      ord.sort_order asc nulls last,
      r.entry_date desc nulls last,
      r.family_id desc,
      r.family_position nulls first,
      r.op_id desc), '[]'::jsonb)
  into v_rows
  from public.dds_registry_rows(p_viewer, coalesce(p_filter, '{}'::jsonb)) r
  left join public.dds_operation_order ord on ord.record_id = r.op_id;

  return jsonb_build_object(
    'columns', public.dds_registry_columns(p_viewer),
    'rows', v_rows);
end;
$$;

grant execute on function public.dds_move_operation(jsonb, text, text, text)
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';
