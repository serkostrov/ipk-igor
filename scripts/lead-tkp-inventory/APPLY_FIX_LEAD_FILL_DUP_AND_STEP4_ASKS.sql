-- Fix: duplicate «Заполнить обязательные поля в лиде» after move/complete,
-- and align step-4 «Выбрать ведущий отдел» asks with ТЗ.

-- ───────────────────────────────────────────────────────────────────────────
-- 1) beforeEnter spawn-skip must still treat completed as «already done».
--    Removing completed (parity hardening) caused beforeEnter prep to respawn
--    when the lead finally lands on the destination stage.
--    onEnter / spawn_template dedupe stays pending+returned only (recalc OK).
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.automation_spawn_on_record_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_values jsonb := '{}'::jsonb;
  new_values jsonb := '{}'::jsonb;
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  tmpl public.automation_task_templates%rowtype;
  old_opt text;
  new_opt text;
  old_opt_id text;
  new_opt_id text;
  entered boolean;
  depth text;
  actor text;
  stored_option_id text;
  v_launch_phase text;
  store_on_prev boolean;
  is_prep_from_prev boolean;
  release_mode text;
  has_earlier boolean;
  inside_complete boolean;
  should_supersede boolean;
begin
  depth := coalesce(current_setting('automation.execution_depth', true), '0');
  if depth <> '' and depth::integer > 0 then
    return NEW;
  end if;

  if TG_OP <> 'INSERT' then
    old_values := coalesce(OLD.field_values, '{}'::jsonb);
  end if;
  new_values := coalesce(NEW.field_values, '{}'::jsonb);
  actor := coalesce(auth.uid()::text, null);
  inside_complete := coalesce(current_setting('automation.inside_complete', true), '0') = '1';

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = NEW.entity_id
      and p.enabled = true
      and p.trigger_field_id <> ''
  loop
    old_opt := coalesce(old_values->>proc.trigger_field_id, '');
    new_opt := coalesce(new_values->>proc.trigger_field_id, '');
    old_opt_id := coalesce((public.automation_field_ids(old_opt))[1], '');
    new_opt_id := coalesce((public.automation_field_ids(new_opt))[1], '');

    if TG_OP = 'UPDATE'
       and old_opt_id <> ''
       and old_opt_id is distinct from new_opt_id
    then
      perform public.automation_assert_no_blocking(
        NEW.entity_id,
        NEW.id,
        proc.trigger_field_id,
        old_opt_id
      );
    end if;

    entered := false;
    if proc.trigger_kind = 'recordCreated' and TG_OP = 'INSERT' then
      entered := true;
    elsif proc.trigger_kind = 'recordUpdated' and TG_OP = 'UPDATE' then
      entered := old_values is distinct from new_values;
    elsif proc.trigger_kind in ('fieldEnter', 'fieldTransition') then
      entered := new_opt_id is distinct from old_opt_id and new_opt_id <> '';
    elsif proc.trigger_kind = 'fieldLeave' then
      entered := new_opt_id is distinct from old_opt_id and old_opt_id <> '';
    end if;

    if not entered then
      continue;
    end if;

    select * into scenario
    from public.automation_scenarios s
    where s.process_id = proc.id
      and s.is_default = false
      and jsonb_typeof(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) > 0
      and public.automation_conditions_match(s.entry_conditions, new_values, old_values)
    order by s.priority desc, s.created_at asc
    limit 1;

    if not found then
      select * into scenario
      from public.automation_scenarios s
      where s.process_id = proc.id
        and s.is_default = true
      order by (
          select count(*)::int
          from public.automation_task_templates t
          where t.scenario_id = s.id
            and coalesce(t.enabled, true) = true
        ) desc,
        s.created_at asc
      limit 1;
    end if;

    if not found then
      continue;
    end if;

    should_supersede := false;
    if TG_OP = 'UPDATE'
       and old_opt_id <> ''
       and new_opt_id <> ''
       and old_opt_id is distinct from new_opt_id
    then
      if exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'onEnter'
          and (
            tpl.trigger_option_id = new_opt_id
            or t.trigger_option_id = new_opt_id
          )
      ) then
        should_supersede := true;
      elsif exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = new_opt_id
      )
      and not exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = NEW.id
          and t.process_id = proc.id
          and t.status in ('pending', 'returned', 'completed')
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = new_opt_id
          and t.trigger_option_id = old_opt_id
      ) then
        should_supersede := true;
      end if;
    end if;

    if should_supersede then
      perform public.automation_supersede_stage_tasks(
        NEW.id,
        proc.id,
        new_opt_id
      );
    end if;

    for tmpl in
      select *
      from public.automation_task_templates t
      where t.scenario_id = scenario.id
        and coalesce(t.enabled, true) = true
        and public.automation_conditions_match(t.launch_conditions, new_values, old_values)
        and (
          (
            coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'onEnter'
            and nullif(btrim(t.trigger_option_id), '') is not null
            and (
              t.trigger_option_id = new_opt
              or t.trigger_option_id = new_opt_id
              or t.trigger_option_id = any(public.automation_field_ids(new_opt))
            )
          )
          or (
            coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
            and (
              exists (
                select 1
                from jsonb_array_elements(
                  coalesce(scenario.stage_transitions, '[]'::jsonb)
                ) st
                where coalesce(st->>'fromOptionId', st->>'from_option_id', '')
                      in (new_opt_id, new_opt)
                  and coalesce(st->>'toOptionId', st->>'to_option_id', '')
                      = t.trigger_option_id
              )
              or (
                (
                  t.trigger_option_id = new_opt
                  or t.trigger_option_id = new_opt_id
                  or t.trigger_option_id = any(public.automation_field_ids(new_opt))
                )
                -- beforeEnter: completed still blocks re-spawn on the same land
                and not exists (
                  select 1
                  from public.automation_tasks existing
                  where existing.record_id = NEW.id
                    and existing.template_id = t.id
                    and existing.status in ('pending', 'returned', 'completed')
                )
              )
            )
          )
        )
      order by
        case
          when coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
            then 0
          else 1
        end,
        t.step_order asc,
        t.created_at asc,
        t.id asc
    loop
      v_launch_phase := coalesce(nullif(tmpl.launch_phase, ''), 'onEnter');

      is_prep_from_prev :=
        v_launch_phase = 'beforeEnter'
        and exists (
          select 1
          from jsonb_array_elements(
            coalesce(scenario.stage_transitions, '[]'::jsonb)
          ) st
          where coalesce(st->>'fromOptionId', st->>'from_option_id', '')
                in (new_opt_id, new_opt)
            and coalesce(st->>'toOptionId', st->>'to_option_id', '')
                = tmpl.trigger_option_id
        );

      store_on_prev := is_prep_from_prev;

      release_mode := coalesce(
        nullif(scenario.stage_task_release->>tmpl.trigger_option_id, ''),
        'parallel'
      );

      if release_mode = 'sequential' then
        select exists (
          select 1
          from public.automation_task_templates earlier
          where earlier.scenario_id = scenario.id
            and coalesce(earlier.enabled, true) = true
            and earlier.trigger_option_id = tmpl.trigger_option_id
            and coalesce(nullif(earlier.launch_phase, ''), 'onEnter') = v_launch_phase
            and (
              earlier.step_order < tmpl.step_order
              or (
                earlier.step_order = tmpl.step_order
                and (
                  earlier.created_at < tmpl.created_at
                  or (
                    earlier.created_at = tmpl.created_at
                    and earlier.id < (tmpl).id
                  )
                )
              )
            )
            and public.automation_conditions_match(
              earlier.launch_conditions,
              new_values,
              old_values
            )
        ) into has_earlier;
        if has_earlier then
          continue;
        end if;

        if v_launch_phase = 'onEnter' then
          select exists (
            select 1
            from public.automation_task_templates be
            where be.scenario_id = scenario.id
              and coalesce(be.enabled, true) = true
              and be.trigger_option_id = tmpl.trigger_option_id
              and coalesce(nullif(be.launch_phase, ''), 'onEnter') = 'beforeEnter'
              and public.automation_conditions_match(
                be.launch_conditions,
                new_values,
                old_values
              )
              and (
                (
                  be.kind not in ('autofill', 'actions')
                  and not exists (
                    select 1
                    from public.automation_tasks done
                    where done.record_id = NEW.id
                      and done.template_id = be.id
                      and done.status = 'completed'
                  )
                )
                or (
                  be.kind in ('autofill', 'actions')
                  and not exists (
                    select 1
                    from public.automation_tasks spawned
                    where spawned.record_id = NEW.id
                      and spawned.template_id = be.id
                      and spawned.status in ('pending', 'returned', 'completed')
                  )
                )
              )
          ) into has_earlier;
          if has_earlier then
            continue;
          end if;
        end if;
      end if;

      if store_on_prev then
        stored_option_id := coalesce(nullif(new_opt_id, ''), new_opt);
      else
        stored_option_id := coalesce(
          nullif(tmpl.trigger_option_id, ''),
          nullif(new_opt_id, ''),
          new_opt
        );
      end if;

      perform public.automation_spawn_template_for_record(
        tmpl,
        proc.id,
        NEW.entity_id,
        NEW.id,
        proc.trigger_field_id,
        stored_option_id,
        new_values,
        old_values,
        actor
      );
    end loop;
  end loop;

  return NEW;
