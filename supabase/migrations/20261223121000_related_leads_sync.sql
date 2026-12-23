-- Идемпотентная синхронизация связанных лидов по составу отделов разбора ТКП.
-- Читает related_leads_settings и определения сущностей по именам.

create or replace function public.related_leads_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value from public.app_documents where key = 'related_leads_settings'),
    '{}'::jsonb
  );
$$;

create or replace function public.related_leads_option_id(
  p_field jsonb,
  p_label text
)
returns text
language sql
stable
as $$
  select o ->> 'id'
  from jsonb_array_elements(coalesce(p_field -> 'listOptions', '[]'::jsonb)) o
  where public.related_leads_norm(o ->> 'name') = public.related_leads_norm(p_label)
  limit 1;
$$;

create or replace function public.related_leads_is_working_day(p_date date)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cal jsonb := coalesce(
    (select value from public.app_documents where key = 'work-calendar'),
    '{}'::jsonb
  );
  v_weekends int[] := array[0, 6];
  v_dow int := extract(dow from p_date)::int;
  v_day jsonb;
  v_start date;
  v_end date;
begin
  if jsonb_typeof(v_cal -> 'weekendDays') = 'array' then
    select coalesce(array_agg(value::int), v_weekends)
      into v_weekends
    from jsonb_array_elements_text(v_cal -> 'weekendDays') as t(value);
  end if;

  for v_day in
    select value from jsonb_array_elements(coalesce(v_cal -> 'specialDays', '[]'::jsonb))
  loop
    begin
      v_start := nullif(v_day ->> 'date', '')::date;
      v_end := coalesce(nullif(v_day ->> 'endDate', '')::date, v_start);
    exception when others then
      continue;
    end;
    if v_start is not null and p_date between v_start and v_end then
      if v_day ->> 'kind' = 'workday' then
        return true;
      end if;
      if coalesce(v_day ->> 'kind', 'holiday') = 'holiday' then
        return false;
      end if;
    end if;
  end loop;

  return not (v_dow = any (v_weekends));
end;
$$;

create or replace function public.related_leads_add_business_days(
  p_start date,
  p_days int
)
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_left int := abs(coalesce(p_days, 0));
  v_step int := case when p_days < 0 then -1 else 1 end;
  v_date date := p_start;
  v_guard int := 0;
begin
  if p_start is null or v_left = 0 then
    return p_start;
  end if;
  while v_left > 0 and v_guard < 366 loop
    v_date := v_date + v_step;
    if public.related_leads_is_working_day(v_date) then
      v_left := v_left - 1;
    end if;
    v_guard := v_guard + 1;
  end loop;
  return v_date;
end;
$$;

