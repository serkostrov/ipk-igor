-- General tracker «Задачи»: record type «Встреча».
-- Entity, field and option ids are resolved by name. No stand-specific UUIDs.

create or replace function public.tm_norm(p_value text)
returns text
language sql
immutable
as $$
  select replace(lower(btrim(coalesce(p_value, ''))), 'ё', 'е');
$$;

create or replace function public.tm_field_id(p_def jsonb, p_name text)
returns text
language sql
stable
as $$
  select f ->> 'id'
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields' else '[]'::jsonb end
  ) f
  where public.tm_norm(f ->> 'name') = public.tm_norm(p_name)
  limit 1;
$$;

create or replace function public.tm_option_id(
  p_def jsonb,
  p_field_name text,
  p_option_name text
)
returns text
language sql
stable
as $$
  select opt ->> 'id'
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'fields') = 'array'
      then p_def -> 'fields' else '[]'::jsonb end
  ) f
  cross join jsonb_array_elements(
    case when jsonb_typeof(f -> 'listOptions') = 'array'
      then f -> 'listOptions' else '[]'::jsonb end
  ) opt
  where public.tm_norm(f ->> 'name') = public.tm_norm(p_field_name)
    and public.tm_norm(opt ->> 'name') = public.tm_norm(p_option_name)
  limit 1;
$$;

create or replace function public.tm_tab_id(p_def jsonb, p_name text)
returns text
language sql
stable
as $$
  select t ->> 'id'
  from jsonb_array_elements(
    case when jsonb_typeof(p_def -> 'tabs') = 'array'
      then p_def -> 'tabs' else '[]'::jsonb end
  ) t
  where public.tm_norm(t ->> 'name') = public.tm_norm(p_name)
  limit 1;
$$;

create or replace function public.tm_base_field(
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
    'showInFilters', true,
    'showOnRecord', true,
    'showOnCreate', true,
    'visibilityConditions', '[]'::jsonb,
    'includeInTotal', false,
    'tableOrder', 20,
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
    'listUseColors', false,
    'listShowEmptyValue', true,
    'datetimeWithTime', false,
    'booleanInline', false,
    'colSpan', 4,
    'rowSpan', 1
  );
$$;

create or replace function public.tm_condition(
  p_id text,
  p_field_id text,
  p_operator text,
  p_values jsonb default null
)
returns jsonb
language sql
immutable
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id', p_id,
    'fieldId', p_field_id,
    'operator', p_operator,
    'values', p_values
  ));
$$;

