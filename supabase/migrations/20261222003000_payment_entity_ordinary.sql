-- «Оплата» becomes an ordinary root entity (not a owned sub-entity of
-- «Заявка на оплату»). It stays linked by relation + the request «Оплаты»
-- tab, and keeps its own sidebar menu item / entity settings entry.
-- Ids are resolved by name / settings — never hard-coded.

create or replace function public.prp_find_payment_entity(p_request_id text)
returns text
language plpgsql
stable
as $$
declare
  v_id text;
begin
  select nullif(btrim(value ->> 'paymentEntityId'), '')
  into v_id
  from public.app_documents
  where key = 'contract_payment_settings';

  if v_id is not null and exists (select 1 from public.entities where id = v_id) then
    return v_id;
  end if;

  -- Prefer a payment entity that relates to the request (owned or ordinary).
  if p_request_id is not null then
    select e.id
    into v_id
    from public.entities e
    where (
      public.prp_norm(e.definition ->> 'name') in ('оплата', 'оплаты', 'оплаты заявок')
      or public.prp_norm(e.definition ->> 'namePlural') in ('оплата', 'оплаты', 'оплаты заявок')
    )
      and (
        nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '') = p_request_id
        or exists (
          select 1
          from jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
          where f ->> 'type' = 'relation'
            and nullif(btrim(f ->> 'relationEntityId'), '') = p_request_id
        )
      )
    order by
      case
        when nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '') is null
          then 0
        else 1
      end,
      e.id
    limit 1;

    if v_id is not null then
      return v_id;
    end if;
  end if;

  select e.id
  into v_id
  from public.entities e
  where public.prp_norm(e.definition ->> 'name') in ('оплата', 'оплаты', 'оплаты заявок')
     or public.prp_norm(e.definition ->> 'namePlural') in ('оплата', 'оплаты', 'оплаты заявок')
  order by
    case
      when nullif(btrim(coalesce(e.definition ->> 'parentEntityId', '')), '') is null
        then 0
      else 1
    end,
    e.id
  limit 1;

  return v_id;
end;
$$;

do $detach$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_parent text;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'payment entity ordinary: request entity not found, skipped';
    return;
  end if;

  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_payment_id is null then
    raise notice 'payment entity ordinary: payment entity not found, skipped';
    return;
  end if;

  select definition into v_pay_def
  from public.entities
  where id = v_payment_id
  for update;

  if v_pay_def is null then
    return;
  end if;

  v_parent := nullif(btrim(coalesce(v_pay_def ->> 'parentEntityId', '')), '');
  if v_parent is null then
    raise notice 'payment entity ordinary: already a root entity (%)', v_payment_id;
    return;
  end if;

  v_pay_def := jsonb_set(v_pay_def, '{parentEntityId}', 'null'::jsonb);
  perform public.prp_publish(
    v_payment_id,
    v_pay_def,
    'Оплата — обычная сущность (без parentEntityId)'
  );
end;
$detach$;
