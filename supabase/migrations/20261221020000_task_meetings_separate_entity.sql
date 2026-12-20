-- Meetings become their own entity «Встреча».
-- The general tracker «Задачи» keeps a «Встречи» tab that creates those records.
-- Ids are resolved by name. Already-applied meeting migrations stay unchanged.

create or replace function public.tm_meeting_entity_id()
returns text
language sql
stable
as $$
  select e.id
  from public.entities e
  where public.tm_norm(e.definition ->> 'name') = 'встреча'
    and public.tm_norm(e.definition ->> 'namePlural') = 'встречи'
  limit 1;
$$;

create or replace function public.tm_drop_fields(p_def jsonb, p_names text[])
returns jsonb
language sql
immutable
as $$
  select jsonb_set(
    p_def,
    '{fields}',
    coalesce(
      (
        select jsonb_agg(f)
        from jsonb_array_elements(coalesce(p_def -> 'fields', '[]'::jsonb)) f
        where not (
          public.tm_norm(f ->> 'name') = any (
            select public.tm_norm(n) from unnest(p_names) n
          )
        )
      ),
      '[]'::jsonb
    )
  );
$$;

create or replace function public.tm_drop_tabs(p_def jsonb, p_names text[])
returns jsonb
language sql
immutable
as $$
  select jsonb_set(
    p_def,
    '{tabs}',
    coalesce(
      (
        select jsonb_agg(t)
        from jsonb_array_elements(coalesce(p_def -> 'tabs', '[]'::jsonb)) t
        where not (
          public.tm_norm(t ->> 'name') = any (
            select public.tm_norm(n) from unnest(p_names) n
          )
        )
      ),
      '[]'::jsonb
    )
  );
$$;

create or replace function public.tm_drop_groups(p_def jsonb, p_names text[])
returns jsonb
language sql
immutable
as $$
  select jsonb_set(
    p_def,
    '{fieldGroups}',
    coalesce(
      (
        select jsonb_agg(g)
        from jsonb_array_elements(coalesce(p_def -> 'fieldGroups', '[]'::jsonb)) g
        where not (
          public.tm_norm(g ->> 'name') = any (
            select public.tm_norm(n) from unnest(p_names) n
          )
        )
      ),
      '[]'::jsonb
    )
  );
$$;

