-- C-05: «Расчёты отделов» rows of one «Разбор ТКП», read on the server. Same
-- set as `collectDeptCalculationRecordsForParent` (hardcode-tkp-gip.ts):
--   1. rows whose relation/belonging field to «Разбор ТКП» holds the record;
--   2. rows the TKP record lists in its own relation fields to «Расчёты отделов».
-- The client reads these rows by link without the role scope, so the rows are
-- not filtered by scope here either: the viewer only has to see the TKP record.
-- Order as the client store (newest first), then rows found only through the
-- TKP fields in their order there: the view keeps the first row of a pair.

create or replace function public.deptcalc_rows_for(
  p_viewer jsonb,
  p_tkp_record_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_bind jsonb := public.deptcalc_resolve_bindings();
  v_entity_id text := v_bind ->> 'entityId';
  v_tkp_entity_id text := v_bind ->> 'tkpEntityId';
  v_tkp_id text := btrim(coalesce(p_tkp_record_id, ''));
  v_empty constant jsonb := jsonb_build_object('records', '[]'::jsonb, 'labels', '{}'::jsonb);
  v_tkp public.entity_records%rowtype;
  v_link_ids text[];
  v_forward_ids text[];
  v_def jsonb;
  v_records jsonb;
  v_label_ids text[];
begin
  if v_entity_id is null or v_tkp_entity_id is null or v_tkp_id = '' then
    return v_empty;
  end if;

  select r.* into v_tkp
  from public.entity_records r
  where r.id = v_tkp_id and r.entity_id = v_tkp_entity_id;
  if v_tkp.id is null or not public.er_record_visible(p_viewer, v_tkp) then
    return v_empty;
  end if;

  v_def := public.er_entity_def(v_entity_id);

  select coalesce(array_agg(f ->> 'id'), array[]::text[]) into v_link_ids
  from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  where public.er_field_relation_target(f) = v_tkp_entity_id;

  -- Relation fields only: the client takes `dependencies` too, but they have
  -- no relation target there, so they never match.
  select coalesce(array_agg(t.id order by t.field_order, t.id_order), array[]::text[])
  into v_forward_ids
  from (
    select ids.id, f.n as field_order, ids.n as id_order
    from jsonb_array_elements(public.er_entity_fields(public.er_entity_def(v_tkp_entity_id)))
      with ordinality as f(def, n),
      unnest(public.er_relation_ids(v_tkp.field_values ->> (f.def ->> 'id')))
      with ordinality as ids(id, n)
    where f.def ->> 'type' = 'relation'
      and public.er_field_relation_target(f.def) = v_entity_id
  ) as t;

  with linked as (
    select r, 0 as source, row_number() over (order by r.created_at desc, r.id desc) as ord
    from public.entity_records r
    where r.entity_id = v_entity_id
      and exists (
        select 1 from unnest(v_link_ids) as link_id
        where v_tkp_id = any(public.er_relation_ids(r.field_values ->> link_id))
      )
  ),
  forward as (
    select distinct on (r.id) r, 1 as source, ids.n as ord
    from unnest(v_forward_ids) with ordinality as ids(id, n)
    join public.entity_records r on r.id = ids.id and r.entity_id = v_entity_id
    where not exists (select 1 from linked l where (l.r).id = r.id)
    order by r.id, ids.n
  ),
  picked as (
    select p.r, p.source, p.ord, public.er_record_cells(p_viewer, p.r, null) as bundle
    from (select * from linked union all select * from forward) as p
  )
  select
    coalesce((
      select jsonb_agg(public.er_record_view(p.r, p.bundle) order by p.source, p.ord)
      from picked p
    ), '[]'::jsonb),
    coalesce((
      select array_agg(distinct ref.id)
      from picked p,
        lateral (
          select (p.r).id as id
          union
          select unnest(public.er_collect_record_label_ref_ids(v_def, p.r, p.bundle -> 'cellIds'))
        ) as ref
      where coalesce(ref.id, '') <> ''
    ), array[]::text[])
  into v_records, v_label_ids;

  return jsonb_build_object(
    'records', v_records,
    'labels', case when cardinality(v_label_ids) > 0 then public.er_labels(v_label_ids) else '{}'::jsonb end
  );
end;
$$;

create or replace function public.deptcalc_rows(p_tkp_record_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.deptcalc_rows_for(public.er_viewer_context(), p_tkp_record_id);
$$;

-- Only `deptcalc_rows` is callable by signed-in users.
do $$
begin
  revoke all on function public.deptcalc_rows_for(jsonb, text) from public;
  revoke all on function public.deptcalc_rows(text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.deptcalc_rows_for(jsonb, text) from anon';
    execute 'revoke all on function public.deptcalc_rows(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.deptcalc_rows_for(jsonb, text) from authenticated';
    execute 'grant execute on function public.deptcalc_rows(text) to authenticated';
  end if;
end $$;

notify pgrst, 'reload schema';
