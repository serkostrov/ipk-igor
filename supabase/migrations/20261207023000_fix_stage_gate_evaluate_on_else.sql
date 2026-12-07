-- Stage gateway must evaluate IF/ELSE when moving to ANY configured destination,
-- not only the primary «Тогда». Task outcomes often hard-code the sequential
-- next stage («Иначе»); without this, empty-field conditions never win.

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
  is_gateway_destination boolean;
  dest text;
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

    -- Gateway applies when destination is any branch / else target (parity with
    -- TS findStageGatewayForMove). Moves outside the gateway stay free.
    is_gateway_destination := false;
    if new_opt_id = primary_to then
      is_gateway_destination := true;
    elsif else_id <> '' and new_opt_id = else_id then
      is_gateway_destination := true;
    else
      for branch in
        select value from jsonb_array_elements(branches) as t(value)
      loop
        dest := coalesce(branch->>'toOptionId', branch->>'to_option_id', '');
        if dest <> '' and dest = new_opt_id then
          is_gateway_destination := true;
          exit;
        end if;
      end loop;
    end if;

    if not is_gateway_destination then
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
        if else_id = new_opt_id then
          return NEW;
        end if;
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

  -- No matching from→gateway edge: allow free manual stage moves.
  return NEW;
end;
$$;

comment on function public.automation_gate_stage_transitions() is
  'BEFORE UPDATE: enforce stage_transitions on any gateway destination (Если/Иначе); free moves outside the gateway are allowed.';

-- PBK «Задачи»: outcome «Принято» on «На проверке постановщика» must target the
-- gateway «Если» (Принята), not hard-code «Иначе». The gate then redirects to
-- «На проверке принимающего» when Принимающий is filled.
do $$
declare
  target_template_id constant text := 'atpl-8e111476-9050-4409-9a41-38ca2325a253';
  status_field constant text := 'field-23ba3461-8017-4cb4-86e6-41c5c69a39ee';
  then_stage constant text := 'list-dde116b7-0405-40db-b6f2-b26d031dcbe7';
  else_stage constant text := 'list-6510ad5a-625b-40c3-80df-76bf416481e4';
begin
  update public.automation_task_templates t
  set
    outcomes = (
      select coalesce(jsonb_agg(
        case
          when o->>'label' = 'Принято' then
            jsonb_set(
              o,
              '{actions}',
              (
                select coalesce(jsonb_agg(
                  case
                    when a->>'kind' = 'setField'
                      and a->>'fieldId' = status_field
                      and a->>'value' = else_stage
                    then jsonb_set(a, '{value}', to_jsonb(then_stage))
                    else a
                  end
                ), '[]'::jsonb)
                from jsonb_array_elements(coalesce(o->'actions', '[]'::jsonb)) a
              )
            )
          else o
        end
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(t.outcomes, '[]'::jsonb)) o
    ),
    updated_at = now()
  where t.id = target_template_id
    and t.outcomes::text like '%' || else_stage || '%';

  update public.automation_tasks task
  set
    config = jsonb_set(
      task.config,
      '{outcomes}',
      (
        select coalesce(jsonb_agg(
          case
            when o->>'label' = 'Принято' then
              jsonb_set(
                o,
                '{actions}',
                (
                  select coalesce(jsonb_agg(
                    case
                      when a->>'kind' = 'setField'
                        and a->>'fieldId' = status_field
                        and a->>'value' = else_stage
                      then jsonb_set(a, '{value}', to_jsonb(then_stage))
                      else a
                    end
                  ), '[]'::jsonb)
                  from jsonb_array_elements(coalesce(o->'actions', '[]'::jsonb)) a
                )
              )
            else o
          end
        ), '[]'::jsonb)
        from jsonb_array_elements(coalesce(task.config->'outcomes', '[]'::jsonb)) o
      )
    ),
    updated_at = now()
  where task.template_id = target_template_id
    and task.status in ('pending', 'returned')
    and task.config::text like '%' || else_stage || '%';
end;
$$;
