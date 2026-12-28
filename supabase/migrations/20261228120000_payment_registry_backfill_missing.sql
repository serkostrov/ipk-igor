-- Restore payment-registry rows that were never created for requests already
-- in «Распределение платежей», «В оплате» or «Оплачено».
-- The live create trigger stays in place and also fills a missing row when a
-- paid request is saved again. Ids come from contract_payment_settings / names.

create or replace function public.prp_ensure_payment_on_distribution()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_stage_name text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null or NEW.entity_id is distinct from v_request_entity then
    return NEW;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    return NEW;
  end if;

  v_stage_name := public.prp_option_name(
    public.prp_field(v_req_def, v_stage_id),
    public.prp_first_id(NEW.field_values ->> v_stage_id)
  );
  if public.prp_norm(v_stage_name) not in (
    'распределение платежей',
    'в оплате',
    'оплачено'
  ) then
    return NEW;
  end if;

  perform public.prp_ensure_payment_for_request(NEW.id);
  return NEW;
end;
$$;

do $backfill$
declare
  v_request_entity text;
  v_payment_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_stage_field jsonb;
  v_id text;
  v_missing int;
begin
  if to_regprocedure('public.prp_ensure_payment_for_request(text)') is null
     or to_regprocedure('public.prp_find_request_entity()') is null
     or to_regprocedure('public.prp_find_payment_entity(text)') is null
     or to_regprocedure('public.prp_find_payment_for_request(text)') is null then
    raise notice 'payment registry backfill: payment functions missing, skipped';
    return;
  end if;

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_request_entity is null or v_payment_entity is null then
    raise notice 'payment registry backfill: request or registry not found, skipped';
    return;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    raise exception 'payment registry backfill: request stage field not found';
  end if;

  v_stage_field := public.prp_field(v_req_def, v_stage_id);

  -- Creating historical registry rows must not spawn payment tasks or notices.
  perform set_config('automation.execution_depth', '1', true);
  perform set_config('prp.migrating', '1', true);

  for v_id in
    select r.id
    from public.entity_records r
    where r.entity_id = v_request_entity
      and public.prp_norm(
        public.prp_option_name(
          v_stage_field,
          public.prp_first_id(r.field_values ->> v_stage_id)
        )
      ) in ('распределение платежей', 'в оплате', 'оплачено')
    order by r.created_at, r.id
  loop
    if public.prp_find_payment_for_request(v_id) is null then
      perform public.prp_ensure_payment_for_request(v_id);
    else
      perform public.prp_sync_registry_status(v_id);
    end if;
  end loop;

  select count(*)::int
  into v_missing
  from public.entity_records r
  where r.entity_id = v_request_entity
    and public.prp_norm(
      public.prp_option_name(
        v_stage_field,
        public.prp_first_id(r.field_values ->> v_stage_id)
      )
    ) in ('распределение платежей', 'в оплате', 'оплачено')
    and public.prp_find_payment_for_request(r.id) is null;

  if v_missing > 0 then
    raise exception 'payment registry backfill: % request(s) still have no registry row', v_missing;
  end if;
end;
$backfill$;
