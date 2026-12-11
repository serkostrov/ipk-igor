-- «Отдел менеджера» on Договор / Доп соглашение was wired through «Лид»
-- (Lead.Менеджер → Users.Отдел). Most contracts have an empty Lead and a
-- filled Менеджер, so the lookup never resolves. Department scope then hides
-- the card from the commercial-group head who is the manager.
--
-- Point the lookup at the card's own manager path (same pattern as Lead /
-- departments.hop.test «Отдел менеджера»).

do $migration$
declare
  contract_id constant text := 'entity-6359af7a-689d-483a-9913-0246302afb08';
  amendment_id constant text := 'entity-a2f02ac6-ae29-4ca1-809f-e7a3d69e1fd2';
  contract_dept_lookup constant text := 'field-cf2a13b0-6a94-4f43-8fc7-a8ff78afdef4';
  amendment_dept_lookup constant text := 'field-b22c1d99-5b0d-47c8-9a02-a01415ff907a';
  contract_manager constant text := 'field-f859585b-ea2d-4dd6-b7a9-5ebda8778e5a';
  amendment_contract constant text := 'field-68590d0f-babe-4f0b-b477-3da02323d586';
  users_dept constant text := 'field-868917ac-2d79-4e8a-b28d-165f7b126ce7';
  dept_name constant text := 'field-3c5803f4-9bbe-4749-868c-ed0e13497252';
begin
  update public.entities
  set
    definition = jsonb_set(
      definition,
      '{fields}',
      (
        select coalesce(jsonb_agg(
          case
            when f ->> 'id' = contract_dept_lookup then
              jsonb_set(
                f,
                '{lookup}',
                jsonb_build_object(
                  'relationFieldId', contract_manager,
                  'viaFieldId', users_dept,
                  'targetFieldId', dept_name
                ),
                true
              )
            else f
          end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements(definition -> 'fields') with ordinality as t(f, ord)
      )
    ),
    updated_at = now()
  where id = contract_id
    and exists (
      select 1
      from jsonb_array_elements(definition -> 'fields') f
      where f ->> 'id' = contract_dept_lookup
    );

  update public.entities
  set
    definition = jsonb_set(
      definition,
      '{fields}',
      (
        select coalesce(jsonb_agg(
          case
            when f ->> 'id' = amendment_dept_lookup then
              jsonb_set(
                f,
                '{lookup}',
                jsonb_build_object(
                  'relationFieldId', amendment_contract,
                  'viaFieldId', contract_manager,
                  'targetFieldId', users_dept
                ),
                true
              )
            else f
          end
          order by ord
        ), '[]'::jsonb)
        from jsonb_array_elements(definition -> 'fields') with ordinality as t(f, ord)
      )
    ),
    updated_at = now()
  where id = amendment_id
    and exists (
      select 1
      from jsonb_array_elements(definition -> 'fields') f
      where f ->> 'id' = amendment_dept_lookup
    );
end;
$migration$;
