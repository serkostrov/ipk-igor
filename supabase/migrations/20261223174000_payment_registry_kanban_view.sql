-- Payment registry columns come from the Kanban view settings.
-- The table page layout stays a table, so the Kanban toggle controls the board.

do $schema$
declare
  v_request_id text;
  v_payment_id text;
  v_pay_def jsonb;
  v_before jsonb;
  v_views jsonb;
  v_panels jsonb;
  v_panel jsonb;
  v_next_panels jsonb := '[]'::jsonb;
begin
  v_request_id := public.prp_find_request_entity();
  v_payment_id := public.prp_find_payment_entity(v_request_id);
  if v_request_id is null or v_payment_id is null then
    raise notice 'payment registry kanban view: request or registry not found, skipped';
    return;
  end if;

  select definition into v_pay_def
  from public.entities
  where id = v_payment_id
  for update;
  if v_pay_def is null then
    return;
  end if;
  v_before := v_pay_def;

  v_views := coalesce(v_pay_def -> 'views', '["table"]'::jsonb);
  if jsonb_typeof(v_views) <> 'array' then
    v_views := '["table"]'::jsonb;
  end if;
  if not v_views @> '"table"'::jsonb then
    v_views := jsonb_build_array('table') || v_views;
  end if;
  if not v_views @> '"kanban"'::jsonb then
    v_views := v_views || jsonb_build_array('kanban');
  end if;

  v_panels := v_pay_def #> '{pageLayout,panels}';
  if jsonb_typeof(v_panels) = 'array' then
    for v_panel in select value from jsonb_array_elements(v_panels)
    loop
      if v_panel ->> 'type' = 'records' then
        v_panel := v_panel - 'mode';
      end if;
      v_next_panels := v_next_panels || jsonb_build_array(v_panel);
    end loop;
    v_pay_def := jsonb_set(v_pay_def, '{pageLayout,panels}', v_next_panels, true);
  end if;

  v_pay_def := v_pay_def
    || jsonb_build_object(
      'views', v_views,
      'defaultView', 'kanban'
    );

  if v_pay_def is distinct from v_before then
    perform public.prp_publish(
      v_payment_id,
      v_pay_def,
      'Реестр платежей — канбан как отдельный вид'
    );
  end if;
end;
$schema$;