end;
$$;

CREATE OR REPLACE FUNCTION public.automation_ensure_before_enter_prep(p_record_id text, p_to_option_id text)
 RETURNS SETOF automation_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  rec public.entity_records%rowtype;
  proc public.automation_processes%rowtype;
  scenario public.automation_scenarios%rowtype;
  tmpl public.automation_task_templates%rowtype;
  values jsonb;
  old_values jsonb := '{}'::jsonb;
  actor text;
  from_opt text;
  to_opt text;
  spawned_id text;
begin
  if p_record_id is null or btrim(p_record_id) = '' then
    return;
  end if;
  to_opt := nullif(btrim(coalesce(p_to_option_id, '')), '');
  if to_opt is null then
    return;
  end if;

  select * into rec from public.entity_records where id = p_record_id;
  if rec.id is null then
    return;
  end if;

  values := coalesce(rec.field_values, '{}'::jsonb);
  actor := coalesce(auth.uid()::text, null);

  for proc in
    select *
    from public.automation_processes p
    where p.entity_id = rec.entity_id
      and p.enabled = true
      and p.trigger_field_id <> ''
  loop
    from_opt := coalesce(
      (public.automation_field_ids(coalesce(values->>proc.trigger_field_id, '')))[1],
      ''
    );
    if from_opt = '' or from_opt = to_opt then
      continue;
    end if;

    select * into scenario
    from public.automation_scenarios s
    where s.process_id = proc.id
      and s.is_default = false
      and jsonb_typeof(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) = 'array'
      and jsonb_array_length(coalesce(s.entry_conditions->'rules', '[]'::jsonb)) > 0
      and public.automation_conditions_match(s.entry_conditions, values, old_values)
    order by s.priority desc, s.created_at asc
    limit 1;

    if not found then
      select * into scenario
      from public.automation_scenarios s
      where s.process_id = proc.id
        and s.is_default = true
      order by (
          select count(*)::int
          from public.automation_task_templates t
          where t.scenario_id = s.id
            and coalesce(t.enabled, true) = true
        ) desc,
        s.created_at asc
      limit 1;
    end if;

    if not found then
      continue;
    end if;

    if exists (
      select 1
      from public.automation_tasks t
      join public.automation_task_templates tpl on tpl.id = t.template_id
      where t.record_id = rec.id
        and t.process_id = proc.id
        and t.status = 'completed'
        and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'onEnter'
        and (
          tpl.trigger_option_id = to_opt
          or t.trigger_option_id = to_opt
        )
    )
    or (
      exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = rec.id
          and t.process_id = proc.id
          and t.status = 'completed'
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = to_opt
      )
      and not exists (
        select 1
        from public.automation_tasks t
        join public.automation_task_templates tpl on tpl.id = t.template_id
        where t.record_id = rec.id
          and t.process_id = proc.id
          and t.status in ('pending', 'returned', 'completed')
          and coalesce(nullif(tpl.launch_phase, ''), 'onEnter') = 'beforeEnter'
          and tpl.trigger_option_id = to_opt
          and t.trigger_option_id = from_opt
      )
    ) then
      perform public.automation_supersede_stage_tasks(rec.id, proc.id, to_opt);
    end if;

    for tmpl in
      select *
      from public.automation_task_templates t
      where t.scenario_id = scenario.id
        and coalesce(t.enabled, true) = true
        and coalesce(nullif(t.launch_phase, ''), 'onEnter') = 'beforeEnter'
        and t.trigger_option_id = to_opt
        and public.automation_conditions_match(t.launch_conditions, values, old_values)
      order by t.step_order asc, t.created_at asc
    loop
      if exists (
        select 1
        from public.automation_tasks existing
        where existing.record_id = rec.id
          and existing.template_id = (tmpl).id
          and existing.status in ('pending', 'returned', 'completed')
      ) then
        continue;
      end if;

      spawned_id := public.automation_spawn_template_for_record(
        tmpl,
        proc.id,
        rec.entity_id,
        rec.id,
        proc.trigger_field_id,
        from_opt,
        values,
        old_values,
        actor
      );
    end loop;
  end loop;

  return query
  select t.*
  from public.automation_tasks t
  where t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and (
      coalesce(t.config->>'launchPhase', t.config->>'launch_phase', '') = 'beforeEnter'
      or t.trigger_option_id = to_opt
    );