create or replace function public.related_leads_shift_datetime(
  p_value text,
  p_days int
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := nullif(btrim(coalesce(p_value, '')), '');
  v_date date;
  v_next date;
begin
  if v_raw is null then
    return '';
  end if;
  begin
    v_date := left(v_raw, 10)::date;
  exception when others then
    return v_raw;
  end;
  v_next := public.related_leads_add_business_days(v_date, p_days);
  if length(v_raw) > 10 then
    return to_char(v_next, 'YYYY-MM-DD') || substr(v_raw, 11);
  end if;
  return to_char(v_next, 'YYYY-MM-DD');
end;
$$;

create or replace function public.related_leads_user_name(p_user_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_name jsonb := public.related_leads_name_field('entity-system-users');
begin
  if p_user_id is null or v_name is null then
    return '';
  end if;
  return coalesce(
    (
      select r.field_values ->> (v_name ->> 'id')
      from public.entity_records r
      where r.entity_id = 'entity-system-users'
        and (r.id = p_user_id or r.auth_user_id = p_user_id)
      limit 1
    ),
    ''
  );
end;
$$;

create or replace function public.related_leads_lead_legal_id(p_lead public.entity_records)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead_entity text := p_lead.entity_id;
  v_funnel_field jsonb := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_funnel_id text;
  v_funnel_entity text;
  v_legal_field jsonb;
begin
  if v_funnel_field is null then
    return null;
  end if;
  v_funnel_id := (public.er_relation_ids(p_lead.field_values ->> (v_funnel_field ->> 'id')))[1];
  v_funnel_entity := v_funnel_field ->> 'relationEntityId';
  if v_funnel_id is null or v_funnel_entity is null then
    return null;
  end if;
  v_legal_field := public.related_leads_field(v_funnel_entity, 'Юр лицо', 'relation');
  if v_legal_field is null then
    v_legal_field := public.related_leads_field(v_funnel_entity, 'Юрлицо', 'relation');
  end if;
  if v_legal_field is null then
    return null;
  end if;
  return (
    select (public.er_relation_ids(f.field_values ->> (v_legal_field ->> 'id')))[1]
    from public.entity_records f
    where f.id = v_funnel_id
  );
end;
$$;

create or replace function public.related_leads_filter_groups(
  p_value text,
  p_department_ids text[]
)
returns text
language plpgsql
immutable
as $$
declare
  v_parsed jsonb;
  v_root jsonb;
  v_child jsonb;
  v_children jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if p_value is null or btrim(p_value) = '' then
    return '';
  end if;
  begin
    v_parsed := p_value::jsonb;
  exception when others then
    return '';
  end;
  if jsonb_typeof(v_parsed) <> 'array' then
    return '';
  end if;
  for v_root in select value from jsonb_array_elements(v_parsed)
  loop
    v_children := '[]'::jsonb;
    for v_child in
      select value from jsonb_array_elements(coalesce(v_root -> 'children', '[]'::jsonb))
    loop
      if (v_child ->> 'id') = any (p_department_ids) then
        v_children := v_children || jsonb_build_array(v_child);
      end if;
    end loop;
    if jsonb_array_length(v_children) > 0 then
      v_out := v_out || jsonb_build_array(
        jsonb_build_object('id', v_root ->> 'id', 'children', v_children)
      );
    end if;
  end loop;
  if jsonb_array_length(v_out) = 0 then
    return '';
  end if;
  return v_out::text;
end;
$$;

create or replace function public.related_leads_protocol_note(p_lead_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_protocol text := public.related_leads_entity_id(array['Протокол запуска']);
  v_lead_field jsonb;
  v_stages jsonb;
  v_start jsonb;
  v_issue jsonb;
  v_about jsonb;
  v_row public.entity_records%rowtype;
  v_parts text[] := array[]::text[];
  v_stage_ids text[];
  v_stage_names text;
begin
  if v_protocol is null then
    return '';
  end if;
  v_lead_field := public.related_leads_field(v_protocol, 'Лид', 'relation');
  if v_lead_field is null then
    return '';
  end if;
  select * into v_row
  from public.entity_records r
  where r.entity_id = v_protocol
    and p_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
  order by r.created_at desc
  limit 1;
  if not found then
    return '';
  end if;

  v_stages := public.related_leads_field(v_protocol, 'Стадии проекта', 'list');
  v_start := public.related_leads_field(v_protocol, 'Срок старта проекта', 'datetime');
  v_issue := public.related_leads_field(v_protocol, 'Срок выдачи документации', 'datetime');
  v_about := public.related_leads_field(v_protocol, 'Краткое описание объекта ГИПом', 'textarea');

  if v_stages is not null then
    v_stage_ids := public.er_relation_ids(v_row.field_values ->> (v_stages ->> 'id'));
    select string_agg(o ->> 'name', ', ')
      into v_stage_names
    from jsonb_array_elements(coalesce(v_stages -> 'listOptions', '[]'::jsonb)) o
    where o ->> 'id' = any (v_stage_ids);
    if coalesce(v_stage_names, '') <> '' then
      v_parts := v_parts || ('Стадии: ' || v_stage_names);
    end if;
  end if;
  if v_start is not null and coalesce(v_row.field_values ->> (v_start ->> 'id'), '') <> '' then
    v_parts := v_parts || ('Старт: ' || (v_row.field_values ->> (v_start ->> 'id')));
  end if;
  if v_issue is not null and coalesce(v_row.field_values ->> (v_issue ->> 'id'), '') <> '' then
    v_parts := v_parts || ('Выдача: ' || (v_row.field_values ->> (v_issue ->> 'id')));
  end if;
  if v_about is not null and coalesce(v_row.field_values ->> (v_about ->> 'id'), '') <> '' then
    v_parts := v_parts || (v_row.field_values ->> (v_about ->> 'id'));
  end if;
  if cardinality(v_parts) = 0 then
    return '';
  end if;
  return 'Протокол запуска. ' || array_to_string(v_parts, '. ');
end;
$$;

create or replace function public.related_leads_find_contact(
  p_counterparty_id text,
  p_person_name text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_contacts text := public.related_leads_entity_id(array['Контакты', 'Контакт']);
  v_fio jsonb;
  v_cp jsonb;
  v_id text;
  v_want text := public.related_leads_norm(p_person_name);
begin
  if v_contacts is null or p_counterparty_id is null or v_want = '' then
    return null;
  end if;
  v_fio := public.related_leads_field(v_contacts, 'ФИО', 'text');
  v_cp := public.related_leads_field(v_contacts, 'Контрагент', 'relation');
  if v_fio is null or v_cp is null then
    return null;
  end if;
  select c.id into v_id
  from public.entity_records c
  where c.entity_id = v_contacts
    and p_counterparty_id = any (public.er_relation_ids(c.field_values ->> (v_cp ->> 'id')))
    and public.related_leads_norm(c.field_values ->> (v_fio ->> 'id')) = v_want
  order by c.created_at, c.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.related_leads_write_child_status(
  p_child_id text,
  p_status_label text,
  p_error text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_status jsonb := public.related_leads_field(v_lead, 'Статус создания связанного лида', 'list');
  v_error jsonb := public.related_leads_field(v_lead, 'Ошибка связанного лида', 'textarea');
  v_option text;
  v_patch jsonb := '{}'::jsonb;
begin
  if p_child_id is null then
    return;
  end if;
  if v_status is not null then
    v_option := public.related_leads_option_id(v_status, p_status_label);
    if v_option is not null then
      v_patch := v_patch || jsonb_build_object(v_status ->> 'id', v_option);
    end if;
  end if;
  if v_error is not null then
    v_patch := v_patch || jsonb_build_object(v_error ->> 'id', coalesce(p_error, ''));
  end if;
  if v_patch <> '{}'::jsonb then
    update public.entity_records
    set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
        updated_at = now()
    where id = p_child_id;
  end if;
end;
$$;

create or replace function public.related_leads_sync(p_tkp_record_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.related_leads_config();
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_tkp public.entity_records%rowtype;
  v_lead public.entity_records%rowtype;
  v_groups jsonb;
  v_lead_link jsonb;
  v_parent_legal text;
  v_dept_ids text[];
  v_dept_id text;
  v_dept_name text;
  v_row jsonb;
  v_legal_id text;
  v_groups_by_legal jsonb := '{}'::jsonb;
  v_legal_key text;
  v_bucket jsonb;
  v_child_id text;
  v_child public.entity_records%rowtype;
  v_created boolean;
  v_funnel_id text;
  v_gi text;
  v_short text;
  v_parent_name text;
  v_title text;
  v_cp_id text;
  v_contact_id text;
  v_manager_name text;
  v_author_name text;
  v_desired jsonb;
  v_last jsonb;
  v_patch jsonb;
  v_field_id text;
  v_current text;
  v_prev text;
  v_next text;
  v_sync_ids text[];
  v_stage jsonb;
  v_draft text;
  v_decision text;
  v_stage_now text;
  v_has_tasks boolean;
  v_error text;
  v_result jsonb := '[]'::jsonb;
  v_legal_row jsonb;
  v_dept_row jsonb;
  v_ipk_legal text := nullif(v_cfg ->> 'ipkLegalEntityId', '');
  v_ipk_funnel text := nullif(v_cfg ->> 'ipkForeignFunnelId', '');
  v_name_field jsonb;
  v_funnel_field jsonb;
  v_manager_field jsonb;
  v_cp_field jsonb;
  v_contact_field jsonb;
  v_deadline_field jsonb;
  v_start_field jsonb;
  v_issue_field jsonb;
  v_comment_field jsonb;
  v_gip_comment_field jsonb;
  v_category_field jsonb;
  v_stage_dept_field jsonb;
  v_directions_field jsonb;
  v_parent_field jsonb;
  v_status_field jsonb;
  v_published int;
  v_dept_ids_for_legal text[];
  v_protocol text;
begin
  if auth.uid() is null then
    raise exception 'Недостаточно прав для синхронизации связанных лидов';
  end if;
  if current_setting('related_leads.syncing', true) = '1' then
    return '[]'::jsonb;
  end if;
  perform set_config('related_leads.syncing', '1', true);

  if v_tkp_entity is null or v_lead_entity is null then
    return jsonb_build_array(jsonb_build_object('error', 'Не найдены сущности лида или разбора ТКП'));
  end if;

  select * into v_tkp
  from public.entity_records
  where id = p_tkp_record_id and entity_id = v_tkp_entity;
  if not found then
    raise exception 'Разбор ТКП не найден';
  end if;

  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_groups is null or v_lead_link is null then
    return jsonb_build_array(jsonb_build_object('error', 'На разборе ТКП нет поля отделов или лида'));
  end if;

  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1]
    and entity_id = v_lead_entity;
  if not found then
    return '[]'::jsonb;
  end if;

  -- Связанный лид сам ведёт свой цикл и не порождает следующий уровень.
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  if v_parent_field is not null
     and coalesce((public.er_relation_ids(v_lead.field_values ->> (v_parent_field ->> 'id')))[1], '') <> '' then
    return '[]'::jsonb;
  end if;

  v_parent_legal := public.related_leads_lead_legal_id(v_lead);
  v_dept_ids := public.automation_relation_groups_leaf_ids(
    v_tkp.field_values ->> (v_groups ->> 'id')
  );

  foreach v_dept_id in array coalesce(v_dept_ids, array[]::text[])
  loop
    select d.field_values ->> (public.related_leads_name_field(v_dept_entity) ->> 'id')
      into v_dept_name
    from public.entity_records d
    where d.id = v_dept_id and d.entity_id = v_dept_entity;
    if public.related_leads_norm(v_dept_name) = 'гип' then
      continue;
    end if;

    v_row := null;
    select value into v_row
    from jsonb_array_elements(coalesce(v_cfg -> 'departments', '[]'::jsonb))
    where value ->> 'departmentId' = v_dept_id
    limit 1;
    if v_row is null then
      continue;
    end if;
    v_legal_id := nullif(v_row ->> 'legalEntityId', '');
    if v_legal_id is null or v_legal_id = v_parent_legal then
      continue;
    end if;

    v_bucket := coalesce(v_groups_by_legal -> v_legal_id, jsonb_build_object(
      'departmentIds', '[]'::jsonb,
      'funnelId', '',
      'chiefEngineerUserId', '',
      'shortName', ''
    ));
    v_bucket := jsonb_set(
      v_bucket,
      '{departmentIds}',
      coalesce(v_bucket -> 'departmentIds', '[]'::jsonb) || jsonb_build_array(v_dept_id)
    );
    if coalesce(v_bucket ->> 'funnelId', '') = '' then
      v_bucket := jsonb_set(v_bucket, '{funnelId}', to_jsonb(coalesce(v_row ->> 'funnelId', '')));
    end if;
    if coalesce(v_bucket ->> 'chiefEngineerUserId', '') = '' then
      v_bucket := jsonb_set(
        v_bucket,
        '{chiefEngineerUserId}',
        to_jsonb(coalesce(v_row ->> 'chiefEngineerUserId', ''))
      );
    end if;
    if coalesce(v_bucket ->> 'shortName', '') = '' then
      v_bucket := jsonb_set(v_bucket, '{shortName}', to_jsonb(coalesce(v_row ->> 'shortName', v_dept_name, '')));
    end if;
    v_groups_by_legal := jsonb_set(v_groups_by_legal, array[v_legal_id], v_bucket, true);
  end loop;

  v_name_field := public.related_leads_name_field(v_lead_entity);
  v_funnel_field := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_manager_field := public.related_leads_field(v_lead_entity, 'Менеджер', 'relation');
  v_cp_field := public.related_leads_field(v_lead_entity, 'Контрагент', 'relation');
  v_contact_field := public.related_leads_field(v_lead_entity, 'Контакт', 'relation');
  v_deadline_field := public.related_leads_field(v_lead_entity, 'Желаемый срок предоставления ТКП заказчику', 'datetime');
  v_start_field := public.related_leads_field(v_lead_entity, 'Дата старта проекта', 'datetime');
  v_issue_field := public.related_leads_field(v_lead_entity, 'Срок выдачи документации', 'datetime');
  v_comment_field := public.related_leads_field(v_lead_entity, 'Комментарий менеджера', 'textarea');
  v_gip_comment_field := public.related_leads_field(v_lead_entity, 'Комментарий ГИПу', 'textarea');
  v_category_field := public.related_leads_field(v_lead_entity, 'Категория запроса', 'list');
  v_stage_dept_field := public.related_leads_field(v_lead_entity, 'Стадия/отделы', 'relationGroups');
  v_directions_field := public.related_leads_field(v_lead_entity, 'Направления связанного лида', 'relation');
  v_stage := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_draft := public.related_leads_option_id(v_stage, 'Черновик');
  v_decision := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_parent_name := coalesce(v_lead.field_values ->> (v_name_field ->> 'id'), 'Лид');
  v_protocol := public.related_leads_protocol_note(v_lead.id);

  select coalesce(array_agg(value), array[]::text[])
    into v_sync_ids
  from jsonb_array_elements_text(coalesce(v_cfg -> 'syncFieldIds', '[]'::jsonb));

  for v_legal_key, v_bucket in
    select key, value from jsonb_each(v_groups_by_legal)
  loop
    v_created := false;
    v_error := null;
    v_child_id := null;
    begin
      select l.child_lead_id, l.last_synced
        into v_child_id, v_last
      from public.related_lead_links l
      where l.parent_lead_id = v_lead.id
        and l.legal_entity_id = v_legal_key;

      if v_child_id is not null then
        select * into v_child from public.entity_records where id = v_child_id;
        if not found then
          v_child_id := null;
        end if;
      end if;

      if v_child_id is null and v_parent_field is not null then
        select r.id into v_child_id
        from public.entity_records r
        join public.related_lead_links l
          on l.child_lead_id = r.id
        where l.parent_lead_id = v_lead.id
          and l.legal_entity_id = v_legal_key
        limit 1;
      end if;

      v_funnel_id := nullif(v_bucket ->> 'funnelId', '');
      v_gi := nullif(v_bucket ->> 'chiefEngineerUserId', '');
      v_short := coalesce(nullif(v_bucket ->> 'shortName', ''), 'Лид');

      select value into v_legal_row
      from jsonb_array_elements(coalesce(v_cfg -> 'legalEntities', '[]'::jsonb))
      where value ->> 'legalEntityId' = v_legal_key
      limit 1;
      if v_funnel_id is null then
        v_funnel_id := nullif(v_legal_row ->> 'defaultFunnelId', '');
      end if;
      if v_ipk_legal is not null
         and v_legal_key = v_ipk_legal
         and v_parent_legal is distinct from v_ipk_legal
         and v_ipk_funnel is not null then
        v_funnel_id := v_ipk_funnel;
      end if;

      -- Контрагент связанного лида — юрлицо основного лида как внутренний заказчик.
      v_cp_id := null;
      select nullif(value ->> 'counterpartyId', '') into v_cp_id
      from jsonb_array_elements(coalesce(v_cfg -> 'legalEntities', '[]'::jsonb))
      where value ->> 'legalEntityId' = v_parent_legal
      limit 1;

      v_manager_name := public.related_leads_user_name(
        (public.er_relation_ids(v_lead.field_values ->> (v_manager_field ->> 'id')))[1]
      );
      v_author_name := public.related_leads_user_name(coalesce(v_lead.created_by, v_lead.auth_user_id));
      v_contact_id := public.related_leads_find_contact(v_cp_id, v_manager_name);
      if v_contact_id is null then
        v_contact_id := public.related_leads_find_contact(v_cp_id, v_author_name);
      end if;
      if v_contact_id is null and v_contact_field is not null then
        v_contact_id := (public.er_relation_ids(v_lead.field_values ->> (v_contact_field ->> 'id')))[1];
      end if;

      if v_funnel_id is null then
        raise exception 'В настройках связанных лидов не задана воронка для юрлица';
      end if;
      if v_gi is null then
        raise exception 'В настройках связанных лидов не задан главный инженер';
      end if;

      select coalesce(array_agg(value), array[]::text[])
        into v_dept_ids_for_legal
      from jsonb_array_elements_text(coalesce(v_bucket -> 'departmentIds', '[]'::jsonb));

      v_title := v_short || '_' || v_parent_name;
      v_desired := jsonb_build_object();
      if v_name_field is not null then
        v_desired := v_desired || jsonb_build_object(v_name_field ->> 'id', v_title);
      end if;
      if v_funnel_field is not null then
        v_desired := v_desired || jsonb_build_object(v_funnel_field ->> 'id', v_funnel_id);
      end if;
      if v_manager_field is not null then
        v_desired := v_desired || jsonb_build_object(v_manager_field ->> 'id', v_gi);
      end if;
      if v_cp_field is not null and v_cp_id is not null then
        v_desired := v_desired || jsonb_build_object(v_cp_field ->> 'id', v_cp_id);
      end if;
      if v_contact_field is not null and v_contact_id is not null then
        v_desired := v_desired || jsonb_build_object(v_contact_field ->> 'id', v_contact_id);
      end if;
      if v_deadline_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_deadline_field ->> 'id',
          public.related_leads_shift_datetime(v_lead.field_values ->> (v_deadline_field ->> 'id'), -1)
        );
      end if;
      if v_start_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_start_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_start_field ->> 'id'), '')
        );
      end if;
      if v_issue_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_issue_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_issue_field ->> 'id'), '')
        );
      end if;
      if v_comment_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_comment_field ->> 'id',
          coalesce(
            nullif(v_lead.field_values ->> (v_comment_field ->> 'id'), ''),
            v_protocol,
            ''
          )
        );
        if coalesce(v_desired ->> (v_comment_field ->> 'id'), '') = '' and v_protocol <> '' then
          v_desired := jsonb_set(v_desired, array[v_comment_field ->> 'id'], to_jsonb(v_protocol));
        elsif v_protocol <> ''
          and position(v_protocol in coalesce(v_desired ->> (v_comment_field ->> 'id'), '')) = 0
          and coalesce(v_lead.field_values ->> (v_comment_field ->> 'id'), '') = '' then
          v_desired := jsonb_set(v_desired, array[v_comment_field ->> 'id'], to_jsonb(v_protocol));
        end if;
      end if;
      if v_gip_comment_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_gip_comment_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_gip_comment_field ->> 'id'), '')
        );
      end if;
      if v_category_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_category_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_category_field ->> 'id'), '')
        );
      end if;
      if v_stage_dept_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_stage_dept_field ->> 'id',
          public.related_leads_filter_groups(
            v_tkp.field_values ->> (v_groups ->> 'id'),
            v_dept_ids_for_legal
          )
        );
      end if;
      if v_directions_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_directions_field ->> 'id',
          array_to_string(v_dept_ids_for_legal, ',')
        );
      end if;
      if v_parent_field is not null then
        v_desired := v_desired || jsonb_build_object(v_parent_field ->> 'id', v_lead.id);
      end if;

      if v_child_id is null then
        v_child_id := 'record-' || gen_random_uuid()::text;
        v_published := coalesce(
          (select published_version from public.entities where id = v_lead_entity),
          1
        );
        insert into public.entity_records (
          id, entity_id, field_values, schema_version, created_by, auth_user_id
        ) values (
          v_child_id,
          v_lead_entity,
          v_desired || jsonb_build_object(
            coalesce(v_stage ->> 'id', 'stage'),
            coalesce(v_draft, '')
          ),
          v_published,
          v_lead.created_by,
          v_lead.auth_user_id
        );
        v_created := true;
        v_last := '{}'::jsonb;
      else
        select * into v_child from public.entity_records where id = v_child_id;
        v_patch := '{}'::jsonb;
        for v_field_id, v_next in select key, value from jsonb_each_text(v_desired)
        loop
          if cardinality(v_sync_ids) > 0
             and not (v_field_id = any (v_sync_ids))
             and v_field_id is distinct from (v_parent_field ->> 'id') then
            continue;
          end if;
          v_current := coalesce(v_child.field_values ->> v_field_id, '');
          v_prev := coalesce(v_last ->> v_field_id, '');
          if v_current = '' or v_current = v_prev or v_created then
            v_patch := v_patch || jsonb_build_object(v_field_id, coalesce(v_next, ''));
          end if;
        end loop;
        if v_patch <> '{}'::jsonb then
          update public.entity_records
          set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
              updated_at = now()
          where id = v_child_id;
        end if;
      end if;

      select * into v_child from public.entity_records where id = v_child_id;
      v_stage_now := coalesce(v_child.field_values ->> (v_stage ->> 'id'), '');
      select exists (
        select 1 from public.automation_tasks t where t.record_id = v_child_id
      ) into v_has_tasks;

      if v_decision is not null
         and (v_stage_now = '' or v_stage_now = v_draft or not v_has_tasks) then
        if v_stage_now = v_decision and not v_has_tasks and v_draft is not null then
          update public.entity_records
          set field_values = field_values || jsonb_build_object(v_stage ->> 'id', v_draft),
              updated_at = now()
          where id = v_child_id;
        end if;
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_stage ->> 'id', v_decision),
            updated_at = now()
        where id = v_child_id;
      end if;

      perform public.related_leads_write_child_status(v_child_id, 'Создан', '');

      insert into public.related_lead_links (
        parent_lead_id, legal_entity_id, child_lead_id, status, error, last_synced, updated_at
      ) values (
        v_lead.id, v_legal_key, v_child_id, 'created', null, v_desired, now()
      )
      on conflict (parent_lead_id, legal_entity_id) do update
        set child_lead_id = excluded.child_lead_id,
            status = 'created',
            error = null,
            last_synced = excluded.last_synced,
            updated_at = now();

      v_result := v_result || jsonb_build_array(jsonb_build_object(
        'parentLeadId', v_lead.id,
        'legalEntityId', v_legal_key,
        'childLeadId', v_child_id,
        'created', v_created,
        'status', 'created',
        'error', null
      ));
    exception when others then
      v_error := SQLERRM;
      if v_child_id is not null then
        perform public.related_leads_write_child_status(v_child_id, 'Ошибка', v_error);
      end if;
      insert into public.related_lead_links (
        parent_lead_id, legal_entity_id, child_lead_id, status, error, last_synced, updated_at
      ) values (
        v_lead.id, v_legal_key, v_child_id, 'error', v_error, coalesce(v_last, '{}'::jsonb), now()
      )
      on conflict (parent_lead_id, legal_entity_id) do update
        set child_lead_id = coalesce(excluded.child_lead_id, public.related_lead_links.child_lead_id),
            status = 'error',
            error = excluded.error,
            updated_at = now();
      v_result := v_result || jsonb_build_array(jsonb_build_object(
        'parentLeadId', v_lead.id,
        'legalEntityId', v_legal_key,
        'childLeadId', v_child_id,
        'created', false,
        'status', 'error',
        'error', v_error
      ));
    end;
  end loop;

  return v_result;
