-- Collapse payment-request distribution to a single stage «Распределение платежей».
-- «В распределение» stays on that stage, creates the registry row, and spawns
-- the split task. Split no longer auto-starts on stage enter.
-- Ids are resolved from contract_payment_settings / names — never hard-coded stands.

create or replace function public.prp_request_allows_payment(p_name text)
returns boolean
language sql
immutable
as $$
  select public.prp_norm(p_name) in (
    'распределение платежей',
    'в оплате',
    'оплачено'
  );
$$;

create or replace function public.prp_split_payment_request_part(
  p_request_id text,
  p_split_amount numeric,
  p_payment_date text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request_entity text;
  v_payment_entity text;
  v_cfg jsonb;
  v_req_def jsonb;
  v_pay_def jsonb;
  v_req_stage text;
  v_req_net text;
  v_req_date text;
  v_req_number text;
  v_req_source text;
  v_pay_link text;
  v_pay_net text;
  v_pay_date text;
  v_pay_name text;
  v_pay_source text;
  v_dist text;
  v_in_pay text;
  v_stage_field jsonb;
  v_r0 public.entity_records%rowtype;
  v_p0 public.entity_records%rowtype;
  v_r0_amount numeric;
  v_p0_amount numeric;
  v_split numeric;
  v_remain numeric;
  v_r1_id text;
  v_p1_id text;
  v_r1_values jsonb := '{}'::jsonb;
  v_p1_values jsonb := '{}'::jsonb;
  v_field jsonb;
  v_type text;
  v_fid text;
  v_published int;
  v_title text;
  v_date text;
begin
  if nullif(btrim(p_request_id), '') is null then
    raise exception 'Не указана заявка на оплату';
  end if;

  v_split := round(coalesce(p_split_amount, 0), 2);
  if v_split is null or v_split <= 0 then
    raise exception 'Сумма отделения должна быть больше 0';
  end if;

  v_request_entity := public.prp_find_request_entity();
  v_payment_entity := public.prp_find_payment_entity(v_request_entity);
  if v_request_entity is null or v_payment_entity is null then
    raise exception 'Сущности заявки/реестра платежей не найдены';
  end if;

  select value into v_cfg from public.app_documents where key = 'contract_payment_settings';
  select definition, published_version
  into v_req_def, v_published
  from public.entities
  where id = v_request_entity;
  select definition into v_pay_def from public.entities where id = v_payment_entity;

  v_req_stage := coalesce(
    nullif(btrim(v_cfg #>> '{request,stage}'), ''),
    public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list'])
  );
  v_req_net := coalesce(
    nullif(btrim(v_cfg #>> '{request,net}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Сумма платежа (без НДС)', 'Сумма полатежа (без НДС)', 'Сумма без НДС'],
      array['number', 'formula', 'text']
    )
  );
  v_req_date := coalesce(
    nullif(btrim(v_cfg #>> '{request,date}'), ''),
    public.prp_field_id(
      v_req_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_req_number := coalesce(
    (
      select f ->> 'id'
      from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb)) f
      where f ->> 'systemKey' = 'recordNumber'
      limit 1
    ),
    public.prp_field_id(v_req_def, array['Номер'], array['text'])
  );
  v_req_source := public.prp_field_id(
    v_req_def,
    array['Исходная заявка'],
    array['relation']
  );

  v_pay_link := coalesce(
    nullif(btrim(v_cfg #>> '{payment,requestLink}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Заявка на оплату', 'Заявки на оплату'],
      array['relation']
    )
  );
  v_pay_net := coalesce(
    nullif(btrim(v_cfg #>> '{payment,net}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Сумма платежа (без НДС)', 'Сумма без НДС'],
      array['number']
    )
  );
  v_pay_date := coalesce(
    nullif(btrim(v_cfg #>> '{payment,date}'), ''),
    public.prp_field_id(
      v_pay_def,
      array['Согласованная плановая дата', 'Плановая дата'],
      array['datetime']
    )
  );
  v_pay_name := public.prp_field_id(v_pay_def, array['Название'], array['text']);
  v_pay_source := public.prp_field_id(
    v_pay_def,
    array['Исходная запись реестра'],
    array['relation']
  );

  if v_req_stage is null or v_req_net is null or v_pay_link is null or v_pay_net is null then
    raise exception 'Не настроены поля стадии/суммы заявки или реестра';
  end if;

  v_stage_field := public.prp_field(v_req_def, v_req_stage);
  select opt ->> 'id'
  into v_dist
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  select opt ->> 'id'
  into v_in_pay
  from jsonb_array_elements(coalesce(v_stage_field -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в оплате'
  limit 1;

  if v_dist is null or v_in_pay is null then
    raise exception 'Стадии «Распределение платежей» / «В оплате» не найдены';
  end if;

  select * into v_r0
  from public.entity_records
  where id = p_request_id and entity_id = v_request_entity
  for update;
  if not found then
    raise exception 'Заявка на оплату не найдена';
  end if;

  if public.prp_first_id(v_r0.field_values ->> v_req_stage) is distinct from v_dist then
    raise exception 'Отделять сумму можно только на стадии «Распределение платежей»';
  end if;

  v_r0_amount := coalesce(public.prp_amount(v_r0.field_values ->> v_req_net), 0);
  if v_split >= v_r0_amount then
    raise exception 'Отделяемая сумма должна быть меньше остатка (для всего остатка нажмите «Остаток в оплату»)';
  end if;
  v_remain := round(v_r0_amount - v_split, 2);

  select * into v_p0
  from public.entity_records
  where id = public.prp_find_payment_for_request(p_request_id)
  for update;
  if not found then
    raise exception 'У заявки нет записи реестра платежей — сначала отправьте её в распределение';
  end if;

  v_p0_amount := coalesce(public.prp_amount(v_p0.field_values ->> v_pay_net), 0);
  if abs(v_p0_amount - v_r0_amount) > 0.001 then
    raise exception 'Сумма реестра не совпадает с суммой заявки — исправьте данные перед дроблением';
  end if;

  for v_field in
    select value from jsonb_array_elements(coalesce(v_req_def -> 'fields', '[]'::jsonb))
  loop
    v_fid := v_field ->> 'id';
    v_type := v_field ->> 'type';
    if v_fid is null then
      continue;
    end if;
    if v_fid in (v_req_stage, v_req_net, v_req_number, coalesce(v_req_source, '')) then
      continue;
    end if;
    if v_type in ('formula', 'rollup', 'lookup') then
      continue;
    end if;
    if v_r0.field_values ? v_fid then
      v_r1_values := v_r1_values || jsonb_build_object(v_fid, v_r0.field_values -> v_fid);
    end if;
  end loop;

  v_r1_values := v_r1_values
    || jsonb_build_object(v_req_stage, v_in_pay)
    || jsonb_build_object(v_req_net, to_jsonb(v_split::text));
  if v_req_source is not null then
    v_r1_values := v_r1_values || jsonb_build_object(v_req_source, p_request_id);
  end if;
  if v_req_date is not null then
    v_date := nullif(btrim(coalesce(p_payment_date, v_r0.field_values ->> v_req_date)), '');
    if v_date is not null then
      v_r1_values := v_r1_values || jsonb_build_object(v_req_date, v_date);
    end if;
  end if;

  v_r1_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by
  ) values (
    v_r1_id,
    v_request_entity,
    v_r1_values,
    coalesce(v_published, v_r0.schema_version, 1),
    v_r0.created_by
  );

  v_title := coalesce(
    nullif(btrim(v_r1_values ->> public.prp_field_id(v_req_def, array['Название'], array['text'])), ''),
    nullif(btrim(v_r0.field_values ->> public.prp_field_id(v_req_def, array['Название'], array['text'])), ''),
    'Оплата'
  );

  v_p1_values := jsonb_build_object(
    v_pay_link, v_r1_id,
    v_pay_net, v_split::text
  );
  if v_pay_name is not null then
    v_p1_values := v_p1_values || jsonb_build_object(v_pay_name, v_title);
  end if;
  if v_pay_date is not null and v_req_date is not null
     and nullif(btrim(v_r1_values ->> v_req_date), '') is not null then
    v_p1_values := v_p1_values || jsonb_build_object(
      v_pay_date, v_r1_values ->> v_req_date
    );
  end if;
  if v_pay_source is not null then
    v_p1_values := v_p1_values || jsonb_build_object(v_pay_source, v_p0.id);
  end if;

  v_p1_id := 'record-' || gen_random_uuid()::text;
  insert into public.entity_records (
    id, entity_id, field_values, schema_version, created_by
  ) values (
    v_p1_id,
    v_payment_entity,
    v_p1_values,
    coalesce(
      (select published_version from public.entities where id = v_payment_entity),
      v_p0.schema_version,
      1
    ),
    v_p0.created_by
  );

  update public.entity_records
  set
    field_values = field_values || jsonb_build_object(v_pay_net, v_remain::text),
    updated_at = now()
  where id = v_p0.id;

  update public.entity_records
  set
    field_values = field_values || jsonb_build_object(v_req_net, v_remain::text),
    updated_at = now()
  where id = v_r0.id;

  return jsonb_build_object(
    'requestId', p_request_id,
    'newRequestId', v_r1_id,
    'newPaymentId', v_p1_id,
    'splitAmount', v_split,
    'remainder', v_remain,
    'paymentId', v_p0.id
  );
end;
$$;

revoke all on function public.prp_split_payment_request_part(text, numeric, text) from public;
do $grants$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.prp_split_payment_request_part(text, numeric, text)
      to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.prp_split_payment_request_part(text, numeric, text)
      to service_role;
  end if;
end;
$grants$;

-- spawnTasks is not executed by complete_automation_task; spawn the split
-- template when the founder chooses «В распределение» and the record stays.
do $spawn$
begin
  if to_regclass('public.automation_task_templates') is null
     or to_regclass('public.automation_tasks') is null then
    return;
  end if;

  execute $fn$
    create or replace function public.prp_spawn_split_after_distribution_decision()
    returns trigger
    language plpgsql
    security definer
    set search_path = public
    as $body$
    declare
      v_tmpl public.automation_task_templates%rowtype;
      v_values jsonb;
    begin
      if tg_op <> 'UPDATE' then
        return NEW;
      end if;
      if NEW.template_id is distinct from 'atpl-prp-distribution-decision' then
        return NEW;
      end if;
      if NEW.status is distinct from 'completed' then
        return NEW;
      end if;
      if OLD.status is not distinct from 'completed' then
        return NEW;
      end if;
      if NEW.outcome_id is distinct from 'aout-prp-dist-to-split' then
        return NEW;
      end if;
      if to_regprocedure(
        'public.automation_spawn_template_for_record(public.automation_task_templates,text,text,text,text,text,jsonb,jsonb,text)'
      ) is null then
        return NEW;
      end if;

      select * into v_tmpl
      from public.automation_task_templates
      where id = 'atpl-prp-distribution-split';
      if v_tmpl.id is null then
        return NEW;
      end if;

      select coalesce(field_values, '{}'::jsonb)
      into v_values
      from public.entity_records
      where id = NEW.record_id;

      perform public.automation_spawn_template_for_record(
        v_tmpl,
        NEW.process_id,
        NEW.entity_id,
        NEW.record_id,
        NEW.trigger_field_id,
        coalesce(nullif(v_tmpl.trigger_option_id, ''), NEW.trigger_option_id),
        coalesce(v_values, '{}'::jsonb),
        coalesce(v_values, '{}'::jsonb),
        NEW.assignee_user_id
      );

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

do $migration$
declare
  v_request_id text;
  v_req_def jsonb;
  v_before jsonb;
  v_stage_id text;
  v_stage jsonb;
  v_opt_dist text;
  v_opt_in_dist text;
  v_options jsonb;
  v_item jsonb;
  v_out jsonb;
  v_decision_id constant text := 'atpl-prp-distribution-decision';
  v_split_id constant text := 'atpl-prp-distribution-split';
  v_outcomes jsonb;
  v_outcome jsonb;
  v_new_outcomes jsonb;
  v_actions jsonb;
  v_action jsonb;
  v_new_actions jsonb;
  v_never jsonb;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'single distribution stage: request entity not found, skipped';
    return;
  end if;

  select definition into v_req_def
  from public.entities
  where id = v_request_id
  for update;
  if v_req_def is null then
    return;
  end if;
  v_before := v_req_def;

  v_stage_id := public.prp_field_id(v_req_def, array['Стадия', 'Статус'], array['list']);
  if v_stage_id is null then
    raise notice 'single distribution stage: stage field missing, skipped';
    return;
  end if;

  v_stage := public.prp_field(v_req_def, v_stage_id);
  select opt ->> 'id' into v_opt_dist
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;
  if v_opt_dist is null then
    v_opt_dist := coalesce(
      (
        select t.trigger_option_id
        from public.automation_task_templates t
        where t.id = v_decision_id
          and nullif(btrim(t.trigger_option_id), '') is not null
        limit 1
      ),
      'list-prp-payment-distribution'
    );
    v_stage := public.prp_ensure_list_option(
      v_stage,
      v_opt_dist,
      'Распределение платежей',
      '#a855f7',
      'Утверждение учредителем'
    );
    v_req_def := public.prp_replace_fields(v_req_def, v_stage_id, v_stage);
    v_stage := public.prp_field(v_req_def, v_stage_id);
    select opt ->> 'id' into v_opt_dist
    from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
    where public.prp_norm(opt ->> 'name') = 'распределение платежей'
    limit 1;
  end if;

  select opt ->> 'id' into v_opt_in_dist
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'в распределении'
     or opt ->> 'id' = 'list-prp-payment-in-distribution'
  limit 1;

  -- Keep split off stage-enter: both templates share «Распределение платежей».
  v_never := jsonb_build_object(
    'version', 1,
    'match', 'all',
    'rules', jsonb_build_array(
      jsonb_build_object(
        'kind', 'rule',
        'id', 'ac-prp-split-manual-only',
        'fieldId', v_stage_id,
        'operator', 'equals',
        'value', '__prp_split_manual_only__'
      )
    )
  );

  if to_regclass('public.automation_task_templates') is not null then
    select outcomes into v_outcomes
    from public.automation_task_templates
    where id = v_decision_id;
    if v_outcomes is not null then
      v_new_outcomes := '[]'::jsonb;
      for v_outcome in select value from jsonb_array_elements(v_outcomes)
      loop
        if v_outcome ->> 'id' = 'aout-prp-dist-to-split'
           or public.prp_norm(v_outcome ->> 'label') = 'в распределение' then
          v_new_actions := '[]'::jsonb;
          for v_action in
            select value from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb))
          loop
            if v_action ->> 'kind' = 'setField'
               and coalesce(v_action ->> 'fieldId', v_action ->> 'field_id') = v_stage_id then
              continue;
            end if;
            v_new_actions := v_new_actions || jsonb_build_array(v_action);
          end loop;
          v_outcome := jsonb_set(v_outcome, '{actions}', v_new_actions);
        end if;
        v_new_outcomes := v_new_outcomes || jsonb_build_array(v_outcome);
      end loop;

      update public.automation_task_templates
      set outcomes = v_new_outcomes, updated_at = now()
      where id = v_decision_id;
    end if;

    update public.automation_task_templates
    set
      trigger_option_id = v_opt_dist,
      step_order = 1,
      launch_conditions = v_never,
      description = 'Отделите части в оплату, затем отправьте остаток.',
      updated_at = now()
    where id = v_split_id;
  end if;

  if to_regclass('public.automation_tasks') is not null then
    update public.automation_tasks t
    set
      trigger_option_id = v_opt_dist,
      updated_at = now()
    where t.status in ('pending', 'returned')
      and (
        t.template_id = v_split_id
        or t.trigger_option_id = coalesce(v_opt_in_dist, 'list-prp-payment-in-distribution')
        or t.trigger_option_id = 'list-prp-payment-in-distribution'
      );

    if to_regclass('public.automation_task_templates') is not null then
      update public.automation_tasks t
      set
        config = jsonb_build_object(
          'id', tpl.id,
          'sla', tpl.sla,
          'kind', tpl.kind,
          'name', tpl.name,
          'actions', coalesce(tpl.actions, '[]'::jsonb),
          'enabled', coalesce(tpl.enabled, true),
          'assignee', tpl.assignee,
          'outcomes', tpl.outcomes,
          'watchers', coalesce(tpl.watchers, '[]'::jsonb),
          'materials', coalesce(tpl.materials, '[]'::jsonb),
          'stepOrder', tpl.step_order,
          'isBlocking', tpl.is_blocking,
          'scenarioId', tpl.scenario_id,
          'description', coalesce(tpl.description, ''),
          'fieldAccess', coalesce(tpl.field_access, '{}'::jsonb),
          'launchPhase', tpl.launch_phase,
          'nameTemplate', tpl.name_template,
          'triggerOptionId', tpl.trigger_option_id,
          'launchConditions', tpl.launch_conditions,
          'viewFieldsPlacement', tpl.view_fields_placement
        ),
        trigger_option_id = tpl.trigger_option_id,
        step_order = tpl.step_order,
        updated_at = now()
      from public.automation_task_templates tpl
      where t.template_id = tpl.id
        and tpl.id in (v_decision_id, v_split_id)
        and t.status in ('pending', 'returned');
    end if;
  end if;

  if v_opt_in_dist is not null then
    update public.entity_records
    set
      field_values = jsonb_set(
        coalesce(field_values, '{}'::jsonb),
        array[v_stage_id],
        to_jsonb(v_opt_dist),
        true
      ),
      updated_at = now()
    where entity_id = v_request_id
      and public.prp_first_id(field_values ->> v_stage_id) = v_opt_in_dist;
  end if;

  v_stage := public.prp_field(v_req_def, v_stage_id);
  v_options := coalesce(v_stage -> 'listOptions', '[]'::jsonb);
  v_out := '[]'::jsonb;
  for v_item in select value from jsonb_array_elements(v_options)
  loop
    if public.prp_norm(v_item ->> 'name') = 'в распределении'
       or v_item ->> 'id' = 'list-prp-payment-in-distribution'
       or (v_opt_in_dist is not null and v_item ->> 'id' = v_opt_in_dist) then
      continue;
    end if;
    v_out := v_out || jsonb_build_array(v_item);
  end loop;
  v_stage := jsonb_set(v_stage, '{listOptions}', v_out);
  v_req_def := public.prp_replace_fields(v_req_def, v_stage_id, v_stage);

  if v_req_def is distinct from v_before then
    perform public.prp_publish(
      v_request_id,
      v_req_def,
      'Заявка на оплату — одна стадия «Распределение платежей»'
    );
  end if;
end;
$migration$;
