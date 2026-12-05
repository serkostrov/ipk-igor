-- Payment details card: stage totals in their own group, the remaining
-- (post-advance) payment next to the deferral it depends on.
begin;

do $migration$
declare
  details_id text := 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c';
  stage_group text := 'Сумма этапа';
  groups jsonb := jsonb_build_object(
    -- Stage totals (lookups): always visible, the base for every payment order.
    'field-d6b870ef-8edd-4969-b032-f1988b179ae4', stage_group,
    'field-be0b4bc9-eb0f-4d08-b38e-97cbdb19e6e8', stage_group,
    'field-43cf6a85-26bd-445a-aa20-ef173599d2e1', stage_group,
    'field-7848e223-75dc-4a3e-8145-950ee839706d', stage_group,
    -- Main payment of a partial advance is paid after the stage.
    'field-96383e21-a37a-40ee-b37d-87916a7bdc1b', 'Постоплата',
    'field-e46599f3-7654-4947-b69f-20b10823546e', 'Постоплата',
    'field-585fd584-00e0-4b35-91f7-f64c28dd5e24', 'Постоплата',
    'field-cbf75fa1-4cc3-415f-98b8-2b825a922a1c', 'Постоплата'
  );
  def jsonb;
begin
  select definition into strict def from public.entities where id = details_id for update;

  if (select count(*) from jsonb_array_elements(def->'fields') f
      where groups ? (f->>'id')) <> (select count(*) from jsonb_object_keys(groups)) then
    raise exception 'Payment details fields differ from the verified schema';
  end if;
  if not exists (
    select 1 from jsonb_array_elements(def->'fieldGroups') g
    where g->>'name' = 'Общее' and g->>'tabId' = 'overview'
  ) then
    raise exception 'Payment details groups differ from the verified schema';
  end if;

  update public.entities
  set definition = definition
        || jsonb_build_object(
          'fields', (
            select jsonb_agg(
              case when groups ? (f->>'id')
                then f || jsonb_build_object('group', groups->>(f->>'id'))
                else f end
              order by ord)
            from jsonb_array_elements(definition->'fields') with ordinality as s(f, ord)
          ),
          'fieldGroups', (
            select jsonb_agg(g order by ord, sub)
            from (
              select g, ord, 0 as sub
              from jsonb_array_elements(definition->'fieldGroups') with ordinality as s(g, ord)
              where g->>'name' <> stage_group
              union all
              select jsonb_build_object(
                       'area', 'tab', 'name', stage_group,
                       'tabId', 'overview', 'colSpan', 2),
                     ord, 1
              from jsonb_array_elements(definition->'fieldGroups') with ordinality as s(g, ord)
              where g->>'name' = 'Общее' and g->>'tabId' = 'overview'
            ) placed
          )
        ),
      updated_at = now()
  where id = details_id;
end;
$migration$;

commit;
