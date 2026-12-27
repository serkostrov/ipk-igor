-- Кадровый учёт времени и зарплата: настройки, таблицы, сущности и поля карточки.
-- Идентификаторы сущностей и полей находятся по именам и systemKey, литералы стенда не используются.

create or replace function public.payroll_norm(p_text text)
returns text
language sql
immutable
as $$
  select public.er_norm_name_e(coalesce(p_text, ''));
$$;

create or replace function public.payroll_users_entity_id()
returns text
language sql
stable
as $$
  select e.id
  from public.entities e
  where e.definition ->> 'systemKey' = 'users'
     or public.payroll_norm(e.definition ->> 'name') = 'пользователи'
  order by case when e.definition ->> 'systemKey' = 'users' then 0 else 1 end, e.id
  limit 1;
$$;

create or replace function public.payroll_entity_id(p_names text[])
returns text
language sql
stable
as $$
  select e.id
  from public.entities e
  where public.payroll_norm(e.definition ->> 'name') = any (
      select public.payroll_norm(n) from unnest(p_names) n
    )
    or public.payroll_norm(e.definition ->> 'namePlural') = any (
      select public.payroll_norm(n) from unnest(p_names) n
    )
  order by e.created_at, e.id
  limit 1;
$$;

create or replace function public.payroll_field_id(p_entity_id text, p_name text)
returns text
language sql
stable
as $$
  select f ->> 'id'
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
  where e.id = p_entity_id
    and public.payroll_norm(f ->> 'name') = public.payroll_norm(p_name)
  limit 1;
$$;

create or replace function public.payroll_tab_id(p_entity_id text, p_name text)
returns text
language sql
stable
as $$
  select t ->> 'id'
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'tabs', '[]'::jsonb)) t
  where e.id = p_entity_id
    and public.payroll_norm(t ->> 'name') = public.payroll_norm(p_name)
  limit 1;
$$;

create or replace function public.payroll_base_field(
  p_id text,
  p_name text,
  p_type text
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_id,
    'name', p_name,
    'type', p_type,
    'hint', '',
    'group', '',
    'tabId', 'overview',
    'required', false,
    'locked', false,
    'systemKey', null,
    'showInTable', true,
    'showInFilters', false,
    'showOnRecord', true,
    'showOnCreate', true,
    'visibilityConditions', '[]'::jsonb,
    'includeInTotal', false,
    'tableOrder', null,
    'tableWidthPercent', null,
    'relationEntityId', null,
    'relationMultiple', false,
    'relationSpawnPerUser', false,
    'relationCascadeDelete', false,
    'unitSuffix', null,
    'decimals', 2,
    'sumFieldIds', '[]'::jsonb,
    'listOptions', '[]'::jsonb,
    'listSourceFieldId', null,
    'listFixed', false,
    'listMultiple', false,
    'listAllowOther', false,
    'listDependsOnFieldId', null,
    'listUseColors', true,
    'listShowEmptyValue', true,
    'datetimeWithTime', false,
    'booleanInline', false,
    'colSpan', 1,
    'rowSpan', 1
  );
$$;

