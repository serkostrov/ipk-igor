-- Project schedule template catalog and generate RPC.
-- Default tasks come from «Задачи отделов (для ТКП и графика)». TKP-only rows are excluded.
-- No stand-specific entity/field UUIDs.

create or replace function public.schedule_default_template_sheets()
returns jsonb
language sql
immutable
as $$
  select $json$
[
  {
    "sheet": "ГИП",
    "departmentCode": "ГИП",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Обследование строительных конструкций",
      "Инженерно-геодезические изыскания",
      "Инженерно-геологические изыскания",
      "Инженерно-экологические изыскания",
      "Инженерно-гидрометеорологические изыскания",
      "Разработка ОТР",
      "Разработка РД ПЗ",
      "Разработка ПД ПЗ",
      "Разработка ПССР ПЗ",
      "Спецразделы РД",
      "Спецразделы ПД",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации",
      "Экспертиза ГГЭ",
      "Экспертиза ГЭ",
      "Экспертиза НГЭ",
      "Экспертиза ЭПБ"
    ],
    "kits": [
      "СИД",
      "ОСК",
      "ИИ",
      "ПЗ"
    ],
    "sections": [
      "ПЗ"
    ]
  },
  {
    "sheet": "ТХО",
    "departmentCode": "ТХО",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка предварительной технологической схемы",
      "Разработка ОЛ",
      "Согласование ТС и ОЛ с заказчиком",
      "Выполнение расчетов",
      "Корректировка технологической схемы",
      "Тех.регламент (корректировка, согласование)",
      "Разработка ОТР",
      "Разработка РД ТХ",
      "Разработка ПД ТХ",
      "Разработка ПССР ТХ",
      "Подготовка задания МРО",
      "Подготовка задания ОАиС",
      "Подготовка задания ЭТО",
      "Подготовка задания ОВиК",
      "Подготовка задания ОВК",
      "Подготовка задания СМО",
      "Оформление тома ТХ",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "ТХ",
      "ТР"
    ],
    "sections": [
      "ТХ"
    ]
  },
  {
    "sheet": "МРО",
    "departmentCode": "МРО",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка монтажных чертежей",
      "Согласование расположения оборудования с Заказчиком",
      "Выполнение прочностных расчетов",
      "Выполнение изометрических чертежей",
      "Разработка ОТР",
      "Разработка РД ТК",
      "Разработка ПД ТК",
      "Подготовка задания АСО",
      "Подготовка задания ЭТО",
      "Подготовка задания ОАиС",
      "Подготовка задания ОВК",
      "Подготовка задания СМО",
      "Подготовка задания ГП",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "ТК"
    ],
    "sections": [
      "ТК",
      "ТИ"
    ]
  },
  {
    "sheet": "ОАиС",
    "departmentCode": "ОАиС",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка РД АТХ",
      "Разработка РД  СС",
      "Разработка РД СКУД",
      "Разработка РД ПС",
      "Разработка РД СВН",
      "Разработка РД ОС",
      "Разработка РД АК",
      "Разработка РД АОВ",
      "Разработка РД АПТ",
      "Разработка РД ГГС",
      "Разработка РД СКС",
      "Разработка РД НСС",
      "Разработка ПД ИОС",
      "Разработка ПД ТХ",
      "Разработка ПД МПБ",
      "Разработка ОТР",
      "Разработка ПССР",
      "Подготовка задания МРО",
      "Подготовка задания АСО",
      "Подготовка задания ГП",
      "Подготовка задания ЭТО",
      "Подготовка задания ООВиК",
      "Подготовка задания СМО",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "АТХ",
      "АК",
      "АОВ",
      "АПТ",
      "ПС",
      "СС",
      "ГГС",
      "СКС",
      "НСС",
      "СКУД",
      "СВН",
      "ОС"
    ],
    "sections": [
      "ИОС",
      "ТХ",
      "МПБ (в объеме ПС)"
    ]
  },
  {
    "sheet": "ЭТО",
    "departmentCode": "ЭТО",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка РД ЭМ",
      "Разработка РД ЭН",
      "Разработка РД ЭС",
      "Разработка РД ЭО",
      "Разработка РД ЭГ",
      "Разработка ПД ИОС",
      "Разработка ОТР",
      "Разработка ПССР",
      "Подготовка задания в АСО",
      "Подготовка задания в ООВиК",
      "Подготовка задания в ОАиС",
      "Подготовка задания в СМО",
      "Подготовка задания в ГП",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "ЭМ",
      "ЭН",
      "ЭС",
      "ЭО",
      "ЭГ"
    ],
    "sections": [
      "ИОС"
    ]
  },
  {
    "sheet": "АСО",
    "departmentCode": "АСО",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Расчет строительных конструкций",
      "Разработка РД АР",
      "Разработка РД АС",
      "Разработка РД КЖ",
      "Разработка РД КМ",
      "Разработка ПД АР",
      "Разработка ПД КР",
      "Разработка ОТР",
      "Разработка ПССР",
      "Подготовка задания в ГП",
      "Подготовка задания в СМО",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "АР",
      "КЖ",
      "КМ",
      "АС"
    ],
    "sections": [
      "АР",
      "КР"
    ]
  },
  {
    "sheet": "ОВК",
    "departmentCode": "ОВК",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка РД НК",
      "Разработка РД ВК",
      "Разработка РД НВК",
      "Разработка РД ПТ",
      "Разработка ПД ИОС",
      "Разработка ОТР",
      "Разработка ПССР",
      "Подготовка задания МРО",
      "Подготовка задания ЭТО",
      "Подготовка задания ОАиС",
      "Подготовка задания АСО",
      "Подготовка задания в ГП",
      "Подготовка задания в СМО",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "НК",
      "ВК",
      "НВК",
      "ПТ"
    ],
    "sections": [
      "ИОС"
    ]
  },
  {
    "sheet": "ООВиК",
    "departmentCode": "ООВиК",
    "tasks": [
      "Запрос недостающих ИД",
      "ППО",
      "Разработка РД ОВ",
      "Разработка РД ТС",
      "Разработка ПД ИОС",
      "Разработка ПССР",
      "Разработка ОТР",
      "Подготовка задания МРО",
      "Подготовка задания ЭТО",
      "Подготовка задания ОАиС",
      "Подготовка задания АСО",
      "Подготовка задания ОВК",
      "Подготовка задания в СМО",
      "Подготовка задания в ГП",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "ОВ",
      "ТС"
    ],
    "sections": [
      "ИОС"
    ]
  },
  {
    "sheet": "ОГП",
    "departmentCode": "ГП",
    "tasks": [
      "Запрос недостающих ИД",
      "Разработка РД ГП",
      "Разработка ОТР",
      "Разработка ПД ПЗУ",
      "Нормоконтроль",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "ГП"
    ],
    "sections": [
      "ПЗУ"
    ]
  },
  {
    "sheet": "СМО",
    "departmentCode": "СМО",
    "tasks": [
      "Запрос недостающих ИД",
      "Разработка РД СД",
      "Разработка ПД СД",
      "Разработка ОТР СД",
      "Разработка ПССР СД",
      "Отработка замечаний/согласование документации"
    ],
    "kits": [
      "СД"
    ],
    "sections": [
      "СД"
    ]
  },
  {
    "sheet": "ТО (НК)",
    "departmentCode": "ТО(НК)",
    "tasks": [
      "Нормоконтроль оформления РД",
      "Нормоконтроль оформления ПД",
      "Нормоконтроль комплектов РД",
      "Нормоконтроль разделов ПД",
      "Нормоконтроль отчетов по ИИ",
      "Нормоконтроль ПССР",
      "Нормоконтроль ОТР"
    ],
    "kits": [],
    "sections": []
  }
]
$json$::jsonb;
$$;