end;
$$;

create or replace function public.related_leads_sync_lead(p_lead_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_field jsonb;
  v_tkp_id text;
begin
  v_lead_field := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_tkp_entity is null or v_lead_field is null then
    return '[]'::jsonb;
  end if;
  select r.id into v_tkp_id
  from public.entity_records r
  where r.entity_id = v_tkp_entity
    and p_lead_id = any (public.er_relation_ids(r.field_values ->> (v_lead_field ->> 'id')))
  order by r.updated_at desc nulls last, r.created_at desc
  limit 1;
  if v_tkp_id is null then
    return '[]'::jsonb;
  end if;
  return public.related_leads_sync(v_tkp_id);
end;
$$;

create or replace function public.related_leads_list(p_parent_lead_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'parentLeadId', l.parent_lead_id,
    'legalEntityId', l.legal_entity_id,
    'childLeadId', l.child_lead_id,
    'status', l.status,
    'error', l.error
  ) order by l.updated_at), '[]'::jsonb)
  from public.related_lead_links l
  where l.parent_lead_id = p_parent_lead_id;
$$;

create or replace function public.related_leads_on_tkp_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_groups jsonb;
  v_field text;
begin
  if v_tkp_entity is null or new.entity_id is distinct from v_tkp_entity then
    return new;
  end if;
  if current_setting('related_leads.syncing', true) = '1' then
    return new;
  end if;
  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  v_field := v_groups ->> 'id';
  if v_field is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and coalesce(old.field_values ->> v_field, '') = coalesce(new.field_values ->> v_field, '') then
    return new;
  end if;
  if coalesce(new.field_values ->> v_field, '') = '' then
    return new;
  end if;
  begin
    perform public.related_leads_sync(new.id);
  exception when others then
    raise warning 'related_leads_sync: %', SQLERRM;
  end;
  return new;
