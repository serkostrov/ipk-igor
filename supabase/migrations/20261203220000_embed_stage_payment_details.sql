-- Restore the owned payment record and display its single-record panel on the overview.
begin;

lock table public.entity_records in share row exclusive mode;

do $migration$
declare
  cfg jsonb;
  stage_id text;
  details_id text;
  relation_id text;
  tab_id constant text := 'tab-624667f2-be72-4342-9243-4f0f6b9eb1b3';
  title_id constant text := 'field-7240d682-9123-4640-a310-3c4abd5e7144';
  -- Child field -> temporary stage field from the preceding migration.
  moves jsonb := $moves${
  "field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4": "field-0eca9573-8cee-47c0-a377-0f05bcff08ad",
  "field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5": "field-2b4b7c40-4e73-4184-95ee-3111c4cfd101",
  "field-bd15099e-f34e-49e1-8f32-07f55fb10096": "field-a574173c-3c60-485f-9646-a80339e6cf9b",
  "field-1cf86dfa-efbf-4f87-be93-d0f332d31a94": "field-2d7ff651-4823-4d1a-8de5-925c4d3f511f",
  "field-29213803-faa0-452e-ab59-622e4b0ea433": "field-cd5b2ed2-fbae-4bec-bffd-18cd7da2054f",
  "field-96383e21-a37a-40ee-b37d-87916a7bdc1b": "field-03129bc2-ed24-439b-aa1b-558ff17ed8e1",
  "field-e46599f3-7654-4947-b69f-20b10823546e": "field-4b5e4dc1-8f30-43f9-af2b-43ae0c9c9dfd",
  "field-585fd584-00e0-4b35-91f7-f64c28dd5e24": "field-925e7523-93d9-45b7-bc8e-e90825c52782",
  "field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c": "field-bf5ade2a-f378-4483-b403-a7cad17c54f5",
  "field-71dcb8b7-98fd-4a5b-a8de-0f369505dcc9": "field-26bb4228-1587-4434-896f-f4fa8b36b202",
  "field-60902ee3-f409-415a-90b0-2bb8913b0250": "field-d208f85f-34c9-4642-829e-1c5a76d32c92"
}$moves$::jsonb;
  stage_fields text[];
  child_fields text[];
  overview_fields text[];
  stage_def jsonb;
  details_def jsonb;
  entity_key text;
  next_version int;
