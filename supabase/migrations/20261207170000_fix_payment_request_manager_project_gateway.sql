-- After manager approval, gateway «Проект заполнено → ГИ/ДПО» still referenced
-- the removed tab-link field. notEmpty never matched, so every approve was
-- redirected to «Согласование ГД». Use the visible Проект relation instead.

do $$
declare
  scenario_id constant text := 'ascen-a85418ce-e770-4a8d-ab15-985db0c0ec08';
  from_manager constant text := 'list-ff2f5b0f-e828-40de-ac57-7ef0b7ea4bef';
  stale_project constant text := 'field-c900def7-f874-433e-878a-b4473b149cb5';
  live_project constant text := 'field-171c0575-d0f8-4097-992f-e193c7a2435f';
begin
  update public.automation_scenarios s
  set
    stage_transitions = (
      select coalesce(jsonb_agg(
        case
          when st->>'fromOptionId' = from_manager then
            jsonb_set(
              st,
              '{branches}',
              (
                select coalesce(jsonb_agg(
                  jsonb_set(
                    b,
                    '{conditions,rules}',
                    (
                      select coalesce(jsonb_agg(
                        case
                          when coalesce(rule->>'kind', 'rule') = 'rule'
                            and rule->>'fieldId' = stale_project
                          then jsonb_set(rule, '{fieldId}', to_jsonb(live_project))
                          else rule
                        end
                      ), '[]'::jsonb)
                      from jsonb_array_elements(
                        coalesce(b->'conditions'->'rules', '[]'::jsonb)
                      ) rule
                    )
                  )
                ), '[]'::jsonb)
                from jsonb_array_elements(coalesce(st->'branches', '[]'::jsonb)) b
              )
            )
          else st
        end
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(s.stage_transitions, '[]'::jsonb)) st
    ),
    updated_at = now()
  where s.id = scenario_id;
end;
$$;