create or replace function public.tm_strip_meeting_conditions(p_def jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_conditions jsonb;
begin
  for v_field in
    select f from jsonb_array_elements(coalesce(p_def -> 'fields', '[]'::jsonb)) f
  loop
    select coalesce(jsonb_agg(c), '[]'::jsonb)
    into v_conditions
    from jsonb_array_elements(coalesce(v_field -> 'visibilityConditions', '[]'::jsonb)) c
    where coalesce(c ->> 'id', '') not like 'cond-task-meeting-%';
    v_field := jsonb_set(v_field, '{visibilityConditions}', v_conditions);
    v_fields := v_fields || jsonb_build_array(v_field);
  end loop;
  return jsonb_set(p_def, '{fields}', v_fields);
end;
$$;

create or replace function public.tm_retarget_tab(
  p_def jsonb,
  p_tab_name text,
  p_linked_entity_id text,
  p_parent_field_id text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_tabs jsonb := '[]'::jsonb;
  v_tab jsonb;
begin
  for v_tab in
    select t from jsonb_array_elements(coalesce(p_def -> 'tabs', '[]'::jsonb)) t
  loop
    if public.tm_norm(v_tab ->> 'name') = public.tm_norm(p_tab_name) then
      v_tab := v_tab
        || jsonb_build_object(
          'linkedEntityId', p_linked_entity_id,
          'parentLinkFieldId', p_parent_field_id
        );
    end if;
    v_tabs := v_tabs || jsonb_build_array(v_tab);
  end loop;
  return jsonb_set(p_def, '{tabs}', v_tabs);
end;
$$;

create or replace function public.tm_set_relation_target(
  p_def jsonb,
  p_field_name text,
  p_target_id text
)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
begin
  for v_field in
    select f from jsonb_array_elements(coalesce(p_def -> 'fields', '[]'::jsonb)) f
  loop
    if public.tm_norm(v_field ->> 'name') = public.tm_norm(p_field_name) then
      v_field := jsonb_set(v_field, '{relationEntityId}', to_jsonb(p_target_id));
    end if;
    v_fields := v_fields || jsonb_build_array(v_field);
  end loop;
  return jsonb_set(p_def, '{fields}', v_fields);
end;
$$;

create or replace function public.tm_publish_entity(
  p_entity_id text,
  p_definition jsonb,
  p_message text
)
returns void
language plpgsql
as $$
declare
  v_version int;
begin
  update public.entities
  set definition = p_definition, updated_at = now()
  where id = p_entity_id;

  if to_regclass('public.entity_schema_versions') is null then
    return;
  end if;

  select coalesce(published_version, 1) into v_version
  from public.entities
  where id = p_entity_id;

  if exists (
    select 1
    from public.entity_schema_versions
    where entity_id = p_entity_id and message = p_message
  ) then
    return;
  end if;

  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (p_entity_id, v_version + 1, p_definition, p_message);

  update public.entities
  set published_version = v_version + 1
  where id = p_entity_id;
end;
$$;

do $migrate$
declare
  v_tasks public.entities;
  v_subtasks public.entities;
  v_meeting_id text;
  v_task_def jsonb;
  v_sub_def jsonb;
  v_meet_def jsonb;
  v_name_id text;
  v_status_id text;
  v_planned text;
  v_held text;
  v_cancelled text;
  v_start_id text;
  v_end_id text;
  v_parent_id text;
  v_source_id text;
  v_sub_source_id text;
  v_participants_id text;
  v_type_id text;
  v_meeting_opt text;
  v_old_status_id text;
  v_rec record;
  v_values jsonb;
  v_next jsonb;
  v_old_field jsonb;
  v_new_field_id text;
  v_new_field_name text;
  v_raw text;
  v_mapped text;
  v_roles jsonb;
  v_role jsonb;
  v_role_list jsonb := '[]'::jsonb;
  v_entities jsonb;
  v_next_entities jsonb;
  v_item jsonb;
  v_access jsonb;
  v_task_access jsonb;
  v_fields jsonb;
  v_tabs jsonb;
  v_can_edit boolean;
  v_menu jsonb;
  v_entries jsonb;
  v_entry jsonb;
  v_next_entries jsonb;
  v_children jsonb;
  v_process record;
  v_follow_tab jsonb;
begin
  select * into v_tasks
  from public.entities
  where public.tm_norm(definition ->> 'name') = 'задачи'
    and public.tm_norm(definition ->> 'namePlural') = 'задачи'
    and public.tm_tab_id(definition, 'Подзадачи') is not null
  limit 1;

  if v_tasks.id is null then
    return;
  end if;

  select * into v_subtasks
  from public.entities
  where public.tm_norm(definition ->> 'name') = 'подзадачи задачника'
  limit 1;

  v_meeting_id := public.tm_meeting_entity_id();
  if v_meeting_id is null then
    v_meeting_id := 'entity-' || gen_random_uuid()::text;
    v_meet_def := jsonb_build_object(
      'id', v_meeting_id,
      'name', 'Встреча',
      'namePlural', 'Встречи',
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
        jsonb_build_object('id', 'overview', 'name', 'Обзор', 'locked', true, 'kind', 'fields'),
        jsonb_build_object('id', 'tab-' || gen_random_uuid()::text, 'name', 'История изменений', 'locked', true, 'kind', 'history'),
        jsonb_build_object('id', 'tab-' || gen_random_uuid()::text, 'name', 'Файлы', 'locked', true, 'kind', 'files'),
        jsonb_build_object('id', 'tab-' || gen_random_uuid()::text, 'name', 'Комментарии', 'locked', true, 'kind', 'records')
      ),
      'fieldGroups', '[]'::jsonb,
      'systemKey', null,
      'locked', false,
      'parentEntityId', null,
      'recordColumns', 2,
      'recordsDisplay', 'table',
      'publishedVersion', 1,
      'timeTracking', null,
      'timeline', null,
      'pageLayout', null
    );
    insert into public.entities (id, definition, published_version)
    values (v_meeting_id, v_meet_def, 1);
  else
    select definition into v_meet_def from public.entities where id = v_meeting_id;
  end if;

  if public.tm_field_id(v_meet_def, 'Название') is null then
    v_name_id := 'field-' || gen_random_uuid()::text;
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field(v_name_id, 'Название', 'text')
        || jsonb_build_object('required', true, 'locked', true, 'tableOrder', 1)
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Статус') is null then
    v_status_id := 'field-' || gen_random_uuid()::text;
    v_planned := 'list-' || gen_random_uuid()::text;
    v_held := 'list-' || gen_random_uuid()::text;
    v_cancelled := 'list-' || gen_random_uuid()::text;
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field(v_status_id, 'Статус', 'list')
        || jsonb_build_object(
          'required', true,
          'listUseColors', true,
          'tableOrder', 2,
          'defaultValue', jsonb_build_object('kind', 'value', 'value', v_planned),
          'listOptions', jsonb_build_array(
            jsonb_build_object('id', v_planned, 'name', 'Запланирована', 'color', '#2563eb'),
            jsonb_build_object('id', v_held, 'name', 'Проведена', 'color', '#16a34a', 'final', true),
            jsonb_build_object(
              'id', v_cancelled,
              'name', 'Отменена',
              'color', '#dc2626',
              'final', true,
              'problem', true,
              'hiddenByDefault', true
            )
          )
        )
    );
  end if;
  v_status_id := public.tm_field_id(v_meet_def, 'Статус');
  v_held := public.tm_option_id(v_meet_def, 'Статус', 'Проведена');

  if public.tm_field_id(v_meet_def, 'Начало') is null then
    v_start_id := 'field-' || gen_random_uuid()::text;
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field(v_start_id, 'Начало', 'datetime')
        || jsonb_build_object(
          'required', true,
          'group', 'Встреча',
          'datetimeWithTime', true,
          'tableOrder', 3,
          'defaultValue', jsonb_build_object('kind', 'now')
        )
    );
  end if;
  v_start_id := public.tm_field_id(v_meet_def, 'Начало');

  if public.tm_field_id(v_meet_def, 'Окончание') is null then
    v_end_id := 'field-' || gen_random_uuid()::text;
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field(v_end_id, 'Окончание', 'datetime')
        || jsonb_build_object(
          'required', true,
          'group', 'Встреча',
          'datetimeWithTime', true,
          'tableOrder', 4,
          'datetimeRestrictions', jsonb_build_object(
            'rules', jsonb_build_array(
              jsonb_build_object('kind', 'notBeforeField', 'fieldId', v_start_id)
            )
          )
        )
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Родительская задача') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Родительская задача', 'relation')
        || jsonb_build_object(
          'group', 'Встреча',
          'relationEntityId', v_tasks.id,
          'tableOrder', 5
        )
    );
  end if;
  v_parent_id := public.tm_field_id(v_meet_def, 'Родительская задача');

  if public.tm_field_id(v_meet_def, 'Организатор') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Организатор', 'relation')
        || jsonb_build_object(
          'required', true,
          'group', 'Участники',
          'relationEntityId', 'entity-system-users',
          'tableOrder', 6,
          'defaultValue', jsonb_build_object('kind', 'currentUser')
        )
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Участники') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Участники', 'relation')
        || jsonb_build_object(
          'required', true,
          'group', 'Участники',
          'relationEntityId', 'entity-system-users',
          'relationMultiple', true,
          'tableOrder', 7
        )
    );
  end if;
  v_participants_id := public.tm_field_id(v_meet_def, 'Участники');

  if public.tm_field_id(v_meet_def, 'Внешние участники') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Внешние участники', 'textarea')
        || jsonb_build_object('group', 'Участники', 'showInTable', false, 'showInFilters', false)
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Цель') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Цель', 'textarea')
        || jsonb_build_object('required', true, 'group', 'Повестка', 'showInTable', false, 'showInFilters', false)
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Повестка') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Повестка', 'textarea')
        || jsonb_build_object('required', true, 'group', 'Повестка', 'showInTable', false, 'showInFilters', false)
    );
  end if;

  if public.tm_field_id(v_meet_def, 'Итоги') is null then
    v_meet_def := public.tm_append_field(
      v_meet_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Итоги', 'textarea')
        || jsonb_build_object(
          'group', 'Повестка',
          'showInTable', false,
          'showInFilters', false,
          'showOnCreate', false
        )
    );
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(v_meet_def -> 'fieldGroups', '[]'::jsonb)) g
    where public.tm_norm(g ->> 'name') = 'встреча'
  ) then
    v_meet_def := jsonb_set(
      v_meet_def,
      '{fieldGroups}',
      coalesce(v_meet_def -> 'fieldGroups', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object('area', 'tab', 'name', 'Встреча', 'tabId', 'overview', 'colSpan', 2),
        jsonb_build_object('area', 'tab', 'name', 'Участники', 'tabId', 'overview', 'colSpan', 2),
        jsonb_build_object('area', 'tab', 'name', 'Повестка', 'tabId', 'overview', 'colSpan', 2)
      )
    );
  end if;

  v_meet_def := jsonb_set(v_meet_def, '{headerFieldId}', to_jsonb(v_status_id));

  v_task_def := v_tasks.definition;
  v_type_id := public.tm_field_id(v_task_def, 'Тип записи');
  v_meeting_opt := public.tm_option_id(v_task_def, 'Тип записи', 'Встреча');
  v_old_status_id := public.tm_field_id(v_task_def, 'Статус встречи');

  if v_type_id is not null and v_meeting_opt is not null then
    for v_rec in
      select *
      from public.entity_records
      where entity_id = v_tasks.id
        and public.tm_scalar_id(field_values ->> v_type_id) = v_meeting_opt
    loop
      if exists (select 1 from public.entity_records where id = v_rec.id and entity_id = v_meeting_id) then
        continue;
      end if;

      v_values := coalesce(v_rec.field_values, '{}'::jsonb);
      v_next := '{}'::jsonb;
      for v_old_field in
        select f from jsonb_array_elements(v_task_def -> 'fields') f
      loop
        v_new_field_name := case public.tm_norm(v_old_field ->> 'name')
          when 'статус встречи' then 'Статус'
          else v_old_field ->> 'name'
        end;
        if public.tm_norm(v_new_field_name) not in (
          'название', 'статус', 'начало', 'окончание', 'родительская задача',
          'организатор', 'участники', 'внешние участники', 'цель', 'повестка', 'итоги'
        ) then
          continue;
        end if;
        v_new_field_id := public.tm_field_id(v_meet_def, v_new_field_name);
        if v_new_field_id is null then
          continue;
        end if;
        v_raw := v_values ->> (v_old_field ->> 'id');
        if v_raw is null then
          continue;
        end if;
        if (v_old_field ->> 'type') = 'list' then
          select opt_new ->> 'id'
          into v_mapped
          from jsonb_array_elements(coalesce(v_old_field -> 'listOptions', '[]'::jsonb)) opt_old
          join jsonb_array_elements(
            coalesce(
              (
                select f -> 'listOptions'
                from jsonb_array_elements(v_meet_def -> 'fields') f
                where f ->> 'id' = v_new_field_id
              ),
              '[]'::jsonb
            )
          ) opt_new
            on public.tm_norm(opt_new ->> 'name') = public.tm_norm(opt_old ->> 'name')
          where opt_old ->> 'id' = public.tm_scalar_id(v_raw)
          limit 1;
          if v_mapped is not null then
            v_next := v_next || jsonb_build_object(v_new_field_id, v_mapped);
          end if;
        else
          v_next := v_next || jsonb_build_object(v_new_field_id, v_raw);
        end if;
      end loop;

      update public.entity_records
      set entity_id = v_meeting_id,
          field_values = v_next,
          schema_version = 1,
          updated_at = now()
      where id = v_rec.id;

      if to_regclass('public.entity_record_events') is not null then
        update public.entity_record_events
        set entity_id = v_meeting_id
        where record_id = v_rec.id and entity_id = v_tasks.id;
      end if;
      if to_regclass('public.notifications') is not null then
        update public.notifications
        set entity_id = v_meeting_id
        where record_id = v_rec.id and entity_id = v_tasks.id;
      end if;
      if to_regclass('public.automation_runs') is not null then
        update public.automation_runs
        set entity_id = v_meeting_id
        where record_id = v_rec.id and entity_id = v_tasks.id;
      end if;
      if to_regclass('public.automation_tasks') is not null then
        update public.automation_tasks
        set entity_id = v_meeting_id
        where record_id = v_rec.id and entity_id = v_tasks.id;
      end if;
    end loop;
  end if;

  -- Follow-up tabs move from the task card onto the meeting card.
  if public.tm_tab_id(v_task_def, 'Задачи по итогам') is not null
     and public.tm_tab_id(v_meet_def, 'Задачи по итогам') is null then
    select t into v_follow_tab
    from jsonb_array_elements(v_task_def -> 'tabs') t
    where public.tm_norm(t ->> 'name') = 'задачи по итогам'
    limit 1;
    v_meet_def := public.tm_append_tab(v_meet_def, v_follow_tab);
  end if;
  if public.tm_tab_id(v_task_def, 'Подзадачи по итогам') is not null
     and public.tm_tab_id(v_meet_def, 'Подзадачи по итогам') is null then
    select t into v_follow_tab
    from jsonb_array_elements(v_task_def -> 'tabs') t
    where public.tm_norm(t ->> 'name') = 'подзадачи по итогам'
    limit 1;
    v_meet_def := public.tm_append_tab(v_meet_def, v_follow_tab);
  end if;

  v_source_id := public.tm_field_id(v_task_def, 'Встреча-источник');
  if v_source_id is not null then
    v_task_def := public.tm_set_relation_target(v_task_def, 'Встреча-источник', v_meeting_id);
    v_task_def := public.tm_set_field_visibility(
      v_task_def,
      'Встреча-источник',
      jsonb_build_array(
        public.tm_condition('cond-task-meeting-source-filled', v_source_id, 'notEmpty')
      )
    );
    if public.tm_tab_id(v_meet_def, 'Задачи по итогам') is null then
      v_meet_def := public.tm_append_tab(
        v_meet_def,
        jsonb_build_object(
          'id', 'tab-' || gen_random_uuid()::text,
          'name', 'Задачи по итогам',
          'locked', false,
          'kind', 'entity',
          'linkedEntityId', v_tasks.id,
          'parentLinkFieldId', v_source_id,
          'sourceRelationFieldId', null,
          'sourceTabId', null,
          'defaultFolders', '[]'::jsonb,
          'singleRecord', false,
          'tableFlat', true,
          'disableCreate', false,
          'showOnRecord', true
        )
      );
    else
      v_meet_def := public.tm_retarget_tab(
        v_meet_def, 'Задачи по итогам', v_tasks.id, v_source_id
      );
    end if;
  end if;

  if v_subtasks.id is not null then
    v_sub_def := v_subtasks.definition;
    v_sub_source_id := public.tm_field_id(v_sub_def, 'Встреча-источник');
    if v_sub_source_id is not null then
      v_sub_def := public.tm_set_relation_target(v_sub_def, 'Встреча-источник', v_meeting_id);
      if public.tm_tab_id(v_meet_def, 'Подзадачи по итогам') is null then
        v_meet_def := public.tm_append_tab(
          v_meet_def,
          jsonb_build_object(
            'id', 'tab-' || gen_random_uuid()::text,
            'name', 'Подзадачи по итогам',
            'locked', false,
            'kind', 'entity',
            'linkedEntityId', v_subtasks.id,
            'parentLinkFieldId', v_sub_source_id,
            'sourceRelationFieldId', null,
            'sourceTabId', null,
            'defaultFolders', '[]'::jsonb,
            'singleRecord', false,
            'tableFlat', true,
            'disableCreate', false,
            'showOnRecord', true
          )
        );
      else
        v_meet_def := public.tm_retarget_tab(
          v_meet_def, 'Подзадачи по итогам', v_subtasks.id, v_sub_source_id
        );
      end if;
      perform public.tm_publish_entity(
        v_subtasks.id,
        v_sub_def,
        'Встреча-источник указывает на сущность «Встреча»'
      );
    end if;
  end if;

  if public.tm_tab_id(v_task_def, 'Встречи') is null then
    v_task_def := public.tm_append_tab(
      v_task_def,
      jsonb_build_object(
        'id', 'tab-' || gen_random_uuid()::text,
        'name', 'Встречи',
        'locked', false,
        'kind', 'entity',
        'linkedEntityId', v_meeting_id,
        'parentLinkFieldId', v_parent_id,
        'sourceRelationFieldId', null,
        'sourceTabId', null,
        'defaultFolders', '[]'::jsonb,
        'singleRecord', false,
        'tableFlat', true,
        'disableCreate', false,
        'showOnRecord', true
      )
    );
  else
    v_task_def := public.tm_retarget_tab(
      v_task_def, 'Встречи', v_meeting_id, v_parent_id
    );
  end if;

  v_task_def := public.tm_drop_tabs(
    v_task_def,
    array['Задачи по итогам', 'Подзадачи по итогам']
  );
  v_task_def := public.tm_strip_meeting_conditions(v_task_def);
  v_task_def := public.tm_drop_fields(
    v_task_def,
    array[
      'Тип записи', 'Статус встречи', 'Начало', 'Окончание', 'Организатор',
      'Участники', 'Внешние участники', 'Цель', 'Повестка', 'Итоги',
      'Родительская задача'
    ]
  );
  v_task_def := public.tm_drop_groups(
    v_task_def,
    array['Встреча', 'Участники', 'Повестка']
  );

  perform public.tm_publish_entity(v_meeting_id, v_meet_def, 'Сущность «Встреча»');
  perform public.tm_publish_entity(v_tasks.id, v_task_def, 'Встречи вынесены в отдельную сущность');

  update public.entity_records r
  set schema_version = e.published_version
  from public.entities e
  where r.entity_id = v_meeting_id
    and e.id = v_meeting_id
    and r.schema_version is distinct from e.published_version;

  -- Roles that can open tasks can open meetings with the same scope.
  select value into v_roles from public.app_documents where key = 'roles' for update;
  if v_roles is not null and jsonb_typeof(v_roles -> 'roles') = 'array' then
    for v_role in select value from jsonb_array_elements(v_roles -> 'roles')
    loop
      v_entities := v_role -> 'permissions' -> 'entities';
      if jsonb_typeof(v_entities) = 'array' then
        v_task_access := null;
        select a into v_task_access
        from jsonb_array_elements(v_entities) a
        where a ->> 'entityId' = v_tasks.id
        limit 1;

        v_next_entities := '[]'::jsonb;
        for v_item in select value from jsonb_array_elements(v_entities)
        loop
          v_access := v_item;
          if v_subtasks.id is not null
             and v_access ->> 'entityId' = v_subtasks.id
             and v_sub_source_id is not null
             and jsonb_typeof(v_access -> 'fields') = 'object'
             and not ((v_access -> 'fields') ? v_sub_source_id) then
            v_can_edit := coalesce((v_access ->> 'update')::boolean, false)
              or coalesce((v_access ->> 'create')::boolean, false);
            v_access := jsonb_set(
              v_access,
              '{fields}',
              (v_access -> 'fields') || jsonb_build_object(
                v_sub_source_id,
                jsonb_build_object('view', true, 'edit', v_can_edit)
              )
            );
          end if;
          v_next_entities := v_next_entities || jsonb_build_array(v_access);
        end loop;

        if v_task_access is not null
           and not exists (
             select 1 from jsonb_array_elements(v_next_entities) a
             where a ->> 'entityId' = v_meeting_id
           ) then
          v_can_edit := coalesce((v_task_access ->> 'update')::boolean, false)
            or coalesce((v_task_access ->> 'create')::boolean, false);
          v_fields := '{}'::jsonb;
          if jsonb_typeof(v_task_access -> 'fields') = 'object' then
            for v_item in select f from jsonb_array_elements(v_meet_def -> 'fields') f
            loop
              v_fields := v_fields || jsonb_build_object(
                v_item ->> 'id',
                jsonb_build_object('view', true, 'edit', v_can_edit)
              );
            end loop;
          end if;
          v_tabs := '{}'::jsonb;
          if jsonb_typeof(v_task_access -> 'tabs') = 'object' then
            for v_item in select t from jsonb_array_elements(v_meet_def -> 'tabs') t
            loop
              v_tabs := v_tabs || jsonb_build_object(
                v_item ->> 'id',
                jsonb_build_object('view', true, 'edit', v_can_edit)
              );
            end loop;
          end if;
          v_access := jsonb_build_object(
            'entityId', v_meeting_id,
            'read', coalesce((v_task_access ->> 'read')::boolean, false),
            'create', coalesce((v_task_access ->> 'create')::boolean, false),
            'update', coalesce((v_task_access ->> 'update')::boolean, false),
            'delete', coalesce((v_task_access ->> 'delete')::boolean, false),
            'scope', coalesce(v_task_access ->> 'scope', 'own')
          );
          if v_fields <> '{}'::jsonb then
            v_access := v_access || jsonb_build_object('fields', v_fields);
          end if;
          if v_tabs <> '{}'::jsonb then
            v_access := v_access || jsonb_build_object('tabs', v_tabs);
          end if;
          v_next_entities := v_next_entities || jsonb_build_array(v_access);
        end if;

        v_role := jsonb_set(v_role, '{permissions,entities}', v_next_entities);
      end if;

      if jsonb_typeof(v_role -> 'permissions' -> 'menuItemIds') = 'array'
         and (v_role -> 'permissions' -> 'menuItemIds') ? v_tasks.id
         and not ((v_role -> 'permissions' -> 'menuItemIds') ? v_meeting_id) then
        v_role := jsonb_set(
          v_role,
          '{permissions,menuItemIds}',
          (v_role -> 'permissions' -> 'menuItemIds') || jsonb_build_array(v_meeting_id)
        );
      end if;

      v_role_list := v_role_list || jsonb_build_array(v_role);
    end loop;
    update public.app_documents
    set value = jsonb_set(v_roles, '{roles}', v_role_list), updated_at = now()
    where key = 'roles';
  end if;

  select value into v_menu from public.app_documents where key = 'menu' for update;
  if v_menu is not null
     and jsonb_typeof(v_menu -> 'entries') = 'array'
     and position(v_meeting_id in v_menu::text) = 0 then
    v_next_entries := '[]'::jsonb;
    for v_entry in select value from jsonb_array_elements(v_menu -> 'entries')
    loop
      if v_entry ->> 'id' = v_tasks.id then
        v_children := coalesce(v_entry -> 'entries', '[]'::jsonb);
        if jsonb_typeof(v_children) <> 'array' then
          v_children := '[]'::jsonb;
        end if;
        v_entry := jsonb_set(
          v_entry,
          '{entries}',
          v_children || jsonb_build_array(
            jsonb_build_object(
              'type', 'item',
              'id', v_meeting_id,
              'label', 'Встречи',
              'icon', 'calendar'
            )
          )
        );
      end if;
      v_next_entries := v_next_entries || jsonb_build_array(v_entry);
    end loop;
    update public.app_documents
    set value = jsonb_set(v_menu, '{entries}', v_next_entries), updated_at = now()
    where key = 'menu';
  end if;

  if to_regclass('public.automation_scenarios') is not null then
    for v_process in
      select p.id
      from public.automation_processes p
      where p.entity_id = v_tasks.id
    loop
      delete from public.automation_scenarios
      where id = 'ascen-meeting-skip-' || v_process.id;

      update public.automation_scenarios
      set is_default = true,
          entry_conditions = case
            when entry_conditions::text like '%ac-task-type-%'
              then '{"version":1,"match":"all","rules":[]}'::jsonb
            else entry_conditions
          end,
          updated_at = now()
      where process_id = v_process.id
        and name = 'Основной'
        and not exists (
          select 1
          from public.automation_scenarios s
          where s.process_id = v_process.id and s.is_default
        );
    end loop;
  end if;

  if to_regclass('public.notification_rules') is not null
     and v_participants_id is not null
     and v_status_id is not null
     and v_held is not null then
    update public.notification_rules
    set entity_id = v_meeting_id,
        field_id = case when id = 'nr-task-meeting-held' then v_status_id else field_id end,
        option_id = case when id = 'nr-task-meeting-held' then v_held else option_id end,
        conditions = '{"version":1,"match":"all","rules":[]}'::jsonb,
        recipients = jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_participants_id),
        updated_at = now()
    where id in ('nr-task-meeting-created', 'nr-task-meeting-held');
  end if;
