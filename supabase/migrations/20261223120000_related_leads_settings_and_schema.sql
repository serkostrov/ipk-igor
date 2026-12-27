-- Связанные лиды: поля лида, журнал синхронизации и стартовая матрица.
-- Сущности, поля и записи ищутся по именам. Литералы id стенда не используются.

create or replace function public.related_leads_norm(p_text text)
returns text
language sql
immutable
as $$
  select public.er_norm_name_e(coalesce(p_text, ''));
$$;

create or replace function public.related_leads_org_key(p_text text)
returns text
language sql
immutable
as $$
  select regexp_replace(
    regexp_replace(public.related_leads_norm(p_text), '[«»"“”]', '', 'g'),
    '\s+',
    ' ',
    'g'
  );
$$;

create or replace function public.related_leads_entity_id(p_names text[])
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id text;
begin
  select e.id into v_id
  from public.entities e
  where public.related_leads_norm(e.definition ->> 'name') = any (
      select public.related_leads_norm(n) from unnest(p_names) n
    )
    or public.related_leads_norm(e.definition ->> 'namePlural') = any (
      select public.related_leads_norm(n) from unnest(p_names) n
    )
  order by e.created_at, e.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.related_leads_field(
  p_entity_id text,
  p_name text,
  p_type text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb;
begin
  if p_entity_id is null then
    return null;
  end if;
  select f into v_field
  from jsonb_array_elements(
    public.er_entity_fields(public.er_entity_def(p_entity_id))
  ) with ordinality as t(f, n)
  where public.related_leads_norm(public.er_field_display_name(f))
      = public.related_leads_norm(p_name)
    and (p_type is null or f ->> 'type' = p_type)
  order by n
  limit 1;
  return v_field;
end;
$$;

create or replace function public.related_leads_name_field(p_entity_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb;
begin
  select f into v_field
  from jsonb_array_elements(
    public.er_entity_fields(public.er_entity_def(p_entity_id))
  ) with ordinality as t(f, n)
  where coalesce((f ->> 'locked')::boolean, false)
     or public.related_leads_norm(f ->> 'name') in ('название', 'наименование', 'фио')
  order by case when coalesce((f ->> 'locked')::boolean, false) then 0 else 1 end, n
  limit 1;
  return v_field;
end;
$$;

create or replace function public.related_leads_record_id_by_name(
  p_entity_id text,
  p_name text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb := public.related_leads_name_field(p_entity_id);
  v_id text;
  v_want text := public.related_leads_org_key(p_name);
begin
  if p_entity_id is null or v_field is null or v_want = '' then
    return null;
  end if;
  select r.id into v_id
  from public.entity_records r
  where r.entity_id = p_entity_id
    and public.related_leads_org_key(r.field_values ->> (v_field ->> 'id')) = v_want
  order by r.created_at, r.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.related_leads_blank_field(
  p_name text,
  p_type text,
  p_extra jsonb default '{}'::jsonb
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', 'field-related-lead-' || replace(gen_random_uuid()::text, '-', ''),
    'name', p_name,
    'type', p_type,
    'hint', '',
    'group', '',
    'tabId', 'overview',
    'required', false,
    'locked', false,
    'systemKey', null,
    'showInTable', true,
    'showInFilters', true,
    'showOnRecord', true,
    'showOnCreate', false,
    'visibilityConditions', '[]'::jsonb,
    'includeInTotal', false,
    'colSpan', 1,
    'rowSpan', 1,
    'decimals', 2,
    'listFixed', false,
    'listOptions', '[]'::jsonb,
    'listMultiple', false,
    'listUseColors', true,
    'listAllowOther', false,
    'listShowEmptyValue', true,
    'booleanInline', false,
    'datetimeWithTime', false,
    'relationEntityId', null,
    'relationMultiple', false,
    'relationSpawnPerUser', false,
    'relationCascadeDelete', false,
    'unitSuffix', null,
    'sumFieldIds', '[]'::jsonb,
    'tableOrder', 100,
    'tableWidthPercent', null,
    'listSourceFieldId', null,
    'listDependsOnFieldId', null
  ) || coalesce(p_extra, '{}'::jsonb);
$$;

create table if not exists public.related_lead_links (
  parent_lead_id text not null,
  legal_entity_id text not null,
  child_lead_id text,
  status text not null default 'pending',
  error text,
  last_synced jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (parent_lead_id, legal_entity_id)
);

create unique index if not exists related_lead_links_child_uidx
  on public.related_lead_links (child_lead_id)
  where child_lead_id is not null;

alter table public.related_lead_links enable row level security;

drop policy if exists related_lead_links_select on public.related_lead_links;
create policy related_lead_links_select
  on public.related_lead_links
  for select
  to authenticated
  using (true);

grant select on public.related_lead_links to authenticated;

do $$
declare
  v_lead_id text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_dept_id text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_def jsonb;
  v_fields jsonb;
  v_next int;
  v_changed boolean := false;
begin
  if v_lead_id is null or v_dept_id is null then
    return;
  end if;

  select definition into v_def from public.entities where id = v_lead_id for update;
  if v_def is null then
    return;
  end if;
  v_fields := coalesce(v_def -> 'fields', '[]'::jsonb);

  if public.related_leads_field(v_lead_id, 'Основной лид', 'relation') is null then
    v_fields := v_fields || jsonb_build_array(
      public.related_leads_blank_field(
        'Основной лид',
        'relation',
        jsonb_build_object(
          'relationEntityId', v_lead_id,
          'showInTable', false,
          'hint', 'Родительский лид, если эта карточка создана по отделам другого юрлица'
        )
      )
    );
    v_changed := true;
  end if;

  if public.related_leads_field(v_lead_id, 'Направления связанного лида', 'relation') is null then
    v_fields := v_fields || jsonb_build_array(
      public.related_leads_blank_field(
        'Направления связанного лида',
        'relation',
        jsonb_build_object(
          'relationEntityId', v_dept_id,
          'relationMultiple', true,
          'showInTable', false
        )
      )
    );
    v_changed := true;
  end if;

  if public.related_leads_field(v_lead_id, 'Статус создания связанного лида', 'list') is null then
    v_fields := v_fields || jsonb_build_array(
      public.related_leads_blank_field(
        'Статус создания связанного лида',
        'list',
        jsonb_build_object(
          'listFixed', true,
          'showInTable', false,
          'listOptions', jsonb_build_array(
            jsonb_build_object('id', 'list-related-lead-created', 'name', 'Создан', 'color', '#22c55e', 'parentOptionId', null),
            jsonb_build_object('id', 'list-related-lead-error', 'name', 'Ошибка', 'color', '#ef4444', 'parentOptionId', null)
          )
        )
      )
    );
    v_changed := true;
  end if;

  if public.related_leads_field(v_lead_id, 'Ошибка связанного лида', 'textarea') is null then
    v_fields := v_fields || jsonb_build_array(
      public.related_leads_blank_field(
        'Ошибка связанного лида',
        'textarea',
        jsonb_build_object('showInTable', false, 'showInFilters', false)
      )
    );
    v_changed := true;
  end if;

  if not v_changed then
    return;
  end if;

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce((select published_version from public.entities where id = v_lead_id), 1) + 1;
  update public.entities
  set definition = v_def, published_version = v_next, updated_at = now()
  where id = v_lead_id;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (v_lead_id, v_next, v_def, 'Поля связанных лидов')
  on conflict (entity_id, version) do nothing;
end $$;

-- Стартовая матрица. Повторный запуск не затирает уже сохранённый документ.
do $$
declare
  v_existing jsonb;
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_legal_entity text := public.related_leads_entity_id(array['Юрлицо', 'Юрлица']);
  v_funnel_entity text := public.related_leads_entity_id(array['Воронка', 'Воронки']);
  v_cp_entity text := public.related_leads_entity_id(array['Контрагент', 'Контрагенты']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_dept_name jsonb;
  v_dept_legal jsonb;
  v_dept_head jsonb;
  v_legal_name jsonb;
  v_funnel_name jsonb;
  v_funnel_legal jsonb;
  v_funnel_gi jsonb;
  v_cp_name jsonb;
  v_lead_fields jsonb := '[]'::jsonb;
  v_departments jsonb := '[]'::jsonb;
  v_legals jsonb := '[]'::jsonb;
  v_sync jsonb := '[]'::jsonb;
  v_owned jsonb := '[]'::jsonb;
  v_ipk_legal text;
  v_ipk_funnel text;
  v_row record;
  v_legal_id text;
  v_legal_name_text text;
  v_funnel_id text;
  v_gi text;
  v_short text;
  v_cp_id text;
  v_field jsonb;
  v_sync_names text[] := array[
    'Название', 'Воронка', 'Менеджер', 'Контрагент', 'Контакт', 'Контакт (тех)',
    'Желаемый срок предоставления ТКП заказчику', 'Дата старта проекта',
    'Срок выдачи документации', 'Комментарий менеджера', 'Комментарий ГИПу',
    'Категория запроса', 'Стадия/отделы', 'Направления связанного лида'
  ];
begin
  select value into v_existing
  from public.app_documents
  where key = 'related_leads_settings';
  if v_existing is not null
     and jsonb_typeof(v_existing -> 'departments') = 'array'
     and jsonb_array_length(v_existing -> 'departments') > 0 then
    return;
  end if;

  if v_dept_entity is null or v_legal_entity is null or v_funnel_entity is null then
    return;
  end if;

  v_dept_name := public.related_leads_name_field(v_dept_entity);
  v_dept_legal := public.related_leads_field(v_dept_entity, 'Юрлицо', 'relation');
  v_dept_head := public.related_leads_field(v_dept_entity, 'Руководитель', 'relation');
  v_legal_name := public.related_leads_name_field(v_legal_entity);
  v_funnel_name := public.related_leads_name_field(v_funnel_entity);
  v_funnel_legal := public.related_leads_field(v_funnel_entity, 'Юр лицо', 'relation');
  v_funnel_gi := public.related_leads_field(v_funnel_entity, 'Главный инженер', 'relation');
  v_cp_name := public.related_leads_name_field(v_cp_entity);
  v_ipk_legal := public.related_leads_record_id_by_name(v_legal_entity, 'ООО "Центр ИПК"');
  v_ipk_funnel := public.related_leads_record_id_by_name(v_funnel_entity, 'Проектирование');

  for v_row in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_dept_entity
    order by r.created_at, r.id
  loop
    v_short := coalesce(v_row.field_values ->> (v_dept_name ->> 'id'), '');
    if public.related_leads_norm(v_short) = 'гип' then
      continue;
    end if;
    v_legal_id := (public.er_relation_ids(v_row.field_values ->> (v_dept_legal ->> 'id')))[1];
    if v_legal_id is null then
      continue;
    end if;
    select public.related_leads_org_key(l.field_values ->> (v_legal_name ->> 'id'))
      into v_legal_name_text
    from public.entity_records l
    where l.id = v_legal_id;

    v_funnel_id := null;
    if public.related_leads_norm(v_short) = 'цаи' then
      v_funnel_id := public.related_leads_record_id_by_name(v_funnel_entity, 'Инженерные изыскания');
    elsif public.related_leads_norm(v_short) = 'рискофф' then
      v_funnel_id := public.related_leads_record_id_by_name(v_funnel_entity, 'Спец. разделы, моделирование');
    elsif public.related_leads_norm(v_short) = 'оск' then
      v_funnel_id := public.related_leads_record_id_by_name(v_funnel_entity, 'Обследования, стройконтроль');
    elsif v_legal_id = v_ipk_legal then
      v_funnel_id := v_ipk_funnel;
    else
      select f.id into v_funnel_id
      from public.entity_records f
      where f.entity_id = v_funnel_entity
        and v_legal_id = any (public.er_relation_ids(f.field_values ->> (v_funnel_legal ->> 'id')))
      order by f.created_at, f.id
      limit 1;
    end if;

    v_gi := null;
    if v_funnel_id is not null then
      select (public.er_relation_ids(f.field_values ->> (v_funnel_gi ->> 'id')))[1]
        into v_gi
      from public.entity_records f
      where f.id = v_funnel_id;
    end if;
    if v_gi is null and v_dept_head is not null then
      v_gi := (public.er_relation_ids(v_row.field_values ->> (v_dept_head ->> 'id')))[1];
    end if;

    v_departments := v_departments || jsonb_build_array(jsonb_build_object(
      'departmentId', v_row.id,
      'legalEntityId', v_legal_id,
      'funnelId', coalesce(v_funnel_id, ''),
      'chiefEngineerUserId', coalesce(v_gi, ''),
      'shortName', v_short
    ));
  end loop;

  for v_row in
    select r.id, r.field_values
    from public.entity_records r
    where r.entity_id = v_legal_entity
    order by r.created_at, r.id
  loop
    v_legal_name_text := coalesce(v_row.field_values ->> (v_legal_name ->> 'id'), '');
    v_funnel_id := null;
    select f.id into v_funnel_id
    from public.entity_records f
    where f.entity_id = v_funnel_entity
      and v_row.id = any (public.er_relation_ids(f.field_values ->> (v_funnel_legal ->> 'id')))
    order by case
      when public.related_leads_norm(f.field_values ->> (v_funnel_name ->> 'id')) = 'проектирование' then 0
      else 1
    end, f.created_at
    limit 1;

    v_cp_id := null;
    if v_cp_entity is not null and v_cp_name is not null then
      select c.id into v_cp_id
      from public.entity_records c
      where c.entity_id = v_cp_entity
        and (
          public.related_leads_org_key(c.field_values ->> (v_cp_name ->> 'id'))
            = public.related_leads_org_key(v_legal_name_text)
          or (
            public.related_leads_org_key(v_legal_name_text) like '%центр аи%'
            and public.related_leads_org_key(c.field_values ->> (v_cp_name ->> 'id'))
              like '%анализа и изысканий%'
          )
          or (
            public.related_leads_org_key(v_legal_name_text) like '%новое юрлицо%'
            and public.related_leads_org_key(c.field_values ->> (v_cp_name ->> 'id')) like '%оск%'
          )
          or (
            public.related_leads_org_key(v_legal_name_text) like '%рискофф%'
            and public.related_leads_org_key(c.field_values ->> (v_cp_name ->> 'id')) like '%рискофф%'
          )
          or (
            public.related_leads_org_key(v_legal_name_text) like '%центр ипк%'
            and public.related_leads_org_key(c.field_values ->> (v_cp_name ->> 'id')) like '%центр ипк%'
          )
        )
      order by c.created_at, c.id
      limit 1;
    end if;

    v_legals := v_legals || jsonb_build_array(jsonb_build_object(
      'legalEntityId', v_row.id,
      'counterpartyId', coalesce(v_cp_id, ''),
      'defaultFunnelId', coalesce(v_funnel_id, ''),
      'shortName', v_legal_name_text
    ));
  end loop;

  if v_lead_entity is not null then
    v_lead_fields := public.er_entity_fields(public.er_entity_def(v_lead_entity));
    for v_field in select f from jsonb_array_elements(v_lead_fields) f
    loop
      if public.er_field_display_name(v_field) = any (v_sync_names) then
        v_sync := v_sync || jsonb_build_array(v_field ->> 'id');
      elsif coalesce(v_field ->> 'type', '') not in ('lookup', 'formula', 'rollup', 'numberSum') then
        v_owned := v_owned || jsonb_build_array(v_field ->> 'id');
      end if;
    end loop;
  end if;

  insert into public.app_documents (key, value, updated_at)
  values (
    'related_leads_settings',
    jsonb_build_object(
      'departments', v_departments,
      'legalEntities', v_legals,
      'ipkLegalEntityId', coalesce(v_ipk_legal, ''),
      'ipkForeignFunnelId', coalesce(v_ipk_funnel, ''),
      'syncFieldIds', v_sync,
      'ownedFieldIds', v_owned
    ),
    now()
  )
  on conflict (key) do update
    set value = excluded.value,
        updated_at = now()
    where jsonb_typeof(public.app_documents.value -> 'departments') is distinct from 'array'
       or jsonb_array_length(coalesce(public.app_documents.value -> 'departments', '[]'::jsonb)) = 0;
end $$;
