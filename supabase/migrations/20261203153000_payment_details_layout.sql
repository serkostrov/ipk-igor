-- Payment details tab: one record per stage shown as a grouped card,
-- advance VAT rate defaults to the stage rate, short create form.
begin;

do $migration$
declare
  stage_id text := 'entity-ea23c3ed-31d8-477e-b60c-234f3eb8fe16';
  details_id text := 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c';
  details_tab text := 'tab-624667f2-be72-4342-9243-4f0f6b9eb1b3';
  advance_rate text := 'field-e4b6f255-6f27-4db5-bd1c-9bf8ad92e9a5';
  stage_rate text := 'field-be0b4bc9-eb0f-4d08-b38e-97cbdb19e6e8';
  patches jsonb := jsonb_build_object(
    advance_rate, jsonb_build_object(
      'type', 'formula',
      'allowManualInput', true,
      'unitSuffix', '%',
      'hint', 'По умолчанию — ставка НДС этапа, можно изменить.',
      'formula', jsonb_build_object(
        'expression', '{{' || stage_rate || '}}',
        'decimals', 2,
        'showOnCreate', true
      )
    ),
    'field-3e8c6926-cfe5-4c11-85d4-a7b9f18397b4', '{"unitSuffix": "₽"}'::jsonb,
    'field-bd15099e-f34e-49e1-8f32-07f55fb10096', '{"unitSuffix": "₽"}'::jsonb,
    'field-1cf86dfa-efbf-4f87-be93-d0f332d31a94', '{"unitSuffix": "₽"}'::jsonb,
    'field-96383e21-a37a-40ee-b37d-87916a7bdc1b', '{"unitSuffix": "₽"}'::jsonb,
    'field-585fd584-00e0-4b35-91f7-f64c28dd5e24', '{"unitSuffix": "₽"}'::jsonb,
    'field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c', '{"unitSuffix": "₽"}'::jsonb,
    'field-e46599f3-7654-4947-b69f-20b10823546e', '{"unitSuffix": "%"}'::jsonb,
    -- Stage cost copies: visible on the tab, not repeated in the create form.
    'field-d6b870ef-8edd-4969-b032-f1988b179ae4', '{"showOnCreate": false}'::jsonb,
    stage_rate, '{"showOnCreate": false}'::jsonb,
    'field-43cf6a85-26bd-445a-aa20-ef173599d2e1', '{"showOnCreate": false}'::jsonb,
    'field-7848e223-75dc-4a3e-8145-950ee839706d', '{"showOnCreate": false}'::jsonb
  );
  stage_def jsonb;
  details_def jsonb;
begin
  select definition into strict stage_def from public.entities where id = stage_id for update;
  select definition into strict details_def from public.entities where id = details_id for update;

  if (select count(*) from jsonb_array_elements(details_def->'fields') f
      where patches ? (f->>'id')) <> (select count(*) from jsonb_object_keys(patches)) then
    raise exception 'Payment details fields differ from the verified schema';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(stage_def->'tabs') t
    where t->>'id' = details_tab and t->>'linkedEntityId' = details_id
  ) then
    raise exception 'The stage payment tab differs from the verified schema';
  end if;

  update public.entities
  set definition = jsonb_set(definition, '{tabs}', (
        select jsonb_agg(
          case when t->>'id' = details_tab
            then t || '{"singleRecord": true, "disableCreate": false}'::jsonb
            else t end
          order by ord)
        from jsonb_array_elements(definition->'tabs') with ordinality as s(t, ord)
      )),
      updated_at = now()
  where id = stage_id;

  update public.entities
  set definition = jsonb_set(definition, '{fields}', (
        select jsonb_agg(f || coalesce(patches->(f->>'id'), '{}'::jsonb) order by ord)
        from jsonb_array_elements(definition->'fields') with ordinality as s(f, ord)
      )),
      updated_at = now()
  where id = details_id;
end;
$migration$;

commit;
