-- C-06: TKP checks before an automation task is completed, on the server.
-- Ports of the browser hooks (tkp-review/lib):
--   gip_execution_duration — assert-gip-execution-duration.ts
--   calc_deadline          — assert-tkp-calc-deadline.ts
--   revision_files         — assert-tkp-revision-files.ts
-- The same rules, field matches and error texts. Read only.
--
-- `tkp_validate(record, rule)` checks one rule on the stored «Разбор ТКП»
-- record: the task completion command (C-10) runs it after the record patch,
-- so the stored values are the values the browser checks today.
-- `tkp_validate_rules(task)` picks the rules of a task as the hooks do.
-- `tkp_validate_task(task id)` runs them for a task in the viewer's queue.
--
-- The browser looks up «Срок расчёта» and the lead «Срок ТКП заказчику» by
-- field id first; SQL has no literal ids (AGENTS.md 15), so it uses the
-- browser's name fallback for both.

-- Date part of a stored or typed value (extractIsoDate, business-days.ts).
create or replace function public.tkp_validate_iso_date(p_value text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when btrim(coalesce(p_value, '')) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
      then substr(btrim(p_value), 1, 10)
    when btrim(coalesce(p_value, '')) ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{4}([ T][^\n\r]*)?$'
      then substr(btrim(p_value), 7, 4) || '-' || substr(btrim(p_value), 4, 2)
        || '-' || substr(btrim(p_value), 1, 2)
  end;
$$;

-- addBusinessDays(iso, -1): the previous Mon–Fri day. An out-of-range day or
-- month rolls over the way the browser's Date does (2026-02-30 → 2026-03-02).
create or replace function public.tkp_validate_previous_business_day(p_iso text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_date date;
begin
  if p_iso is null or p_iso !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return p_iso;
  end if;
  v_date := (
    make_date(substr(p_iso, 1, 4)::int, 1, 1)
    + make_interval(months => substr(p_iso, 6, 2)::int - 1)
    + make_interval(days => substr(p_iso, 9, 2)::int - 1)
  )::date;
  v_date := v_date - case extract(isodow from v_date)::int
    when 1 then 3
    when 7 then 2
    else 1
  end;
  return to_char(v_date, 'YYYY-MM-DD');
exception
  when others then
    -- Year 0000: no such date here; keep the value, as the browser does
    -- for a date it cannot read.
    return p_iso;
end;
$$;

-- `Number(raw.replace(",", "."))` is finite and > 0 (match-related.ts).
create or replace function public.tkp_validate_positive_number(p_raw text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_text text := regexp_replace(btrim(coalesce(p_raw, '')), ',', '.');
  v_value numeric;
begin
  if v_text = '' then
    return false;
  end if;
  if v_text ~ '^0[xX][0-9a-fA-F]+$' then
    return substr(v_text, 3) ~ '[1-9a-fA-F]';
  end if;
  if v_text ~ '^0[oO][0-7]+$' then
    return substr(v_text, 3) ~ '[1-7]';
  end if;
  if v_text ~ '^0[bB][01]+$' then
    return substr(v_text, 3) ~ '1';
  end if;
  if v_text !~ '^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$' then
    return false;
  end if;
  v_value := v_text::numeric;
  return v_value > 0 and v_value <= 1.7976931348623157e308;
exception
  when others then
    return false;
end;
$$;

-- Display name of the list option `p_raw` points at, else the option id
-- (resolveEntityListOptionName, hardcode-tkp-gip.ts).
create or replace function public.tkp_validate_option_name(p_field jsonb, p_raw text)
returns text
language sql
stable
set search_path = public
as $$
  with opt as (
    select coalesce((public.er_relation_ids(p_raw))[1], btrim(coalesce(p_raw, ''))) as id
  )
  select case
    when opt.id = '' then ''
    else coalesce(
      (
        select nullif(btrim(coalesce(o ->> 'name', '')), '')
        from jsonb_array_elements(public.er_resolve_list_options(p_field)) as o
        where o ->> 'id' = opt.id
        limit 1
      ),
      opt.id
    )
  end
  from opt;
$$;

-- Entries of the record's native files tabs, «Файлы» first, the first entry
-- of an id kept (readTkpDocumentFileEntries + parseEntityTabFileEntries).
create or replace function public.tkp_validate_file_entries(p_def jsonb, p_values jsonb)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_tab record;
  v_raw text;
  v_items jsonb;
  v_item jsonb;
  v_id text;
  v_name text;
  v_kind text;
  v_parent text;
  v_price text;
  v_seen text[] := array[]::text[];
  v_entries jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_def -> 'tabs') <> 'array' then
    return v_entries;
  end if;

  for v_tab in
    select t ->> 'id' as id
    from jsonb_array_elements(p_def -> 'tabs') with ordinality as x(t, n)
    where t ->> 'kind' = 'files'
    order by
      (x.n = (
        select min(y.n)
        from jsonb_array_elements(p_def -> 'tabs') with ordinality as y(t, n)
        where y.t ->> 'kind' = 'files'
          and public.er_norm_name_e(coalesce(y.t ->> 'name', '')) = 'файлы'
      )) is true desc,
      x.n
  loop
    v_raw := btrim(coalesce(p_values ->> ('__tab_files__:' || v_tab.id), ''));
    continue when v_raw = '';
    begin
      v_items := v_raw::jsonb;
    exception
      when others then
        continue;
    end;
    continue when jsonb_typeof(v_items) <> 'array';

    for v_item in select e from jsonb_array_elements(v_items) as e
    loop
      continue when jsonb_typeof(v_item) <> 'object';
      v_id := case when jsonb_typeof(v_item -> 'id') = 'string' then btrim(v_item ->> 'id') else '' end;
      v_name := case when jsonb_typeof(v_item -> 'name') = 'string' then btrim(v_item ->> 'name') else '' end;
      v_kind := case when v_item ->> 'kind' in ('folder', 'file')
        and jsonb_typeof(v_item -> 'kind') = 'string' then v_item ->> 'kind' end;
      continue when v_id = '' or v_name = '' or v_kind is null
        or jsonb_typeof(v_item -> 'createdAt') is distinct from 'string'
        or btrim(v_item ->> 'createdAt') = '';
      continue when v_id = any (v_seen);

      v_parent := case when jsonb_typeof(v_item -> 'parentId') = 'string'
        then nullif(btrim(v_item ->> 'parentId'), '') end;
      v_price := case when v_kind = 'file' and jsonb_typeof(v_item -> 'priceHistoryId') = 'string'
        then nullif(btrim(v_item ->> 'priceHistoryId'), '') end;

      v_seen := v_seen || v_id;
      v_entries := v_entries || jsonb_build_array(jsonb_build_object(
        'id', v_id,
        'name', v_name,
        'kind', v_kind,
        'parentId', v_parent,
        'priceHistoryId', v_price
      ));
    end loop;
  end loop;

  return v_entries;
end;
$$;

-- Files bound to the revision, under a «ТКП» folder when one exists
-- (listTkpRevisionFiles, revision-files.ts; tkp-file-bind.ts).
create or replace function public.tkp_validate_revision_file_count(p_entries jsonb, p_revision_id text)
returns int
language plpgsql
stable
set search_path = public
as $$
declare
  v_has_tkp_folder boolean;
  v_entry jsonb;
  v_current text;
  v_folder jsonb;
  v_steps int;
  v_count int := 0;
begin
  select exists (
    select 1 from jsonb_array_elements(p_entries) as e
    where e ->> 'kind' = 'folder' and public.er_norm_name_e(e ->> 'name') like '%ткп%'
  ) into v_has_tkp_folder;

  for v_entry in
    select e from jsonb_array_elements(p_entries) as e
    where e ->> 'kind' = 'file' and e ->> 'priceHistoryId' = p_revision_id
  loop
    if not v_has_tkp_folder then
      v_count := v_count + 1;
      continue;
    end if;
    -- Walk up the folders to a «ТКП» folder; a cycle counts as not found.
    v_current := v_entry ->> 'parentId';
    v_steps := 0;
    while v_current is not null and v_steps <= jsonb_array_length(p_entries) loop
      select e into v_folder from jsonb_array_elements(p_entries) as e
      where e ->> 'id' = v_current;
      exit when v_folder is null or v_folder ->> 'kind' <> 'folder';
      if public.er_norm_name_e(v_folder ->> 'name') like '%ткп%' then
        v_count := v_count + 1;
        exit;
      end if;
      v_current := v_folder ->> 'parentId';
      v_steps := v_steps + 1;
    end loop;
  end loop;

  return v_count;
end;
$$;

-- One rule on one «Разбор ТКП» record: the error text, or null when it passes
-- or does not apply.
create or replace function public.tkp_validate(p_record_id text, p_rule text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_duration_keys constant text[] := array[
    'общий срок выполнения работ',
    'общий срок выполнения расчета',
    'общий срок выполнения расчёта',
    'общий срок расчета',
    'общий срок расчёта',
    'общий срок выполнения гипа',
    'срок выполнения гипа',
    'общий срок выполнения'
  ];
  v_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_record public.entity_records%rowtype;
  v_def jsonb;
  v_field jsonb;
  v_calc_date text;
  v_lead_field jsonb;
  v_lead_entity_id text;
  v_lead_def jsonb;
  v_lead_id text;
  v_lead_values jsonb;
  v_max_iso text;
  v_revision record;
begin
  if p_rule is null
    or p_rule not in ('gip_execution_duration', 'calc_deadline', 'revision_files') then
    raise exception 'tkp_validate: unknown rule %', p_rule using errcode = '22023';
  end if;
  if v_entity_id is null then
    return null;
  end if;
  select r.* into v_record
  from public.entity_records r
  where r.id = btrim(coalesce(p_record_id, '')) and r.entity_id = v_entity_id;
  if v_record.id is null then
    return null;
  end if;
  v_def := public.er_entity_def(v_entity_id);

  if p_rule = 'gip_execution_duration' then
    select f into v_field
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' in (
        'number', 'formula', 'rollup', 'timeHours', 'relatedTimeHours', 'numberSum', 'daysCount'
      )
      and exists (
        select 1 from unnest(v_duration_keys) as k
        where strpos(
          public.er_norm_name_e(public.er_field_display_name(f)),
          public.er_norm_name_e(k)
        ) > 0
      )
    order by n
    limit 1;

    if public.tkp_validate_positive_number(
      v_record.field_values ->> coalesce(v_field ->> 'id', '__tkp_gip_execution_duration_days__')
    ) then
      return null;
    end if;
    return 'Укажите «Общий срок выполнения работ» в блоке «Расчёт ГИПа» перед завершением задания';
  end if;

  if p_rule = 'calc_deadline' then
    select f into v_field
    from jsonb_array_elements(public.er_entity_fields(v_def)) with ordinality as t(f, n)
    where f ->> 'type' = 'datetime'
      and public.er_norm_name_e(coalesce(f ->> 'name', '')) like '%срок%'
      and public.er_norm_name_e(coalesce(f ->> 'name', '')) like '%расч%'
    order by n
    limit 1;
    v_calc_date := public.tkp_validate_iso_date(v_record.field_values ->> (v_field ->> 'id'));
    if v_calc_date is null then
      return null;
    end if;

    v_lead_field := public.er_field_def(v_def, public.tkp_resolve_bindings() ->> 'leadFieldId');
    v_lead_entity_id := public.er_field_relation_target(v_lead_field);
    v_lead_id := (public.er_relation_ids(v_record.field_values ->> (v_lead_field ->> 'id')))[1];
    v_lead_def := public.er_entity_def(v_lead_entity_id);
    if v_lead_id is null or v_lead_def is null then
      return null;
    end if;

    select f into v_field
    from jsonb_array_elements(public.er_entity_fields(v_lead_def)) with ordinality as t(f, n)
    where f ->> 'type' = 'datetime'
      and public.er_norm_name_e(coalesce(f ->> 'name', '')) like '%срок%'
      and (
        public.er_norm_name_e(coalesce(f ->> 'name', '')) like '%заказчик%'
        or public.er_norm_name_e(coalesce(f ->> 'name', '')) like '%ткп%'
      )
    order by n
    limit 1;
    if v_field is null then
      return null;
    end if;

    select r.field_values into v_lead_values
    from public.entity_records r
    where r.id = v_lead_id and r.entity_id = v_lead_entity_id;
    v_max_iso := public.tkp_validate_previous_business_day(
      public.tkp_validate_iso_date(v_lead_values ->> (v_field ->> 'id'))
    );
    if v_max_iso is null or v_calc_date collate "C" <= v_max_iso collate "C" then
      return null;
    end if;
    return format(
      '«Срок расчёта» не может быть позже %s (срок ТКП заказчику минус 1 рабочий день)',
      v_max_iso
    );
  end if;

  if p_rule = 'revision_files' then
    select p.id::text as id, p.revision_number into v_revision
    from public.tkp_price_revisions p
    where p.entity_id = v_entity_id and p.record_id = v_record.id
    order by p.revision_number desc
    limit 1;
    if v_revision.id is null then
      return 'Сохраните цену ТКП и загрузите файл к ревизии перед завершением задания';
    end if;
    if public.tkp_validate_revision_file_count(
      public.tkp_validate_file_entries(v_def, v_record.field_values),
      v_revision.id
    ) > 0 then
      return null;
    end if;
    return format(
      'Загрузите хотя бы один файл ТКП к ревизии #%s перед завершением задания',
      v_revision.revision_number
    );
  end if;

  return null;
end;
$$;

-- Rules of a task, in the order the browser hooks run:
--   gip_execution_duration — «Заполнить разбор ТКП ГИПа» (isTkpGipFillAutomationTask);
--   calc_deadline          — any task on «Разбор ТКП»;
--   revision_files         — «Сформировать ТКП» (isTkpCommercialPriceFormAutomationTask).
create or replace function public.tkp_validate_rules(p_task public.automation_tasks)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_def jsonb;
  v_option text := btrim(coalesce(p_task.trigger_option_id, ''));
  v_name text := public.er_norm_name_e(coalesce(p_task.name, ''));
  v_gip boolean;
  v_price boolean;
  v_rules text[] := array[]::text[];
begin
  if v_entity_id is null or p_task.entity_id is distinct from v_entity_id then
    return v_rules;
  end if;
  v_def := public.er_entity_def(v_entity_id);

  -- Stage «На заполнении ГИПа» (isTkpGipFillingOptionId); the task name only
  -- when the task has no stage option.
  if v_option <> '' then
    v_gip := exists (
        select 1
        from jsonb_array_elements(public.er_entity_fields(v_def)) as f
        where f ->> 'type' = 'list'
          and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%гип%'
          and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%заполн%'
      )
      or (public.er_norm_name_e(v_option) like '%гип%' and public.er_norm_name_e(v_option) like '%заполн%');
  else
    v_gip := v_name <> '' and v_name not like '%переход%' and v_name like '%гип%'
      and (v_name like '%заполн%' or v_name like '%разбор%');
  end if;

  -- Stage «Цена ТКП» on a «Статус» list (isTkpCommercialPriceOptionId), else
  -- the task name.
  v_price := v_option <> '' and (
    exists (
      select 1
      from jsonb_array_elements(public.er_entity_fields(v_def)) as f
      where f ->> 'type' = 'list'
        and (
          public.er_norm_name_e(public.er_field_display_name(f)) = 'статус'
          or public.er_norm_name_e(public.er_field_display_name(f)) like 'статус %'
        )
        and public.er_norm_name_e(public.tkp_validate_option_name(f, v_option)) like '%цена%'
    )
    or public.er_norm_name_e(v_option) like '%цена%'
  );
  if not v_price then
    v_price := v_name <> '' and v_name not like '%переход%'
      and v_name like '%сформировать%' and v_name like '%ткп%';
  end if;

  if v_gip then
    v_rules := array_append(v_rules, 'gip_execution_duration');
  end if;
  v_rules := array_append(v_rules, 'calc_deadline');
  if v_price then
    v_rules := array_append(v_rules, 'revision_files');
  end if;
  return v_rules;
end;
$$;

-- The first failing rule of a task in the viewer's queue:
-- `{ ok, rule, error }`; `ok` with null rule when every rule passes.
create or replace function public.tkp_validate_task(p_task_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_task public.automation_tasks%rowtype;
  v_rule text;
  v_error text;
begin
  select t.* into v_task
  from public.automation_tasks t
  where t.id = btrim(coalesce(p_task_id, ''));
  if v_task.id is null
    or not public.automation_task_in_viewer_queue(public.er_viewer_context(), v_task) then
    raise exception 'tkp_validate_task: task not found' using errcode = 'P0002';
  end if;

  foreach v_rule in array public.tkp_validate_rules(v_task)
  loop
    v_error := public.tkp_validate(v_task.record_id, v_rule);
    if v_error is not null then
      return jsonb_build_object('ok', false, 'rule', v_rule, 'error', v_error);
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'rule', null, 'error', null);
end;
$$;

-- Only `tkp_validate_task` is callable by signed-in users; the rest is for
-- server commands.
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.tkp_validate_iso_date(text)',
    'public.tkp_validate_previous_business_day(text)',
    'public.tkp_validate_positive_number(text)',
    'public.tkp_validate_option_name(jsonb, text)',
    'public.tkp_validate_file_entries(jsonb, jsonb)',
    'public.tkp_validate_revision_file_count(jsonb, text)',
    'public.tkp_validate(text, text)',
    'public.tkp_validate_rules(public.automation_tasks)',
    'public.tkp_validate_task(text)'
  ]
  loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', v_fn);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', v_fn);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.tkp_validate_task(text) to authenticated';
  end if;
end $$;

notify pgrst, 'reload schema';
