-- Повторный расчёт ТКП: журнал версий, поля версии/заморозки и документ настроек.
-- Сущности, поля и стадии ищутся по именам. Литералы id стенда не используются.

create or replace function public.tkp_recalc_norm(p_text text)
returns text
language sql
immutable
as $$
  select replace(
    regexp_replace(lower(btrim(coalesce(p_text, ''))), '\s+', ' ', 'g'),
    'ё',
    'е'
  );
$$;

create or replace function public.tkp_recalc_ids(p_value text)
returns text[]
language plpgsql
immutable
as $$
declare
  v_raw text := btrim(coalesce(p_value, ''));
  v_parsed jsonb;
  v_out text[] := array[]::text[];
  v_item text;
begin
  if v_raw = '' then
    return v_out;
  end if;
  if left(v_raw, 1) = '[' then
    begin
      v_parsed := v_raw::jsonb;
      if jsonb_typeof(v_parsed) = 'array' then
        for v_item in
          select btrim(coalesce(el, ''))
          from jsonb_array_elements_text(v_parsed) as el
        loop
          if v_item <> '' and not (v_item = any (v_out)) then
            v_out := v_out || v_item;
          end if;
        end loop;
        return v_out;
      end if;
    exception when others then
      null;
    end;
  end if;
  for v_item in
    select btrim(part)
    from regexp_split_to_table(v_raw, ',') as part
  loop
    if v_item <> '' and not (v_item = any (v_out)) then
      v_out := v_out || v_item;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function public.tkp_recalc_entity_id(p_names text[])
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
  where public.tkp_recalc_norm(e.definition ->> 'name') = any (
      select public.tkp_recalc_norm(n) from unnest(p_names) n
    )
    or public.tkp_recalc_norm(e.definition ->> 'namePlural') = any (
      select public.tkp_recalc_norm(n) from unnest(p_names) n
    )
  order by e.created_at, e.id
  limit 1;
  return v_id;
end;
$$;

create or replace function public.tkp_recalc_field(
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
  from public.entities e
  cross join jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb))
    with ordinality as t(f, n)
  where e.id = p_entity_id
    and public.tkp_recalc_norm(coalesce(nullif(f ->> 'name', ''), f ->> 'label', ''))
      = public.tkp_recalc_norm(p_name)
    and (p_type is null or f ->> 'type' = p_type)
  order by n
  limit 1;
  return v_field;
end;
$$;

create or replace function public.tkp_recalc_field_id(
  p_entity_id text,
  p_name text,
  p_type text default null
)
returns text
language sql
stable
as $$
  select public.tkp_recalc_field(p_entity_id, p_name, p_type) ->> 'id';
$$;

