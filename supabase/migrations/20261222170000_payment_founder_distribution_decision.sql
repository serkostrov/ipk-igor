-- Move the payment decision into «Утверждение учредителем»:
-- «В оплату», «В распределение», «Отклонить».
-- The separate distribution decision task is no longer spawned, so the
-- founder does not repeat the same choice. Split stays on
-- «Распределение платежей». A straight «В оплату» still creates the
-- registry row. Ids come from settings / names — never hard-coded stands.

create or replace function public.prp_ensure_payment_on_distribution()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_stage_name text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null or NEW.entity_id is distinct from v_request_entity then
    return NEW;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    return NEW;
  end if;

  v_stage_name := public.prp_option_name(
    public.prp_field(v_req_def, v_stage_id),
    public.prp_first_id(NEW.field_values ->> v_stage_id)
  );
  if public.prp_norm(v_stage_name) not in (
    'распределение платежей',
    'в оплате'
  ) then
    return NEW;
  end if;

  perform public.prp_ensure_payment_for_request(NEW.id);
  return NEW;
end;
$$;

do $spawn$
begin
  if to_regclass('public.automation_task_templates') is null
     or to_regclass('public.automation_tasks') is null then
    return;
  end if;

  execute $fn$
    create or replace function public.prp_spawn_split_for_request(p_request_id text)
    returns void
    language plpgsql
    security definer
    set search_path = public
    as $body$
    declare
      v_tmpl public.automation_task_templates%rowtype;
      v_process_id text;
      v_values jsonb;
      v_trigger_field text;
    begin
      if nullif(btrim(p_request_id), '') is null then
        return;
      end if;
      if to_regprocedure(
        'public.automation_spawn_template_for_record(public.automation_task_templates,text,text,text,text,text,jsonb,jsonb,text)'
      ) is null then
        return;
      end if;

      if exists (
        select 1
        from public.automation_tasks t
        where t.record_id = p_request_id
          and t.template_id = 'atpl-prp-distribution-split'
          and t.status in ('pending', 'returned')
      ) then
        return;
      end if;

      select * into v_tmpl
      from public.automation_task_templates
      where id = 'atpl-prp-distribution-split'
        and coalesce(enabled, true) = true;
      if v_tmpl.id is null then
        return;
      end if;

      select p.id, p.trigger_field_id
      into v_process_id, v_trigger_field
      from public.automation_processes p
      join public.automation_scenarios s on s.id = v_tmpl.scenario_id
      where p.id = s.process_id
      limit 1;
      if v_process_id is null then
        return;
      end if;

      select coalesce(field_values, '{}'::jsonb)
      into v_values
      from public.entity_records
      where id = p_request_id;

      perform public.automation_spawn_template_for_record(
        v_tmpl,
        v_process_id,
        public.prp_find_request_entity(),
        p_request_id,
        coalesce(v_trigger_field, ''),
        coalesce(nullif(v_tmpl.trigger_option_id, ''), ''),
        coalesce(v_values, '{}'::jsonb),
        coalesce(v_values, '{}'::jsonb),
        null
      );
    end;
    $body$;
  $fn$;

  execute 'revoke all on function public.prp_spawn_split_for_request(text) from public';

  execute $fn$
    create or replace function public.prp_spawn_split_after_distribution_decision()
    returns trigger
    language plpgsql
    security definer
    set search_path = public
    as $body$
    declare
      v_request_entity text;
      v_req_def jsonb;
      v_stage_id text;
      v_trigger_name text;
      v_outcome_label text;
    begin
      if tg_op <> 'UPDATE' then
        return NEW;
      end if;
      if NEW.status is distinct from 'completed' then
        return NEW;
      end if;
      if OLD.status is not distinct from 'completed' then
        return NEW;
      end if;

      v_request_entity := public.prp_find_request_entity();
      if v_request_entity is null or NEW.entity_id is distinct from v_request_entity then
        return NEW;
      end if;

      select definition into v_req_def
      from public.entities
      where id = v_request_entity;
      v_stage_id := public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list']);
      if v_stage_id is null then
        return NEW;
      end if;

      select public.prp_option_name(
        public.prp_field(v_req_def, v_stage_id),
        t.trigger_option_id
      )
      into v_trigger_name
      from public.automation_task_templates t
      where t.id = NEW.template_id;

      if public.prp_norm(v_trigger_name) is distinct from 'утверждение учредителем' then
        return NEW;
      end if;

      select o ->> 'label'
      into v_outcome_label
      from public.automation_task_templates t
      cross join lateral jsonb_array_elements(coalesce(t.outcomes, '[]'::jsonb)) o
      where t.id = NEW.template_id
        and o ->> 'id' = NEW.outcome_id
      limit 1;

      if public.prp_norm(v_outcome_label) is distinct from 'в распределение'
         and NEW.outcome_id is distinct from 'aout-prp-founder-to-split' then
        return NEW;
      end if;

      perform public.prp_spawn_split_for_request(NEW.record_id);
      return NEW;
    end;
    $body$;
  $fn$;

  execute 'drop trigger if exists trg_prp_spawn_split_after_distribution_decision on public.automation_tasks';
  execute $trg$
    create trigger trg_prp_spawn_split_after_distribution_decision
      after update of status, outcome_id on public.automation_tasks
      for each row
      execute function public.prp_spawn_split_after_distribution_decision()
  $trg$;
