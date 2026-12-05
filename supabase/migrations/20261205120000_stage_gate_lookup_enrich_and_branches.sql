-- Stage gateway: keep branches (if / else-if / else) and materialize lookup
-- fields before evaluating conditions. Without enrichment, «Проект заполнено»
-- on a lookup never matches (value lives on the bridge relation), so ELSE
-- always wins — or, on older gates that ignore branches, conditions never run.

create or replace function public.automation_gate_stage_transitions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := coalesce(OLD.field_values, '{}'::jsonb);
  new_values jsonb := coalesce(NEW.field_values, '{}'::jsonb);
  old_values_eff jsonb;
  new_values_eff jsonb;
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  st jsonb;
  branch jsonb;
  trigger_field text;
  from_id text;
  primary_to text;
  else_id text;
  branch_to text;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  matched_edge boolean;
  branch_matched boolean;
  conditions_ok boolean;
  best_transitions jsonb := null;
  best_trigger text := null;
  best_len int := -1;
  edge_len int;
  branches jsonb;
  legacy_conditions jsonb;
begin
  if TG_OP <> 'UPDATE' then
    return NEW;
  end if;

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = NEW.entity_id
      and p.enabled = true
      and nullif(btrim(p.trigger_field_id), '') is not null
  loop
    old_opt := coalesce(old_values->>proc.trigger_field_id, '');
    new_opt := coalesce(new_values->>proc.trigger_field_id, '');
    old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
    new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');

    if old_opt_id = '' or new_opt_id = '' or old_opt_id = new_opt_id then
      continue;
    end if;

    scenario := public.automation_pick_scenario_for_stage_gate(
      proc.id,
      new_values,
      old_values
    );
    if scenario.id is null then
      continue;
    end if;

    edge_len := jsonb_array_length(coalesce(scenario.stage_transitions, '[]'::jsonb));
    if edge_len > best_len then
      best_len := edge_len;
      best_transitions := coalesce(scenario.stage_transitions, '[]'::jsonb);
      best_trigger := proc.trigger_field_id;
    end if;
  end loop;

  if best_len is null or best_len <= 0 or best_trigger is null then
    return NEW;
  end if;

  trigger_field := best_trigger;
  old_opt := coalesce(old_values->>trigger_field, '');
  new_opt := coalesce(new_values->>trigger_field, '');
  old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
  new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');
  if old_opt_id = '' or new_opt_id = '' or old_opt_id = new_opt_id then
    return NEW;
  end if;

  -- Lookups (and relationGroups leaves via rule_match) must see the same
  -- values as the UI condition picker.
  new_values_eff := public.automation_enrich_lookup_values(
    NEW.entity_id,
    new_values
  );
  old_values_eff := public.automation_enrich_lookup_values(
    NEW.entity_id,
    old_values
  );

  matched_edge := false;

  for st in
    select value
    from jsonb_array_elements(best_transitions) as t(value)
  loop
    from_id := coalesce(st->>'fromOptionId', st->>'from_option_id', '');
    else_id := coalesce(st->>'elseOptionId', st->>'else_option_id', '');
    branches := coalesce(st->'branches', '[]'::jsonb);

    -- Legacy flat edge: { toOptionId, conditions, elseOptionId }.
    if jsonb_typeof(branches) <> 'array' or jsonb_array_length(branches) = 0 then
      primary_to := coalesce(st->>'toOptionId', st->>'to_option_id', '');
      if primary_to = '' then
        continue;
      end if;
      branches := jsonb_build_array(
        jsonb_build_object(
          'toOptionId', primary_to,
          'conditions', coalesce(
            st->'conditions',
            '{"match":"all","rules":[],"version":1}'::jsonb
          )
        )
      );
    end if;

    primary_to := coalesce(branches->0->>'toOptionId', branches->0->>'to_option_id', '');
    if from_id <> old_opt_id or primary_to = '' then
      continue;
    end if;

    -- Gateway is keyed by from → primary then (same as TS resolveStageTransition).
    if new_opt_id <> primary_to then
      continue;
    end if;

    matched_edge := true;

    -- Unconditional single branch → allow.
    legacy_conditions := coalesce(
      branches->0->'conditions',
      '{"match":"all","rules":[],"version":1}'::jsonb
    );
    if jsonb_array_length(branches) = 1
       and jsonb_array_length(coalesce(legacy_conditions->'rules', '[]'::jsonb)) = 0
    then
      return NEW;
    end if;

    branch_matched := false;
    for branch in
      select value from jsonb_array_elements(branches) as t(value)
    loop
      branch_to := coalesce(branch->>'toOptionId', branch->>'to_option_id', '');
      if branch_to = '' or branch_to = from_id then
        continue;
      end if;
      conditions_ok :=
        jsonb_array_length(coalesce(branch->'conditions'->'rules', '[]'::jsonb)) = 0
        or public.automation_conditions_match(
          coalesce(
            branch->'conditions',
            '{"match":"all","rules":[],"version":1}'::jsonb
          ),
          new_values_eff,
          old_values_eff
        );
      if not conditions_ok then
        continue;
      end if;
      branch_matched := true;
      if branch_to = new_opt_id then
        return NEW;
      end if;
      NEW.field_values := jsonb_set(
        new_values,
        array[trigger_field],
        to_jsonb(branch_to),
        true
      );
      return NEW;
    end loop;

    if not branch_matched then
      if else_id <> '' and else_id <> old_opt_id then
        NEW.field_values := jsonb_set(
          new_values,
          array[trigger_field],
          to_jsonb(else_id),
          true
        );
        return NEW;
      end if;
      raise exception
        'AUTOMATION_BLOCKED: Условия перехода на эту стадию не выполнены'
        using errcode = 'P0001';
    end if;
  end loop;

  -- No matching from→primary-then edge: allow free manual stage moves.
  return NEW;
end;
$$;

comment on function public.automation_gate_stage_transitions() is
  'BEFORE UPDATE: enforce stage_transitions branches with lookup enrichment; free moves to other stages are allowed.';
