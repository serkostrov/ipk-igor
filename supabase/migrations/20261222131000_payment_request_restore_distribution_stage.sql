-- Restore «Распределение платежей» if a later entity save dropped the option
-- while the decision template still triggers on it.

do $restore$
declare
  v_request_id text;
  v_req_def jsonb;
  v_before jsonb;
  v_stage_id text;
  v_stage jsonb;
  v_opt_dist text;
begin
  v_request_id := public.prp_find_request_entity();
  if v_request_id is null then
    raise notice 'restore distribution stage: request entity not found, skipped';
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
    return;
  end if;

  v_stage := public.prp_field(v_req_def, v_stage_id);
  select opt ->> 'id'
  into v_opt_dist
  from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
  where public.prp_norm(opt ->> 'name') = 'распределение платежей'
  limit 1;

  if v_opt_dist is null then
    -- Keep the id already used by the founder «Согласовано» transition
    -- and the distribution decision template when it still exists in tasks.
    v_opt_dist := coalesce(
      (
        select t.trigger_option_id
        from public.automation_task_templates t
        where t.id = 'atpl-prp-distribution-decision'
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
  end if;

  -- «В распределении» must stay present for the split task trigger.
  v_stage := public.prp_field(v_req_def, v_stage_id);
  if not exists (
    select 1
    from jsonb_array_elements(coalesce(v_stage -> 'listOptions', '[]'::jsonb)) opt
    where public.prp_norm(opt ->> 'name') = 'в распределении'
       or opt ->> 'id' = 'list-prp-payment-in-distribution'
  ) then
    v_stage := public.prp_ensure_list_option(
      v_stage,
      'list-prp-payment-in-distribution',
      'В распределении',
      '#c084fc',
      'Распределение платежей'
    );
    v_req_def := public.prp_replace_fields(v_req_def, v_stage_id, v_stage);
  end if;

  if v_req_def is distinct from v_before then
    perform public.prp_publish(
      v_request_id,
      v_req_def,
      'Заявка на оплату — восстановлена стадия «Распределение платежей»'
    );
  end if;
end;
$restore$;