end;
$migrate$;

-- Meetings are edited by the organizer. Tasks stay setter-only.
create or replace function public.er_record_may(
  p_viewer jsonb,
  p_record public.entity_records,
  p_action text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_def jsonb;
  v_name text;
  v_plural text;
  v_is_tasks boolean;
  v_is_meeting boolean;
  v_field jsonb;
  v_owner_field_id text;
  v_fname text;
  v_viewer_ids text[];
  v_owner_ids text[];
begin
  if p_action not in ('update', 'delete') then
    return false;
  end if;

  if not public.er_entity_may(p_viewer, p_record.entity_id, p_action) then
    return false;
  end if;

  if not public.er_record_visible(p_viewer, p_record) then
    return false;
  end if;

  if coalesce((p_viewer ->> 'isAdmin')::boolean, false) then
    return true;
  end if;

  v_def := public.er_entity_def(p_record.entity_id);
  if v_def is null then
    return true;
  end if;
  v_name := public.er_norm_name_e(v_def ->> 'name');
  v_plural := public.er_norm_name_e(v_def ->> 'namePlural');
  v_is_meeting := v_name = 'встреча' and v_plural = 'встречи';
  v_is_tasks := v_name in ('задачи', 'задача', 'tasks')
    or v_plural in ('задачи', 'задача', 'tasks');
  if not v_is_tasks and not v_is_meeting then
    return true;
  end if;

  for v_field in
    select f from jsonb_array_elements(public.er_entity_fields(v_def)) as f
  loop
    if public.er_field_relation_target(v_field) <> 'entity-system-users' then
      continue;
    end if;
    v_fname := public.er_norm_name_e(public.er_field_display_name(v_field));
    if v_is_meeting then
      if v_fname = 'организатор' then
        v_owner_field_id := v_field ->> 'id';
        exit;
      end if;
    elsif v_fname in ('постановщик', 'постановщик задачи')
       or position('постановщик' in v_fname) > 0 then
      v_owner_field_id := v_field ->> 'id';
      exit;
    end if;
  end loop;

  if v_owner_field_id is null then
    return true;
  end if;

  v_viewer_ids := public.er_viewer_identity_ids(p_viewer);
  if cardinality(v_viewer_ids) = 0 then
    return false;
  end if;

  v_owner_ids := public.er_relation_ids(p_record.field_values ->> v_owner_field_id);
  if cardinality(v_owner_ids) > 0 then
    return v_owner_ids && v_viewer_ids;
  end if;

  return p_record.created_by is not null and p_record.created_by = any(v_viewer_ids);
end;
$$;

create or replace function public.tm_guard_tracker_record()
returns trigger
language plpgsql
as $$
declare
  v_def jsonb;
  v_status_id text;
  v_held_opt text;
  v_start_id text;
  v_end_id text;
  v_outcomes_id text;
begin
  select definition into v_def
  from public.entities
  where id = new.entity_id
    and public.tm_norm(definition ->> 'name') = 'встреча'
    and public.tm_norm(definition ->> 'namePlural') = 'встречи';

  if v_def is null then
    return new;
  end if;

  v_start_id := public.tm_field_id(v_def, 'Начало');
  v_end_id := public.tm_field_id(v_def, 'Окончание');
  if v_start_id is not null and v_end_id is not null
     and public.tm_datetime_before(
       new.field_values ->> v_end_id,
       new.field_values ->> v_start_id
     ) then
    raise exception 'Окончание встречи не может быть раньше начала.';
  end if;

  v_status_id := public.tm_field_id(v_def, 'Статус');
  v_held_opt := public.tm_option_id(v_def, 'Статус', 'Проведена');
  v_outcomes_id := public.tm_field_id(v_def, 'Итоги');
  if v_status_id is not null
     and v_held_opt is not null
     and public.tm_scalar_id(new.field_values ->> v_status_id) = v_held_opt
     and (
       v_outcomes_id is null
       or public.tm_rich_text_empty(new.field_values ->> v_outcomes_id)
     ) then
    raise exception 'Чтобы отметить встречу проведённой, заполните итоги.';
  end if;

  return new;
end;
$$;

notify pgrst, 'reload schema';