end;
$function$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2) Template data: fill-required is onEnter (ТЗ: stage stays, then step 3).
--    Remove setField that re-writes the same stage and re-triggers spawn.
-- ───────────────────────────────────────────────────────────────────────────

update public.automation_task_templates
set
  launch_phase = 'onEnter',
  outcomes = (
    select coalesce(jsonb_agg(
      case
        when coalesce(o->>'label', '') = 'Готово' then
          jsonb_set(o, '{actions}', '[]'::jsonb, true)
        else o
      end
      order by ord
    ), '[]'::jsonb)
    from jsonb_array_elements(coalesce(outcomes, '[]'::jsonb)) with ordinality as x(o, ord)
  ),
  updated_at = now()
where id = 'atpl-lead-fill-required';

-- Mirror onto open task snapshots so already-spawned tasks behave correctly.
update public.automation_tasks
set
  config = jsonb_set(
    jsonb_set(config, '{launchPhase}', '"onEnter"', true),
    '{outcomes}',
    (
      select coalesce(jsonb_agg(
        case
          when coalesce(o->>'label', '') = 'Готово' then
            jsonb_set(o, '{actions}', '[]'::jsonb, true)
          else o
        end
        order by ord
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(config->'outcomes', '[]'::jsonb)) with ordinality as x(o, ord)
    ),
    true
  ),
  updated_at = now()
where template_id = 'atpl-lead-fill-required'
  and status in ('pending', 'returned');

-- Cancel duplicate open fill-required tasks (keep the oldest per record).
with ranked as (
  select
    id,
    row_number() over (
      partition by record_id
      order by created_at asc, id asc
    ) as rn
  from public.automation_tasks
  where template_id = 'atpl-lead-fill-required'
    and status in ('pending', 'returned')
)
update public.automation_tasks t
set status = 'cancelled', updated_at = now()
from ranked r
where t.id = r.id
  and r.rn > 1;

-- ───────────────────────────────────────────────────────────────────────────
-- 3) Step 4 asks vs ТЗ:
--    required: ведущий отдел, руководитель ведущего отдела, комментарий отделу,
--              вид запроса, стадии проекта, краткое описание объекта ГИПом
--              (+ already-configured optional GIP protocol fields stay)
--    planned dates (старт / выдача док.) — только просмотр для ГИПа (31.07)
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.automation_ensure_related_ask(
  p_visible jsonb,
  p_required_ids jsonb,
  p_ask_id text,
  p_field_id text,
  p_tab_id text,
  p_mark_required boolean default true
) returns jsonb
language plpgsql
immutable
as $$
declare
  visible jsonb := coalesce(p_visible, '[]'::jsonb);
  required jsonb := coalesce(p_required_ids, '[]'::jsonb);
  existing_id text;