create or replace function public.payroll_append_field(p_def jsonb, p_field jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_set(
    p_def,
    '{fields}',
    coalesce(p_def -> 'fields', '[]'::jsonb) || jsonb_build_array(p_field)
  );
$$;

create or replace function public.payroll_empty_entity(
  p_id text,
  p_name text,
  p_plural text,
  p_parent_id text
)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_id,
    'name', p_name,
    'namePlural', p_plural,
    'description', '',
    'nameTemplate', '',
    'views', jsonb_build_array('table'),
    'defaultView', 'table',
    'fields', '[]'::jsonb,
    'headerFieldId', null,
    'kanbanFieldId', null,
    'kanbanCardFieldIds', null,
    'kanbanShowFilters', true,
    'kanbanSumFieldId', null,
    'tableMassSelection', false,
    'tableParentFieldId', null,
    'tableSubgroupFieldId', null,
    'tableNestedEntityId', null,
    'tabs', jsonb_build_array(
      jsonb_build_object('id', 'overview', 'name', 'Обзор', 'locked', true, 'kind', 'fields',
        'linkedEntityId', null, 'parentLinkFieldId', null, 'sourceRelationFieldId', null,
        'sourceTabId', null, 'defaultFolders', '[]'::jsonb, 'singleRecord', false,
        'tableFlat', false, 'disableCreate', false, 'showOnRecord', true),
      jsonb_build_object('id', 'tab-' || gen_random_uuid()::text, 'name', 'История изменений',
        'locked', true, 'kind', 'history', 'linkedEntityId', null, 'parentLinkFieldId', null,
        'sourceRelationFieldId', null, 'sourceTabId', null, 'defaultFolders', '[]'::jsonb,
        'singleRecord', false, 'tableFlat', false, 'disableCreate', false, 'showOnRecord', true)
    ),
    'fieldGroups', '[]'::jsonb,
    'systemKey', null,
    'locked', false,
    'parentEntityId', p_parent_id,
    'recordColumns', 2,
    'recordsDisplay', 'table',
    'publishedVersion', 1,
    'timeTracking', null,
    'timeline', null,
    'pageLayout', null
  );
$$;

create table if not exists public.payroll_children (
  id text primary key,
  employee_id text not null,
  birth_date date not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  created_by text
);

create table if not exists public.payroll_schedules (
  id text primary key,
  employee_id text not null,
  effective_from date not null,
  mode text not null default '5/2',
  start_time text not null default '09:00',
  end_time text not null default '18:00',
  break_start text not null default '13:00',
  break_end text not null default '14:00',
  hours_norm numeric not null default 8,
  created_at timestamptz not null default now(),
  unique (employee_id, effective_from)
);

create table if not exists public.payroll_attendance (
  id text primary key,
  employee_id text not null,
  work_date date not null,
  started_at timestamptz,
  ended_at timestamptz,
  legal_entity_id text,
  department_id text,
  source text not null default 'clock',
  status text not null default 'open',
  created_at timestamptz not null default now(),
  unique (employee_id, work_date)
);