end;
$$;

drop trigger if exists entity_records_related_leads_tkp on public.entity_records;
create trigger entity_records_related_leads_tkp
  after insert or update of field_values on public.entity_records
  for each row
  execute function public.related_leads_on_tkp_change();

-- Просмотр связанного лида, если виден основной лид.
create or replace function public.er_related_lead_parent_visible(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lead text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_field jsonb;
  v_parent_id text;
  v_parent public.entity_records%rowtype;
begin
  if v_lead is null or p_record.entity_id is distinct from v_lead then
    return false;
  end if;
  v_field := public.related_leads_field(v_lead, 'Основной лид', 'relation');
  if v_field is null then
    return false;
  end if;
  v_parent_id := (public.er_relation_ids(p_record.field_values ->> (v_field ->> 'id')))[1];
  if v_parent_id is null then
    return false;
  end if;
  select * into v_parent
  from public.entity_records
  where id = v_parent_id and entity_id = v_lead;
  if not found then
    return false;
  end if;
  return public.er_record_visible_data_scope(p_viewer, v_parent, 0, array[]::text[])
     and public.er_record_matches_legal_entities_allowing_own(p_viewer, v_parent);
end;
$$;

create or replace function public.er_record_visible(
  p_viewer jsonb,
  p_record public.entity_records
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select (
      public.er_record_visible_data_scope(p_viewer, p_record, 0, array[]::text[])
      or public.er_related_lead_parent_visible(p_viewer, p_record)
    )
    and (
      public.er_record_matches_legal_entities_allowing_own(p_viewer, p_record)
      or public.er_related_lead_parent_visible(p_viewer, p_record)
    );
$$;

grant execute on function public.related_leads_sync(text) to authenticated;
grant execute on function public.related_leads_sync_lead(text) to authenticated;
grant execute on function public.related_leads_list(text) to authenticated;
grant execute on function public.related_leads_config() to authenticated;
