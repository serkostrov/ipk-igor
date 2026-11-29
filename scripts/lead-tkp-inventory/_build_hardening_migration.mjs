import fs from "fs";

const spawnSrc = fs.readFileSync(
  "supabase/migrations/20261119120000_lead_tkp_parity_spawn_fixes.sql",
  "utf8",
);
const start = spawnSrc.indexOf(
  "create or replace function public.automation_spawn_template_for_record(",
);
const end = spawnSrc.indexOf(
  "create or replace function public.automation_spawn_next_sequential_task(",
);
let spawn = spawnSrc.slice(start, end);

const oldAssignee = `    if cardinality(assignee_ids) = 0 then
      rtype := coalesce(p_tmpl.assignee->>'type', 'currentUser');
      -- relatedField / fan-out: do not create unassigned interactive tasks.
      if rtype in ('relatedField', 'relationFieldFanOut') then
        insert into public.automation_runs (
          id, cause, entity_id, record_id, task_id, actions_log, status, error
        ) values (
          'arun-' || gen_random_uuid()::text,
          'spawn',
          p_entity_id,
          p_record_id,
          null,
          jsonb_build_array(jsonb_build_object(
            'templateId', p_tmpl.id,
            'templateName', p_tmpl.name,
            'assigneeType', rtype
          )),
          'error',
          format(
            'Не найдены исполнители задания «%s». Сначала сохраните руководителей отделов.',
            coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
          )
        );
        raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%». Сначала сохраните руководителей отделов.',
          coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
          using errcode = 'P0001';
      end if;
      assignee_ids := array[null::text];
    end if;`;

const newAssignee = `    if cardinality(assignee_ids) = 0 then
      rtype := coalesce(p_tmpl.assignee->>'type', 'currentUser');
      insert into public.automation_runs (
        id, cause, entity_id, record_id, task_id, actions_log, status, error
      ) values (
        'arun-' || gen_random_uuid()::text,
        'spawn',
        p_entity_id,
        p_record_id,
        null,
        jsonb_build_array(jsonb_build_object(
          'templateId', p_tmpl.id,
          'templateName', p_tmpl.name,
          'assigneeType', rtype
        )),
        'error',
        format(
          'Не найдены исполнители задания «%s». Сначала сохраните руководителей отделов.',
          coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        )
      );
      raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%». Сначала сохраните руководителей отделов.',
        coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        using errcode = 'P0001';
    end if;
    -- Drop accidental nulls from resolver edge cases.
    assignee_ids := array(
      select x from unnest(assignee_ids) as t(x)
      where x is not null and btrim(x) <> ''
    );
    if cardinality(assignee_ids) = 0 then
      raise exception 'AUTOMATION_ASSIGNEE_MISSING: Не найдены исполнители задания «%».',
        coalesce(nullif(btrim(p_tmpl.name), ''), p_tmpl.id)
        using errcode = 'P0001';
    end if;`;

if (!spawn.includes(oldAssignee)) {
  console.error("assignee block not found");
  process.exit(1);
}
spawn = spawn.replace(oldAssignee, newAssignee);

const oldSilent = `    if is_silent then
      continue;
    end if;

    begin
      perform public.automation_notify_from_rules(`;

const newSilent = `    if is_silent then
      -- Server-complete silent steps (setField/cancelTasks). Client host remains
      -- a fallback for templates that still need rich browser actions.
      begin
        if autofill_outcome_id is not null and btrim(autofill_outcome_id) <> '' then
          perform public.complete_automation_task(
            task_id,
            autofill_outcome_id,
            p_actor
          );
        end if;
      exception when others then
        raise warning 'automation silent auto-complete failed: %', sqlerrm;
      end;
      continue;
    end if;

    begin
      perform public.automation_notify_from_rules(`;

if (!spawn.includes(oldSilent)) {
  console.error("silent block not found");
  process.exit(1);
}
spawn = spawn.replace(oldSilent, newSilent);

const gate = `
-- Block stage leave while open blocking interactive tasks exist (ТЗ ТК-17).
create or replace function public.automation_assert_no_blocking_on_stage_leave()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := coalesce(OLD.field_values, '{}'::jsonb);
  new_values jsonb := coalesce(NEW.field_values, '{}'::jsonb);
  proc public.automation_processes%rowtype;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  names text;
  inside text;
begin
  if TG_OP <> 'UPDATE' then
    return NEW;
  end if;

  inside := coalesce(current_setting('automation.inside_complete', true), '0');
  if inside = '1' then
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

    select string_agg(
      coalesce(nullif(btrim(t.name), ''), 'Задача'),
      ', '
      order by t.step_order, t.created_at
    )
    into names
    from public.automation_tasks t
    where t.record_id = NEW.id
      and t.status in ('pending', 'returned')
      and t.is_blocking = true
      and coalesce(t.config->>'kind', '') not in ('autofill', 'actions')
      and coalesce(
        nullif(btrim(coalesce(t.config->>'triggerOptionId', '')), ''),
        nullif(btrim(coalesce(t.trigger_option_id, '')), ''),
        ''
      ) in (old_opt_id, old_opt);

    if names is not null and btrim(names) <> '' then
      raise exception 'AUTOMATION_BLOCKED: Сначала выполните: %', names
        using errcode = 'P0001';
    end if;
  end loop;

  return NEW;
end;
$$;

drop trigger if exists trg_automation_assert_blocking_stage_leave on public.entity_records;
create trigger trg_automation_assert_blocking_stage_leave
  before update of field_values on public.entity_records
  for each row
  execute function public.automation_assert_no_blocking_on_stage_leave();
`;

const path = "supabase/migrations/20261129180000_lead_tkp_parity_hardening.sql";
fs.appendFileSync(path, "\n\n" + spawn + "\n" + gate);
console.log("appended ok", { spawn: spawn.length, gate: gate.length });
