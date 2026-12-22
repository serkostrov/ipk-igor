-- Schedule dictionaries from TZ §5.3: document types, kits, stage templates.
-- Existing duration/lag settings are preserved. No stand-specific entity UUIDs.

create or replace function public.schedule_default_document_types()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_array(
    jsonb_build_object('code', 'ППО', 'name', 'ППО', 'aliases', jsonb_build_array('ППО')),
    jsonb_build_object('code', 'ОТР', 'name', 'ОТР', 'aliases', jsonb_build_array('ОТР')),
    jsonb_build_object('code', 'РД', 'name', 'РД', 'aliases', jsonb_build_array('РД')),
    jsonb_build_object('code', 'ПД', 'name', 'ПД', 'aliases', jsonb_build_array('ПД')),
    jsonb_build_object('code', 'ПССР', 'name', 'ПССР', 'aliases', jsonb_build_array('ПССР')),
    jsonb_build_object('code', 'Задание', 'name', 'Задание', 'aliases', jsonb_build_array('Задание')),
    jsonb_build_object('code', 'НК', 'name', 'НК', 'aliases', jsonb_build_array('НК')),
    jsonb_build_object('code', 'Согласование', 'name', 'Согласование', 'aliases', jsonb_build_array('Согласование')),
    jsonb_build_object('code', 'Изыскания', 'name', 'Изыскания', 'aliases', jsonb_build_array('Изыскания')),
    jsonb_build_object('code', 'Экспертиза', 'name', 'Экспертиза', 'aliases', jsonb_build_array('Экспертиза')),
    jsonb_build_object('code', 'Прочее', 'name', 'Прочее', 'aliases', jsonb_build_array('Прочее'))
  );
$$;

create or replace function public.schedule_default_kits()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_array(
    jsonb_build_object('code', 'СИД', 'name', 'СИД'),
    jsonb_build_object('code', 'ПЗ', 'name', 'ПЗ'),
    jsonb_build_object('code', 'ОСК', 'name', 'ОСК'),
    jsonb_build_object('code', 'ИИ', 'name', 'ИИ'),
    jsonb_build_object('code', 'ТХ', 'name', 'ТХ'),
    jsonb_build_object('code', 'ТР', 'name', 'ТР'),
    jsonb_build_object('code', 'ТК', 'name', 'ТК'),
    jsonb_build_object('code', 'ТИ', 'name', 'ТИ'),
    jsonb_build_object('code', 'АТХ', 'name', 'АТХ'),
    jsonb_build_object('code', 'ИОС', 'name', 'ИОС'),
    jsonb_build_object('code', 'АК', 'name', 'АК'),
    jsonb_build_object('code', 'АОВ', 'name', 'АОВ'),
    jsonb_build_object('code', 'АПТ', 'name', 'АПТ'),
    jsonb_build_object('code', 'ПС', 'name', 'ПС'),
    jsonb_build_object('code', 'СС', 'name', 'СС'),
    jsonb_build_object('code', 'ГГС', 'name', 'ГГС'),
    jsonb_build_object('code', 'СКС', 'name', 'СКС'),
    jsonb_build_object('code', 'НСС', 'name', 'НСС'),
    jsonb_build_object('code', 'СКУД', 'name', 'СКУД'),
    jsonb_build_object('code', 'СВН', 'name', 'СВН'),
    jsonb_build_object('code', 'ОС', 'name', 'ОС'),
    jsonb_build_object('code', 'МПБ', 'name', 'МПБ'),
    jsonb_build_object('code', 'ЭМ', 'name', 'ЭМ'),
    jsonb_build_object('code', 'ЭН', 'name', 'ЭН'),
    jsonb_build_object('code', 'ЭС', 'name', 'ЭС'),
    jsonb_build_object('code', 'ЭО', 'name', 'ЭО'),
    jsonb_build_object('code', 'ЭГ', 'name', 'ЭГ'),
    jsonb_build_object('code', 'АР', 'name', 'АР'),
    jsonb_build_object('code', 'КЖ', 'name', 'КЖ'),
    jsonb_build_object('code', 'КМ', 'name', 'КМ'),
    jsonb_build_object('code', 'АС', 'name', 'АС'),
    jsonb_build_object('code', 'КР', 'name', 'КР'),
    jsonb_build_object('code', 'НК', 'name', 'НК'),
    jsonb_build_object('code', 'ВК', 'name', 'ВК'),
    jsonb_build_object('code', 'НВК', 'name', 'НВК'),
    jsonb_build_object('code', 'ПТ', 'name', 'ПТ'),
    jsonb_build_object('code', 'ОВ', 'name', 'ОВ'),
    jsonb_build_object('code', 'ТС', 'name', 'ТС'),
    jsonb_build_object('code', 'ГП', 'name', 'ГП'),
    jsonb_build_object('code', 'ПЗУ', 'name', 'ПЗУ'),
    jsonb_build_object('code', 'СД', 'name', 'СД')
  );
