-- Empty nested condition groups are UI placeholders. They must not count as a
-- match — otherwise match:'any' + empty group always succeeds (payment-request
-- Draft → «Проверка Глав. бух.» for every initiator).

create or replace function public.automation_conditions_match(
  conditions jsonb,
  p_values jsonb,
  previous_values jsonb default '{}'::jsonb
) returns boolean
language plpgsql
immutable
as $$
declare
  match_mode text := coalesce(conditions->>'match', 'all');
  rules jsonb := coalesce(conditions->'rules', '[]'::jsonb);
  rule jsonb;
  node_kind text;
  group_match text;
  group_rules jsonb;
  group_rule jsonb;
  any_ok boolean;
  all_ok boolean;
  meaningful_count int := 0;
  group_meaningful int;
begin
  if rules is null or jsonb_typeof(rules) <> 'array' or jsonb_array_length(rules) = 0 then
    return true;
  end if;

  if match_mode = 'any' then
    for rule in select * from jsonb_array_elements(rules)
    loop
      node_kind := coalesce(rule->>'kind', 'rule');
      if node_kind = 'group' then
        group_match := coalesce(rule->>'match', 'all');
        group_rules := coalesce(rule->'rules', '[]'::jsonb);
        -- Skip empty placeholder groups (do not make OR true).
        if jsonb_typeof(group_rules) <> 'array' or jsonb_array_length(group_rules) = 0 then
          continue;
        end if;
        meaningful_count := meaningful_count + 1;
        if group_match = 'any' then
          any_ok := false;
          for group_rule in select * from jsonb_array_elements(group_rules)
          loop
            if public.automation_condition_rule_match(group_rule, p_values, previous_values) then
              any_ok := true;
              exit;
            end if;
          end loop;
          if any_ok then
            return true;
          end if;
        else
          all_ok := true;
          for group_rule in select * from jsonb_array_elements(group_rules)
          loop
            if not public.automation_condition_rule_match(group_rule, p_values, previous_values) then
              all_ok := false;
              exit;
            end if;
          end loop;
          if all_ok then
            return true;
          end if;
        end if;
      else
        meaningful_count := meaningful_count + 1;
        if public.automation_condition_rule_match(rule, p_values, previous_values) then
          return true;
        end if;
      end if;
    end loop;
    -- Only empty placeholder groups → treat as unconditional true.
    if meaningful_count = 0 then
      return true;
    end if;
    return false;
  end if;

  -- match = all
  for rule in select * from jsonb_array_elements(rules)
  loop
    node_kind := coalesce(rule->>'kind', 'rule');
    if node_kind = 'group' then
      group_match := coalesce(rule->>'match', 'all');
      group_rules := coalesce(rule->'rules', '[]'::jsonb);
      -- Skip empty placeholder groups (vacuous AND).
      if jsonb_typeof(group_rules) <> 'array' or jsonb_array_length(group_rules) = 0 then
        continue;
      end if;
      meaningful_count := meaningful_count + 1;
      if group_match = 'any' then
        any_ok := false;
        for group_rule in select * from jsonb_array_elements(group_rules)
        loop
          if public.automation_condition_rule_match(group_rule, p_values, previous_values) then
            any_ok := true;
            exit;
          end if;
        end loop;
        if not any_ok then
          return false;
        end if;
      else
        for group_rule in select * from jsonb_array_elements(group_rules)
        loop
          if not public.automation_condition_rule_match(group_rule, p_values, previous_values) then
            return false;
          end if;
        end loop;
      end if;
    else
      meaningful_count := meaningful_count + 1;
      if not public.automation_condition_rule_match(rule, p_values, previous_values) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end;
$$;

comment on function public.automation_conditions_match(jsonb, jsonb, jsonb) is
  'Evaluate automation conditions; empty nested groups are ignored so match=any cannot be vacuously true.';

-- Clean payment-request Draft gateway: drop empty placeholder group under ЕСЛИ.
do $$
declare
  scenario_id constant text := 'ascen-a85418ce-e770-4a8d-ab15-985db0c0ec08';
  from_stage constant text := 'list-65a27c0b-7e09-45ff-939f-70644732f336';
begin
  update public.automation_scenarios s
  set stage_transitions = (
    select coalesce(jsonb_agg(
      case
        when st->>'fromOptionId' = from_stage then
          jsonb_set(
            st,
            '{branches}',
            (
              select coalesce(jsonb_agg(
                case
                  when coalesce(b->>'label', '') in ('Если', '')
                    and coalesce(b->'conditions'->>'match', 'all') = 'any'
                  then jsonb_set(
                    b,
                    '{conditions,rules}',
                    (
                      select coalesce(jsonb_agg(rule), '[]'::jsonb)
                      from jsonb_array_elements(
                        coalesce(b->'conditions'->'rules', '[]'::jsonb)
                      ) rule
                      where not (
                        coalesce(rule->>'kind', '') = 'group'
                        and jsonb_typeof(rule->'rules') = 'array'
                        and jsonb_array_length(rule->'rules') = 0
                      )
                    )
                  )
                  else b
                end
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