create table if not exists public.payroll_attendance_corrections (
  id text primary key,
  attendance_id text not null,
  employee_id text not null,
  work_date date not null,
  old_started_at timestamptz,
  old_ended_at timestamptz,
  new_started_at timestamptz,
  new_ended_at timestamptz,
  reason text not null,
  status text not null default 'requested',
  requested_by text,
  decided_by text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

create table if not exists public.payroll_absences (
  id text primary key,
  employee_id text not null,
  kind text not null,
  date_from date not null,
  date_to date not null,
  hours numeric,
  status text not null default 'draft',
  comment text not null default '',
  created_at timestamptz not null default now(),
  created_by text
);

create table if not exists public.payroll_timesheets (
  id text primary key,
  employee_id text not null,
  month date not null,
  status text not null default 'forming',
  version int not null default 1,
  norm_days numeric not null default 0,
  norm_hours numeric not null default 0,
  fact_days numeric not null default 0,
  fact_hours numeric not null default 0,
  paid_vacation_days numeric not null default 0,
  unpaid_days numeric not null default 0,
  sick_days numeric not null default 0,
  other_absence_days numeric not null default 0,
  weekend_days numeric not null default 0,
  overtime_hours numeric not null default 0,
  deviation_count int not null default 0,
  payload jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (employee_id, month, version)
);

create table if not exists public.payroll_accrual_runs (
  id text primary key,
  month date not null,
  legal_entity_id text,
  status text not null default 'formed',
  formula_version text not null default 'payroll-v1',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  created_by text
);

create table if not exists public.payroll_accruals (
  id text primary key,
  run_id text,
  employee_id text not null,
  month date not null,
  legal_entity_id text,
  department_id text,
  salary_amount numeric not null default 0,
  premium_amount numeric not null default 0,
  vacation_amount numeric not null default 0,
  sick_employer_amount numeric not null default 0,
  sick_sfr_amount numeric not null default 0,
  other_amount numeric not null default 0,
  ndfl_amount numeric not null default 0,
  insurance_amount numeric not null default 0,
  accident_amount numeric not null default 0,
  withheld_amount numeric not null default 0,
  accrued_amount numeric not null default 0,
  payable_amount numeric not null default 0,
  advance_amount numeric not null default 0,
  salary_payout_amount numeric not null default 0,
  fot_group text not null default 'direct',
  status text not null default 'formed',
  source text not null default 'calc',
  inputs jsonb not null default '{}'::jsonb,
  version int not null default 1,
  created_at timestamptz not null default now(),
  unique (employee_id, month, version)
);

create table if not exists public.payroll_payouts (
  id text primary key,
  employee_id text not null,
  month date not null,
  period_kind text not null,
  amount numeric not null default 0,
  status text not null default 'formed',
  payment_request_id text,
  dds_record_id text,
  paid_at date,
  created_at timestamptz not null default now()
);

create table if not exists public.payroll_sfr_earnings (
  id text primary key,
  employee_id text not null,
  year int not null,
  amount numeric not null,
  source text not null default '',
  verified boolean not null default false,
  verified_at date,
  created_at timestamptz not null default now(),
  unique (employee_id, year)
);

create table if not exists public.payroll_import_log (
  id text primary key,
  kind text not null,
  source_name text not null default '',
  imported_by text,
  created_at timestamptz not null default now(),
  protocol jsonb not null default '[]'::jsonb
);

create index if not exists payroll_children_employee_idx on public.payroll_children (employee_id);
create index if not exists payroll_schedules_employee_idx on public.payroll_schedules (employee_id, effective_from);
create index if not exists payroll_attendance_date_idx on public.payroll_attendance (work_date, employee_id);
create index if not exists payroll_absences_employee_idx on public.payroll_absences (employee_id, date_from, date_to);
create index if not exists payroll_timesheets_month_idx on public.payroll_timesheets (month, employee_id);
create index if not exists payroll_accruals_month_idx on public.payroll_accruals (month, employee_id);
create index if not exists payroll_payouts_month_idx on public.payroll_payouts (month, employee_id);

alter table public.payroll_children enable row level security;
alter table public.payroll_schedules enable row level security;
alter table public.payroll_attendance enable row level security;
alter table public.payroll_attendance_corrections enable row level security;
alter table public.payroll_absences enable row level security;
alter table public.payroll_timesheets enable row level security;
alter table public.payroll_accrual_runs enable row level security;
alter table public.payroll_accruals enable row level security;
alter table public.payroll_payouts enable row level security;
alter table public.payroll_sfr_earnings enable row level security;
alter table public.payroll_import_log enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'payroll_children','payroll_schedules','payroll_attendance','payroll_attendance_corrections',
    'payroll_absences','payroll_timesheets','payroll_accrual_runs','payroll_accruals',
    'payroll_payouts','payroll_sfr_earnings','payroll_import_log'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_select', t
    );
  end loop;
end;
$$;

create or replace function public.payroll_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value from public.app_documents where key = 'payroll_settings'),
    '{}'::jsonb
  );
$$;

create or replace function public.payroll_ensure_entity(
  p_name text,
  p_plural text,
  p_parent_id text
)
returns text
language plpgsql
as $$
declare
  v_id text;
begin
  v_id := public.payroll_entity_id(array[p_name, p_plural]);
  if v_id is not null then
    return v_id;
  end if;
  v_id := 'entity-' || gen_random_uuid()::text;
  insert into public.entities (id, definition, published_version)
  values (v_id, public.payroll_empty_entity(v_id, p_name, p_plural, p_parent_id), 1);
  return v_id;
end;
$$;

create or replace function public.payroll_ensure_field(
  p_entity_id text,
  p_name text,
  p_type text,
  p_patch jsonb default '{}'::jsonb
)
returns text
language plpgsql
as $$
declare
  v_def jsonb;
  v_id text;
  v_field jsonb;
