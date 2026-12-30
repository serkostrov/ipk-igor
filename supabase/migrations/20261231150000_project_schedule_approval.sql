-- Согласование графика проекта инструментами системы.
-- Сущности и поля находятся по именам; литералы стенда не используются.

create or replace function public.psa_norm(p_text text)
returns text
language sql
immutable
as $$
  select lower(replace(btrim(coalesce(p_text, '')), 'ё', 'е'));
$$;

create or replace function public.psa_config()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select value from public.app_documents where key = 'project_schedule_approval_settings'),
    '{}'::jsonb
  );
$$;

create or replace function public.psa_entity_id(p_names text[])
returns text
language sql
stable
as $$
  select e.id
  from public.entities e
  where public.psa_norm(e.definition ->> 'name') = any (
      select public.psa_norm(n) from unnest(p_names) n
    )
    or public.psa_norm(e.definition ->> 'namePlural') = any (
      select public.psa_norm(n) from unnest(p_names) n
    )
  order by e.created_at, e.id
  limit 1;
$$;

create or replace function public.psa_field_id(p_entity_id text, p_name text)
returns text
language sql
stable
as $$
  select f ->> 'id'
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
  where e.id = p_entity_id
    and public.psa_norm(f ->> 'name') = public.psa_norm(p_name)
  limit 1;
$$;

create or replace function public.psa_tab_id(p_entity_id text, p_name text)
returns text
language sql
stable
as $$
  select t ->> 'id'
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'tabs', '[]'::jsonb)) t
  where e.id = p_entity_id
    and public.psa_norm(t ->> 'name') = public.psa_norm(p_name)
  limit 1;
$$;

create or replace function public.psa_option_id(p_entity_id text, p_field_id text, p_name text)
returns text
language sql
stable
as $$
  select o ->> 'id'
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f,
       jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
  where e.id = p_entity_id
    and f ->> 'id' = p_field_id
    and public.psa_norm(o ->> 'name') = public.psa_norm(p_name)
  limit 1;
$$;

create or replace function public.psa_base_field(p_id text, p_name text, p_type text)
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

create or replace function public.psa_ensure_entity(p_name text, p_plural text, p_parent_id text)
returns text
language plpgsql
as $$
declare
  v_id text;
begin
  v_id := public.psa_entity_id(array[p_name, p_plural]);
  if v_id is not null then
    return v_id;
  end if;
  v_id := 'entity-' || gen_random_uuid()::text;
  insert into public.entities (id, definition, published_version)
  values (
    v_id,
    jsonb_build_object(
      'id', v_id,
      'name', p_name,
      'namePlural', p_plural,
      'description', '',
      'nameTemplate', '',
      'views', jsonb_build_array('table'),
      'defaultView', 'table',
      'fields', '[]'::jsonb,
      'headerFieldId', null,
      'kanbanFieldId', null,
      'tabs', jsonb_build_array(
        jsonb_build_object(
          'id', 'overview', 'name', 'Обзор', 'locked', true, 'kind', 'fields',
          'linkedEntityId', null, 'parentLinkFieldId', null, 'sourceRelationFieldId', null,
          'sourceTabId', null, 'defaultFolders', '[]'::jsonb, 'singleRecord', false,
          'tableFlat', false, 'disableCreate', false, 'showOnRecord', true
        )
      ),
      'fieldGroups', '[]'::jsonb,
      'systemKey', null,
      'locked', false,
      'parentEntityId', p_parent_id,
      'recordColumns', 2,
      'recordsDisplay', 'table',
      'publishedVersion', 1
    ),
    1
  );
  return v_id;
end;
$$;