end;
$spawn$;

do $backfill$
declare
  v_request_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_stage_id text;
  v_stage_field jsonb;
  v_id text;
begin
  v_request_entity := public.prp_find_request_entity();
  if v_request_entity is null then
    return;
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition into v_req_def from public.entities where id = v_request_entity;
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    return;
  end if;

  v_stage_field := public.prp_field(v_req_def, v_stage_id);
  for v_id in
    select r.id
    from public.entity_records r
    where r.entity_id = v_request_entity
      and public.prp_norm(
        public.prp_option_name(
          v_stage_field,
          public.prp_first_id(r.field_values ->> v_stage_id)
        )
      ) in ('распределение платежей', 'в оплате')
  loop
    perform public.prp_ensure_payment_for_request(v_id);
  end loop;
end;
$backfill$;

do $automation$
declare
  v_request_id text;
  v_req_def jsonb;
  v_cfg jsonb;
  v_stage_id text;
  v_stage jsonb;
  v_opt_dist text;
  v_opt_pay text;
  v_opt_draft text;
  v_founder record;
  v_outcomes jsonb;
  v_outcome jsonb;
  v_reject jsonb;
  v_pay_outcome jsonb;
  v_split_outcome jsonb;
  v_empty jsonb;
  v_id text;
begin
  if to_regclass('public.automation_task_templates') is null then
    raise notice 'founder distribution decision: automation tables missing, skipped';
    return;
  end if;

  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'founder distribution decision: request entity not found, skipped';
    return;
  end if;

  select definition into v_req_def from public.entities where id = v_request_id;
  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  v_stage_id := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  if v_stage_id is null then
    raise notice 'founder distribution decision: stage field missing, skipped';
    return;
  end if;

  v_stage := public.prp_field(v_req_def, v_stage_id);
  select opt ->> 'id' into v_opt_dist
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  select opt ->> 'id' into v_opt_pay
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в оплате'
  limit 1;
  select opt ->> 'id' into v_opt_draft
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'черновик'
  limit 1;

  if v_opt_dist is null or v_opt_pay is null then
    raise notice 'founder distribution decision: destination stages missing, skipped';
    return;
  end if;

  v_empty := public.prp_empty_field_access();
  v_pay_outcome := jsonb_build_object(
    'id', 'aout-prp-founder-to-pay',
    'label', 'В оплату',
    'color', '#84cc16',
    'isReturn', false,
    'buttonMode', 'auto',
    'keepFilledData', true,
    'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'fieldAccess', v_empty,
    'actions', jsonb_build_array(
      jsonb_build_object(
        'id', 'aact-prp-founder-set-pay',
        'kind', 'setField',
        'fieldId', v_stage_id,
        'value', v_opt_pay
      )
    )
  );
  v_split_outcome := jsonb_build_object(
    'id', 'aout-prp-founder-to-split',
    'label', 'В распределение',
    'color', '#a855f7',
    'isReturn', false,
    'buttonMode', 'auto',
    'keepFilledData', true,
    'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
    'fieldAccess', v_empty,
    'actions', jsonb_build_array(
      jsonb_build_object(
        'id', 'aact-prp-founder-set-split',
        'kind', 'setField',
        'fieldId', v_stage_id,
        'value', v_opt_dist
      )
    )
  );

  for v_founder in
    select t.*
    from public.automation_task_templates t
    join public.automation_scenarios s on s.id = t.scenario_id
    join public.automation_processes p on p.id = s.process_id
    where p.entity_id = v_request_id
      and public.prp_norm(
        public.prp_option_name(v_stage, t.trigger_option_id)
      ) = 'утверждение учредителем'
  loop
    v_reject := null;
    for v_outcome in
      select value from jsonb_array_elements(coalesce(v_founder.outcomes, '[]'::jsonb))
    loop
      if coalesce((v_outcome ->> 'isReturn')::boolean, false)
         or public.prp_norm(v_outcome ->> 'label') in (
           'отклонить',
           'отклонено',
           'отклонена'
         ) then
        v_reject := v_outcome;
        exit;
      end if;
    end loop;

    if v_reject is null then
      v_reject := jsonb_build_object(
        'id', 'aout-prp-founder-reject',
        'color', '#ef4444',
        'isReturn', true,
        'buttonMode', 'auto',
        'keepFilledData', true,
        'conditions', jsonb_build_object('match', 'all', 'rules', '[]'::jsonb, 'version', 1),
        'fieldAccess', v_empty,
        'actions', '[]'::jsonb
      );
    end if;

    v_reject := v_reject || jsonb_build_object('label', 'Отклонить', 'isReturn', true);
    if v_opt_draft is not null then
      v_reject := jsonb_set(
        v_reject,
        '{actions}',
        jsonb_build_array(
          jsonb_build_object(
            'id', coalesce(
              nullif(v_reject #>> '{actions,0,id}', ''),
              'aact-prp-founder-reject'
            ),
            'kind', 'setField',
            'fieldId', v_stage_id,
            'value', v_opt_draft
          )
        )
      );
    end if;

    v_outcomes := jsonb_build_array(v_pay_outcome, v_split_outcome, v_reject);

    update public.automation_task_templates
    set
      outcomes = v_outcomes,
      description = 'Утвердите заявку: сразу в оплату, в распределение или отклоните.',
      updated_at = now()
    where id = v_founder.id;
  end loop;

  update public.automation_task_templates
  set
    enabled = false,
    description = 'Решение перенесено в «Утверждение учредителем».',
    updated_at = now()
  where id = 'atpl-prp-distribution-decision';

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set
      config = jsonb_set(
        coalesce(t.config, '{}'::jsonb),
        '{outcomes}',
        tpl.outcomes
      ) || jsonb_build_object('description', coalesce(tpl.description, '')),
      updated_at = now()
    from public.automation_task_templates tpl
    join public.automation_scenarios s on s.id = tpl.scenario_id
    join public.automation_processes p on p.id = s.process_id
    where t.template_id = tpl.id
      and p.entity_id = v_request_id
      and public.prp_norm(
        public.prp_option_name(v_stage, tpl.trigger_option_id)
      ) = 'утверждение учредителем'
      and t.status in ('pending', 'returned');

    update public.automation_tasks
    set status = 'cancelled', updated_at = now()
    where template_id = 'atpl-prp-distribution-decision'
      and status in ('pending', 'returned');

    for v_id in
      select r.id
      from public.entity_records r
      where r.entity_id = v_request_id
        and public.prp_first_id(r.field_values ->> v_stage_id) = v_opt_dist
    loop
      perform public.prp_spawn_split_for_request(v_id);
    end loop;
  end if;
end;
$automation$;
