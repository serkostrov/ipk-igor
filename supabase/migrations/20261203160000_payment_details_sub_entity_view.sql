-- Payment details are an owned sub-entity of the stage, not a service entity:
-- service mode flattened its field groups in settings and in the edit form.
begin;

update public.entities
set definition = definition
      || '{"views": ["table"], "defaultView": "table"}'::jsonb,
    updated_at = now()
where id = 'entity-4c99a71f-3ec9-44f1-ac31-55a4affcad9c'
  and definition->>'parentEntityId' = 'entity-ea23c3ed-31d8-477e-b60c-234f3eb8fe16';

commit;
