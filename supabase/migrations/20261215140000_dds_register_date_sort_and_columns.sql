begin;

-- One ordering for pagination and export. A transfer is displayed by its
-- withdrawal when both legs match the filters, or by the remaining leg.
create or replace function public.dds_registry_ordered_rows(
  p_viewer jsonb,
  p_filter jsonb
)
returns table (row_obj jsonb, row_no bigint, line_no bigint, lead_op_id text)
language sql
stable
set search_path = public
as $$
  with ordered as (
    select r.row_obj, r.op_id, r.entry_date,
      coalesce(r.row_obj ->> 'transferId', r.op_id) as line_id,
      row_number() over (order by
        ord.sort_order asc nulls last,
        r.entry_date desc nulls last,
        r.family_id desc,
        r.family_position nulls first,
        r.op_id desc) as row_no
    from public.dds_registry_rows(p_viewer, p_filter) r
    left join public.dds_operation_order ord on ord.record_id = r.op_id
  ),
  lines as (
    select line_id, min(row_no) as first_row,
      (array_agg(op_id order by row_no))[1] as lead_op_id,
      (array_agg(entry_date order by
        (row_obj ->> 'movement' = 'Выбытие') desc nulls last, row_no))[1]
        as entry_date
    from ordered
    group by line_id
  ),
  numbered as (
    select line_id, lead_op_id,
      row_number() over (order by
        case when p_filter ->> 'dateSort' = 'asc' then entry_date end asc nulls last,
        case when p_filter ->> 'dateSort' = 'desc' then entry_date end desc nulls last,
        first_row) as line_no
    from lines
  )
  select o.row_obj, o.row_no, n.line_no, n.lead_op_id
  from ordered o
  join numbered n using (line_id);
$$;

revoke execute on function public.dds_registry_ordered_rows(jsonb, jsonb)
  from public, anon, authenticated;

create or replace function public.dds_registry_columns(
  p_viewer jsonb default '{}'::jsonb
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'number', n.field_id is not null,
    'numberFieldId', n.field_id,
    'counterparty', public.dds_has_path(v_config #> '{operations,counterparty,path}'),
    'project', public.dds_has_path(v_config #> '{operations,project,path}'),
    'activity', public.dds_has_path(v_config #> '{articles,activity,path}'),
    'rbpMonths', public.dds_has_path(v_config #> '{operations,rbpMonths,path}'),
    'verified', public.dds_has_path(v_config #> '{operations,verified,path}'),
    'status', public.dds_has_path(v_config #> '{operations,status,path}'),
    'walletPart', public.dds_has_path(v_config #> '{articles,walletPart,path}'),
    'archive', public.dds_has_path(v_config #> '{operations,archived,path}'),
    'safe', public.dds_has_path(v_config #> '{operations,safe,path}')
      and public.dds_has_path(v_config #> '{safes,name,path}')
      and public.dds_shown_safes(public.dds_viewer_context(p_viewer, null)),
    'transfers',
      public.dds_has_path(v_config #> '{operations,movement,path}')
      and nullif(v_config #>> '{operations,movementIncomeOption}', '') is not null
      and nullif(v_config #>> '{operations,movementExpenseOption}', '') is not null
      and cardinality(public.pts_jsonb_text_array(
        v_config #> '{articles,kinds,internalTransfer}')) > 0
  )
  from (select public.dds_config() as v_config) cfg
  left join public.entity_record_numbering n
    on n.entity_id = nullif(v_config #>> '{operations,entityId}', '');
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
  v_total bigint;
  v_income numeric := 0;
  v_expense numeric := 0;
  v_rows jsonb;
  v_prev_record_id text;
  v_next_record_id text;
  v_offset bigint := greatest(coalesce(p_offset, 0), 0);
  v_limit bigint := greatest(coalesce(p_limit, 50), 1);
begin
  -- The turnover sums each effective operation once, including deposits.
  select coalesce(sum(case when r.signed_amt > 0 then r.signed_amt else 0 end), 0),
    coalesce(sum(case when r.signed_amt < 0 then -r.signed_amt else 0 end), 0)
  into v_income, v_expense
  from public.dds_registry_rows(p_viewer, v_active) r
  where r.is_done;

  select coalesce(max(line_no), 0),
    coalesce(jsonb_agg(row_obj order by
      case when v_filter ->> 'dateSort' in ('asc', 'desc') then line_no end,
      row_no)
      filter (where line_no > v_offset and line_no <= v_offset + v_limit), '[]'::jsonb),
    max(lead_op_id) filter (where line_no = v_offset),
    max(lead_op_id) filter (where line_no = v_offset + v_limit + 1)
  into v_total, v_rows, v_prev_record_id, v_next_record_id
  from public.dds_registry_ordered_rows(p_viewer, v_filter);

  return jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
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
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'columns', public.dds_registry_columns(p_viewer),
    'rows', coalesce(jsonb_agg(row_obj order by
      case when p_filter ->> 'dateSort' in ('asc', 'desc') then line_no end,
      row_no), '[]'::jsonb)
  )
  from public.dds_registry_ordered_rows(p_viewer, coalesce(p_filter, '{}'::jsonb));
$$;

notify pgrst, 'reload schema';

commit;