begin
  select value into strict cfg from public.app_documents
  where key = 'contract_payment_settings' for update;
  stage_id := cfg->>'stageEntityId';
  details_id := cfg->>'detailsEntityId';
  relation_id := cfg #>> '{details,stage}';
  select definition into strict stage_def from public.entities where id = stage_id for update;
  select definition into strict details_def from public.entities where id = details_id for update;
  if exists (select 1 from jsonb_array_elements(stage_def->'tabs') t
             where t->>'id' = tab_id and t->>'showInOverview' = 'true') then
    return;
  end if;
  select array_agg(key), array_agg(value) into child_fields, stage_fields from jsonb_each_text(moves);
  select array_agg(value) into overview_fields from jsonb_each_text(cfg->'stage')
  where key in ('order', 'net', 'rate', 'vat', 'gross');
  if stage_def->>'headerFieldId' = any(overview_fields || stage_fields) then
    stage_def := jsonb_set(stage_def, '{headerFieldId}', 'null'::jsonb);
  end if;

  -- Keep the record id and owner when the child already exists. Replacing the
  -- mapped keys together also carries forward fields explicitly cleared on the stage.
  with payments as (
    select s.id, s.created_by, s.updated_at, p.vals
    from public.entity_records s
    cross join lateral (
      select coalesce(jsonb_object_agg(m.key, s.field_values->m.value)
               filter (where s.field_values ? m.value), '{}'::jsonb) as vals
      from jsonb_each_text(moves) m
    ) p
    where s.entity_id = stage_id
  ), updated as (
    update public.entity_records d
    set field_values = (d.field_values - child_fields) || p.vals, updated_at = now()
    from payments p
    where d.entity_id = details_id and public.pts_first_id(d.field_values->>relation_id) = p.id
      and d.updated_at <= p.updated_at
      and d.field_values is distinct from (d.field_values - child_fields) || p.vals
    returning d.id
  )
  insert into public.entity_records (id, entity_id, field_values, created_by)
  select 'record-payment-terms-' || gen_random_uuid(), details_id,
         jsonb_build_object(relation_id, p.id, title_id, 'Условия оплаты') || p.vals, p.created_by
  from payments p
  where exists (select 1 from jsonb_each_text(p.vals) v where nullif(btrim(v.value), '') is not null)
    and not exists (select 1 from public.entity_records d where d.entity_id = details_id
                    and public.pts_first_id(d.field_values->>relation_id) = p.id);

  -- Totals and the order selector are inputs to the child's lookups. Keep their
  -- ids for contracts and deals, and make them editable after stage creation.
  stage_def := jsonb_set(stage_def, '{fields}', (
    select jsonb_agg(case when f->>'id' = any(overview_fields) then
      f || '{"required":false,"showOnCreate":false,"showOnRecord":true,"tabId":"overview","group":"Общее"}'::jsonb
        || case when jsonb_typeof(f->'formula') = 'object'
                then jsonb_build_object('formula', (f->'formula') - 'showOnCreate') else '{}'::jsonb end
      else f end order by ord)
    from jsonb_array_elements(stage_def->'fields') with ordinality fs(f, ord)
    where f->>'id' <> all(stage_fields)
  ));
  stage_def := jsonb_set(stage_def, '{fieldGroups}', (
    select coalesce(jsonb_agg(g order by ord), '[]'::jsonb)
    from jsonb_array_elements(stage_def->'fieldGroups') with ordinality gs(g, ord)
    where not (g->>'tabId' = 'overview' and g->>'name' in ('Аванс','Постоплата'))
       or exists (select 1 from jsonb_array_elements(stage_def->'fields') f
                  where f->>'tabId' = g->>'tabId' and f->>'group' = g->>'name')
  ));
  -- The stage's overview is the entry point even for configurations where
  -- its previous display name was «Обзор».
  stage_def := jsonb_set(stage_def, '{tabs}', jsonb_build_array(
    coalesce((select t from jsonb_array_elements(stage_def->'tabs') t
              where t->>'id' = 'overview'), '{"id":"overview","kind":"fields"}'::jsonb)
      || '{"name":"Общее"}'::jsonb
  ) || (
    select coalesce(jsonb_agg(t order by ord), '[]'::jsonb)
    from jsonb_array_elements(stage_def->'tabs') with ordinality ts(t, ord)
    where t->>'id' not in ('overview', tab_id)
  ) || jsonb_build_array(
    jsonb_build_object('id', tab_id, 'name', 'Порядок оплаты', 'kind', 'entity',
      'linkedEntityId', details_id, 'parentLinkFieldId', relation_id,
      'singleRecord', true, 'showInOverview', true, 'disableCreate', false)
  ));
  details_def := details_def || '{"views":["table"],"defaultView":"table"}'::jsonb;
  update public.entities set definition = stage_def, updated_at = now() where id = stage_id;
  update public.entities set definition = details_def, updated_at = now() where id = details_id;
  update public.app_documents set value = jsonb_set(cfg, '{stage}', (cfg->'stage') -
      array['advanceNet','advanceGross','advanceDate','deferral','deferralKind','businessDays']),
      updated_at = now()
  where key = 'contract_payment_settings';

  foreach entity_key in array array[stage_id, details_id] loop
    select greatest(coalesce(e.published_version, 1),
             coalesce((select max(v.version) from public.entity_schema_versions v
                       where v.entity_id = entity_key), 0)) + 1
    into strict next_version from public.entities e where e.id = entity_key;
    insert into public.entity_schema_versions (entity_id, version, definition, message)
    select id, next_version, definition, 'Порядок оплаты во вкладке «Общее» этапа'
    from public.entities where id = entity_key;
    update public.entities set published_version = next_version where id = entity_key;
    update public.entity_records set schema_version = next_version where entity_id = entity_key;
  end loop;
end;
$migration$;

commit;