create or replace function public.tkp_recalc_option_id(
  p_entity_id text,
  p_field_name text,
  p_option_name text
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field jsonb := public.tkp_recalc_field(p_entity_id, p_field_name, 'list');
  v_id text;
begin
  if v_field is null then
    return null;
  end if;
  select o ->> 'id' into v_id
  from jsonb_array_elements(coalesce(v_field -> 'listOptions', '[]'::jsonb)) o
  where public.tkp_recalc_norm(o ->> 'name') = public.tkp_recalc_norm(p_option_name)
  limit 1;
  return v_id;
end;
$$;

create or replace function public.tkp_recalc_blank_field(
  p_name text,
  p_type text,
  p_extra jsonb default '{}'::jsonb
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', 'field-tkp-recalc-' || replace(gen_random_uuid()::text, '-', ''),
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
    'decimals', 0,
    'listFixed', false,
    'listOptions', '[]'::jsonb,
    'listMultiple', false,
    'listUseColors', true,
    'listAllowOther', false,
    'listShowEmptyValue', true,
    'booleanInline', true,
    'datetimeWithTime', true,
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

create or replace function public.tkp_recalc_publish_fields(
  p_entity_id text,
  p_fields jsonb,
  p_message text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_next int;
begin
  if p_entity_id is null then
    return;
  end if;
  select definition into v_def from public.entities where id = p_entity_id for update;
  if v_def is null then
    return;
  end if;
  v_def := jsonb_set(v_def, '{fields}', p_fields, true);
  v_next := coalesce(
    (select published_version from public.entities where id = p_entity_id),
    1
  ) + 1;
  update public.entities
  set definition = v_def, published_version = v_next, updated_at = now()
  where id = p_entity_id;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (p_entity_id, v_next, v_def, p_message)
  on conflict (entity_id, version) do nothing;
end;
$$;

create or replace function public.tkp_recalc_ensure_field(
  p_entity_id text,
  p_name text,
  p_type text,
  p_extra jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_fields jsonb;
begin
  if p_entity_id is null then
    return false;
  end if;
  if public.tkp_recalc_field(p_entity_id, p_name, p_type) is not null then
    return false;
  end if;
  select definition into v_def from public.entities where id = p_entity_id;
  if v_def is null then
    return false;
  end if;
  v_fields := coalesce(v_def -> 'fields', '[]'::jsonb)
    || jsonb_build_array(public.tkp_recalc_blank_field(p_name, p_type, p_extra));
  perform public.tkp_recalc_publish_fields(
    p_entity_id,
    v_fields,
    'Поля повторного расчёта ТКП'
  );
  return true;
end;
$$;

create table if not exists public.tkp_calc_versions (
  id text primary key,
  lead_id text not null,
  version_no integer not null,
  status text not null,
  protocol_id text,
  review_id text,
  gip_user_id text,
  reason text not null default '',
  comment text not null default '',
  started_by text,
  started_at timestamptz not null default now(),
  frozen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tkp_calc_versions_status_chk
    check (status in ('current', 'frozen', 'in_progress')),
  constraint tkp_calc_versions_lead_version_uidx unique (lead_id, version_no)
);

create unique index if not exists tkp_calc_versions_open_uidx
  on public.tkp_calc_versions (lead_id)
  where status = 'in_progress';

create index if not exists tkp_calc_versions_lead_idx
  on public.tkp_calc_versions (lead_id, version_no);

create table if not exists public.tkp_calc_version_departments (
  id text primary key,
  version_id text not null references public.tkp_calc_versions (id) on delete cascade,
  department_id text not null,
  manager_user_id text,
  participation text not null,
  calc_record_id text,
  created_at timestamptz not null default now(),
  constraint tkp_calc_version_departments_part_chk
    check (participation in ('участвует', 'пересчет', 'добавлен', 'исключен')),
  constraint tkp_calc_version_departments_uidx unique (version_id, department_id)
);

create table if not exists public.tkp_calc_version_events (
  id text primary key,
  version_id text not null references public.tkp_calc_versions (id) on delete cascade,
  lead_id text not null,
  kind text not null,
  actor_id text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists tkp_calc_version_events_lead_idx
  on public.tkp_calc_version_events (lead_id, created_at);

alter table public.tkp_calc_versions enable row level security;
alter table public.tkp_calc_version_departments enable row level security;
alter table public.tkp_calc_version_events enable row level security;

drop policy if exists tkp_calc_versions_select on public.tkp_calc_versions;
create policy tkp_calc_versions_select
  on public.tkp_calc_versions for select to authenticated using (true);

drop policy if exists tkp_calc_version_departments_select
  on public.tkp_calc_version_departments;
create policy tkp_calc_version_departments_select
  on public.tkp_calc_version_departments for select to authenticated using (true);

drop policy if exists tkp_calc_version_events_select on public.tkp_calc_version_events;
create policy tkp_calc_version_events_select
  on public.tkp_calc_version_events for select to authenticated using (true);

grant select on public.tkp_calc_versions to authenticated;
grant select on public.tkp_calc_version_departments to authenticated;
grant select on public.tkp_calc_version_events to authenticated;

do $$
declare
  v_lead text := public.tkp_recalc_entity_id(array['Лид', 'Лиды']);
  v_proto text := public.tkp_recalc_entity_id(array['Протокол запуска']);
  v_tkp text := public.tkp_recalc_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_calc text := public.tkp_recalc_entity_id(
    array['Расчет отдела', 'Расчеты отделов', 'Расчёт отдела', 'Расчёты отделов']
  );
  v_line text := public.tkp_recalc_entity_id(
    array['Подзадача отдела', 'Подзадачи отдела']
  );
  v_users text := 'entity-system-users';
  v_def jsonb;
  v_fields jsonb;
  v_field jsonb;
  v_options jsonb;
  v_changed boolean;
begin
  if v_lead is not null then
    perform public.tkp_recalc_ensure_field(v_lead, 'Причина пересчета', 'textarea');
    perform public.tkp_recalc_ensure_field(v_lead, 'Комментарий к пересчету', 'textarea');
    perform public.tkp_recalc_ensure_field(
      v_lead,
      'Версия расчёта',
      'number',
      jsonb_build_object('decimals', 0)
    );
    perform public.tkp_recalc_ensure_field(
      v_lead,
      'Версия протокола',
      'number',
      jsonb_build_object('decimals', 0)
    );
    perform public.tkp_recalc_ensure_field(
      v_lead,
      'Дата запуска пересчёта',
      'datetime',
      jsonb_build_object('datetimeWithTime', true)
    );

    select definition into v_def from public.entities where id = v_lead for update;
    if v_def is not null
      and public.tkp_recalc_field(v_lead, 'Стадия', 'list') is not null
      and public.tkp_recalc_option_id(v_lead, 'Стадия', 'Нужен пересчет') is null
    then
      v_fields := '[]'::jsonb;
      v_changed := false;
      for v_field in
        select f from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb)) f
      loop
        if public.tkp_recalc_norm(v_field ->> 'name') = public.tkp_recalc_norm('Стадия')
          and v_field ->> 'type' = 'list'
        then
          v_options := coalesce(v_field -> 'listOptions', '[]'::jsonb)
            || jsonb_build_array(jsonb_build_object(
              'id', 'list-tkp-recalc-' || replace(gen_random_uuid()::text, '-', ''),
              'name', 'Нужен пересчет',
              'color', '#f59e0b',
              'parentOptionId', null
            ));
          v_field := jsonb_set(v_field, '{listOptions}', v_options, true);
          v_changed := true;
        end if;
        v_fields := v_fields || jsonb_build_array(v_field);
      end loop;
      if v_changed then
        perform public.tkp_recalc_publish_fields(
          v_lead,
          v_fields,
          'Стадия «Нужен пересчет»'
        );
      end if;
    end if;
  end if;

  if v_proto is not null then
    perform public.tkp_recalc_ensure_field(
      v_proto, 'Версия расчёта', 'number', jsonb_build_object('decimals', 0)
    );
    perform public.tkp_recalc_ensure_field(
      v_proto, 'Заморожено', 'boolean', jsonb_build_object('booleanInline', true)
    );
    if public.tkp_recalc_field(v_proto, 'Лид', 'relation') is null then
      perform public.tkp_recalc_ensure_field(
        v_proto,
        'Лид',
        'relation',
        jsonb_build_object('relationEntityId', v_lead)
      );
    end if;
  end if;

  if v_tkp is not null then
    perform public.tkp_recalc_ensure_field(
      v_tkp, 'Версия расчёта', 'number', jsonb_build_object('decimals', 0)
    );
    perform public.tkp_recalc_ensure_field(
      v_tkp, 'Заморожено', 'boolean', jsonb_build_object('booleanInline', true)
    );
    if public.tkp_recalc_field(v_tkp, 'Лид', 'relation') is null then
      perform public.tkp_recalc_ensure_field(
        v_tkp,
        'Лид',
        'relation',
        jsonb_build_object('relationEntityId', v_lead)
      );
    end if;
  end if;

  if v_calc is not null then
    perform public.tkp_recalc_ensure_field(
      v_calc, 'Версия расчёта', 'number', jsonb_build_object('decimals', 0)
    );
    perform public.tkp_recalc_ensure_field(
      v_calc, 'Заморожено', 'boolean', jsonb_build_object('booleanInline', true)
    );
    perform public.tkp_recalc_ensure_field(
      v_calc,
      'Лид',
      'relation',
      jsonb_build_object('relationEntityId', v_lead, 'showInTable', false)
    );
  end if;

  if v_line is not null then
    perform public.tkp_recalc_ensure_field(
      v_line, 'Заморожено', 'boolean', jsonb_build_object('booleanInline', true)
    );
  end if;
end $$;

create or replace function public.tkp_recalc_fill_settings()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead text := public.tkp_recalc_entity_id(array['Лид', 'Лиды']);
  v_proto text := public.tkp_recalc_entity_id(array['Протокол запуска']);
  v_tkp text := public.tkp_recalc_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_calc text := public.tkp_recalc_entity_id(
    array['Расчет отдела', 'Расчеты отделов', 'Расчёт отдела', 'Расчёты отделов']
  );
  v_line text := public.tkp_recalc_entity_id(
    array['Подзадача отдела', 'Подзадачи отдела']
  );
  v_dept text := public.tkp_recalc_entity_id(array['Отдел', 'Отделы']);
  v_tkp_bind jsonb := '{}'::jsonb;
  v_calc_bind jsonb := '{}'::jsonb;
  v_doc jsonb;
begin
  if to_regprocedure('public.tkp_resolve_bindings()') is not null then
    v_tkp_bind := public.tkp_resolve_bindings();
  end if;
  if to_regprocedure('public.deptcalc_resolve_bindings()') is not null then
    v_calc_bind := public.deptcalc_resolve_bindings();
  end if;
  if to_regprocedure('public.related_leads_entity_id(text[])') is not null then
    v_lead := coalesce(v_lead, public.related_leads_entity_id(array['Лид', 'Лиды']));
  end if;

  v_doc := jsonb_build_object(
    'leadEntityId', v_lead,
    'protocolEntityId', v_proto,
    'tkpEntityId', coalesce(v_tkp_bind ->> 'entityId', v_tkp),
    'deptCalcEntityId', coalesce(v_calc_bind ->> 'entityId', v_calc),
    'deptCalcLineEntityId', v_line,
    'departmentsEntityId', coalesce(v_calc_bind ->> 'departmentsEntityId', v_dept),
    'usersEntityId', 'entity-system-users',
    'leadStageFieldId', public.tkp_recalc_field_id(v_lead, 'Стадия', 'list'),
    'leadGipFieldId', public.tkp_recalc_field_id(v_lead, 'ГИП'),
    'leadManagerFieldId', public.tkp_recalc_field_id(v_lead, 'Менеджер'),
    'leadChiefFieldId', public.tkp_recalc_field_id(v_lead, 'Главный инженер'),
    'leadManagerDeptFieldId', public.tkp_recalc_field_id(v_lead, 'Отдел менеджера'),
    'leadStageDepartmentsFieldId', public.tkp_recalc_field_id(v_lead, 'Стадия/отделы'),
    'leadGipAssignDateFieldId', public.tkp_recalc_field_id(v_lead, 'Дата назначения ГИПа'),
    'leadNameFieldId', public.tkp_recalc_field_id(v_lead, 'Название', 'text'),
    'recalcReasonFieldId', public.tkp_recalc_field_id(v_lead, 'Причина пересчета'),
    'recalcCommentFieldId', public.tkp_recalc_field_id(v_lead, 'Комментарий к пересчету'),
    'recalcVersionFieldId', public.tkp_recalc_field_id(v_lead, 'Версия расчёта'),
    'protocolVersionFieldId', public.tkp_recalc_field_id(v_lead, 'Версия протокола'),
    'recalcStartedAtFieldId', public.tkp_recalc_field_id(v_lead, 'Дата запуска пересчёта'),
    'recalcStageOptionId', public.tkp_recalc_option_id(v_lead, 'Стадия', 'Нужен пересчет'),
    'calcLeadStageOptionId', public.tkp_recalc_option_id(v_lead, 'Стадия', 'Расчет ТКП'),
    'draftStageOptionId', public.tkp_recalc_option_id(v_lead, 'Стадия', 'Черновик'),
    'protocolLeadFieldId', public.tkp_recalc_field_id(v_proto, 'Лид'),
    'protocolTkpFieldId', public.tkp_recalc_field_id(v_proto, 'Разбор ТКП'),
    'protocolNameFieldId', public.tkp_recalc_field_id(v_proto, 'Название', 'text'),
    'protocolVersionNoFieldId', public.tkp_recalc_field_id(v_proto, 'Версия расчёта'),
    'protocolFrozenFieldId', public.tkp_recalc_field_id(v_proto, 'Заморожено'),
    'tkpLeadFieldId', coalesce(
      v_tkp_bind ->> 'leadFieldId',
      public.tkp_recalc_field_id(coalesce(v_tkp_bind ->> 'entityId', v_tkp), 'Лид')
    ),
    'tkpStageFieldId', coalesce(
      v_tkp_bind ->> 'stageFieldId',
      public.tkp_recalc_field_id(coalesce(v_tkp_bind ->> 'entityId', v_tkp), 'Статус', 'list')
    ),
    'tkpGroupsFieldId', public.tkp_recalc_field_id(
      coalesce(v_tkp_bind ->> 'entityId', v_tkp),
      'Стадия/отделы'
    ),
    'tkpGipFieldId', coalesce(
      v_tkp_bind ->> 'gipUserFieldId',
      public.tkp_recalc_field_id(coalesce(v_tkp_bind ->> 'entityId', v_tkp), 'ГИП')
    ),
    'tkpNameFieldId', public.tkp_recalc_field_id(
      coalesce(v_tkp_bind ->> 'entityId', v_tkp),
      'Название',
      'text'
    ),
    'tkpVersionNoFieldId', public.tkp_recalc_field_id(
      coalesce(v_tkp_bind ->> 'entityId', v_tkp),
      'Версия расчёта'
    ),
    'tkpFrozenFieldId', public.tkp_recalc_field_id(
      coalesce(v_tkp_bind ->> 'entityId', v_tkp),
      'Заморожено'
    ),
    'tkpSelectDepartmentsOptionId', public.tkp_recalc_option_id(
      coalesce(v_tkp_bind ->> 'entityId', v_tkp),
      'Статус',
      'Выбор отделов'
    ),
    'deptCalcParentFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Разбор ТКП'
    ),
    'deptCalcGroupsFieldId', coalesce(
      v_calc_bind ->> 'groupsFieldId',
      public.tkp_recalc_field_id(coalesce(v_calc_bind ->> 'entityId', v_calc), 'Стадия/отделы')
    ),
    'deptCalcManagerFieldId', coalesce(
      v_calc_bind ->> 'managerFieldId',
      public.tkp_recalc_field_id(
        coalesce(v_calc_bind ->> 'entityId', v_calc),
        'Руководитель'
      )
    ),
    'deptCalcDepartmentFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Отдел'
    ),
    'deptCalcStatusFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Статус',
      'list'
    ),
    'deptCalcNameFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Название',
      'text'
    ),
    'deptCalcVersionNoFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Версия расчёта'
    ),
    'deptCalcLeadFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Лид'
    ),
    'deptCalcFrozenFieldId', public.tkp_recalc_field_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Заморожено'
    ),
    'deptCalcNewStatusOptionId', public.tkp_recalc_option_id(
      coalesce(v_calc_bind ->> 'entityId', v_calc),
      'Статус',
      'новый'
    ),
    'lineParentFieldId', public.tkp_recalc_field_id(v_line, 'Расчёты отделов'),
    'lineFrozenFieldId', public.tkp_recalc_field_id(v_line, 'Заморожено'),
    'departmentHeadFieldId', public.tkp_recalc_field_id(v_dept, 'Руководитель'),
    'departmentNameFieldId', public.tkp_recalc_field_id(v_dept, 'Название', 'text')
  );
  return v_doc;
end;
$$;

create or replace function public.tkp_recalc_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_doc jsonb;
begin
  select value into v_doc
  from public.app_documents
  where key = 'tkp_recalc_settings';
  if v_doc is null or v_doc = '{}'::jsonb then
    return public.tkp_recalc_fill_settings();
  end if;
  return v_doc;
end;
$$;

insert into public.app_documents (key, value, updated_at)
values ('tkp_recalc_settings', public.tkp_recalc_fill_settings(), now())
on conflict (key) do update
set value = public.tkp_recalc_fill_settings(),
    updated_at = now()
where public.app_documents.value = '{}'::jsonb
   or coalesce(public.app_documents.value ->> 'leadEntityId', '') = '';

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.tkp_recalc_config()',
    'public.tkp_recalc_fill_settings()'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end $$;