create or replace function public.tm_append_field(p_def jsonb, p_field jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_fields jsonb := coalesce(p_def -> 'fields', '[]'::jsonb);
begin
  if exists (
    select 1
    from jsonb_array_elements(v_fields) f
    where f ->> 'id' = p_field ->> 'id'
       or public.tm_norm(f ->> 'name') = public.tm_norm(p_field ->> 'name')
  ) then
    return p_def;
  end if;
  return jsonb_set(p_def, '{fields}', v_fields || jsonb_build_array(p_field));
end;
$$;

create or replace function public.tm_append_tab(p_def jsonb, p_tab jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_tabs jsonb := coalesce(p_def -> 'tabs', '[]'::jsonb);
begin
  if public.tm_tab_id(p_def, p_tab ->> 'name') is not null then
    return p_def;
  end if;
  return jsonb_set(p_def, '{tabs}', v_tabs || jsonb_build_array(p_tab));
end;
$$;

create or replace function public.tm_add_visibility(
  p_def jsonb,
  p_field_names text[],
  p_condition jsonb
)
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
    if public.tm_norm(v_field ->> 'name') = any (
      select public.tm_norm(n) from unnest(p_field_names) n
    ) then
      v_conditions := coalesce(v_field -> 'visibilityConditions', '[]'::jsonb);
      if not exists (
        select 1
        from jsonb_array_elements(v_conditions) c
        where c ->> 'id' = p_condition ->> 'id'
      ) then
        v_field := jsonb_set(
          v_field,
          '{visibilityConditions}',
          v_conditions || jsonb_build_array(p_condition)
        );
      end if;
    end if;
    v_fields := v_fields || jsonb_build_array(v_field);
  end loop;
  return jsonb_set(p_def, '{fields}', v_fields);
end;
$$;

create or replace function public.tm_set_field_visibility(
  p_def jsonb,
  p_field_name text,
  p_conditions jsonb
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
      v_field := jsonb_set(v_field, '{visibilityConditions}', p_conditions);
    end if;
    v_fields := v_fields || jsonb_build_array(v_field);
  end loop;
  return jsonb_set(p_def, '{fields}', v_fields);
end;
$$;

do $migrate$
declare
  v_tasks public.entities;
  v_subtasks public.entities;
  v_def jsonb;
  v_sub_def jsonb;
  v_type_id text;
  v_task_opt text;
  v_meeting_opt text;
  v_status_id text;
  v_planned_opt text;
  v_held_opt text;
  v_cancel_opt text;
  v_start_id text;
  v_end_id text;
  v_parent_id text;
  v_source_id text;
  v_sub_source_id text;
  v_participants_id text;
  v_outcomes_id text;
  v_meetings_tab text;
  v_follow_tasks_tab text;
  v_follow_subtasks_tab text;
  v_task_field_names text[];
  v_meeting_field_names text[] := array[
    'Начало', 'Окончание', 'Организатор', 'Участники', 'Внешние участники',
    'Цель', 'Повестка', 'Итоги', 'Статус встречи', 'Родительская задача'
  ];
  v_version int;
  v_roles jsonb;
  v_role jsonb;
  v_role_list jsonb := '[]'::jsonb;
  v_access jsonb;
  v_entities jsonb;
  v_next_entities jsonb;
  v_item jsonb;
  v_field_item jsonb;
  v_fields jsonb;
  v_tabs jsonb;
  v_can_edit boolean;
  v_process record;
  v_scenario_id text;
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

  v_def := v_tasks.definition;

  if public.tm_field_id(v_def, 'Тип записи') is null then
    v_type_id := 'field-' || gen_random_uuid()::text;
    v_task_opt := 'list-' || gen_random_uuid()::text;
    v_meeting_opt := 'list-' || gen_random_uuid()::text;
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field(v_type_id, 'Тип записи', 'list')
        || jsonb_build_object(
          'required', true,
          'listUseColors', true,
          'tableOrder', 1,
          'defaultValue', jsonb_build_object('kind', 'value', 'value', v_task_opt),
          'listOptions', jsonb_build_array(
            jsonb_build_object('id', v_task_opt, 'name', 'Задача', 'color', '#64748b'),
            jsonb_build_object('id', v_meeting_opt, 'name', 'Встреча', 'color', '#2563eb')
          )
        )
    );
  end if;

  v_type_id := public.tm_field_id(v_def, 'Тип записи');
  v_task_opt := public.tm_option_id(v_def, 'Тип записи', 'Задача');
  v_meeting_opt := public.tm_option_id(v_def, 'Тип записи', 'Встреча');

  if public.tm_field_id(v_def, 'Статус встречи') is null then
    v_status_id := 'field-' || gen_random_uuid()::text;
    v_planned_opt := 'list-' || gen_random_uuid()::text;
    v_held_opt := 'list-' || gen_random_uuid()::text;
    v_cancel_opt := 'list-' || gen_random_uuid()::text;
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field(v_status_id, 'Статус встречи', 'list')
        || jsonb_build_object(
          'required', true,
          'group', 'Встреча',
          'listUseColors', true,
          'defaultValue', jsonb_build_object('kind', 'value', 'value', v_planned_opt),
          'listOptions', jsonb_build_array(
            jsonb_build_object('id', v_planned_opt, 'name', 'Запланирована', 'color', '#2563eb'),
            jsonb_build_object('id', v_held_opt, 'name', 'Проведена', 'color', '#16a34a', 'final', true),
            jsonb_build_object(
              'id', v_cancel_opt,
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

  if public.tm_field_id(v_def, 'Начало') is null then
    v_start_id := 'field-' || gen_random_uuid()::text;
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field(v_start_id, 'Начало', 'datetime')
        || jsonb_build_object(
          'required', true,
          'group', 'Встреча',
          'datetimeWithTime', true,
          'defaultValue', jsonb_build_object('kind', 'now')
        )
    );
  end if;
  v_start_id := public.tm_field_id(v_def, 'Начало');

  if public.tm_field_id(v_def, 'Окончание') is null then
    v_end_id := 'field-' || gen_random_uuid()::text;
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field(v_end_id, 'Окончание', 'datetime')
        || jsonb_build_object(
          'required', true,
          'group', 'Встреча',
          'datetimeWithTime', true,
          'datetimeRestrictions', jsonb_build_object(
            'rules', jsonb_build_array(
              jsonb_build_object('kind', 'notBeforeField', 'fieldId', v_start_id)
            )
          )
        )
    );
  end if;

  if public.tm_field_id(v_def, 'Организатор') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Организатор', 'relation')
        || jsonb_build_object(
          'required', true,
          'group', 'Участники',
          'relationEntityId', 'entity-system-users',
          'defaultValue', jsonb_build_object('kind', 'currentUser')
        )
    );
  end if;

  if public.tm_field_id(v_def, 'Участники') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Участники', 'relation')
        || jsonb_build_object(
          'required', true,
          'group', 'Участники',
          'relationEntityId', 'entity-system-users',
          'relationMultiple', true
        )
    );
  end if;

  if public.tm_field_id(v_def, 'Внешние участники') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Внешние участники', 'textarea')
        || jsonb_build_object('group', 'Участники', 'showInTable', false)
    );
  end if;

  if public.tm_field_id(v_def, 'Цель') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Цель', 'textarea')
        || jsonb_build_object('required', true, 'group', 'Повестка', 'showInTable', false)
    );
  end if;

  if public.tm_field_id(v_def, 'Повестка') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Повестка', 'textarea')
        || jsonb_build_object('required', true, 'group', 'Повестка', 'showInTable', false)
    );
  end if;

  if public.tm_field_id(v_def, 'Итоги') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Итоги', 'textarea')
        || jsonb_build_object(
          'group', 'Повестка',
          'showInTable', false,
          'showOnCreate', false
        )
    );
  end if;

  if public.tm_field_id(v_def, 'Родительская задача') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Родительская задача', 'relation')
        || jsonb_build_object(
          'group', 'Встреча',
          'relationEntityId', v_tasks.id,
          'showInTable', false
        )
    );
  end if;

  if public.tm_field_id(v_def, 'Встреча-источник') is null then
    v_def := public.tm_append_field(
      v_def,
      public.tm_base_field('field-' || gen_random_uuid()::text, 'Встреча-источник', 'relation')
        || jsonb_build_object(
          'relationEntityId', v_tasks.id,
          'showOnCreate', false,
          'showInTable', false
        )
    );
  end if;

  v_parent_id := public.tm_field_id(v_def, 'Родительская задача');
  v_source_id := public.tm_field_id(v_def, 'Встреча-источник');
  v_participants_id := public.tm_field_id(v_def, 'Участники');
  v_outcomes_id := public.tm_field_id(v_def, 'Итоги');
  v_status_id := public.tm_field_id(v_def, 'Статус встречи');
  v_held_opt := public.tm_option_id(v_def, 'Статус встречи', 'Проведена');

  select coalesce(array_agg(f ->> 'name'), array[]::text[])
  into v_task_field_names
  from jsonb_array_elements(v_def -> 'fields') f
  where coalesce((f ->> 'locked')::boolean, false) = false
    and public.tm_norm(f ->> 'name') <> 'тип записи'
    and public.tm_norm(f ->> 'name') <> all (
      select public.tm_norm(n) from unnest(v_meeting_field_names || array['Встреча-источник']) n
    );

  v_def := public.tm_add_visibility(
    v_def,
    v_task_field_names,
    public.tm_condition(
      'cond-task-meeting-hide-on-meeting',
      v_type_id,
      'notIn',
      jsonb_build_array(v_meeting_opt)
    )
  );

  v_def := public.tm_add_visibility(
    v_def,
    v_meeting_field_names,
    public.tm_condition(
      'cond-task-meeting-show-on-meeting',
      v_type_id,
      'in',
      jsonb_build_array(v_meeting_opt)
    )
  );

  v_def := public.tm_set_field_visibility(
    v_def,
    'Встреча-источник',
    jsonb_build_array(
      public.tm_condition(
        'cond-task-meeting-source-task',
        v_type_id,
        'notIn',
        jsonb_build_array(v_meeting_opt)
      ),
      public.tm_condition(
        'cond-task-meeting-source-filled',
        v_source_id,
        'notEmpty'
      )
    )
  );

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(v_def -> 'fieldGroups', '[]'::jsonb)) g
    where public.tm_norm(g ->> 'name') = 'встреча'
  ) then
    v_def := jsonb_set(
      v_def,
      '{fieldGroups}',
      coalesce(v_def -> 'fieldGroups', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object('area', 'tab', 'name', 'Встреча', 'tabId', 'overview', 'colSpan', 2),
        jsonb_build_object('area', 'tab', 'name', 'Участники', 'tabId', 'overview', 'colSpan', 2),
        jsonb_build_object('area', 'tab', 'name', 'Повестка', 'tabId', 'overview', 'colSpan', 2)
      )
    );
  end if;

  v_def := public.tm_append_tab(
    v_def,
    jsonb_build_object(
      'id', 'tab-' || gen_random_uuid()::text,
      'name', 'Встречи',
      'locked', false,
      'kind', 'entity',
      'linkedEntityId', v_tasks.id,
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
  v_def := public.tm_append_tab(
    v_def,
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

  if v_subtasks.id is not null then
    v_sub_def := v_subtasks.definition;
    if public.tm_field_id(v_sub_def, 'Встреча-источник') is null then
      v_sub_def := public.tm_append_field(
        v_sub_def,
        public.tm_base_field('field-' || gen_random_uuid()::text, 'Встреча-источник', 'relation')
          || jsonb_build_object(
            'relationEntityId', v_tasks.id,
            'showOnCreate', false,
            'showInTable', false
          )
      );
    end if;
    v_sub_source_id := public.tm_field_id(v_sub_def, 'Встреча-источник');
    v_sub_def := public.tm_set_field_visibility(
      v_sub_def,
      'Встреча-источник',
      jsonb_build_array(
        public.tm_condition(
          'cond-subtask-meeting-source-filled',
          v_sub_source_id,
          'notEmpty'
        )
      )
    );

    v_def := public.tm_append_tab(
      v_def,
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

    update public.entities
    set definition = v_sub_def, updated_at = now()
    where id = v_subtasks.id;
  end if;

  v_meetings_tab := public.tm_tab_id(v_def, 'Встречи');
  v_follow_tasks_tab := public.tm_tab_id(v_def, 'Задачи по итогам');
  v_follow_subtasks_tab := public.tm_tab_id(v_def, 'Подзадачи по итогам');

  update public.entities
  set definition = v_def, updated_at = now()
  where id = v_tasks.id;

  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_type_id, v_task_opt),
      updated_at = now()
  where entity_id = v_tasks.id
    and btrim(coalesce(field_values ->> v_type_id, '')) = '';

  if to_regclass('public.entity_schema_versions') is not null then
    select coalesce(published_version, 1) into v_version
    from public.entities where id = v_tasks.id;
    if not exists (
      select 1 from public.entity_schema_versions
      where entity_id = v_tasks.id and message = 'Тип записи «Встреча»'
    ) then
      insert into public.entity_schema_versions (entity_id, version, definition, message)
      values (v_tasks.id, v_version + 1, v_def, 'Тип записи «Встреча»');
      update public.entities
      set published_version = v_version + 1
      where id = v_tasks.id;
    end if;

    if v_subtasks.id is not null then
      select coalesce(published_version, 1) into v_version
      from public.entities where id = v_subtasks.id;
      if not exists (
        select 1 from public.entity_schema_versions
        where entity_id = v_subtasks.id and message = 'Связь подзадачи со встречей'
      ) then
        insert into public.entity_schema_versions (entity_id, version, definition, message)
        values (v_subtasks.id, v_version + 1, v_sub_def, 'Связь подзадачи со встречей');
        update public.entities
        set published_version = v_version + 1
        where id = v_subtasks.id;
      end if;
    end if;
  end if;

  -- Roles with an explicit field/tab matrix must see the new fields and tabs.
  select value into v_roles from public.app_documents where key = 'roles';
  if v_roles is not null and jsonb_typeof(v_roles -> 'roles') = 'array' then
    for v_role in select value from jsonb_array_elements(v_roles -> 'roles')
    loop
      v_entities := v_role -> 'permissions' -> 'entities';
      if jsonb_typeof(v_entities) = 'array' then
        v_next_entities := '[]'::jsonb;
        for v_item in select value from jsonb_array_elements(v_entities)
        loop
          v_access := v_item;
          v_can_edit := coalesce((v_access ->> 'update')::boolean, false)
            or coalesce((v_access ->> 'create')::boolean, false);
          if v_access ->> 'entityId' = v_tasks.id then
            if jsonb_typeof(v_access -> 'fields') = 'object' then
              v_fields := v_access -> 'fields';
              for v_field_item in
                select f from jsonb_array_elements(v_def -> 'fields') f
              loop
                if not (v_fields ? (v_field_item ->> 'id')) then
                  v_fields := v_fields || jsonb_build_object(
                    v_field_item ->> 'id',
                    jsonb_build_object('view', true, 'edit', v_can_edit)
                  );
                end if;
              end loop;
              v_access := jsonb_set(v_access, '{fields}', v_fields);
            end if;
            if jsonb_typeof(v_access -> 'tabs') = 'object' then
              v_tabs := v_access -> 'tabs';
              if v_meetings_tab is not null and not (v_tabs ? v_meetings_tab) then
                v_tabs := v_tabs || jsonb_build_object(
                  v_meetings_tab,
                  jsonb_build_object('view', true, 'edit', v_can_edit)
                );
              end if;
              if v_follow_tasks_tab is not null and not (v_tabs ? v_follow_tasks_tab) then
                v_tabs := v_tabs || jsonb_build_object(
                  v_follow_tasks_tab,
                  jsonb_build_object('view', true, 'edit', v_can_edit)
                );
              end if;
              if v_follow_subtasks_tab is not null and not (v_tabs ? v_follow_subtasks_tab) then
                v_tabs := v_tabs || jsonb_build_object(
                  v_follow_subtasks_tab,
                  jsonb_build_object('view', true, 'edit', v_can_edit)
                );
              end if;
              v_access := jsonb_set(v_access, '{tabs}', v_tabs);
            end if;
          elsif v_subtasks.id is not null
            and v_access ->> 'entityId' = v_subtasks.id
            and v_sub_source_id is not null
            and jsonb_typeof(v_access -> 'fields') = 'object'
            and not ((v_access -> 'fields') ? v_sub_source_id)
          then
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
        v_role := jsonb_set(v_role, '{permissions,entities}', v_next_entities);
      end if;
      v_role_list := v_role_list || jsonb_build_array(v_role);
    end loop;
    update public.app_documents
    set value = jsonb_set(v_roles, '{roles}', v_role_list), updated_at = now()
    where key = 'roles';
  end if;

  if to_regclass('public.automation_processes') is not null
     and to_regclass('public.automation_scenarios') is not null then
    for v_process in
      select p.id
      from public.automation_processes p
      where p.entity_id = v_tasks.id
    loop
      update public.automation_scenarios
      set is_default = false,
          priority = greatest(priority, 10),
          entry_conditions = jsonb_build_object(
            'version', 1,
            'match', 'any',
            'rules', jsonb_build_array(
              jsonb_build_object(
                'kind', 'rule',
                'id', 'ac-task-type-empty-' || v_process.id,
                'fieldId', v_type_id,
                'operator', 'empty'
              ),
              jsonb_build_object(
                'kind', 'rule',
                'id', 'ac-task-type-task-' || v_process.id,
                'fieldId', v_type_id,
                'operator', 'in',
                'values', jsonb_build_array(v_task_opt)
              )
            )
          ),
          updated_at = now()
      where process_id = v_process.id
        and is_default = true
        and id is distinct from ('ascen-meeting-skip-' || v_process.id);

      v_scenario_id := 'ascen-meeting-skip-' || v_process.id;
      if not exists (
        select 1 from public.automation_scenarios where id = v_scenario_id
      ) then
        insert into public.automation_scenarios (
          id, process_id, name, is_default, entry_conditions, priority
        ) values (
          v_scenario_id,
          v_process.id,
          'Встреча без процесса задачи',
          true,
          '{"version":1,"match":"all","rules":[]}'::jsonb,
          0
        );
      else
        update public.automation_scenarios
        set is_default = true,
            name = 'Встреча без процесса задачи',
            entry_conditions = '{"version":1,"match":"all","rules":[]}'::jsonb,
            updated_at = now()
        where id = v_scenario_id
          and is_default = false;
      end if;
    end loop;
  end if;

  if to_regclass('public.notification_rules') is not null
     and v_participants_id is not null then
    insert into public.notification_rules (
      id, name, enabled, entity_id, trigger_kind, field_id, option_id,
      from_option_id, to_option_id, conditions, recipients,
      title_template, message_template, show_toast
    ) values
    (
      'nr-task-meeting-created',
      'Встреча назначена',
      true,
      v_tasks.id,
      'recordCreated',
      '',
      '',
      '',
      '',
      jsonb_build_object(
        'version', 1,
        'match', 'all',
        'rules', jsonb_build_array(
          jsonb_build_object(
            'kind', 'rule',
            'id', 'ac-meeting-created',
            'fieldId', v_type_id,
            'operator', 'in',
            'values', jsonb_build_array(v_meeting_opt)
          )
        )
      ),
      jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_participants_id),
      'Встреча: {{Название}}',
      'Вас пригласили на встречу.',
      true
    ),
    (
      'nr-task-meeting-held',
      'Встреча проведена',
      true,
      v_tasks.id,
      'fieldEnter',
      v_status_id,
      v_held_opt,
      '',
      '',
      jsonb_build_object(
        'version', 1,
        'match', 'all',
        'rules', jsonb_build_array(
          jsonb_build_object(
            'kind', 'rule',
            'id', 'ac-meeting-held',
            'fieldId', v_type_id,
            'operator', 'in',
            'values', jsonb_build_array(v_meeting_opt)
          )
        )
      ),
      jsonb_build_object('type', 'relationFieldFanOut', 'fieldId', v_participants_id),
      'Итоги встречи: {{Название}}',
      'Встреча отмечена как проведённая.',
      true
    )
    on conflict (id) do update set
      entity_id = excluded.entity_id,
      field_id = excluded.field_id,
      option_id = excluded.option_id,
      conditions = excluded.conditions,
      recipients = excluded.recipients,
      updated_at = now();
  end if;
end;
$migrate$;

-- Meetings are edited by the organizer; tasks stay setter-only.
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
  v_field jsonb;
  v_owner_field_id text;
  v_fname text;
  v_viewer_ids text[];
  v_owner_ids text[];
  v_type_field_id text;
  v_meeting_opt text;
  v_is_meeting boolean := false;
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
  v_is_tasks := v_name in ('задачи', 'задача', 'tasks')
    or v_plural in ('задачи', 'задача', 'tasks');
  if not v_is_tasks then
    return true;
  end if;

  v_type_field_id := public.tm_field_id(v_def, 'Тип записи');
  v_meeting_opt := public.tm_option_id(v_def, 'Тип записи', 'Встреча');
  if v_type_field_id is not null and v_meeting_opt is not null then
    v_is_meeting := v_meeting_opt = any (
      public.er_relation_ids(p_record.field_values ->> v_type_field_id)
    );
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

do $codex$
begin
  if to_regprocedure('private.codex_task_record(text)') is null then
    return;
  end if;

  execute $fn$
    create or replace function private.codex_record_is_meeting(
      p_entity public.entities,
      p_values jsonb
    )
    returns boolean
    language sql
    stable
    set search_path = ''
    as $body$
      select
        public.tm_option_id(p_entity.definition, 'Тип записи', 'Встреча') is not null
        and public.tm_option_id(p_entity.definition, 'Тип записи', 'Встреча') = any (
          public.pts_ids(p_values ->> public.tm_field_id(p_entity.definition, 'Тип записи'))
        );
    $body$;
  $fn$;

  execute $fn$
    create or replace function private.codex_task_record(p_task_id text)
    returns public.entity_records
    language plpgsql
    stable
    set search_path = ''
    as $body$
    declare
      v_root public.entities := private.codex_task_entity();
      v_record public.entity_records;
      v_entity public.entities;
    begin
      select * into v_record from public.entity_records
      where id = p_task_id
        and entity_id in (v_root.id, private.codex_linked_subtasks(v_root) ->> 'entityId');
      if not found then
        raise exception 'Задача не найдена' using errcode = '22023';
      end if;
      select * into v_entity from public.entities where id = v_record.entity_id;
      if v_record.entity_id = v_root.id
         and private.codex_record_is_meeting(v_entity, v_record.field_values) then
        raise exception 'Задача не найдена' using errcode = '22023';
      end if;
      return v_record;
    end;
    $body$;
  $fn$;
end;
$codex$;

-- List and create keep the current Codex contract and skip meetings.
do $codex_list$
declare
  v_src text;
begin
  if to_regprocedure('public.codex_list_tasks(text,jsonb)') is null then
    return;
  end if;
  v_src := pg_get_functiondef('public.codex_list_tasks(text,jsonb)'::regprocedure);
  if position('codex_record_is_meeting' in v_src) > 0 then
    return;
  end if;
  v_src := replace(
    v_src,
    'where r.entity_id = v_entity.id',
    'where r.entity_id = v_entity.id
      and (v_entity.id <> v_root.id or not private.codex_record_is_meeting(v_entity, r.field_values))'
  );
  execute v_src;
end;
$codex_list$;

do $codex_create$
declare
  v_src text;
begin
  if to_regprocedure('public.codex_create_task(text,uuid,jsonb)') is null then
    return;
  end if;
  v_src := pg_get_functiondef('public.codex_create_task(text,uuid,jsonb)'::regprocedure);
  if position('статус встречи' in v_src) > 0 then
    return;
  end if;
  v_src := replace(
    v_src,
    'and coalesce(jsonb_array_length(f -> ''visibilityConditions''), 0) = 0',
    'and (
        coalesce(jsonb_array_length(f -> ''visibilityConditions''), 0) = 0
        or public.tm_norm(f ->> ''name'') in (''описание'', ''приоритет'', ''срок'', ''постановщик'')
      )
      and public.tm_norm(f ->> ''name'') not in (
        ''начало'', ''окончание'', ''организатор'', ''участники'', ''цель'', ''повестка'', ''статус встречи''
      )'
  );
  execute v_src;
end;
$codex_create$;

notify pgrst, 'reload schema';