begin
  v_id := public.payroll_field_id(p_entity_id, p_name);
  if v_id is not null then
    return v_id;
  end if;
  select definition into v_def from public.entities where id = p_entity_id;
  if v_def is null then
    return null;
  end if;
  v_id := 'field-' || gen_random_uuid()::text;
  v_field := public.payroll_base_field(v_id, p_name, p_type) || coalesce(p_patch, '{}'::jsonb);
  update public.entities
  set definition = public.payroll_append_field(v_def, v_field),
      updated_at = now()
  where id = p_entity_id;
  return v_id;
end;
$$;

create or replace function public.payroll_ensure_list_field(
  p_entity_id text,
  p_name text,
  p_labels text[]
)
returns text
language plpgsql
as $$
declare
  v_id text;
  v_opts jsonb := '[]'::jsonb;
  v_label text;
begin
  foreach v_label in array p_labels loop
    v_opts := v_opts || jsonb_build_array(jsonb_build_object(
      'id', 'list-' || gen_random_uuid()::text,
      'name', v_label,
      'color', null,
      'hidden', false
    ));
  end loop;
  v_id := public.payroll_ensure_field(
    p_entity_id,
    p_name,
    'list',
    jsonb_build_object('listOptions', v_opts, 'listFixed', true)
  );
  return v_id;
end;
$$;

create or replace function public.payroll_ensure_child_tab(
  p_parent_id text,
  p_tab_name text,
  p_child_id text,
  p_link_field_id text
)
returns text
language plpgsql
as $$
declare
  v_def jsonb;
  v_tab_id text;
begin
  v_tab_id := public.payroll_tab_id(p_parent_id, p_tab_name);
  if v_tab_id is not null then
    return v_tab_id;
  end if;
  select definition into v_def from public.entities where id = p_parent_id;
  v_tab_id := 'tab-' || gen_random_uuid()::text;
  update public.entities
  set definition = jsonb_set(
        v_def,
        '{tabs}',
        coalesce(v_def -> 'tabs', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
          'id', v_tab_id,
          'name', p_tab_name,
          'locked', false,
          'kind', 'entity',
          'linkedEntityId', p_child_id,
          'parentLinkFieldId', p_link_field_id,
          'sourceRelationFieldId', null,
          'sourceTabId', null,
          'defaultFolders', '[]'::jsonb,
          'singleRecord', false,
          'tableFlat', true,
          'disableCreate', false,
          'showOnRecord', true
        ))
      ),
      updated_at = now()
  where id = p_parent_id;
  return v_tab_id;
end;
$$;

do $$
declare
  v_users text := public.payroll_users_entity_id();
  v_users_def jsonb;
  v_tariff text;
  v_children text;
  v_schedule text;
  v_attendance text;
  v_absence text;
  v_timesheet text;
  v_accrual text;
  v_payout text;
  v_average text;
  v_sfr text;
  v_hire_id text;
  v_end_id text;
  v_salary_id text;
  v_premium_id text;
  v_fields jsonb;
  v_field jsonb;
  v_i int;
  v_settings jsonb;
