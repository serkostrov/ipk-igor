-- Data correction for already created PBK tasks.
-- When «Принято» outcome was completed before the gateway fix,
-- some records ended up with a mismatched pair:
--   - Принимающий is empty
--   - status is still on the ELSE stage
--
-- Stage gate scenario for process «Задача ПБК · автоматизация» depends only on
-- Принимающий emptiness. This migration aligns field_values accordingly.

do $$
declare
  target_entity_id constant text := 'entity-40393e1d-46a4-4cdd-9cf7-d82f3cf38b1b';
  status_field constant text := 'field-23ba3461-8017-4cb4-86e6-41c5c69a39ee';
  acceptor_field constant text := 'field-1b7be50f-7eaf-453f-85c7-f312bbf4c4e0';
  then_stage constant text := 'list-dde116b7-0405-40db-b6f2-b26d031dcbe7';
  else_stage constant text := 'list-6510ad5a-625b-40c3-80df-76bf416481e4';
begin
  -- empty acceptor -> THEN (Принята)
  update public.entity_records
  set field_values = jsonb_set(
    field_values,
    array[status_field],
    to_jsonb(then_stage),
    true
  )
  where public.entity_records.entity_id = target_entity_id
    and field_values->>status_field = else_stage
    and (
      coalesce(nullif(btrim(field_values->>acceptor_field), ''), '') = ''
      or field_values->>acceptor_field = '[]'
      -- some seeds store empty as "\"\"" (two quotes)
      or trim(both '"' from coalesce(field_values->>acceptor_field, '')) = ''
    );

  -- non-empty acceptor -> ELSE (На проверке принимающего)
  update public.entity_records
  set field_values = jsonb_set(
    field_values,
    array[status_field],
    to_jsonb(else_stage),
    true
  )
  where public.entity_records.entity_id = target_entity_id
    and field_values->>status_field = then_stage
    and not (
      coalesce(nullif(btrim(field_values->>acceptor_field), ''), '') = ''
      or field_values->>acceptor_field = '[]'
      or trim(both '"' from coalesce(field_values->>acceptor_field, '')) = ''
    );
end;
$$;