update public.schedule_settings
set
  config = jsonb_set(
    coalesce(config, '{}'::jsonb),
    '{templateSheets}',
    public.schedule_default_template_sheets(),
    true
  ),
  updated_at = now()
where id = 'default'
  and (
    jsonb_typeof(config -> 'templateSheets') is distinct from 'array'
    or jsonb_array_length(coalesce(config -> 'templateSheets', '[]'::jsonb)) = 0
  );

insert into public.schedule_settings (id, config)
values (
  'default',
  jsonb_build_object('templateSheets', public.schedule_default_template_sheets())
)
on conflict (id) do nothing;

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
  if jsonb_typeof(v_cfg -> 'templateSheets') is distinct from 'array'
     or jsonb_array_length(coalesce(v_cfg -> 'templateSheets', '[]'::jsonb)) = 0 then
    v_issues := v_issues || jsonb_build_object('path', 'templateSheets', 'kind', 'missing');
  end if;
  return v_issues;
end;
$$;

grant execute on function public.schedule_default_template_sheets() to authenticated, service_role;
grant execute on function public.schedule_settings_validate() to authenticated, service_role;

create or replace function public.project_schedule_import_commit(
  p_project_entity_id text,
  p_project_record_id text,
  p_rows jsonb,
  p_start_date date default null,
  p_replace boolean default true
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
  v_idx integer := 0;
  v_duration integer;
  v_explicit_duration integer;
  v_item_id uuid;
  v_stage_code text;
  v_stage_id uuid;
  v_end date;
  v_created integer := 0;
  v_is_milestone boolean;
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
    raise exception 'Нет строк для импорта';
  end if;

  perform public.ensure_project_gantt_project_state(
    p_project_entity_id, p_project_record_id, ''
  );

  if p_replace then
    delete from public.project_work_item_dependencies
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id
      and source = 'auto_rule';
    delete from public.project_work_items
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id;
    delete from public.project_stages
    where project_entity_id = p_project_entity_id
      and project_record_id = p_project_record_id;
  end if;

  for v_stage in
    select *
    from jsonb_to_recordset(coalesce(v_cfg -> 'stages', '[]'::jsonb))
      as x(code text, name text, "order" integer)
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
    v_created := v_created + 1;
  end loop;

  insert into public.project_schedule_import_sessions (
    project_entity_id, project_record_id, status, rows, created_by
  )
  values (
    p_project_entity_id, p_project_record_id, 'committed', p_rows, auth.uid()
  );

  return jsonb_build_object('created', v_created, 'startDate', v_start);
end;
$$;

grant execute on function public.project_schedule_import_commit(text, text, jsonb, date, boolean)
  to authenticated, service_role;

create or replace function public.project_schedule_generate(
  p_project_entity_id text,
  p_project_record_id text,
  p_rows jsonb,
  p_links jsonb default '[]'::jsonb,
  p_start_date date default null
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
    from jsonb_to_recordset(coalesce(v_cfg -> 'stages', '[]'::jsonb))
      as x(code text, name text, "order" integer)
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

grant execute on function public.project_schedule_generate(text, text, jsonb, jsonb, date)
  to authenticated, service_role;