begin
  if v_users is null then
    return;
  end if;

  v_tariff := public.payroll_entity_id(array['Тарифная сетка']);
  v_children := public.payroll_ensure_entity('Дети сотрудника', 'Дети сотрудников', v_users);
  perform public.payroll_ensure_field(v_children, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_children, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users, 'required', true));
  perform public.payroll_ensure_field(v_children, 'Дата рождения', 'datetime', jsonb_build_object('required', true));

  v_schedule := public.payroll_ensure_entity('График работы', 'Графики работы', null);
  perform public.payroll_ensure_field(v_schedule, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_schedule, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users, 'required', true));
  perform public.payroll_ensure_list_field(v_schedule, 'Режим', array['5/2', 'Сменный', 'Иной']);
  perform public.payroll_ensure_field(v_schedule, 'Начало дня', 'text');
  perform public.payroll_ensure_field(v_schedule, 'Конец дня', 'text');
  perform public.payroll_ensure_field(v_schedule, 'Начало перерыва', 'text');
  perform public.payroll_ensure_field(v_schedule, 'Конец перерыва', 'text');
  perform public.payroll_ensure_field(v_schedule, 'Норма часов', 'number');
  perform public.payroll_ensure_field(v_schedule, 'Дата начала', 'datetime', jsonb_build_object('required', true));

  v_attendance := public.payroll_ensure_entity('Отметка рабочего дня', 'Отметки рабочего дня', null);
  perform public.payroll_ensure_field(v_attendance, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_attendance, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users, 'required', true));
  perform public.payroll_ensure_field(v_attendance, 'Дата', 'datetime', jsonb_build_object('required', true));
  perform public.payroll_ensure_field(v_attendance, 'Начало', 'datetime', jsonb_build_object('datetimeWithTime', true));
  perform public.payroll_ensure_field(v_attendance, 'Окончание', 'datetime', jsonb_build_object('datetimeWithTime', true));
  perform public.payroll_ensure_list_field(v_attendance, 'Статус', array['Открыт', 'Закрыт', 'Не закрыт', 'На проверке']);

  v_absence := public.payroll_ensure_entity('Кадровое отсутствие', 'Кадровые отсутствия', null);
  perform public.payroll_ensure_field(v_absence, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_absence, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users, 'required', true));
  perform public.payroll_ensure_list_field(v_absence, 'Вид', array[
    'Ежегодный оплачиваемый отпуск',
    'Отпуск без сохранения зарплаты',
    'Больничный',
    'Беременность и роды',
    'Уход за ребёнком',
    'Административный отпуск',
    'Неявка без подтверждённого основания',
    'Увольнение',
    'Расчёт ТКП',
    'Простой'
  ]);
  perform public.payroll_ensure_field(v_absence, 'Дата начала', 'datetime', jsonb_build_object('required', true));
  perform public.payroll_ensure_field(v_absence, 'Дата окончания', 'datetime', jsonb_build_object('required', true));
  perform public.payroll_ensure_field(v_absence, 'Часы', 'number');
  perform public.payroll_ensure_list_field(v_absence, 'Статус', array['Черновик', 'Согласован', 'Утверждён', 'Отказ']);

  v_timesheet := public.payroll_ensure_entity('Кадровый табель', 'Кадровые табели', null);
  perform public.payroll_ensure_field(v_timesheet, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_timesheet, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users));
  perform public.payroll_ensure_field(v_timesheet, 'Месяц', 'datetime');
  perform public.payroll_ensure_list_field(v_timesheet, 'Статус', array['Формируется', 'На проверке', 'Согласован', 'Закрыт']);

  v_accrual := public.payroll_ensure_entity('Начисление зарплаты', 'Начисления зарплаты', null);
  perform public.payroll_ensure_field(v_accrual, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_accrual, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users));
  perform public.payroll_ensure_field(v_accrual, 'Месяц', 'datetime');
  perform public.payroll_ensure_field(v_accrual, 'Начислено', 'number');
  perform public.payroll_ensure_field(v_accrual, 'К выплате', 'number');

  v_payout := public.payroll_ensure_entity('Выплата зарплаты', 'Выплаты зарплаты', null);
  perform public.payroll_ensure_field(v_payout, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_payout, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users));
  perform public.payroll_ensure_field(v_payout, 'Месяц', 'datetime');
  perform public.payroll_ensure_field(v_payout, 'Сумма', 'number');

  v_average := public.payroll_ensure_entity('Средний заработок', 'Средний заработок', null);
  perform public.payroll_ensure_field(v_average, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_average, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users));
  perform public.payroll_ensure_field(v_average, 'Месяц', 'datetime');
  perform public.payroll_ensure_field(v_average, 'Сумма', 'number');

  v_sfr := public.payroll_ensure_entity('Сведения СФР', 'Сведения СФР', null);
  perform public.payroll_ensure_field(v_sfr, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  perform public.payroll_ensure_field(v_sfr, 'Сотрудник', 'relation', jsonb_build_object('relationEntityId', v_users));
  perform public.payroll_ensure_field(v_sfr, 'Год', 'number');
  perform public.payroll_ensure_field(v_sfr, 'Сумма', 'number');
  perform public.payroll_ensure_field(v_sfr, 'Источник', 'text');

  perform public.payroll_ensure_field(
    v_users,
    'Дата рождения',
    'datetime',
    jsonb_build_object('group', 'Персональные данные')
  );

  select definition into v_users_def from public.entities where id = v_users;
  v_fields := coalesce(v_users_def -> 'fields', '[]'::jsonb);
  for v_i in 0 .. jsonb_array_length(v_fields) - 1 loop
    v_field := v_fields -> v_i;
    if public.payroll_norm(v_field ->> 'name') = 'дети' then
      v_fields := jsonb_set(v_fields, array[v_i::text], v_field || jsonb_build_object(
        'showOnRecord', false,
        'showOnCreate', false,
        'showInTable', false,
        'hint', 'Данные о детях ведутся во вкладке «Дети».'
      ));
    end if;
  end loop;
  v_users_def := jsonb_set(v_users_def, '{fields}', v_fields);
  update public.entities set definition = v_users_def, updated_at = now() where id = v_users;

  perform public.payroll_ensure_child_tab(
    v_users,
    'Дети',
    v_children,
    public.payroll_field_id(v_children, 'Сотрудник')
  );
  perform public.payroll_ensure_child_tab(
    v_users,
    'График работы',
    v_schedule,
    public.payroll_field_id(v_schedule, 'Сотрудник')
  );

  v_hire_id := public.payroll_field_id(v_users, 'Дата приема на работу');
  v_end_id := public.payroll_field_id(v_users, 'Окончание испытательного срока');
  if v_hire_id is not null and v_end_id is not null then
    select definition into v_users_def from public.entities where id = v_users;
    v_fields := coalesce(v_users_def -> 'fields', '[]'::jsonb);
    for v_i in 0 .. jsonb_array_length(v_fields) - 1 loop
      v_field := v_fields -> v_i;
      if v_field ->> 'id' = v_end_id then
        v_fields := jsonb_set(
          v_fields,
          array[v_i::text],
          jsonb_set(
            v_field,
            '{formula}',
            jsonb_build_object(
              'decimals', 0,
              'resultType', 'date',
              'expression',
              'ADDDAYS(IF(DAY({{' || v_hire_id || '}})>DAY(EOMONTH(DATE(YEAR({{' || v_hire_id || '}})+IF(MONTH({{' || v_hire_id || '}})+3>12;1;0);IF(MONTH({{' || v_hire_id || '}})+3>12;MONTH({{' || v_hire_id || '}})+3-12;MONTH({{' || v_hire_id || '}})+3);1)));EOMONTH(DATE(YEAR({{' || v_hire_id || '}})+IF(MONTH({{' || v_hire_id || '}})+3>12;1;0);IF(MONTH({{' || v_hire_id || '}})+3>12;MONTH({{' || v_hire_id || '}})+3-12;MONTH({{' || v_hire_id || '}})+3);1));DATE(YEAR({{' || v_hire_id || '}})+IF(MONTH({{' || v_hire_id || '}})+3>12;1;0);IF(MONTH({{' || v_hire_id || '}})+3>12;MONTH({{' || v_hire_id || '}})+3-12;MONTH({{' || v_hire_id || '}})+3);DAY({{' || v_hire_id || '}})));-1)'
            )
          )
        );
      end if;
    end loop;
    update public.entities
    set definition = jsonb_set(v_users_def, '{fields}', v_fields),
        updated_at = now()
    where id = v_users;
  end if;

  if v_tariff is not null then
    perform public.payroll_ensure_field(v_tariff, 'Ежемесячная премия', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Квартальный бонус', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Полугодовой бонус', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Годовой бонус', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Квартальный KPI', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Полугодовой KPI', 'number', jsonb_build_object('unitSuffix', '₽'));
    perform public.payroll_ensure_field(v_tariff, 'Годовой KPI', 'number', jsonb_build_object('unitSuffix', '₽'));
    v_salary_id := public.payroll_field_id(v_tariff, 'Оклад');
    v_premium_id := public.payroll_field_id(v_tariff, 'Премия');
    if v_salary_id is not null and v_premium_id is not null then
      perform public.payroll_ensure_field(
        v_tariff,
        'Средняя ставка для ТКП',
        'formula',
        jsonb_build_object(
          'formula', jsonb_build_object(
            'decimals', 2,
            'expression', '({{' || v_salary_id || '}}+{{' || v_premium_id || '}})*(1.302)/21'
          ),
          'hint', 'Плановая ставка: (оклад + премия) × 1,302 / 21. Фактическая норма месяца считается в кадровом табеле.'
        )
      );
    end if;
  end if;

  v_settings := jsonb_build_object(
    'usersEntityId', v_users,
    'tariffEntityId', v_tariff,
    'childrenEntityId', v_children,
    'scheduleEntityId', v_schedule,
    'attendanceEntityId', v_attendance,
    'absenceEntityId', v_absence,
    'timesheetEntityId', v_timesheet,
    'accrualEntityId', v_accrual,
    'payoutEntityId', v_payout,
    'averageEntityId', v_average,
    'sfrEntityId', v_sfr,
    'paymentRequestEntityId', public.payroll_entity_id(array['Заявка на оплату', 'Заявки на оплату']),
    'ddsEntityId', public.payroll_entity_id(array['ДДС']),
    'ddsArticleEntityId', public.payroll_entity_id(array['Статья ДДС', 'Статьи ДДС']),
    'legalEntityId', public.payroll_entity_id(array['Юрлица', 'Юрлицо', 'Юридические лица']),
    'departmentEntityId', public.payroll_entity_id(array['Отделы', 'Отдел']),
    'roundMinutes', 1,
    'advanceDay', 20,
    'payoutDay', 5,
    'ndflRate', 13,
    'insuranceRate', 30,
    'accidentRate', 0.2,
    'formulaVersion', 'payroll-v1',
    'taxRates', jsonb_build_array(jsonb_build_object(
      'from', '2026-01-01',
      'ndfl', 13,
      'insurance', 30,
      'accident', 0.2
    )),
    'cityRegions', jsonb_build_object(
      'Уфа', 'bashkortostan',
      'Казань', 'tatarstan',
      'Белгород', 'belgorod',
      'Ставрополь', 'stavropol',
      'Буденновск', 'stavropol'
    ),
    'userFields', jsonb_build_object(
      'name', public.payroll_field_id(v_users, 'ФИО'),
      'city', public.payroll_field_id(v_users, 'Город'),
      'legal', public.payroll_field_id(v_users, 'Юрлицо'),
      'department', public.payroll_field_id(v_users, 'Отдел'),
      'staffKind', public.payroll_field_id(v_users, 'Вид персонала'),
      'hire', public.payroll_field_id(v_users, 'Дата приема на работу'),
      'fire', public.payroll_field_id(v_users, 'Дата увольнения'),
      'manager', public.payroll_field_id(v_users, 'Руководитель сотрудника'),
      'birth', public.payroll_field_id(v_users, 'Дата рождения'),
      'workTime', public.payroll_field_id(v_users, 'Рабочее время'),
      'contract', public.payroll_field_id(v_users, 'Номер трудового договора')
    ),
    'tariffFields', case when v_tariff is null then '{}'::jsonb else jsonb_build_object(
      'employee', public.payroll_field_id(v_tariff, 'Пользователь'),
      'date', public.payroll_field_id(v_tariff, 'Дата'),
      'salary', public.payroll_field_id(v_tariff, 'Оклад'),
      'premium', public.payroll_field_id(v_tariff, 'Премия'),
      'bonus', public.payroll_field_id(v_tariff, 'Бонус'),
      'kpi', public.payroll_field_id(v_tariff, 'KPI')
    ) end
  );

  insert into public.app_documents (key, value, updated_at)
  values ('payroll_settings', v_settings, now())
  on conflict (key) do update
    set value = public.app_documents.value || excluded.value,
        updated_at = now();
end;
$$;
