-- Default tracker lists: overdue tasks first, then earliest due date.
-- Field and status ids are resolved by name so TEST and PROD can differ.

create or replace function public.er_task_normalize_name(p_value text)
returns text
language sql
immutable
as $$
  select replace(lower(btrim(coalesce(p_value, ''))), 'ё', 'е');
$$;

create or replace function public.er_is_task_tracker_def(p_def jsonb)
returns boolean
language sql
immutable
as $$
  select p_def is not null
    and public.er_task_normalize_name(p_def ->> 'name') in ('задачи', 'подзадачи задачника')
    and public.er_task_normalize_name(p_def ->> 'namePlural') in ('задачи', 'подзадачи задачника')
    and public.er_task_normalize_name(p_def ->> 'name')
      = public.er_task_normalize_name(p_def ->> 'namePlural');
$$;

create or replace function public.er_task_named_field(
  p_def jsonb,
  p_name text,
  p_type text
)
returns jsonb
language sql
stable
as $$
  select f
  from jsonb_array_elements(coalesce(p_def -> 'fields', '[]'::jsonb)) f
  where public.er_task_normalize_name(f ->> 'name') = public.er_task_normalize_name(p_name)
    and coalesce(f ->> 'type', '') = p_type
  limit 1;
$$;

create or replace function public.er_task_status_exempt(
  p_def jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
as $$
declare
  v_field jsonb;
  v_raw text;
  v_ids text[];
  v_opt jsonb;
  v_name text;
begin
  v_field := public.er_task_named_field(p_def, 'Статус', 'list');
  if v_field is null then
    return false;
  end if;
  v_raw := coalesce(p_record.field_values ->> (v_field ->> 'id'), '');
  v_ids := public.er_relation_ids(v_raw);
  if cardinality(v_ids) = 0 then
    return false;
  end if;
  select o into v_opt
  from jsonb_array_elements(coalesce(v_field -> 'listOptions', '[]'::jsonb)) o
  where o ->> 'id' = v_ids[1]
  limit 1;
  if v_opt is null then
    return false;
  end if;
  if coalesce((v_opt ->> 'final')::boolean, false) then
    return true;
  end if;
  v_name := public.er_task_normalize_name(v_opt ->> 'name');
  return position('на проверке' in v_name) > 0;
end;
$$;

create or replace function public.er_task_deadline_sort_key(
  p_def jsonb,
  p_record public.entity_records
)
returns text
language plpgsql
stable
as $$
declare
  v_field jsonb;
  v_raw text;
  v_date text;
begin
  v_field := public.er_task_named_field(p_def, 'Срок', 'datetime');
  if v_field is null then
    return null;
  end if;
  v_raw := btrim(coalesce(p_record.field_values ->> (v_field ->> 'id'), ''));
  if v_raw = '' then
    return null;
  end if;
  v_date := public.er_formula_extract_date(v_raw);
  if v_date is null then
    return null;
  end if;
  if coalesce((v_field ->> 'datetimeWithTime')::boolean, false)
     and v_raw ~ '(T|[[:space:]])[0-9]{1,2}:[0-9]{2}' then
    return replace(v_raw, ' ', 'T');
  end if;
  return v_date;
end;
$$;

create or replace function public.er_task_record_overdue(
  p_viewer jsonb,
  p_def jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
as $$
declare
  v_field jsonb;
  v_raw text;
  v_today text;
  v_date text;
  v_due timestamp;
begin
  if not public.er_is_task_tracker_def(p_def) then
    return false;
  end if;
  v_field := public.er_task_named_field(p_def, 'Срок', 'datetime');
  if v_field is null then
    return false;
  end if;
  v_raw := btrim(coalesce(p_record.field_values ->> (v_field ->> 'id'), ''));
  if v_raw = '' then
    return false;
  end if;
  v_today := coalesce(
    nullif(btrim(coalesce(p_viewer ->> 'today', '')), ''),
    to_char((now() at time zone 'Europe/Moscow')::date, 'YYYY-MM-DD')
  );
  v_date := public.er_formula_extract_date(v_raw);
  if coalesce((v_field ->> 'datetimeWithTime')::boolean, false)
     and v_raw ~ '(T|[[:space:]])[0-9]{1,2}:[0-9]{2}' then
    begin
      v_due := replace(replace(v_raw, 'T', ' '), 'Z', '')::timestamp;
    exception when others then
      v_due := null;
    end;
    if v_due is null then
      if v_date is null or v_date >= v_today then
        return false;
      end if;
    elsif v_due >= (now() at time zone 'Europe/Moscow') then
      return false;
    end if;
  elsif v_date is null or v_date >= v_today then
    return false;
  end if;
  if public.er_task_status_exempt(p_def, p_record) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.er_records_page_internal(
  p_viewer jsonb,
  p_entity_id text,
  p_query jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_q jsonb := coalesce(p_query, '{}'::jsonb);
  v_def jsonb;
  v_perms jsonb;
  v_search text;
  v_filters jsonb;
  v_sort jsonb;
  v_sort_field text := 'createdAt';
  v_sort_dir text := 'desc';
  v_offset int := 0;
  v_limit int := 50;
  v_aggregates jsonb;
  v_facets_req jsonb;
  v_exclude_ids text[] := array[]::text[];
  v_show_hidden boolean := false;
  v_hidden_opts jsonb;
  v_total_visible int := 0;
  v_total_filtered int := 0;
  v_total_shown int := 0;
  v_items jsonb := '[]'::jsonb;
  v_agg_out jsonb := '{}'::jsonb;
  v_facets_out jsonb := '{}'::jsonb;
  v_label_ids text[] := array[]::text[];
  v_labels jsonb := '{}'::jsonb;
  v_agg jsonb;
  v_agg_key text;
  v_agg_op text;
  v_agg_field text;
  v_agg_fdef jsonb;
  v_agg_val float8;
  v_facet_fid text;
  v_facet_fdef jsonb;
  v_facet_ids text[];
  v_task_default_sort boolean := false;
begin
  if jsonb_typeof(v_q) <> 'object' then
    raise exception 'p_query must be a JSON object'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;

  -- Validate offset & limit
  if v_q ? 'offset' and jsonb_typeof(v_q -> 'offset') <> 'null' then
    begin
      v_offset := (v_q ->> 'offset')::int;
    exception when others then
      raise exception 'Invalid offset'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_offset < 0 then
      raise exception 'offset must be >= 0'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  if v_q ? 'limit' and jsonb_typeof(v_q -> 'limit') <> 'null' then
    begin
      v_limit := (v_q ->> 'limit')::int;
    exception when others then
      raise exception 'Invalid limit'
        using errcode = 'P0001', detail = 'er_bad_request';
    end;
    if v_limit < 0 or v_limit > 1000 then
      raise exception 'limit must be between 0 and 1000'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate sort
  v_sort := v_q -> 'sort';
  if v_sort is not null and jsonb_typeof(v_sort) <> 'null' then
    if jsonb_typeof(v_sort) <> 'object' then
      raise exception 'sort must be an object'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    v_sort_field := coalesce(nullif(btrim(coalesce(v_sort ->> 'field', '')), ''), 'createdAt');
    v_sort_dir := lower(coalesce(v_sort ->> 'dir', ''));
    if v_sort_dir not in ('asc', 'desc') then
      raise exception 'sort.dir must be asc or desc'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate filters array & operators upfront (even if 0 visible rows)
  v_filters := v_q -> 'filters';
  if v_filters is not null and jsonb_typeof(v_filters) <> 'null' then
    if jsonb_typeof(v_filters) <> 'array' then
      raise exception 'filters must be an array'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_filters) as flt
      where coalesce(flt ->> 'op', '') not in (
        'eq', 'neq', 'in', 'notIn', 'isEmpty', 'isNotEmpty',
        'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'between', 'overlaps'
      )
    ) then
      raise exception 'Unknown filter operator'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  -- Validate aggregates array & ops upfront
  v_aggregates := v_q -> 'aggregates';
  if v_aggregates is not null and jsonb_typeof(v_aggregates) <> 'null' then
    if jsonb_typeof(v_aggregates) <> 'array' then
      raise exception 'aggregates must be an array'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(v_aggregates) as agg
      where coalesce(agg ->> 'op', '') not in ('count', 'sum', 'min', 'max', 'avg')
    ) then
      raise exception 'Unknown aggregate operator'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
  end if;

  v_search := v_q ->> 'search';
  v_facets_req := v_q -> 'facets';
  v_show_hidden := coalesce((v_q ->> 'showHidden')::boolean, false);
  v_hidden_opts := v_q -> 'hiddenOptionIds';

  if jsonb_typeof(v_q -> 'excludeRecordIds') = 'array' then
    select coalesce(array_agg(btrim(x)) filter (where btrim(x) <> ''), array[]::text[])
    into v_exclude_ids
    from jsonb_array_elements_text(v_q -> 'excludeRecordIds') as x;
  end if;

  v_def := public.er_entity_def(p_entity_id);
  v_perms := public.er_entity_permissions(p_viewer, p_entity_id);
  v_task_default_sort := (v_sort is null or jsonb_typeof(v_sort) = 'null')
    and public.er_is_task_tracker_def(v_def);

  -- Step 1: permissions gate
  if not coalesce((v_perms ->> 'read')::boolean, false) or v_def is null then
    return jsonb_build_object(
      'items', '[]'::jsonb,
      'total', jsonb_build_object('visible', 0, 'filtered', 0, 'hidden', 0),
      'labels', '{}'::jsonb,
      'aggregates', '{}'::jsonb,
      'facets', '{}'::jsonb,
      'permissions', v_perms
    );
  end if;

  -- Steps 2–9 materialized into a transaction-free CTE-backed pass
  -- Compute visible rows + cells once, then derive facets, filtered/shown counts,
  -- aggregates, sorted page slice, and label refs cleanly.

  -- Facets (step 10a): distinct non-empty ids over the VISIBLE set (before search & filters).
  if v_facets_req is not null and jsonb_typeof(v_facets_req) = 'array' then
    for v_facet_fid in select jsonb_array_elements_text(v_facets_req) loop
      v_facet_fdef := public.er_field_def(v_def, v_facet_fid);
      if v_facet_fdef is null then
        v_facets_out := v_facets_out || jsonb_build_object(v_facet_fid, '[]'::jsonb);
        continue;
      end if;
      select coalesce(array_agg(distinct u order by u), array[]::text[])
      into v_facet_ids
      from public.entity_records r,
           lateral unnest(public.er_browse_field_ids(p_entity_id, coalesce(r.field_values, '{}'::jsonb), v_facet_fdef)) as u
      where r.entity_id = p_entity_id
        and public.er_record_visible(p_viewer, r)
        and btrim(coalesce(u, '')) <> '';
      v_facets_out := v_facets_out || jsonb_build_object(v_facet_fid, to_jsonb(coalesce(v_facet_ids, array[]::text[])));
    end loop;
  end if;

  -- Main pipeline: vis -> calc -> filtered -> shown -> totals + page + label refs
  with vis as (
    select r
    from public.entity_records r
    where r.entity_id = p_entity_id
      and public.er_record_visible(p_viewer, r)
  ),
  calc as (
    select v.r,
           public.er_record_cells(p_viewer, v.r, null) as bundle
    from vis v
  ),
  filtered as (
    select c.r, c.bundle
    from calc c
    where public.er_search_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_search)
      and public.er_filters_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_filters)
      and (cardinality(v_exclude_ids) = 0 or not ((c.r).id = any(v_exclude_ids)))
  ),
  shown as (
    select f.r, f.bundle,
           public.er_sort_key(v_def, f.r, f.bundle -> 'cells', v_sort_field) as sk,
           case when v_task_default_sort
             then public.er_task_record_overdue(p_viewer, v_def, f.r)
             else false
           end as task_overdue,
           case when v_task_default_sort
             then public.er_task_deadline_sort_key(v_def, f.r)
             else null
           end as task_due
    from filtered f
    where v_show_hidden or not public.er_record_hidden(f.r, v_hidden_opts)
  ),
  paged as (
    select s.r, s.bundle,
           row_number() over (
             order by
               case when v_task_default_sort then case when s.task_overdue then 0 else 1 end else 0 end asc,
               case when v_task_default_sort then s.task_due end asc nulls last,
               coalesce((s.sk ->> 'isEmpty')::boolean, true) asc,
               case when v_sort_dir = 'asc'  and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end asc nulls last,
               case when v_sort_dir = 'desc' and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end desc nulls last,
               case when v_sort_dir = 'asc'  and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end asc nulls last,
               case when v_sort_dir = 'desc' and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end desc nulls last,
               (s.r).created_at desc nulls last,
               (s.r).id desc
           ) as ord
    from shown s
    order by
      case when v_task_default_sort then case when s.task_overdue then 0 else 1 end else 0 end asc,
      case when v_task_default_sort then s.task_due end asc nulls last,
      coalesce((s.sk ->> 'isEmpty')::boolean, true) asc,
      case when v_sort_dir = 'asc'  and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end asc nulls last,
      case when v_sort_dir = 'desc' and (s.sk -> 'num') is not null and jsonb_typeof(s.sk -> 'num') = 'number' then (s.sk ->> 'num')::float8 end desc nulls last,
      case when v_sort_dir = 'asc'  and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end asc nulls last,
      case when v_sort_dir = 'desc' and (s.sk -> 'txt') is not null and jsonb_typeof(s.sk -> 'txt') = 'string' then (s.sk ->> 'txt') end desc nulls last,
      (s.r).created_at desc nulls last,
      (s.r).id desc
    offset v_offset
    limit v_limit
  ),
  ref_ids as (
    select distinct rid
    from paged p,
         lateral unnest(public.er_collect_record_label_ref_ids(v_def, p.r, p.bundle -> 'cellIds')) as rid
  )
  select
    (select count(*)::int from vis),
    (select count(*)::int from filtered),
    (select count(*)::int from shown),
    coalesce((select jsonb_agg(public.er_record_view(p.r, p.bundle) order by p.ord) from paged p), '[]'::jsonb),
    coalesce((select array_agg(rid) from ref_ids), array[]::text[])
  into
    v_total_visible,
    v_total_filtered,
    v_total_shown,
    v_items,
    v_label_ids;

  -- Aggregates (step 10): over the whole shown set (after hidden filter, before OFFSET/LIMIT).
  if v_aggregates is not null and jsonb_typeof(v_aggregates) = 'array' and jsonb_array_length(v_aggregates) > 0 then
    for v_agg in select a from jsonb_array_elements(v_aggregates) as a loop
      v_agg_key := v_agg ->> 'key';
      v_agg_op := v_agg ->> 'op';
      v_agg_field := v_agg ->> 'field';
      if v_agg_key is null or v_agg_key = '' then
        continue;
      end if;

      if v_agg_op = 'count' then
        v_agg_out := v_agg_out || jsonb_build_object(v_agg_key, to_jsonb(v_total_shown));
        continue;
      end if;

      v_agg_fdef := public.er_field_def(v_def, v_agg_field);
      if v_agg_fdef is null then
        v_agg_out := v_agg_out || jsonb_build_object(v_agg_key, 'null'::jsonb);
        continue;
      end if;

      with vis as (
        select r from public.entity_records r
        where r.entity_id = p_entity_id and public.er_record_visible(p_viewer, r)
      ),
      calc as (
        select v.r, public.er_record_cells(p_viewer, v.r, null) as bundle from vis v
      ),
      shown as (
        select c.r, c.bundle from calc c
        where public.er_search_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_search)
          and public.er_filters_match(p_viewer, v_def, c.r, c.bundle -> 'cells', v_filters)
          and (cardinality(v_exclude_ids) = 0 or not ((c.r).id = any(v_exclude_ids)))
          and (v_show_hidden or not public.er_record_hidden(c.r, v_hidden_opts))
      ),
      nums as (
        select public.er_field_numeric_value(coalesce((s.r).field_values, '{}'::jsonb), s.bundle -> 'cells', v_agg_fdef) as n
        from shown s
      )
      select case v_agg_op
        when 'sum' then sum(n::numeric)::float8
        when 'min' then min(n)
        when 'max' then max(n)
        when 'avg' then avg(n::numeric)::float8
        else null
      end
      into v_agg_val
      from nums
      where n is not null;

      v_agg_out := v_agg_out || jsonb_build_object(
        v_agg_key,
        case when v_agg_val is not null then public.er_formula_finite(v_agg_val) else 'null'::jsonb end
      );
    end loop;
  end if;

  -- Labels (step 12)
  if cardinality(v_label_ids) > 0 then
    v_labels := public.er_labels(v_label_ids);
  end if;

  return jsonb_build_object(
    'items', v_items,
    'total', jsonb_build_object(
      'visible', v_total_visible,
      'filtered', v_total_filtered,
      'hidden', greatest(0, v_total_filtered - v_total_shown)
    ),
    'labels', v_labels,
    'aggregates', v_agg_out,
    'facets', v_facets_out,
    'permissions', v_perms
  );
end;
$$;

notify pgrst, 'reload schema';