begin
  if nullif(btrim(coalesce(p_field_id, '')), '') is null then
    return jsonb_build_object('visible', visible, 'required', required);
  end if;

  select v->>'id'
    into existing_id
  from jsonb_array_elements(visible) v
  where v->>'id' = p_ask_id or v->>'fieldId' = p_field_id
  limit 1;

  if existing_id is null then
    visible := visible || jsonb_build_array(jsonb_build_object(
      'id', p_ask_id,
      'fieldId', p_field_id,
      'linkedTabId', p_tab_id,
      'relationFieldId', ''
    ));
    existing_id := p_ask_id;
  end if;

  if p_mark_required
     and not exists (
       select 1 from jsonb_array_elements_text(required) x where x = existing_id
     )
  then
    required := required || jsonb_build_array(to_jsonb(existing_id));
  end if;

  return jsonb_build_object('visible', visible, 'required', required);
end;
$$;

create or replace function public.automation_strip_related_ask_field(
  p_visible jsonb,
  p_required jsonb,
  p_field_id text
) returns jsonb
language plpgsql
immutable
as $$
declare
  visible jsonb := '[]'::jsonb;
  required jsonb := '[]'::jsonb;
  item jsonb;
  ask_id text;
  drop_ids text[] := array[]::text[];
begin
  for item in select value from jsonb_array_elements(coalesce(p_visible, '[]'::jsonb))
  loop
    if item->>'fieldId' = p_field_id then
      drop_ids := drop_ids || array[item->>'id'];
    else
      visible := visible || jsonb_build_array(item);
    end if;
  end loop;

  for ask_id in
    select x from jsonb_array_elements_text(coalesce(p_required, '[]'::jsonb)) x
  loop
    if not (ask_id = any (drop_ids)) then
      required := required || jsonb_build_array(to_jsonb(ask_id));
    end if;
  end loop;

  return jsonb_build_object('visible', visible, 'required', required);
