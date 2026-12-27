-- Schedule generation must not fail when an auto-link would close a cycle.
-- Earlier links, including the wizard row order, stay in place.

create or replace function public.project_schedule_generate(
  p_project_entity_id text,
  p_project_record_id text,
  p_rows jsonb,
  p_links jsonb default '[]'::jsonb,
  p_start_date date default null,
  p_stages jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cfg jsonb := public.schedule_config();
  v_start date := coalesce(p_start_date, current_date);
  v_stage record;
  v_stage_ids jsonb := '{}'::jsonb;
  v_row jsonb;
  v_link jsonb;
  v_idx integer := 0;
  v_duration integer;
  v_explicit_duration integer;
  v_item_id uuid;
  v_stage_code text;
  v_stage_id uuid;
  v_end date;
  v_created integer := 0;
  v_is_milestone boolean;
  v_ids jsonb := '{}'::jsonb;
  v_temp_id text;
  v_pred uuid;
  v_succ uuid;
  v_source text;
  v_links_created integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Необходима авторизация';
  end if;
  if p_project_entity_id is null or btrim(p_project_entity_id) = '' then
    raise exception 'Не указан проект';
  end if;
  if p_project_record_id is null or btrim(p_project_record_id) = '' then
    raise exception 'Не указана запись проекта';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Нет строк для генерации графика';
  end if;
  if p_links is null then
    p_links := '[]'::jsonb;
  end if;
  if jsonb_typeof(p_links) is distinct from 'array' then
    raise exception 'Связи должны быть массивом';
  end if;

  perform public.ensure_project_gantt_project_state(
    p_project_entity_id, p_project_record_id, ''
  );

  delete from public.project_work_item_dependencies
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;
  delete from public.project_work_items
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;
  delete from public.project_stages
  where project_entity_id = p_project_entity_id
    and project_record_id = p_project_record_id;

  for v_stage in
    select *
    from jsonb_to_recordset(
      case
        when p_stages is not null
          and jsonb_typeof(p_stages) = 'array'
          and jsonb_array_length(p_stages) > 0
        then p_stages
        else coalesce(v_cfg -> 'stages', '[]'::jsonb)
      end
    ) as x(code text, name text, "order" integer)
    order by "order" nulls last, name
  loop
    insert into public.project_stages (
      project_entity_id, project_record_id, name, sort_order, start_date
    )
    values (
      p_project_entity_id,
      p_project_record_id,
      v_stage.name,
      coalesce(v_stage."order", 0),
      v_start
    )
    returning id into v_stage_id;
    v_stage_ids := v_stage_ids || jsonb_build_object(v_stage.code, v_stage_id);
  end loop;

  for v_row in select * from jsonb_array_elements(p_rows)
  loop
    v_idx := v_idx + 1;
    v_temp_id := coalesce(nullif(btrim(v_row ->> 'tempId'), ''), v_idx::text);
    v_explicit_duration := nullif(v_row ->> 'durationBusinessDays', '')::integer;
    v_duration := coalesce(
      v_explicit_duration,
      public.project_schedule_default_duration(v_row ->> 'taskType')
    );
    if v_duration < 1 then
      v_duration := 1;
    end if;
    v_is_milestone := coalesce((v_row ->> 'isMilestone')::boolean, false)
      or (v_row ->> 'taskType') = 'customer_approval'
      or (v_row ->> 'taskType') = 'expertise';
    if v_is_milestone and v_explicit_duration is null then
      v_duration := coalesce(
        nullif(v_cfg ->> 'milestoneWaitBusinessDays', '')::integer,
        5
      );
    end if;
    v_stage_code := coalesce(
      nullif(btrim(v_row ->> 'stageCode'), ''),
      public.project_schedule_resolve_stage_code(
        v_row ->> 'departmentCode',
        v_row ->> 'taskType',
        v_row ->> 'name'
      )
    );
    v_stage_id := nullif(v_stage_ids ->> v_stage_code, '')::uuid;
    v_end := public.project_gantt_add_business_days(v_start, greatest(v_duration - 1, 0));

    insert into public.project_work_items (
      project_entity_id, project_record_id, stage_id, name, task_start_date, task_due_date,
      row_order, department_id, department_name, status, completion_percent, task_type,
      document_type, kit_code, section_codes, is_milestone, duration_business_days, stage_code, created_by
    )
    values (
      p_project_entity_id,
      p_project_record_id,
      v_stage_id,
      coalesce(nullif(btrim(v_row ->> 'name'), ''), 'Без названия'),
      v_start,
      v_end,
      v_idx - 1,
      nullif(btrim(v_row ->> 'departmentCode'), ''),
      nullif(btrim(v_row ->> 'departmentName'), ''),
      'Не начата',
      0,
      nullif(btrim(v_row ->> 'taskType'), ''),
      nullif(btrim(v_row ->> 'documentType'), ''),
      nullif(btrim(v_row ->> 'kitCode'), ''),
      coalesce(
        (select array_agg(x) from jsonb_array_elements_text(coalesce(v_row -> 'sectionCodes', '[]'::jsonb)) as t(x)),
        '{}'::text[]
      ),
      v_is_milestone,
      v_duration,
      v_stage_code,
      auth.uid()
    )
    returning id into v_item_id;

    v_ids := v_ids || jsonb_build_object(v_temp_id, v_item_id);
    v_created := v_created + 1;
  end loop;

  for v_link in select * from jsonb_array_elements(p_links)
  loop
    v_pred := nullif(v_ids ->> coalesce(v_link ->> 'predecessorTempId', ''), '')::uuid;
    v_succ := nullif(v_ids ->> coalesce(v_link ->> 'successorTempId', ''), '')::uuid;
    if v_pred is null or v_succ is null or v_pred = v_succ then
      continue;
    end if;
    v_source := case
      when coalesce(v_link ->> 'source', '') = 'manual' then 'manual'
      else 'auto_rule'
    end;
    begin
      insert into public.project_work_item_dependencies (
        project_entity_id, project_record_id, predecessor_work_item_id, successor_work_item_id,
        dependency_type, lag_business_days, source, rule_code, created_by
      )
      values (
        p_project_entity_id,
        p_project_record_id,
        v_pred,
        v_succ,
        coalesce(nullif(v_link ->> 'dependencyType', ''), 'finish_to_start')::public.project_work_item_dependency_type,
        coalesce(nullif(v_link ->> 'lagBusinessDays', '')::integer, 0),
        v_source,
        case when v_source = 'auto_rule' then nullif(v_link ->> 'ruleCode', '') else null end,
        auth.uid()
      )
      on conflict (
        project_entity_id, project_record_id, predecessor_work_item_id, successor_work_item_id, dependency_type
      ) do nothing;
      v_links_created := v_links_created + 1;
    exception
      when others then
        if sqlerrm like '%цикл%' or sqlerrm like '%cycle%' then
          null;
        else
          raise;
        end if;
    end;
  end loop;

  perform public.project_schedule_recalc_cpm(p_project_entity_id, p_project_record_id);

  insert into public.project_schedule_import_sessions (
    project_entity_id, project_record_id, status, rows, created_by
  )
  values (
    p_project_entity_id, p_project_record_id, 'committed', p_rows, auth.uid()
  );

  return jsonb_build_object(
    'created', v_created,
    'linksCreated', v_links_created,
    'startDate', v_start
  );
end;
$$;

grant execute on function public.project_schedule_generate(text, text, jsonb, jsonb, date, jsonb)
  to authenticated, service_role;