$$;

create or replace function public.schedule_default_stage_templates()
returns jsonb
language sql
immutable
as $$
  select jsonb_build_array(
    jsonb_build_object(
      'code', 'rd',
      'name', 'РД-шаблон',
      'kind', 'document',
      'steps', jsonb_build_array(
        jsonb_build_object('code', 'id_request', 'name', 'Запрос ИД', 'taskTypes', jsonb_build_array('organizational'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('запрос')),
        jsonb_build_object('code', 'ppo', 'name', 'ППО', 'taskTypes', '[]'::jsonb, 'documentTypes', jsonb_build_array('ППО'), 'namePatterns', jsonb_build_array('ппо')),
        jsonb_build_object('code', 'otr', 'name', 'ОТР', 'taskTypes', '[]'::jsonb, 'documentTypes', jsonb_build_array('ОТР'), 'namePatterns', '[]'::jsonb),
        jsonb_build_object('code', 'rd', 'name', 'РД', 'taskTypes', jsonb_build_array('documentation'), 'documentTypes', jsonb_build_array('РД'), 'namePatterns', '[]'::jsonb),
        jsonb_build_object('code', 'nk', 'name', 'НК', 'taskTypes', jsonb_build_array('normocontrol'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('нормоконтроль')),
        jsonb_build_object('code', 'remarks', 'name', 'Отработка замечаний', 'taskTypes', jsonb_build_array('remarks'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('отработка замечан'))
      )
    ),
    jsonb_build_object(
      'code', 'pd',
      'name', 'ПД-шаблон',
      'kind', 'document',
      'steps', jsonb_build_array(
        jsonb_build_object('code', 'id_request', 'name', 'Запрос ИД', 'taskTypes', jsonb_build_array('organizational'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('запрос')),
        jsonb_build_object('code', 'ppo', 'name', 'ППО', 'taskTypes', '[]'::jsonb, 'documentTypes', jsonb_build_array('ППО'), 'namePatterns', jsonb_build_array('ппо')),
        jsonb_build_object('code', 'otr', 'name', 'ОТР', 'taskTypes', '[]'::jsonb, 'documentTypes', jsonb_build_array('ОТР'), 'namePatterns', '[]'::jsonb),
        jsonb_build_object('code', 'pd', 'name', 'ПД', 'taskTypes', jsonb_build_array('documentation'), 'documentTypes', jsonb_build_array('ПД'), 'namePatterns', '[]'::jsonb),
        jsonb_build_object('code', 'nk', 'name', 'НК', 'taskTypes', jsonb_build_array('normocontrol'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('нормоконтроль')),
        jsonb_build_object('code', 'remarks', 'name', 'Отработка замечаний', 'taskTypes', jsonb_build_array('remarks'), 'documentTypes', '[]'::jsonb, 'namePatterns', jsonb_build_array('отработка замечан'))
      )
    ),
    jsonb_build_object(
      'code', 'assignment',
      'name', 'Задание-шаблон',
      'kind', 'assignment',
      'steps', jsonb_build_array(
        jsonb_build_object('code', 'issue', 'name', 'Выдача', 'taskTypes', jsonb_build_array('assignment'), 'documentTypes', jsonb_build_array('Задание'), 'namePatterns', jsonb_build_array('подготовка задания')),
        jsonb_build_object('code', 'accept', 'name', 'Приём', 'taskTypes', '[]'::jsonb, 'documentTypes', '[]'::jsonb, 'namePatterns', '[]'::jsonb),
        jsonb_build_object('code', 'start', 'name', 'Старт работ смежника', 'taskTypes', '[]'::jsonb, 'documentTypes', '[]'::jsonb, 'namePatterns', '[]'::jsonb)
      )
    )
  );
$$;

update public.schedule_settings
set
  config = config
    || case
      when jsonb_typeof(config -> 'documentTypes') is distinct from 'array'
        or jsonb_array_length(config -> 'documentTypes') = 0
      then jsonb_build_object('documentTypes', public.schedule_default_document_types())
      else '{}'::jsonb
    end
    || case
      when jsonb_typeof(config -> 'kits') is distinct from 'array'
        or jsonb_array_length(config -> 'kits') = 0
      then jsonb_build_object('kits', public.schedule_default_kits())
      else '{}'::jsonb
    end
    || case
      when jsonb_typeof(config -> 'stageTemplates') is distinct from 'array'
        or jsonb_array_length(config -> 'stageTemplates') = 0
      then jsonb_build_object('stageTemplates', public.schedule_default_stage_templates())
      else '{}'::jsonb
    end,
  updated_at = now()
where id = 'default';

create or replace function public.schedule_settings_validate()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb;
  v_issues jsonb := '[]'::jsonb;
begin
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Требуется авторизация' using errcode = '42501';
  end if;
  v_cfg := public.schedule_config();
  if jsonb_typeof(v_cfg -> 'departments') is distinct from 'array'
     or jsonb_array_length(coalesce(v_cfg -> 'departments', '[]'::jsonb)) = 0 then
    v_issues := v_issues || jsonb_build_object('path', 'departments', 'kind', 'missing');
  end if;
  if jsonb_typeof(v_cfg -> 'documentTypes') is distinct from 'array'
     or jsonb_array_length(coalesce(v_cfg -> 'documentTypes', '[]'::jsonb)) = 0 then
    v_issues := v_issues || jsonb_build_object('path', 'documentTypes', 'kind', 'missing');
  end if;
  if jsonb_typeof(v_cfg -> 'kits') is distinct from 'array' then
    v_issues := v_issues || jsonb_build_object('path', 'kits', 'kind', 'missing');
  end if;
  if jsonb_typeof(v_cfg -> 'stages') is distinct from 'array'
     or jsonb_array_length(coalesce(v_cfg -> 'stages', '[]'::jsonb)) = 0 then
    v_issues := v_issues || jsonb_build_object('path', 'stages', 'kind', 'missing');
  end if;
  if jsonb_typeof(v_cfg -> 'stageTemplates') is distinct from 'array'
     or jsonb_array_length(coalesce(v_cfg -> 'stageTemplates', '[]'::jsonb)) = 0 then
    v_issues := v_issues || jsonb_build_object('path', 'stageTemplates', 'kind', 'missing');
  end if;
  return v_issues;
end;
$$;

create or replace function public.project_schedule_step_matches(
  p_name text,
  p_task_type text,
  p_document_type text,
  p_step jsonb
)
returns boolean
language plpgsql
immutable
as $$
declare
  v_doc_types text[];
  v_task_types text[];
  v_patterns text[];
  v_type_specified boolean;
  v_type_match boolean;
  v_name text := lower(coalesce(p_name, ''));
  v_pattern text;
begin
  select coalesce(array_agg(value), '{}')
    into v_doc_types
  from jsonb_array_elements_text(coalesce(p_step -> 'documentTypes', '[]'::jsonb));

  select coalesce(array_agg(value), '{}')
    into v_task_types
  from jsonb_array_elements_text(coalesce(p_step -> 'taskTypes', '[]'::jsonb));

  select coalesce(array_agg(value), '{}')
    into v_patterns
  from jsonb_array_elements_text(coalesce(p_step -> 'namePatterns', '[]'::jsonb));

  v_type_specified := coalesce(array_length(v_doc_types, 1), 0) > 0
    or coalesce(array_length(v_task_types, 1), 0) > 0;
  v_type_match := v_type_specified
    and (coalesce(array_length(v_doc_types, 1), 0) = 0 or coalesce(p_document_type, '') = any (v_doc_types))
    and (coalesce(array_length(v_task_types, 1), 0) = 0 or coalesce(p_task_type, '') = any (v_task_types));

  if v_type_match then
    return true;
  end if;

  foreach v_pattern in array v_patterns
  loop
    if v_pattern is not null and position(lower(v_pattern) in v_name) > 0 then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public.project_schedule_assignment_target(p_name text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_dept jsonb;
  v_alias text;
  v_best text;
  v_best_len integer := 0;
  v_escaped text;
begin
  for v_dept in
    select value from jsonb_array_elements(coalesce(v_cfg -> 'departments', '[]'::jsonb))
  loop
    for v_alias in
      select distinct btrim(alias)
      from (
        select v_dept ->> 'code' as alias
        union all
        select v_dept ->> 'name'
        union all
        select jsonb_array_elements_text(coalesce(v_dept -> 'aliases', '[]'::jsonb))
      ) s
      where btrim(coalesce(alias, '')) <> ''
    loop
      if char_length(v_alias) <= v_best_len then
        continue;
      end if;
      v_escaped := regexp_replace(v_alias, '([.\\+*?[^\]$(){}=!<>|:\-])', '\\\1', 'g');
      if coalesce(p_name, '') ~* (
        '(^|[^0-9A-Za-zА-Яа-яЁё])' || v_escaped || '([^0-9A-Za-zА-Яа-яЁё]|$)'
      ) then
        v_best := v_dept ->> 'code';
        v_best_len := char_length(v_alias);
      end if;
    end loop;
  end loop;
  return v_best;
end;
$$;

create or replace function public.project_schedule_generate_links(
  p_project_entity_id text,
  p_project_record_id text,
  p_regenerate boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_lag integer := coalesce(nullif(v_cfg ->> 'rdToPdLagBusinessDays', '')::integer, 0);
  v_templates jsonb;
  v_count integer := 0;
  r record;
  prev_id uuid;
  chain_dept text;
  v_pred uuid;
  v_succ uuid;
  v_target text;
  v_dept text;
  v_template jsonb;
  v_step jsonb;
  v_step_index integer;
  v_task record;
  v_claimed text[];
  v_sequence uuid[];
  v_queues jsonb;
  v_queue uuid[];
  v_cursor integer;
  v_claim_template text;
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;

  if not p_regenerate and exists (
    select 1 from public.project_work_item_dependencies d
    where d.project_entity_id = p_project_entity_id
      and d.project_record_id = p_project_record_id
      and d.source = 'auto_rule'
  ) then
    raise exception 'Автосвязи уже созданы. Перегенерация только с подтверждением.';
  end if;

  delete from public.project_work_item_dependencies
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and source = 'auto_rule';

  v_templates := case
    when jsonb_typeof(v_cfg -> 'stageTemplates') = 'array'
      and jsonb_array_length(v_cfg -> 'stageTemplates') > 0
    then v_cfg -> 'stageTemplates'
    else public.schedule_default_stage_templates()
  end;

  -- Rule 1: intra-department sequence follows document stage templates.
  for v_dept in
    select distinct department_id
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and coalesce(department_id, '') <> ''
    order by department_id
  loop
    v_claimed := '{}';
    v_queues := '{}'::jsonb;

    for v_template in
      select value
      from jsonb_array_elements(v_templates)
      where coalesce(value ->> 'kind', 'document') = 'document'
    loop
      v_queue := '{}';
      v_step_index := 0;
      for v_step in
        select value from jsonb_array_elements(coalesce(v_template -> 'steps', '[]'::jsonb))
      loop
        for v_task in
          select id, name, task_type, document_type, row_order
          from public.project_work_items
          where project_entity_id = p_project_entity_id
            and project_record_id = p_project_record_id
            and department_id = v_dept
          order by row_order, id
        loop
          if v_task.id::text = any (v_claimed) then
            continue;
          end if;
          if public.project_schedule_step_matches(
            v_task.name, v_task.task_type, v_task.document_type, v_step
          ) then
            v_claimed := array_append(v_claimed, v_task.id::text);
            v_queue := array_append(v_queue, v_task.id);
          end if;
        end loop;
        v_step_index := v_step_index + 1;
      end loop;

      -- Queue is collected step by step, already in template order.
      -- Within a step tasks were appended by row_order.
      v_queues := v_queues || jsonb_build_object(
        v_template ->> 'code',
        to_jsonb(v_queue)
      );
    end loop;

    v_sequence := '{}';
    for v_task in
      select id
      from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id = v_dept
      order by row_order, id
    loop
      v_claim_template := null;
      for v_template in
        select value
        from jsonb_array_elements(v_templates)
        where coalesce(value ->> 'kind', 'document') = 'document'
      loop
        select coalesce(array_agg(value::uuid), '{}')
          into v_queue
        from jsonb_array_elements_text(coalesce(v_queues -> (v_template ->> 'code'), '[]'::jsonb));
        if v_task.id = any (v_queue) then
          v_claim_template := v_template ->> 'code';
          exit;
        end if;
      end loop;

      if v_claim_template is null then
        v_sequence := array_append(v_sequence, v_task.id);
      else
        v_cursor := coalesce((v_queues ->> (v_claim_template || '__cursor'))::integer, 0);
        select coalesce(array_agg(value::uuid), '{}')
          into v_queue
        from jsonb_array_elements_text(coalesce(v_queues -> v_claim_template, '[]'::jsonb));
        v_id := v_queue[v_cursor + 1];
        v_sequence := array_append(v_sequence, coalesce(v_id, v_task.id));
        v_queues := jsonb_set(
          v_queues,
          array[v_claim_template || '__cursor'],
          to_jsonb(v_cursor + 1),
          true
        );
      end if;
    end loop;

    prev_id := null;
    foreach v_id in array v_sequence
    loop
      if prev_id is not null then
        perform public.project_schedule_add_auto_link(
          p_project_entity_id, p_project_record_id, prev_id, v_id, 'rule_1'
        );
        v_count := v_count + 1;
      end if;
      prev_id := v_id;
    end loop;
  end loop;

  -- Rule 2: remarks after RD → first PD of same department
  for r in
    select rd.id as rd_remarks_id, pd.id as pd_id
    from public.project_work_items rd
    join public.project_work_items pd
      on pd.project_entity_id = rd.project_entity_id
     and pd.project_record_id = rd.project_record_id
     and pd.department_id = rd.department_id
     and pd.document_type = 'ПД'
     and pd.task_type = 'documentation'
    where rd.project_entity_id = p_project_entity_id
      and rd.project_record_id = p_project_record_id
      and rd.task_type = 'remarks'
      and exists (
        select 1 from public.project_work_items x
        where x.project_entity_id = rd.project_entity_id
          and x.project_record_id = rd.project_record_id
          and x.department_id = rd.department_id
          and x.document_type = 'РД'
      )
  loop
    perform public.project_schedule_add_auto_link(
      p_project_entity_id, p_project_record_id,
      r.rd_remarks_id, r.pd_id, 'rule_2', v_lag
    );
    v_count := v_count + 1;
  end loop;

  -- Rule 3: assignment tasks → target department start tasks
  for r in
    select id, name, department_id
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and task_type = 'assignment'
  loop
    v_target := public.project_schedule_assignment_target(r.name);
    if v_target is null or v_target = r.department_id then
      continue;
    end if;
    select id into v_succ
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = v_target
      and task_type in ('organizational', 'survey', 'design_study', 'documentation')
    order by row_order, id
    limit 1;
    if v_succ is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, r.id, v_succ, 'rule_3'
      );
      v_count := v_count + 1;
    end if;
  end loop;

  -- Rule 4: TХО gate (customer approval) → later assignment tasks of ТХО
  select id into v_pred
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'ТХО'
    and task_type = 'customer_approval'
  order by row_order
  limit 1;
  if v_pred is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id = 'ТХО'
        and task_type = 'assignment'
        and row_order > (
          select row_order from public.project_work_items where id = v_pred
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_4'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  select id into v_pred
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'МРО'
    and task_type = 'customer_approval'
  order by row_order
  limit 1;
  if v_pred is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id = 'МРО'
        and task_type = 'assignment'
        and row_order > (
          select row_order from public.project_work_items where id = v_pred
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_4'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  -- Rule 5: ASO structure calc ← MRO assignment + GIP survey
  select id into v_succ
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'АСО'
    and name ~* 'расчет строительных конструкций'
  limit 1;
  if v_succ is not null then
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'МРО'
      and task_type = 'assignment'
      and name ~* 'АСО'
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, v_succ, 'rule_5'
      );
      v_count := v_count + 1;
    end if;
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and name ~* 'обследование строительных конструкций'
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, v_succ, 'rule_5'
      );
      v_count := v_count + 1;
    end if;
  end if;

  -- Rule 6: RD GP ← assignments from MRO/ASO/ETO/OAiS/OVK/OOViK
  select id into v_succ
  from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id
    and department_id = 'ГП'
    and document_type = 'РД'
  order by row_order
  limit 1;
  if v_succ is not null then
    for r in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and task_type = 'assignment'
        and department_id in ('МРО', 'АСО', 'ЭТО', 'ОАиС', 'ОВК', 'ООВиК')
        and name ~* 'ГП'
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, r.id, v_succ, 'rule_6'
      );
      v_count := v_count + 1;
    end loop;
  end if;

  -- Rule 7: GIP summary docs ← department remarks (simplified)
  for r in
    select id from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and (
        name ~* 'рД пз|пд пз|псср пз|спецраздел'
        or document_type in ('РД', 'ПД', 'ПССР')
      )
      and task_type = 'documentation'
  loop
    for v_pred in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and department_id is distinct from 'ГИП'
        and task_type = 'remarks'
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_7'
      );
      v_count := v_count + 1;
    end loop;
  end loop;

  -- Rule 8: expertise ← GIP remarks + NC
  for r in
    select id from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and task_type = 'expertise'
  loop
    select id into v_pred
    from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ГИП'
      and task_type = 'remarks'
    order by row_order
    limit 1;
    if v_pred is not null then
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_8'
      );
      v_count := v_count + 1;
    end if;
  end loop;

  -- Rule 9: TO(NK) tasks ← documentation by document_type keyword
  for r in
    select id, name, document_type from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and department_id = 'ТО(НК)'
  loop
    for v_pred in
      select id from public.project_work_items
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and task_type = 'documentation'
        and (
          (r.name ~* 'рД' and document_type = 'РД')
          or (r.name ~* 'пД' and document_type = 'ПД')
          or (r.name ~* 'псср' and document_type = 'ПССР')
          or (r.name ~* 'отр' and document_type = 'ОТР')
          or (r.name ~* 'ии' and document_type = 'Изыскания')
        )
    loop
      perform public.project_schedule_add_auto_link(
        p_project_entity_id, p_project_record_id, v_pred, r.id, 'rule_9'
      );
      v_count := v_count + 1;
    end loop;
  end loop;

  perform public.project_schedule_recalc_cpm(p_project_entity_id, p_project_record_id);

  return jsonb_build_object(
    'linksCreated', (
      select count(*)::integer
      from public.project_work_item_dependencies
      where project_entity_id = p_project_entity_id
        and project_record_id = p_project_record_id
        and source = 'auto_rule'
    )
  );
end;
$$;

grant execute on function public.project_schedule_generate_links(text, text, boolean)
  to authenticated, service_role;
grant execute on function public.project_schedule_assignment_target(text)
  to authenticated, service_role;
grant execute on function public.schedule_settings_validate()
  to authenticated, service_role;