end;
$$;

create or replace function public.entity_ensure_definition_field(
  p_entity_id text,
  p_field jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  def jsonb;
  fields jsonb;
  field_id text := nullif(btrim(coalesce(p_field->>'id', '')), '');
  idx int;
begin
  if field_id is null then
    return;
  end if;

  select definition into def
  from public.entities
  where id = p_entity_id
  for update;
  if def is null then
    return;
  end if;

  fields := coalesce(def->'fields', '[]'::jsonb);
  select ord - 1
    into idx
  from jsonb_array_elements(fields) with ordinality as t(value, ord)
  where value->>'id' = field_id
  limit 1;

  if idx is null then
    fields := fields || jsonb_build_array(p_field);
  else
    fields := jsonb_set(fields, array[idx::text], fields->idx || p_field, true);
  end if;

  update public.entities
  set definition = jsonb_set(def, '{fields}', fields, true),
      updated_at = now()
  where id = p_entity_id;
end;
$$;

do $$
declare
  proto_entity constant text := 'entity-7ecbb3e8-ec93-4e16-9539-7272ff979839';
  proto_tab constant text := 'tab-2f1f0176-8a95-4622-acb7-c5cc4683e16c';
  lead_dept constant text := 'field-aeaa4a93-6c85-41e7-a1f1-b7305ea66ec6';
  stages constant text := 'field-8411906a-c6a2-49cb-a357-eacced6eb371';
  gip_desc constant text := 'field-114ed87b-6b59-48ed-a175-1220f2d55dc8';
  dept_head constant text := 'field-7e65b215-1dba-4206-b3fb-a3d5c3e4e63a';
  start_date constant text := 'field-eafffa9c-6943-4675-9b2b-ace6c3a0cf22';
  docs_date constant text := 'field-e8969e6d-7ade-4a46-ba75-7720fcc13a46';
  -- Was wrongly required on stand; ТЗ core uses «Вид запроса», not construction type.
  construction_kind constant text := 'field-bdc8be46-c583-417c-acc6-89557053a3bc';
  comment_id text := 'field-proto-dept-comment-seed';
  request_kind_id text := 'field-proto-request-kind-seed';
  tmpl record;
  outcome jsonb;
  access jsonb;
  visible jsonb;
  required jsonb;
  actions jsonb;
  next_outcomes jsonb;
  packed jsonb;
  fname text;
  field_id text;
  f jsonb;
  has_view_start boolean;
  has_view_docs boolean;
begin
  -- Prefer existing protocol fields by TZ name; otherwise seed stable ids.
  for f in
    select value
    from public.entities e,
         lateral jsonb_array_elements(coalesce(e.definition->'fields', '[]'::jsonb)) as t(value)
    where e.id = proto_entity
  loop
    fname := lower(replace(coalesce(f->>'name', ''), 'ё', 'е'));
    field_id := nullif(btrim(coalesce(f->>'id', '')), '');
    if field_id is null then
      continue;
    end if;
    if fname = 'комментарий отделу' or fname like 'комментарий%отдел%' then
      comment_id := field_id;
    elsif fname = 'вид запроса' or fname like 'вид запрос%' then
      request_kind_id := field_id;
    end if;
  end loop;

  perform public.entity_ensure_definition_field(
    proto_entity,
    jsonb_build_object(
      'id', comment_id,
      'name', 'Комментарий отделу',
      'type', 'textarea',
      'hint', '',
      'required', false,
      'tableOrder', 35,
      'showOnCreate', true,
      'showOnRecord', true
    )
  );
  perform public.entity_ensure_definition_field(
    proto_entity,
    jsonb_build_object(
      'id', request_kind_id,
      'name', 'Вид запроса',
      'type', 'text',
      'hint', '',
      'required', false,
      'tableOrder', 36,
      'showOnCreate', true,
      'showOnRecord', true
    )
  );

  select * into tmpl
  from public.automation_task_templates
  where id = 'atpl-lead-choose-lead-dept';
  if not found then
    return;
  end if;

  next_outcomes := '[]'::jsonb;
  for outcome in
    select value from jsonb_array_elements(coalesce(tmpl.outcomes, '[]'::jsonb))
  loop
    access := coalesce(outcome->'fieldAccess', '{}'::jsonb);
    visible := coalesce(access->'relatedVisibleFields', '[]'::jsonb);
    required := coalesce(access->'relatedRequiredIds', '[]'::jsonb);
    actions := coalesce(outcome->'actions', '[]'::jsonb);

    -- Planned dates: GIP sees, does not edit (ТЗ 31.07).
    packed := public.automation_strip_related_ask_field(visible, required, start_date);
    visible := packed->'visible'; required := packed->'required';
    packed := public.automation_strip_related_ask_field(visible, required, docs_date);
    visible := packed->'visible'; required := packed->'required';

    -- Keep «Вид строительства» visible if already configured, but not required.
    packed := public.automation_strip_related_ask_field(visible, required, construction_kind);
    visible := packed->'visible'; required := packed->'required';
    packed := public.automation_ensure_related_ask(
      visible, required, 'arel-proto-construction-kind', construction_kind, proto_tab, false
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-dept', lead_dept, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-dept-head', dept_head, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-dept-comment', comment_id, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-request-kind', request_kind_id, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-stages', stages, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    packed := public.automation_ensure_related_ask(
      visible, required, 'rel-proto-gip-desc', gip_desc, proto_tab, true
    );
    visible := packed->'visible'; required := packed->'required';

    select exists (
      select 1 from jsonb_array_elements(actions) a
      where a->>'kind' = 'viewField'
        and (
          a::text like '%' || start_date || '%'
        )
    ) into has_view_start;
    select exists (
      select 1 from jsonb_array_elements(actions) a
      where a->>'kind' = 'viewField'
        and a::text like '%' || docs_date || '%'
    ) into has_view_docs;

    if not has_view_start then
      actions := actions || jsonb_build_array(jsonb_build_object(
        'id', 'aact-view-proto-start-date',
        'kind', 'viewField',
        'fieldIds', '[]'::jsonb,
        'relatedFields', jsonb_build_array(jsonb_build_object(
          'id', 'rel-proto-start-date-ro',
          'linkedTabId', proto_tab,
          'relationFieldId', '',
          'fieldId', start_date
        ))
      ));
    end if;
    if not has_view_docs then
      actions := actions || jsonb_build_array(jsonb_build_object(
        'id', 'aact-view-proto-docs-date',
        'kind', 'viewField',
        'fieldIds', '[]'::jsonb,
        'relatedFields', jsonb_build_array(jsonb_build_object(
          'id', 'rel-proto-docs-date-ro',
          'linkedTabId', proto_tab,
          'relationFieldId', '',
          'fieldId', docs_date
        ))
      ));
    end if;

    access := jsonb_set(access, '{relatedVisibleFields}', visible, true);
    access := jsonb_set(access, '{relatedRequiredIds}', required, true);
    access := jsonb_set(
      access,
      '{relatedRecordIds}',
      (
        select coalesce(jsonb_agg(v->>'id'), '[]'::jsonb)
        from jsonb_array_elements(visible) v
      ),
      true
    );
    outcome := jsonb_set(outcome, '{fieldAccess}', access, true);
    outcome := jsonb_set(outcome, '{actions}', actions, true);
    next_outcomes := next_outcomes || jsonb_build_array(outcome);
  end loop;

  update public.automation_task_templates
  set outcomes = next_outcomes, updated_at = now()
  where id = 'atpl-lead-choose-lead-dept';

  update public.automation_tasks
  set
    config = jsonb_set(config, '{outcomes}', next_outcomes, true),
    updated_at = now()
  where template_id = 'atpl-lead-choose-lead-dept'
    and status in ('pending', 'returned');
end;
$$;