create or replace function public.psa_ensure_field(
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
  if p_entity_id is null then
    return null;
  end if;
  v_id := public.psa_field_id(p_entity_id, p_name);
  if v_id is not null then
    return v_id;
  end if;
  select definition into v_def from public.entities where id = p_entity_id;
  if v_def is null then
    return null;
  end if;
  v_id := 'field-' || gen_random_uuid()::text;
  v_field := public.psa_base_field(v_id, p_name, p_type) || coalesce(p_patch, '{}'::jsonb);
  update public.entities
  set definition = jsonb_set(
        v_def,
        '{fields}',
        coalesce(v_def -> 'fields', '[]'::jsonb) || jsonb_build_array(v_field)
      ),
      published_version = coalesce(published_version, 1) + 1,
      updated_at = now()
  where id = p_entity_id;
  return v_id;
end;
$$;

create or replace function public.psa_ensure_list_field(
  p_entity_id text,
  p_name text,
  p_labels text[],
  p_colors text[] default null
)
returns text
language plpgsql
as $$
declare
  v_id text;
  v_opts jsonb := '[]'::jsonb;
  v_i integer;
begin
  v_id := public.psa_field_id(p_entity_id, p_name);
  if v_id is not null then
    return v_id;
  end if;
  for v_i in 1 .. coalesce(array_length(p_labels, 1), 0) loop
    v_opts := v_opts || jsonb_build_array(jsonb_build_object(
      'id', 'list-' || gen_random_uuid()::text,
      'name', p_labels[v_i],
      'color', case
        when p_colors is not null and v_i <= coalesce(array_length(p_colors, 1), 0)
          then p_colors[v_i]
        else null
      end,
      'hidden', false
    ));
  end loop;
  return public.psa_ensure_field(
    p_entity_id,
    p_name,
    'list',
    jsonb_build_object('listOptions', v_opts, 'listFixed', true, 'showOnCreate', false)
  );
end;
$$;

create or replace function public.psa_ensure_child_tab(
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
  v_tab_id := public.psa_tab_id(p_parent_id, p_tab_name);
  if v_tab_id is not null then
    return v_tab_id;
  end if;
  select definition into v_def from public.entities where id = p_parent_id;
  if v_def is null then
    return null;
  end if;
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
          'disableCreate', true,
          'showOnRecord', true
        ))
      ),
      published_version = coalesce(published_version, 1) + 1,
      updated_at = now()
  where id = p_parent_id;
  return v_tab_id;
end;
$$;

create or replace function public.psa_users_entity_id()
returns text
language sql
stable
as $$
  select e.id
  from public.entities e
  where e.definition ->> 'systemKey' = 'users'
     or public.psa_norm(e.definition ->> 'name') in ('пользователь', 'пользователи')
  order by case when e.definition ->> 'systemKey' = 'users' then 0 else 1 end, e.id
  limit 1;
$$;

create or replace function public.psa_current_user_record_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.id
  from public.entity_records r
  where r.entity_id = public.psa_users_entity_id()
    and r.auth_user_id = auth.uid()
  limit 1;
$$;

create or replace function public.psa_is_admin()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_users text := public.psa_users_entity_id();
  v_role_field text;
  v_raw text;
  v_name text;
begin
  if v_users is null then
    return false;
  end if;
  v_role_field := public.psa_field_id(v_users, 'Роль');
  if v_role_field is null then
    return false;
  end if;
  v_raw := public.psa_record_values(public.psa_current_user_record_id()) ->> v_role_field;
  if v_raw is null or btrim(v_raw) = '' then
    return false;
  end if;
  v_name := coalesce(
    (
      select o ->> 'name'
      from public.entities e,
           jsonb_array_elements(e.definition -> 'fields') f,
           jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
      where e.id = v_users
        and f ->> 'id' = v_role_field
        and o ->> 'id' = v_raw
      limit 1
    ),
    v_raw
  );
  return public.psa_norm(v_name) like '%администратор%';
end;
$$;

create or replace function public.psa_record_values(p_record_id text)
returns jsonb
language sql
stable
as $$
  select coalesce(field_values, '{}'::jsonb)
  from public.entity_records
  where id = p_record_id;
$$;

create or replace function public.psa_set_record_fields(p_record_id text, p_patch jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.entity_records
  set field_values = coalesce(field_values, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb),
      updated_at = now()
  where id = p_record_id;
end;
$$;

create or replace function public.psa_status_name(p_project_record_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.psa_config();
  v_field text := v_cfg ->> 'statusFieldId';
  v_entity text := v_cfg ->> 'projectEntityId';
  v_raw text;
begin
  if v_field is null then
    return 'Черновик';
  end if;
  v_raw := public.psa_record_values(p_project_record_id) ->> v_field;
  if v_raw is null or btrim(v_raw) = '' then
    return 'Черновик';
  end if;
  return coalesce(
    (
      select o ->> 'name'
      from public.entities e,
           jsonb_array_elements(e.definition -> 'fields') f,
           jsonb_array_elements(coalesce(f -> 'listOptions', '[]'::jsonb)) o
      where e.id = v_entity
        and f ->> 'id' = v_field
        and o ->> 'id' = v_raw
      limit 1
    ),
    v_raw
  );
end;
$$;

create or replace function public.psa_status_locked(p_status text)
returns boolean
language sql
immutable
as $$
  select public.psa_norm(p_status) in (
    'на согласовании ведущего отдела',
    'на согласовании отделов',
    'на согласовании смо'
  );
$$;

create or replace function public.psa_assert_editable(
  p_project_entity_id text,
  p_project_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('project_schedule.allow_locked_write', true) = '1' then
    return;
  end if;
  if public.psa_status_locked(public.psa_status_name(p_project_record_id)) then
    raise exception 'График на согласовании, правки недоступны';
  end if;
end;
$$;

create or replace function public.psa_guard_work_item_mutation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity text;
  v_record text;
  v_cfg jsonb := public.psa_config();
  v_status text;
begin
  if current_setting('project_schedule.allow_locked_write', true) = '1' then
    return coalesce(new, old);
  end if;
  v_entity := coalesce(new.project_entity_id, old.project_entity_id);
  v_record := coalesce(new.project_record_id, old.project_record_id);
  perform public.psa_assert_editable(v_entity, v_record);
  v_status := public.psa_norm(public.psa_status_name(v_record));
  if v_status = 'опубликован'
     and v_cfg ->> 'statusFieldId' is not null
     and v_cfg ->> 'statusDraftId' is not null
  then
    perform public.psa_set_record_fields(
      v_record,
      jsonb_build_object(v_cfg ->> 'statusFieldId', v_cfg ->> 'statusDraftId')
    );
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_psa_guard_work_items on public.project_work_items;
create trigger trg_psa_guard_work_items
  before insert or update or delete on public.project_work_items
  for each row execute function public.psa_guard_work_item_mutation();

drop trigger if exists trg_psa_guard_stages on public.project_stages;
create trigger trg_psa_guard_stages
  before insert or update or delete on public.project_stages
  for each row execute function public.psa_guard_work_item_mutation();

drop trigger if exists trg_psa_guard_deps on public.project_work_item_dependencies;
create trigger trg_psa_guard_deps
  before insert or update or delete on public.project_work_item_dependencies
  for each row execute function public.psa_guard_work_item_mutation();

do $ensure$
declare
  v_project text;
  v_dept text;
  v_users text;
  v_protocol text;
  v_tasks text;
  v_approval text;
  v_lead_field text;
  v_status_field text;
  v_rev_field text;
  v_comment_field text;
  v_approvers_field text;
  v_project_gip text;
  v_dept_head text;
  v_dept_name text;
  v_protocol_project text;
  v_protocol_lead text;
  v_task_project text;
  v_task_name text;
  v_task_status text;
  v_appr_project text;
  v_settings jsonb;
begin
  v_project := public.psa_entity_id(array['Проект', 'Проекты']);
  v_dept := public.psa_entity_id(array['Отдел', 'Отделы']);
  v_users := public.psa_users_entity_id();
  v_protocol := public.psa_entity_id(array['Протокол запуска']);
  select t ->> 'linkedEntityId'
    into v_tasks
  from public.entities e,
       jsonb_array_elements(coalesce(e.definition -> 'tabs', '[]'::jsonb)) t
  where e.id = v_project
    and public.psa_norm(t ->> 'name') = 'задачи'
  limit 1;
  if v_tasks is null then
    v_tasks := public.psa_entity_id(array['Задача']);
  end if;
  if v_project is null or v_dept is null or v_users is null then
    return;
  end if;

  v_project_gip := public.psa_field_id(v_project, 'ГИП');
  v_dept_head := public.psa_field_id(v_dept, 'Руководитель');
  v_dept_name := public.psa_field_id(v_dept, 'Название');

  v_lead_field := public.psa_ensure_field(
    v_project, 'Ведущий отдел', 'relation',
    jsonb_build_object('relationEntityId', v_dept, 'showOnCreate', false)
  );
  v_status_field := public.psa_ensure_list_field(
    v_project,
    'Статус графика',
    array[
      'Черновик',
      'На согласовании ведущего отдела',
      'На согласовании отделов',
      'На согласовании СМО',
      'Возвращено на доработку',
      'Опубликован'
    ],
    array['#64748b', '#f59e0b', '#f59e0b', '#f59e0b', '#ef4444', '#22c55e']
  );
  v_rev_field := public.psa_ensure_field(
    v_project, 'Ревизия графика', 'text',
    jsonb_build_object('locked', true, 'showOnCreate', false, 'showInTable', false)
  );
  v_comment_field := public.psa_ensure_field(
    v_project, 'Комментарий к решению по графику', 'textarea',
    jsonb_build_object('showOnCreate', false, 'showInTable', false, 'showOnRecord', true)
  );
  v_approvers_field := public.psa_ensure_field(
    v_project, 'Текущие согласующие графика', 'relation',
    jsonb_build_object(
      'relationEntityId', v_users,
      'relationMultiple', true,
      'showOnCreate', false,
      'showInTable', false,
      'showOnRecord', false
    )
  );

  v_approval := public.psa_ensure_entity('Согласование графика', 'Согласования графика', v_project);
  perform public.psa_ensure_field(v_approval, 'Название', 'text', jsonb_build_object('required', true, 'locked', true));
  v_appr_project := public.psa_ensure_field(
    v_approval, 'Проект', 'relation',
    jsonb_build_object('relationEntityId', v_project, 'required', true)
  );
  perform public.psa_ensure_field(
    v_approval, 'Отдел', 'relation',
    jsonb_build_object('relationEntityId', v_dept, 'required', true)
  );
  perform public.psa_ensure_field(
    v_approval, 'Руководитель отдела', 'relation',
    jsonb_build_object('relationEntityId', v_users)
  );
  perform public.psa_ensure_list_field(v_approval, 'Роль', array['Ведущий', 'Участник']);
  perform public.psa_ensure_field(v_approval, 'Очередь', 'number', jsonb_build_object('decimals', 0));
  perform public.psa_ensure_field(v_approval, 'Обязательный', 'boolean');
  perform public.psa_ensure_list_field(
    v_approval, 'Решение',
    array['Ожидает', 'Согласовано', 'Возвращено', 'Заменено']
  );
  perform public.psa_ensure_field(v_approval, 'Комментарий', 'textarea');
  perform public.psa_ensure_list_field(
    v_approval, 'Источник решения',
    array['Прямое', 'Автоматически', 'Сохранено']
  );
  perform public.psa_ensure_field(v_approval, 'Ревизия', 'text');
  perform public.psa_ensure_child_tab(v_project, 'Согласование графика', v_approval, v_appr_project);

  if v_protocol is not null then
    v_protocol_project := public.psa_field_id(v_protocol, 'Проект');
    v_protocol_lead := public.psa_field_id(v_protocol, 'Ведущий отдел');
  end if;
  if v_tasks is not null then
    v_task_project := public.psa_field_id(v_tasks, 'Проект');
    v_task_name := public.psa_field_id(v_tasks, 'Название');
    v_task_status := public.psa_field_id(v_tasks, 'Статус');
  end if;

  v_settings := jsonb_build_object(
    'projectEntityId', v_project,
    'departmentEntityId', v_dept,
    'usersEntityId', v_users,
    'protocolEntityId', v_protocol,
    'taskEntityId', v_tasks,
    'approvalEntityId', v_approval,
    'leadingDepartmentFieldId', v_lead_field,
    'statusFieldId', v_status_field,
    'revisionFieldId', v_rev_field,
    'commentFieldId', v_comment_field,
    'approversFieldId', v_approvers_field,
    'gipFieldId', v_project_gip,
    'departmentHeadFieldId', v_dept_head,
    'departmentNameFieldId', v_dept_name,
    'protocolProjectFieldId', v_protocol_project,
    'protocolLeadingFieldId', v_protocol_lead,
    'taskProjectFieldId', v_task_project,
    'taskNameFieldId', v_task_name,
    'taskStatusFieldId', v_task_status,
    'approvalProjectFieldId', v_appr_project,
    'approvalNameFieldId', public.psa_field_id(v_approval, 'Название'),
    'approvalDepartmentFieldId', public.psa_field_id(v_approval, 'Отдел'),
    'approvalHeadFieldId', public.psa_field_id(v_approval, 'Руководитель отдела'),
    'approvalRoleFieldId', public.psa_field_id(v_approval, 'Роль'),
    'approvalQueueFieldId', public.psa_field_id(v_approval, 'Очередь'),
    'approvalRequiredFieldId', public.psa_field_id(v_approval, 'Обязательный'),
    'approvalDecisionFieldId', public.psa_field_id(v_approval, 'Решение'),
    'approvalCommentFieldId', public.psa_field_id(v_approval, 'Комментарий'),
    'approvalSourceFieldId', public.psa_field_id(v_approval, 'Источник решения'),
    'approvalRevisionFieldId', public.psa_field_id(v_approval, 'Ревизия'),
    'statusDraftId', public.psa_option_id(v_project, v_status_field, 'Черновик'),
    'statusLeadingId', public.psa_option_id(v_project, v_status_field, 'На согласовании ведущего отдела'),
    'statusDepartmentsId', public.psa_option_id(v_project, v_status_field, 'На согласовании отделов'),
    'statusSmoId', public.psa_option_id(v_project, v_status_field, 'На согласовании СМО'),
    'statusReworkId', public.psa_option_id(v_project, v_status_field, 'Возвращено на доработку'),
    'statusPublishedId', public.psa_option_id(v_project, v_status_field, 'Опубликован'),
    'roleLeadingId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Роль'), 'Ведущий'),
    'roleParticipantId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Роль'), 'Участник'),
    'decisionPendingId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Решение'), 'Ожидает'),
    'decisionApprovedId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Решение'), 'Согласовано'),
    'decisionRejectedId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Решение'), 'Возвращено'),
    'decisionSupersededId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Решение'), 'Заменено'),
    'sourceDirectId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Источник решения'), 'Прямое'),
    'sourceAutoId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Источник решения'), 'Автоматически'),
    'sourceCarriedId', public.psa_option_id(v_approval, public.psa_field_id(v_approval, 'Источник решения'), 'Сохранено'),
    'taskReadyStatusId', case
      when v_tasks is null or v_task_status is null then null
      else public.psa_option_id(v_tasks, v_task_status, 'Готова к работе')
    end,
    'taskWaitingStatusId', case
      when v_tasks is null or v_task_status is null then null
      else public.psa_option_id(v_tasks, v_task_status, 'Ожидает согласования графика')
    end
  );

  insert into public.app_documents (key, value)
  values ('project_schedule_approval_settings', v_settings)
  on conflict (key) do update
    set value = excluded.value;
end;
$ensure$;
