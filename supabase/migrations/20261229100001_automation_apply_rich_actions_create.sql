-- C-09 п.3, шаг 2a: createRecord в `automation_apply_rich_actions`.
--
-- Порт ветки createRecord `executeAutomationActions` (`execute-actions.ts`):
-- одна запись, несколько записей, родители из связей (по каждому родителю или
-- одна запись со связью с задачей и со всеми родителями), вложенные записи,
-- обратная ссылка `linkBackFieldId`, дописывание ребёнка в прямую связь
-- родителя, повторное использование уже связанной записи, значения из формы
-- задачи (`create:{actionId}:…`), запись на каждого пользователя
-- (`relationSpawnPerUser`), пропуск пустых строк «Без названия», стадия
-- «Создано» у «Разбора ТКП» (`tkp_analysis_create_defaults`).
--
-- Пока остаётся в браузере (сервер отвечает AUTOMATION_RICH_UNSUPPORTED):
--   * создание «Расчётов отделов» — раскладка по парам стадия×отдел и ГИП
--     из лида (C-05 `deptcalc_fan_out`);
--   * копирование вкладок «Записи» / «Файлы» — копирует файлы в хранилище.
--
-- `{{created}}` в следующих действиях — последний созданный id (C-09 п.2,
-- `p_created_ids`); id вложенных записей в список не попадают, как в браузере.
-- Создание — `er_record_create_internal` ядра (умолчания и права, запись из
-- задания — `taskFormWrite`). Журнал — строка `automation_runs`
-- (cause `richActions`).

-- ---- значения с учётом созданных записей ------------------------------------

drop function if exists public.automation_action_resolve_for_field(text, jsonb, text, text, text, jsonb);
drop function if exists public.automation_action_apply_mappings(jsonb, jsonb, jsonb, text, text, text);

-- Значение маппинга/действия для поля `p_field` (null — тип неизвестен).
create or replace function public.automation_action_resolve_for_field(
  p_value text,
  p_values jsonb,
  p_actor_user_id text,
  p_entity_id text,
  p_record_id text,
  p_field jsonb,
  p_created_ids text[]
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.automation_resolve_action_value(
    p_value,
    p_values,
    p_actor_user_id,
    p_entity_id,
    p_record_id,
    p_field ->> 'type',
    coalesce(p_created_ids, array[]::text[]),
    case when p_field is null then null
         else coalesce(p_field ->> 'datetimeWithTime', '') <> 'false' end
  );
$$;

-- applyMappings: { targetFieldId: значение } по типам полей целевой сущности.
create or replace function public.automation_action_apply_mappings(
  p_mappings jsonb,
  p_target_def jsonb,
  p_values jsonb,
  p_actor_user_id text,
  p_entity_id text,
  p_record_id text,
  p_created_ids text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_patch jsonb := '{}'::jsonb;
  v_mapping jsonb;
  v_target text;
  v_field jsonb;
begin
  for v_mapping in
    select m from jsonb_array_elements(
      case when jsonb_typeof(p_mappings) = 'array' then p_mappings else '[]'::jsonb end
    ) as x(m)
  loop
    v_target := btrim(coalesce(v_mapping ->> 'targetFieldId', ''));
    if v_target = '' then
      continue;
    end if;
    v_field := case when p_target_def is null then null
                    else public.er_field_def(p_target_def, v_target) end;
    v_patch := v_patch || jsonb_build_object(
      v_target,
      public.automation_action_resolve_for_field(
        coalesce(v_mapping ->> 'source', ''),
        p_values, p_actor_user_id, p_entity_id, p_record_id, v_field, p_created_ids
      )
    );
  end loop;
  return v_patch;
end;
$$;

-- ---- конфигурация createRecord ------------------------------------------------

-- normalizeAutomationAction(createRecord): как браузер читает настройку.
create or replace function public.automation_create_normalize(p_action jsonb)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_related jsonb := coalesce(p_action -> 'parentFromRelated', p_action -> 'parent_from_related');
  v_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_tab text;
  v_rel text;
  v_seen text[] := array[]::text[];
  v_key text;
  v_form boolean;
  v_multiple boolean;
  v_ask jsonb;
  v_nested jsonb := '[]'::jsonb;
  v_spec jsonb;
begin
  if jsonb_typeof(v_related) = 'object' then
    v_related := jsonb_build_array(v_related);
  end if;
  for v_item in
    select i from jsonb_array_elements(
      case when jsonb_typeof(v_related) = 'array' then v_related else '[]'::jsonb end
    ) as x(i)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;
    v_tab := nullif(btrim(coalesce(v_item ->> 'linkedTabId', v_item ->> 'linked_tab_id', '')), '');
    v_rel := nullif(btrim(coalesce(v_item ->> 'relationFieldId', v_item ->> 'relation_field_id', '')), '');
    if v_tab is null and v_rel is null then
      continue;
    end if;
    v_key := case when v_tab is not null then 'tab:' || v_tab else 'rel:' || v_rel end;
    if v_key = any(v_seen) then
      continue;
    end if;
    v_seen := v_seen || v_key;
    v_items := v_items || jsonb_build_array(
      case when v_tab is not null then jsonb_build_object('linkedTabId', v_tab)
           else jsonb_build_object('relationFieldId', v_rel) end
    );
  end loop;

  v_form := coalesce(p_action -> 'useEntityCreateForm' = 'true'::jsonb, false)
         or coalesce(p_action -> 'use_entity_create_form' = 'true'::jsonb, false);
  v_multiple := coalesce(p_action -> 'multiple' = 'true'::jsonb, false)
             or jsonb_array_length(v_items) > 0
             or v_form;

  select coalesce(jsonb_agg(to_jsonb(x) order by n), '[]'::jsonb)
  into v_ask
  from jsonb_array_elements_text(
    case when jsonb_typeof(p_action -> 'askFieldIds') = 'array' then p_action -> 'askFieldIds' else '[]'::jsonb end
  ) with ordinality as t(x, n)
  where btrim(x) <> '';

  if not v_multiple and jsonb_typeof(p_action -> 'nestedCreates') = 'array' then
    for v_spec in select s from jsonb_array_elements(p_action -> 'nestedCreates') as x(s) loop
      if jsonb_typeof(v_spec) <> 'object' or btrim(coalesce(v_spec ->> 'entityId', '')) = '' then
        continue;
      end if;
      v_nested := v_nested || jsonb_build_array(jsonb_build_object(
        'id', coalesce(nullif(btrim(coalesce(v_spec ->> 'id', '')), ''), 'nested-' || gen_random_uuid()::text),
        'entityId', btrim(v_spec ->> 'entityId'),
        'askFieldIds', (
          select coalesce(jsonb_agg(to_jsonb(x) order by n), '[]'::jsonb)
          from jsonb_array_elements_text(
            case when jsonb_typeof(v_spec -> 'askFieldIds') = 'array' then v_spec -> 'askFieldIds' else '[]'::jsonb end
          ) with ordinality as t(x, n)
          where btrim(x) <> ''
        ),
        'mappings', coalesce(v_spec -> 'mappings', '[]'::jsonb)
      ));
    end loop;
  end if;

  return jsonb_build_object(
    'id', coalesce(p_action ->> 'id', ''),
    'entityId', coalesce(p_action ->> 'entityId', ''),
    'mappings', case when v_form then '[]'::jsonb else coalesce(p_action -> 'mappings', '[]'::jsonb) end,
    'linkBackFieldId', nullif(btrim(coalesce(p_action ->> 'linkBackFieldId', '')), ''),
    'multiple', v_multiple,
    'parentFromRelated', v_items,
    'alsoLinkTrigger', (
      coalesce(p_action -> 'alsoLinkTrigger' = 'true'::jsonb, false)
      or coalesce(p_action -> 'also_link_trigger' = 'true'::jsonb, false)
    ) and jsonb_array_length(v_items) > 0,
    'useEntityCreateForm', v_form,
    'askFieldIds', case when v_form then '[]'::jsonb else v_ask end,
    'nestedCreates', v_nested,
    'copyTabs', coalesce(p_action -> 'copyRecordsTabs' = 'true'::jsonb, false)
             or coalesce(p_action -> 'copy_records_tabs' = 'true'::jsonb, false)
             or coalesce(p_action -> 'copyFilesTabs' = 'true'::jsonb, false)
             or coalesce(p_action -> 'copy_files_tabs' = 'true'::jsonb, false)
  );
end;
$$;

-- True, когда маппинги заполняют хотя бы одно поле (mappingsHaveTargets).
create or replace function public.automation_create_mappings_have_targets(p_mappings jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select exists (
    select 1
    from jsonb_array_elements(
      case when jsonb_typeof(p_mappings) = 'array' then p_mappings else '[]'::jsonb end
    ) as x(m)
    where btrim(coalesce(m ->> 'targetFieldId', '')) <> ''
  );
$$;

-- ---- связи родитель ↔ ребёнок ------------------------------------------------

-- resolveHostChildParentLinkField (+ owned / inferred, когда хоста нет):
-- поле ребёнка, которым он ссылается на родителя.
create or replace function public.automation_create_link_field(
  p_parent_entity_id text,
  p_child_entity_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_host jsonb := public.er_entity_def(p_parent_entity_id);
  v_child jsonb := public.er_entity_def(p_child_entity_id);
  v_tab jsonb;
  v_field_id text;
  v_field jsonb;
begin
  if v_child is null or btrim(coalesce(p_parent_entity_id, '')) = '' then
    return null;
  end if;

  if v_host is not null then
    for v_tab in
      select t from jsonb_array_elements(coalesce(v_host -> 'tabs', '[]'::jsonb)) with ordinality as x(t, n)
      order by n
    loop
      if coalesce(v_tab ->> 'kind', '') <> 'entity'
         or btrim(coalesce(v_tab ->> 'linkedEntityId', '')) = ''
         or v_tab ->> 'linkedEntityId' <> p_child_entity_id then
        continue;
      end if;
      v_field_id := public.er_resolve_tab_parent_link_field_id(v_tab, v_child, p_parent_entity_id);
      v_field := public.er_field_def(v_child, v_field_id);
      if v_field is not null
         and v_field ->> 'type' in ('relation', 'belonging')
         and public.er_field_relation_target(v_field) = p_parent_entity_id then
        return v_field;
      end if;
    end loop;
  end if;

  if btrim(coalesce(v_child ->> 'parentEntityId', '')) = p_parent_entity_id then
    select f into v_field
    from jsonb_array_elements(public.er_entity_fields(v_child)) with ordinality as x(f, n)
    where f ->> 'type' = 'relation'
      and public.er_field_relation_target(f) = p_parent_entity_id
    order by n
    limit 1;
    if v_field is not null then
      return v_field;
    end if;
  end if;

  select f into v_field
  from jsonb_array_elements(public.er_entity_fields(v_child)) with ordinality as x(f, n)
  where f ->> 'type' in ('relation', 'belonging')
    and public.er_field_relation_target(f) = p_parent_entity_id
  order by n
  limit 1;
  return v_field;
end;
$$;

-- Записи `p_entity_id`, у которых поле `p_field_id` ссылается на `p_record_id`
-- (getEntityRecordsLinkedByField), в порядке создания.
create or replace function public.automation_create_records_linked_by_field(
  p_entity_id text,
  p_field_id text,
  p_record_id text
)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(r.id order by r.created_at, r.id), array[]::text[])
  from public.entity_records r
  where r.entity_id = p_entity_id
    and btrim(coalesce(p_field_id, '')) <> ''
    and btrim(coalesce(p_record_id, '')) <> ''
    and btrim(p_record_id) = any(public.er_relation_ids(r.field_values ->> btrim(p_field_id)));
$$;

-- collectLinkedTabRecordIds: дети вкладки-сущности на записи родителя.
create or replace function public.automation_create_linked_tab_ids(
  p_tab jsonb,
  p_child_entity_id text,
  p_parent_entity_id text,
  p_parent_record_id text
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_child jsonb := public.er_entity_def(p_child_entity_id);
  v_preferred text;
  v_link_ids text[] := array[]::text[];
  v_field_id text;
  v_ids text[] := array[]::text[];
  v_id text;
begin
  if v_child is null then
    return v_ids;
  end if;
  -- resolveEntityTabParentLinkFieldIds: предпочтительное поле, затем все остальные.
  v_preferred := public.er_resolve_tab_parent_link_field_id(p_tab, v_child, p_parent_entity_id);
  if v_preferred is not null then
    v_link_ids := array[v_preferred];
  end if;
  for v_field_id in
    select f ->> 'id'
    from jsonb_array_elements(public.er_entity_fields(v_child)) with ordinality as x(f, n)
    where f ->> 'type' in ('relation', 'belonging')
      and public.er_field_relation_target(f) = p_parent_entity_id
    order by n
  loop
    if not (v_field_id = any(v_link_ids)) then
      v_link_ids := v_link_ids || v_field_id;
    end if;
  end loop;
  if cardinality(v_link_ids) = 0 then
    return v_ids;
  end if;

  foreach v_field_id in array v_link_ids loop
    foreach v_id in array public.automation_create_records_linked_by_field(
      p_child_entity_id, v_field_id, p_parent_record_id
    ) loop
      if v_id <> p_parent_record_id and not (v_id = any(v_ids)) then
        v_ids := v_ids || v_id;
      end if;
    end loop;
  end loop;

  -- Связь на себя: ещё и исходящие id предпочтительного поля родителя.
  if p_child_entity_id = p_parent_entity_id then
    foreach v_id in array public.er_relation_ids((
      select r.field_values ->> v_link_ids[1]
      from public.entity_records r
      where r.id = p_parent_record_id and r.entity_id = p_child_entity_id
    )) loop
      if v_id <> p_parent_record_id and not (v_id = any(v_ids)) then
        v_ids := v_ids || v_id;
      end if;
    end loop;
  end if;
  return v_ids;
end;
$$;

-- collectRecordsLinkedToParent (хост = сущность родителя): вкладки + поле связи.
create or replace function public.automation_create_linked_to_parent(
  p_child_entity_id text,
  p_parent_entity_id text,
  p_parent_record_id text
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_host jsonb := public.er_entity_def(p_parent_entity_id);
  v_tab jsonb;
  v_field jsonb;
  v_ids text[] := array[]::text[];
  v_id text;
begin
  if btrim(coalesce(p_parent_record_id, '')) = '' or public.er_entity_def(p_child_entity_id) is null then
    return v_ids;
  end if;
  if v_host is not null then
    for v_tab in
      select t from jsonb_array_elements(coalesce(v_host -> 'tabs', '[]'::jsonb)) with ordinality as x(t, n)
      order by n
    loop
      if coalesce(v_tab ->> 'kind', '') <> 'entity'
         or btrim(coalesce(v_tab ->> 'linkedEntityId', '')) = ''
         or v_tab ->> 'linkedEntityId' <> p_child_entity_id then
        continue;
      end if;
      foreach v_id in array public.automation_create_linked_tab_ids(
        v_tab, p_child_entity_id, p_parent_entity_id, p_parent_record_id
      ) loop
        if not (v_id = any(v_ids)) then
          v_ids := v_ids || v_id;
        end if;
      end loop;
    end loop;
  end if;

  v_field := public.automation_create_link_field(p_parent_entity_id, p_child_entity_id);
  if v_field is not null then
    foreach v_id in array public.automation_create_records_linked_by_field(
      p_child_entity_id, v_field ->> 'id', p_parent_record_id
    ) loop
      if v_id <> p_parent_record_id and not (v_id = any(v_ids)) then
        v_ids := v_ids || v_id;
      end if;
    end loop;
  end if;
  return v_ids;
end;
$$;

-- findLinkedChildToParent: первая незамороженная связанная запись.
create or replace function public.automation_create_find_linked_child(
  p_child_entity_id text,
  p_parent_entity_id text,
  p_parent_record_id text
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select r.id
  from unnest(public.automation_create_linked_to_parent(
    p_child_entity_id, p_parent_entity_id, p_parent_record_id
  )) with ordinality as u(id, n)
  join public.entity_records r on r.id = u.id and r.entity_id = p_child_entity_id
  where not public.er_is_record_frozen(public.er_entity_def(p_child_entity_id), r.field_values)
  order by u.n
  limit 1;
$$;

-- resolveCreateParentFromRelated: сущность и записи родителей из вкладки или связи.
create or replace function public.automation_create_related_parents(
  p_trigger_entity_id text,
  p_trigger_record_id text,
  p_values jsonb,
  p_parent_from jsonb
)
returns table (parent_entity_id text, record_ids text[])
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trigger jsonb := public.er_entity_def(p_trigger_entity_id);
  v_tab jsonb;
  v_field jsonb;
  v_parent text;
  v_ids text[] := array[]::text[];
  v_id text;
begin
  if v_trigger is null then
    return;
  end if;

  if coalesce(p_parent_from ->> 'linkedTabId', '') <> '' then
    select t into v_tab
    from jsonb_array_elements(coalesce(v_trigger -> 'tabs', '[]'::jsonb)) as x(t)
    where t ->> 'id' = p_parent_from ->> 'linkedTabId'
    limit 1;
    if v_tab is null or coalesce(v_tab ->> 'kind', '') <> 'entity'
       or btrim(coalesce(v_tab ->> 'linkedEntityId', '')) = '' then
      return;
    end if;
    v_parent := v_tab ->> 'linkedEntityId';
    if public.er_entity_def(v_parent) is null then
      return;
    end if;
    v_ids := public.automation_create_linked_tab_ids(
      v_tab, v_parent, p_trigger_entity_id, p_trigger_record_id
    );
  elsif coalesce(p_parent_from ->> 'relationFieldId', '') <> '' then
    v_field := public.er_field_def(v_trigger, p_parent_from ->> 'relationFieldId');
    if v_field is null then
      return;
    end if;
    v_parent := public.er_field_relation_target(v_field);
    if v_parent is null or public.er_entity_def(v_parent) is null then
      return;
    end if;
    v_ids := public.er_relation_ids(coalesce(p_values, '{}'::jsonb) ->> (p_parent_from ->> 'relationFieldId'));
  else
    return;
  end if;

  foreach v_id in array public.automation_create_linked_to_parent(
    v_parent, p_trigger_entity_id, p_trigger_record_id
  ) loop
    if not (v_id = any(v_ids)) then
      v_ids := v_ids || v_id;
    end if;
  end loop;

  parent_entity_id := v_parent;
  record_ids := (
    select coalesce(array_agg(x order by n), array[]::text[])
    from (
      select x, min(n) as n
      from unnest(v_ids) with ordinality as u(x, n)
      group by x
    ) as d
  );
  return next;
end;
$$;

-- resolveCreateRecordParentHosts: сущности-родители создаваемых строк.
create or replace function public.automation_create_parent_hosts(
  p_action jsonb,
  p_trigger_entity_id text
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trigger jsonb := public.er_entity_def(p_trigger_entity_id);
  v_item jsonb;
  v_tab jsonb;
  v_field jsonb;
  v_host text;
  v_hosts text[] := array[]::text[];
begin
  if v_trigger is null then
    return v_hosts;
  end if;
  if jsonb_array_length(p_action -> 'parentFromRelated') = 0 then
    if public.er_entity_def(p_action ->> 'entityId') is not null
       and public.automation_create_link_field(p_trigger_entity_id, p_action ->> 'entityId') is not null then
      return array[p_trigger_entity_id];
    end if;
    return v_hosts;
  end if;

  for v_item in select i from jsonb_array_elements(p_action -> 'parentFromRelated') as x(i) loop
    v_host := null;
    if coalesce(v_item ->> 'linkedTabId', '') <> '' then
      select t into v_tab
      from jsonb_array_elements(coalesce(v_trigger -> 'tabs', '[]'::jsonb)) as x(t)
      where t ->> 'id' = v_item ->> 'linkedTabId'
      limit 1;
      if v_tab is not null and coalesce(v_tab ->> 'kind', '') = 'entity'
         and btrim(coalesce(v_tab ->> 'linkedEntityId', '')) <> '' then
        v_host := v_tab ->> 'linkedEntityId';
      end if;
    end if;
    if v_host is null and coalesce(v_item ->> 'relationFieldId', '') <> '' then
      v_field := public.er_field_def(v_trigger, v_item ->> 'relationFieldId');
      v_host := public.er_field_relation_target(v_field);
    end if;
    if v_host is null or public.er_entity_def(v_host) is null or v_host = any(v_hosts) then
      continue;
    end if;
    v_hosts := v_hosts || v_host;
  end loop;
  if (p_action ->> 'alsoLinkTrigger')::boolean and not (p_trigger_entity_id = any(v_hosts)) then
    v_hosts := v_hosts || p_trigger_entity_id;
  end if;
  return v_hosts;
end;
$$;

-- resolveCreateRecordAskFields: поля формы задачи для новой записи.
create or replace function public.automation_create_ask_field_ids(
  p_action jsonb,
  p_hosts text[]
)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target jsonb := public.er_entity_def(p_action ->> 'entityId');
  v_link_ids text[] := array[]::text[];
  v_host text;
  v_field jsonb;
begin
  if v_target is null or not (p_action ->> 'useEntityCreateForm')::boolean then
    return array(select jsonb_array_elements_text(p_action -> 'askFieldIds'));
  end if;
  foreach v_host in array coalesce(p_hosts, array[]::text[]) loop
    v_field := public.automation_create_link_field(v_host, p_action ->> 'entityId');
    if v_field is not null then
      v_link_ids := v_link_ids || (v_field ->> 'id');
    end if;
  end loop;
  -- getCreateAskableFields + isEntityFieldVisibleOnCreate.
  return array(
    select f ->> 'id'
    from jsonb_array_elements(public.er_entity_fields(v_target)) with ordinality as x(f, n)
    where not public.er_is_computed_field_type(f ->> 'type')
      and coalesce(f ->> 'type', '') not in ('file', 'dependencies', 'period')
      and not ((f ->> 'id') = any(v_link_ids))
      and (
        coalesce((f ->> 'locked')::boolean, false)
        or coalesce((f ->> 'required')::boolean, false)
        or coalesce(f ->> 'showOnCreate', '') <> 'false'
      )
    order by n
  );
end;
$$;

-- ---- значения новой записи ---------------------------------------------------

-- readAskDraftValues: значения формы по ключам `p_prefix || fieldId` + файлы.
create or replace function public.automation_create_ask_values(
  p_form jsonb,
  p_field_ids text[],
  p_prefix text
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_form jsonb := coalesce(p_form, '{}'::jsonb);
  v_out jsonb := '{}'::jsonb;
  v_field_id text;
  v_key text;
  v_value text;
begin
  foreach v_field_id in array coalesce(p_field_ids, array[]::text[]) loop
    if v_form ? (p_prefix || v_field_id) then
      v_out := v_out || jsonb_build_object(v_field_id, coalesce(v_form ->> (p_prefix || v_field_id), ''));
    end if;
  end loop;
  -- Загрузки во вкладку «Файлы» формы создания.
  for v_key, v_value in select key, value #>> '{}' from jsonb_each(v_form) loop
    if left(v_key, length(p_prefix)) = p_prefix
       and left(substr(v_key, length(p_prefix) + 1), 14) = '__tab_files__:' then
      v_out := v_out || jsonb_build_object(substr(v_key, length(p_prefix) + 1), coalesce(v_value, ''));
    end if;
  end loop;
  return v_out;
end;
$$;

-- readNestedDraftCount: сколько черновиков строк на форме (0…50).
create or replace function public.automation_create_draft_count(
  p_form jsonb,
  p_action_id text,
  p_nested_id text
)
returns integer
language plpgsql
immutable
set search_path = public
as $$
declare
  v_raw text := btrim(coalesce(
    coalesce(p_form, '{}'::jsonb) ->> ('create:' || p_action_id || ':nested:' || p_nested_id || ':__count__'),
    ''
  ));
  v_n numeric;
begin
  if v_raw = '' then
    return 0;
  end if;
  begin
    v_n := v_raw::numeric;
  exception when others then
    return 0;
  end;
  if v_n <= 0 then
    return 0;
  end if;
  return least(floor(v_n), 50)::integer;
end;
$$;

-- fieldValueIsPresent.
create or replace function public.automation_create_value_present(p_field jsonb, p_values jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when btrim(coalesce(p_values ->> (p_field ->> 'id'), '')) = '' then false
    when p_field ->> 'type' = 'boolean' then btrim(p_values ->> (p_field ->> 'id')) = 'true'
    when p_field ->> 'type' in ('relation', 'belonging', 'list')
      then cardinality(public.er_relation_ids(p_values ->> (p_field ->> 'id'))) > 0
    else true
  end;
$$;

-- createValuesAreMeaningful: строку только со связью с родителем / пустую
-- («Без названия») не создаём.
create or replace function public.automation_create_values_meaningful(
  p_target_def jsonb,
  p_values jsonb,
  p_parent_link_field_ids text[]
)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_exclude text[] := coalesce(p_parent_link_field_ids, array[]::text[]);
  v_name jsonb;
  v_template text;
  v_ref text;
  v_field jsonb;
begin
  if p_target_def is null then
    return exists (
      select 1 from jsonb_each_text(coalesce(p_values, '{}'::jsonb)) as e(k, v)
      where btrim(coalesce(v, '')) <> ''
    );
  end if;

  select f into v_name
  from jsonb_array_elements(public.er_entity_fields(p_target_def)) with ordinality as x(f, n)
  where coalesce((f ->> 'locked')::boolean, false)
  order by n
  limit 1;
  if v_name is not null and not ((v_name ->> 'id') = any(v_exclude)) then
    if btrim(coalesce(p_values ->> (v_name ->> 'id'), '')) not in ('', 'Без названия') then
      return true;
    end if;
  end if;

  v_template := btrim(coalesce(p_target_def ->> 'nameTemplate', ''));
  if v_template <> '' then
    if v_template !~ '\{\{[^}]+\}\}' then
      return v_template <> 'Без названия';
    end if;
    for v_ref in
      select btrim(m[1]) from regexp_matches(v_template, '\{\{([^}]+)\}\}', 'g') as x(m)
    loop
      v_field := public.er_field_def(p_target_def, nullif(v_ref, ''));
      if v_field is not null
         and not public.er_is_computed_field_type(v_field ->> 'type')
         and coalesce(v_field ->> 'type', '') not in ('relationGroups', 'dependencies', 'file')
         and public.automation_create_value_present(v_field, p_values) then
        return true;
      end if;
    end loop;
  end if;

  if v_name is not null then
    return false;
  end if;

  return exists (
    select 1
    from jsonb_array_elements(public.er_entity_fields(p_target_def)) as x(f)
    where not ((f ->> 'id') = any(v_exclude))
      and not public.er_is_computed_field_type(f ->> 'type')
      and coalesce(f ->> 'type', '') not in ('relation', 'belonging', 'relationGroups', 'dependencies', 'file')
      and public.automation_create_value_present(f, p_values)
  );
end;
$$;

-- expandUserSpawnRecordValues: по записи на каждого выбранного пользователя.
create or replace function public.automation_create_spawn_payloads(
  p_target_def jsonb,
  p_values jsonb
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_field_id text;
  v_users text[];
begin
  select f ->> 'id' into v_field_id
  from jsonb_array_elements(public.er_entity_fields(p_target_def)) with ordinality as x(f, n)
  where f ->> 'type' = 'relation'
    and coalesce((f ->> 'relationMultiple')::boolean, false)
    and coalesce((f ->> 'relationSpawnPerUser')::boolean, false)
    and public.er_field_relation_target(f) = 'entity-system-users'
  order by n
  limit 1;
  v_users := case when v_field_id is null then array[]::text[]
                  else public.er_relation_ids(p_values ->> v_field_id) end;
  if cardinality(v_users) = 0 then
    return jsonb_build_array(p_values);
  end if;
  return (
    select jsonb_agg(p_values || jsonb_build_object(v_field_id, u) order by n)
    from unnest(v_users) with ordinality as x(u, n)
  );
end;
$$;

-- ---- запись ------------------------------------------------------------------

-- addEntityRecord из задания: ядро (умолчания, права, `taskFormWrite`).
create or replace function public.automation_create_insert(
  p_viewer jsonb,
  p_entity_id text,
  p_values jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := 'record-' || gen_random_uuid()::text;
  v_detail text;
  v_message text;
begin
  perform public.er_record_create_internal(
    p_viewer, p_entity_id, p_values,
    jsonb_build_object('id', v_id, 'taskFormWrite', true)
  );
  return v_id;
exception when sqlstate 'P0001' then
  get stacked diagnostics v_detail = pg_exception_detail, v_message = message_text;
  if v_detail = 'er_forbidden' then
    raise exception 'Недостаточно прав для создания записи';
  end if;
  raise exception '%', v_message;
end;
$$;

-- Добавить id ребёнка в связь (кроме уже стоящих), значения поля — как есть.
create or replace function public.automation_create_append_link(
  p_values jsonb,
  p_field_id text,
  p_record_id text
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when p_field_id is null or btrim(coalesce(p_record_id, '')) = '' then p_values
    when p_record_id = any(public.er_relation_ids(p_values ->> p_field_id)) then p_values
    else p_values || jsonb_build_object(
      p_field_id,
      public.automation_action_serialize_ids(public.er_relation_ids(p_values ->> p_field_id) || p_record_id)
    )
  end;
$$;

-- writeBackChildToParents: id ребёнка в прямую связь каждого родителя.
create or replace function public.automation_create_write_back(
  p_viewer jsonb,
  p_child_entity_id text,
  p_child_record_id text,
  p_parent_links jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_link jsonb;
  v_field_id text;
  v_values jsonb;
begin
  for v_link in select l from jsonb_array_elements(coalesce(p_parent_links, '[]'::jsonb)) as x(l) loop
    -- resolveParentForwardChildField: первая relation / dependencies на ребёнка.
    select f ->> 'id' into v_field_id
    from jsonb_array_elements(public.er_entity_fields(public.er_entity_def(v_link ->> 'parentEntityId'))) with ordinality as x(f, n)
    where f ->> 'type' in ('relation', 'dependencies')
      and public.er_field_relation_target(f) = p_child_entity_id
    order by n
    limit 1;
    if v_field_id is null then
      continue;
    end if;
    select r.field_values into v_values
    from public.entity_records r
    where r.id = v_link ->> 'parentRecordId';
    v_values := coalesce(v_values, '{}'::jsonb);
    if p_child_record_id = any(public.er_relation_ids(v_values ->> v_field_id)) then
      continue;
    end if;
    perform public.automation_action_patch_record(
      p_viewer,
      v_link ->> 'parentRecordId',
      jsonb_build_object(
        v_field_id,
        public.automation_action_serialize_ids(public.er_relation_ids(v_values ->> v_field_id) || p_child_record_id)
      )
    );
  end loop;
end;
$$;

-- Ссылки на родителей (withExplicitParentLinks) в значениях новой строки.
create or replace function public.automation_create_with_parent_links(
  p_entity_id text,
  p_values jsonb,
  p_parent_links jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_values jsonb := p_values;
  v_link jsonb;
begin
  if public.er_entity_def(p_entity_id) is null then
    return v_values;
  end if;
  for v_link in select l from jsonb_array_elements(coalesce(p_parent_links, '[]'::jsonb)) as x(l) loop
    if btrim(coalesce(v_link ->> 'parentEntityId', '')) = ''
       or btrim(coalesce(v_link ->> 'parentRecordId', '')) = '' then
      continue;
    end if;
    v_values := public.automation_create_append_link(
      v_values,
      public.automation_create_link_field(v_link ->> 'parentEntityId', p_entity_id) ->> 'id',
      v_link ->> 'parentRecordId'
    );
  end loop;
  return v_values;
end;
$$;

-- createMappedRecord: маппинги → форма → связи с родителями → пропуск пустой
-- строки → стадия ТКП → по строке на пользователя. Возвращает первый id.
create or replace function public.automation_create_mapped(
  p_viewer jsonb,
  p_entity_id text,
  p_mappings jsonb,
  p_ask jsonb,
  p_parent_links jsonb,
  p_write_back boolean,
  p_values jsonb,
  p_created_ids text[],
  p_actor_user_id text,
  p_trigger_entity_id text,
  p_trigger_record_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target jsonb := public.er_entity_def(p_entity_id);
  v_values jsonb;
  v_link_ids text[];
  v_payload jsonb;
  v_id text;
  v_first text;
begin
  v_values := public.automation_action_apply_mappings(
    p_mappings, v_target, p_values, p_actor_user_id,
    p_trigger_entity_id, p_trigger_record_id, p_created_ids
  ) || coalesce(p_ask, '{}'::jsonb);
  v_values := public.automation_create_with_parent_links(p_entity_id, v_values, p_parent_links);

  select coalesce(array_agg(f ->> 'id' order by n), array[]::text[])
  into v_link_ids
  from jsonb_array_elements(coalesce(p_parent_links, '[]'::jsonb)) with ordinality as x(l, n)
  cross join lateral (
    select public.automation_create_link_field(l ->> 'parentEntityId', p_entity_id) as f
  ) as lf
  where f is not null;

  if not public.automation_create_values_meaningful(v_target, v_values, v_link_ids) then
    return null;
  end if;
  if v_target is not null then
    v_values := public.tkp_analysis_create_defaults(p_entity_id, v_values);
  end if;

  for v_payload in
    select p from jsonb_array_elements(
      case when v_target is null then jsonb_build_array(v_values)
           else public.automation_create_spawn_payloads(v_target, v_values) end
    ) with ordinality as x(p, n)
    order by n
  loop
    v_id := public.automation_create_insert(p_viewer, p_entity_id, v_payload);
    if p_write_back and jsonb_array_length(coalesce(p_parent_links, '[]'::jsonb)) > 0 then
      perform public.automation_create_write_back(p_viewer, p_entity_id, v_id, p_parent_links);
    end if;
    v_first := coalesce(v_first, v_id);
  end loop;
  return v_first;
end;
$$;

-- Повторно использованная строка: маппинги + форма (+ связи) патчем.
create or replace function public.automation_create_patch_reused(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_mappings jsonb,
  p_ask jsonb,
  p_parent_links jsonb,
  p_values jsonb,
  p_created_ids text[],
  p_actor_user_id text,
  p_trigger_entity_id text,
  p_trigger_record_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_patch jsonb;
begin
  v_patch := public.automation_action_apply_mappings(
    p_mappings, public.er_entity_def(p_entity_id), p_values, p_actor_user_id,
    p_trigger_entity_id, p_trigger_record_id, p_created_ids
  ) || coalesce(p_ask, '{}'::jsonb);
  if p_parent_links is not null then
    v_patch := public.automation_create_with_parent_links(p_entity_id, v_patch, p_parent_links);
  end if;
  if v_patch <> '{}'::jsonb then
    perform public.automation_action_patch_record(p_viewer, p_record_id, v_patch);
  end if;
end;
$$;

-- Действие createRecord целиком. Возвращает { values, createdIds, log }.
create or replace function public.automation_create_record(
  p_viewer jsonb,
  p_action jsonb,
  p_trigger_entity_id text,
  p_trigger_record_id text,
  p_values jsonb,
  p_form jsonb,
  p_created_ids text[],
  p_reuse_linked boolean,
  p_actor_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_multi constant text := '__multi__';
  v_action jsonb := public.automation_create_normalize(p_action);
  v_entity text := v_action ->> 'entityId';
  v_action_id text := v_action ->> 'id';
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_created text[] := coalesce(p_created_ids, array[]::text[]);
  v_hosts text[];
  v_ask_ids text[];
  v_mappings jsonb;
  v_can_autofill boolean;
  v_trigger_link jsonb := jsonb_build_object(
    'parentEntityId', p_trigger_entity_id, 'parentRecordId', p_trigger_record_id
  );
  v_links jsonb := '[]'::jsonb;
  v_link jsonb;
  v_parent_entities text[] := array[]::text[];
  v_seen text[] := array[]::text[];
  v_resolved_any boolean := false;
  v_item jsonb;
  v_rel_entity text;
  v_rel_ids text[];
  v_id text;
  v_owner text;
  v_ids text[] := array[]::text[];
  v_count integer;
  v_draft_count integer;
  v_i integer;
  v_nested_id text;
  v_ask jsonb;
  v_child text;
  v_parent_entity text;
  v_record text;
  v_reused boolean := false;
  v_nested jsonb;
  v_nested_ids text[] := array[]::text[];
  v_linked text;
  v_log jsonb;
begin
  if btrim(v_entity) = '' then
    raise exception 'Не выбрана сущность для создания записи';
  end if;

  v_hosts := public.automation_create_parent_hosts(v_action, p_trigger_entity_id);
  v_ask_ids := public.automation_create_ask_field_ids(v_action, v_hosts);
  v_mappings := case when (v_action ->> 'useEntityCreateForm')::boolean then '[]'::jsonb
                     else v_action -> 'mappings' end;
  v_can_autofill := not (v_action ->> 'useEntityCreateForm')::boolean
                    and public.automation_create_mappings_have_targets(v_mappings);
  v_parent_entity := coalesce(v_hosts[1], p_trigger_entity_id);

  -- ---- родители из связей --------------------------------------------------
  if jsonb_array_length(v_action -> 'parentFromRelated') > 0 then
    if public.er_entity_def(p_trigger_entity_id) is null then
      raise exception 'Не найдена сущность задачи для создания записей';
    end if;
    for v_item in select i from jsonb_array_elements(v_action -> 'parentFromRelated') as x(i) loop
      select rp.parent_entity_id, rp.record_ids into v_rel_entity, v_rel_ids
      from public.automation_create_related_parents(
        p_trigger_entity_id, p_trigger_record_id, v_values, v_item
      ) as rp;
      if v_rel_entity is null then
        continue;
      end if;
      v_parent_entities := v_parent_entities || v_rel_entity;
      if cardinality(v_rel_ids) > 0 then
        v_resolved_any := true;
      end if;
      foreach v_id in array v_rel_ids loop
        if (v_rel_entity || ':' || v_id) = any(v_seen) then
          continue;
        end if;
        v_seen := v_seen || (v_rel_entity || ':' || v_id);
        v_links := v_links || jsonb_build_array(jsonb_build_object(
          'parentEntityId', v_rel_entity, 'parentRecordId', v_id
        ));
      end loop;
    end loop;
    -- Записи, созданные ранее в этом же исходе, тоже родители.
    foreach v_id in array v_created loop
      select r.entity_id into v_owner from public.entity_records r where r.id = v_id;
      if v_owner is null or not (v_owner = any(v_parent_entities)) then
        continue;
      end if;
      if (v_owner || ':' || v_id) = any(v_seen) then
        continue;
      end if;
      v_seen := v_seen || (v_owner || ':' || v_id);
      v_links := v_links || jsonb_build_array(jsonb_build_object(
        'parentEntityId', v_owner, 'parentRecordId', v_id
      ));
      v_resolved_any := true;
    end loop;

    if (v_action ->> 'alsoLinkTrigger')::boolean then
      -- Одна строка со связью с задачей и со всеми родителями.
      v_links := jsonb_build_array(v_trigger_link) || v_links;
      v_count := public.automation_create_draft_count(p_form, v_action_id, c_multi);
      if v_count = 0 and v_can_autofill then
        v_count := 1;
      end if;
      for v_i in 0 .. v_count - 1 loop
        v_ask := public.automation_create_ask_values(
          p_form, v_ask_ids, 'create:' || v_action_id || ':nested:' || c_multi || ':' || v_i || ':'
        );
        v_child := public.automation_create_find_linked_child(
          v_entity, p_trigger_entity_id, p_trigger_record_id
        );
        if v_child is not null then
          perform public.automation_create_patch_reused(
            p_viewer, v_entity, v_child, v_mappings, v_ask, v_links,
            v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
          );
          perform public.automation_create_write_back(p_viewer, v_entity, v_child, v_links);
        else
          v_child := public.automation_create_mapped(
            p_viewer, v_entity, v_mappings, v_ask, v_links, true,
            v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
          );
          if v_child is null then
            continue;
          end if;
        end if;
        v_created := v_created || v_child;
        v_ids := v_ids || v_child;
      end loop;
    else
      -- По строке под каждым родителем.
      if not v_resolved_any or jsonb_array_length(v_links) = 0 then
        raise exception 'Не удалось определить связанные записи-родители для создания';
      end if;
      for v_link in select l from jsonb_array_elements(v_links) as x(l) loop
        v_nested_id := 'under_' || (v_link ->> 'parentRecordId');
        v_draft_count := public.automation_create_draft_count(p_form, v_action_id, v_nested_id);
        v_count := v_draft_count;
        if v_count = 0 and v_can_autofill then
          v_count := 1;
        end if;
        for v_i in 0 .. v_count - 1 loop
          v_ask := public.automation_create_ask_values(
            p_form, v_ask_ids, 'create:' || v_action_id || ':nested:' || v_nested_id || ':' || v_i || ':'
          );
          if v_draft_count = 0 and v_ask = '{}'::jsonb then
            v_child := public.automation_create_find_linked_child(
              v_entity, v_link ->> 'parentEntityId', v_link ->> 'parentRecordId'
            );
            if v_child is not null then
              v_created := v_created || v_child;
              v_ids := v_ids || v_child;
              continue;
            end if;
          end if;
          v_child := public.automation_create_mapped(
            p_viewer, v_entity, v_mappings, v_ask, jsonb_build_array(v_link), true,
            v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
          );
          if v_child is null then
            continue;
          end if;
          v_created := v_created || v_child;
          v_ids := v_ids || v_child;
        end loop;
      end loop;
    end if;

    if v_action ->> 'linkBackFieldId' is not null and cardinality(v_ids) > 0 then
      v_linked := public.automation_action_serialize_ids(v_ids);
      perform public.automation_action_patch_record(
        p_viewer, p_trigger_record_id, jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked)
      );
      v_values := v_values || jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked);
    end if;
    v_log := jsonb_build_object(
      'kind', 'createRecord', 'entityId', v_entity, 'multiple', true,
      'parentFromRelated', true, 'recordIds', to_jsonb(v_ids)
    );
    return jsonb_build_object('values', v_values, 'createdIds', to_jsonb(v_created), 'log', v_log);
  end if;

  -- ---- несколько строк под записью задачи ----------------------------------
  if (v_action ->> 'multiple')::boolean then
    v_draft_count := public.automation_create_draft_count(p_form, v_action_id, c_multi);
    v_count := v_draft_count;
    if v_count = 0 and v_can_autofill then
      v_count := 1;
    end if;
    for v_i in 0 .. v_count - 1 loop
      v_ask := public.automation_create_ask_values(
        p_form, v_ask_ids, 'create:' || v_action_id || ':nested:' || c_multi || ':' || v_i || ':'
      );
      if v_draft_count = 0 and v_ask = '{}'::jsonb then
        v_child := public.automation_create_find_linked_child(
          v_entity, p_trigger_entity_id, p_trigger_record_id
        );
        if v_child is not null then
          v_created := v_created || v_child;
          v_ids := v_ids || v_child;
          continue;
        end if;
      end if;
      v_child := public.automation_create_mapped(
        p_viewer, v_entity, v_mappings, v_ask,
        jsonb_build_array(jsonb_build_object(
          'parentEntityId', v_parent_entity, 'parentRecordId', p_trigger_record_id
        )),
        true, v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
      );
      if v_child is null then
        continue;
      end if;
      v_created := v_created || v_child;
      v_ids := v_ids || v_child;
    end loop;
    if v_action ->> 'linkBackFieldId' is not null and cardinality(v_ids) > 0 then
      v_linked := public.automation_action_serialize_ids(v_ids);
      perform public.automation_action_patch_record(
        p_viewer, p_trigger_record_id, jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked)
      );
      v_values := v_values || jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked);
    end if;
    v_log := jsonb_build_object(
      'kind', 'createRecord', 'entityId', v_entity, 'multiple', true, 'recordIds', to_jsonb(v_ids)
    );
    return jsonb_build_object('values', v_values, 'createdIds', to_jsonb(v_created), 'log', v_log);
  end if;

  -- ---- одна строка ---------------------------------------------------------
  v_ask := public.automation_create_ask_values(p_form, v_ask_ids, 'create:' || v_action_id || ':');
  if (v_action ->> 'useEntityCreateForm')::boolean and v_ask <> '{}'::jsonb then
    v_mappings := '[]'::jsonb;
  else
    v_mappings := v_action -> 'mappings';
  end if;
  -- Тихий повтор: уже связанная строка используется снова.
  if v_ask = '{}'::jsonb and p_reuse_linked then
    v_record := public.automation_create_find_linked_child(v_entity, v_parent_entity, p_trigger_record_id);
  end if;
  if v_record is not null then
    v_reused := true;
    perform public.automation_create_patch_reused(
      p_viewer, v_entity, v_record, v_mappings, v_ask, null,
      v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
    );
  else
    v_record := public.automation_create_mapped(
      p_viewer, v_entity, v_mappings, v_ask,
      jsonb_build_array(jsonb_build_object(
        'parentEntityId', v_parent_entity, 'parentRecordId', p_trigger_record_id
      )),
      true, v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
    );
  end if;
  if v_record is null then
    v_log := jsonb_build_object('kind', 'createRecord', 'entityId', v_entity, 'recordIds', '[]'::jsonb);
    return jsonb_build_object('values', v_values, 'createdIds', to_jsonb(v_created), 'log', v_log);
  end if;
  v_created := v_created || v_record;

  if v_action ->> 'linkBackFieldId' is not null then
    v_linked := public.automation_action_serialize_ids(array[v_record]);
    perform public.automation_action_patch_record(
      p_viewer, p_trigger_record_id, jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked)
    );
    v_values := v_values || jsonb_build_object(v_action ->> 'linkBackFieldId', v_linked);
  end if;

  -- Вложенные строки под новой записью (в `{{created}}` не попадают).
  for v_nested in select s from jsonb_array_elements(v_action -> 'nestedCreates') as x(s) loop
    v_count := public.automation_create_draft_count(p_form, v_action_id, v_nested ->> 'id');
    for v_i in 0 .. v_count - 1 loop
      v_ask := public.automation_create_ask_values(
        p_form,
        array(select jsonb_array_elements_text(v_nested -> 'askFieldIds')),
        'create:' || v_action_id || ':nested:' || (v_nested ->> 'id') || ':' || v_i || ':'
      );
      v_child := public.automation_create_mapped(
        p_viewer, v_nested ->> 'entityId', v_nested -> 'mappings', v_ask,
        jsonb_build_array(jsonb_build_object('parentEntityId', v_entity, 'parentRecordId', v_record)),
        false, v_values, v_created, p_actor_user_id, p_trigger_entity_id, p_trigger_record_id
      );
      if v_child is not null then
        v_nested_ids := v_nested_ids || v_child;
      end if;
    end loop;
  end loop;

  v_log := jsonb_build_object(
    'kind', 'createRecord', 'entityId', v_entity, 'recordId', v_record,
    'nestedRecordIds', to_jsonb(v_nested_ids)
  );
  if v_reused then
    v_log := v_log || jsonb_build_object('reused', true);
  end if;
  return jsonb_build_object('values', v_values, 'createdIds', to_jsonb(v_created), 'log', v_log);
end;
$$;

-- Серверу не по силам (пока): «Расчёты отделов» и копирование вкладок.
create or replace function public.automation_create_unsupported_reason(p_action jsonb)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_action jsonb := public.automation_create_normalize(p_action);
  v_nested jsonb;
begin
  if (v_action ->> 'copyTabs')::boolean then
    return 'createRecord (копирование вкладок)';
  end if;
  if public.tkp_is_dept_calculations_def(public.er_entity_def(v_action ->> 'entityId')) then
    return 'createRecord (расчёты отделов)';
  end if;
  for v_nested in select s from jsonb_array_elements(v_action -> 'nestedCreates') as x(s) loop
    if public.tkp_is_dept_calculations_def(public.er_entity_def(v_nested ->> 'entityId')) then
      return 'createRecord (расчёты отделов)';
    end if;
  end loop;
  return null;
end;
$$;

-- ---- ядро команды -------------------------------------------------------------

create or replace function public.automation_apply_rich_actions_for(
  p_viewer jsonb,
  p_task_id text,
  p_outcome_id text,
  p_values jsonb,
  p_actor_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_skipped constant text[] := array['setField', 'noop', 'requireFields', 'viewField', 'viewTabs', 'cancelTasks'];
  c_supported constant text[] := array[
    'setFieldPrevious', 'createRecord', 'updateRecords', 'copyFields', 'setRelation', 'addRelation',
    'notify', 'startProcess', 'spawnTasks', 'attachToFolder'
  ];
  v_task public.automation_tasks;
  v_outcome jsonb;
  v_actions jsonb;
  v_unsupported text;
  v_trigger_entity text;
  v_trigger_record text;
  v_previous jsonb;
  v_values jsonb;
  v_form jsonb := coalesce(p_values, '{}'::jsonb);
  v_created text[] := array[]::text[];
  v_reuse_linked boolean;
  v_logs jsonb := '[]'::jsonb;
  v_errors text[] := array[]::text[];
  v_action jsonb;
  v_kind text;
  v_field_id text;
  v_value text;
  v_target_def jsonb;
  v_link_field text;
  v_link_mode text;
  v_record_id text;
  v_target_entity text;
  v_target_record text;
  v_ids text[];
  v_extras text[];
  v_recipients text[];
  v_message text;
  v_user text;
  v_error text;
  v_result jsonb;
begin
  select * into v_task
  from public.automation_tasks t
  where t.id = p_task_id
  for update;
  if not found then
    raise exception 'Задача не найдена';
  end if;
  if v_task.status not in ('pending', 'returned') then
    raise exception 'Task is not pending';
  end if;

  -- Исход по id, иначе первый (как completeAutomationTask).
  select o into v_outcome
  from jsonb_array_elements(coalesce(v_task.config -> 'outcomes', '[]'::jsonb)) as x(o)
  where o ->> 'id' = p_outcome_id
  limit 1;
  if v_outcome is null then
    v_outcome := v_task.config -> 'outcomes' -> 0;
  end if;
  if v_outcome is null then
    raise exception 'Не выбран результат';
  end if;

  -- Богатые действия исхода, не больше 40 (MAX_ACTIONS).
  select coalesce(jsonb_agg(a order by n), '[]'::jsonb)
  into v_actions
  from (
    select a, n
    from jsonb_array_elements(coalesce(v_outcome -> 'actions', '[]'::jsonb)) with ordinality as x(a, n)
    where not (coalesce(a ->> 'kind', '') = any(c_skipped))
    order by n
    limit 40
  ) as rich;

  select string_agg(distinct reason, ', ')
  into v_unsupported
  from (
    select case
      when not (coalesce(a ->> 'kind', '') = any(c_supported)) then a ->> 'kind'
      when a ->> 'kind' = 'createRecord' then public.automation_create_unsupported_reason(a)
    end as reason
    from jsonb_array_elements(v_actions) as x(a)
  ) as r
  where reason is not null;
  if v_unsupported is not null then
    raise exception 'AUTOMATION_RICH_UNSUPPORTED: %', v_unsupported
      using errcode = 'P0001', detail = 'automation_rich_unsupported';
  end if;

  v_trigger_entity := v_task.entity_id;
  v_trigger_record := v_task.record_id;
  -- Тихие шаги (autofill / actions) повторно используют уже связанную строку.
  v_reuse_linked := coalesce(v_task.config ->> 'kind', '') in ('autofill', 'actions');
  select coalesce(r.field_values, '{}'::jsonb) into v_previous
  from public.entity_records r
  where r.id = v_trigger_record;
  v_previous := coalesce(v_previous, '{}'::jsonb);
  v_values := v_previous || v_form;

  for v_action in select a from jsonb_array_elements(v_actions) as x(a) loop
    v_kind := v_action ->> 'kind';
    begin
      case v_kind
        when 'setFieldPrevious' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := coalesce(v_previous ->> v_field_id, '');
          perform public.automation_action_patch_record(
            p_viewer, v_trigger_record, jsonb_build_object(v_field_id, v_value)
          );
          v_values := v_values || jsonb_build_object(v_field_id, v_value);
          v_logs := v_logs || jsonb_build_object('kind', 'setFieldPrevious', 'fieldId', v_field_id);

        when 'createRecord' then
          v_result := public.automation_create_record(
            p_viewer, v_action, v_trigger_entity, v_trigger_record,
            v_values, v_form, v_created, v_reuse_linked, p_actor_user_id
          );
          v_values := v_result -> 'values';
          v_created := array(select jsonb_array_elements_text(v_result -> 'createdIds'));
          v_logs := v_logs || (v_result -> 'log');

        when 'updateRecords' then
          v_target_def := public.er_entity_def(coalesce(v_action ->> 'entityId', ''));
          v_link_field := coalesce(v_action ->> 'linkFieldId', '');
          if v_target_def is not null and btrim(v_link_field) <> '' then
            v_link_mode := case when v_action ->> 'linkMode' = 'backRelation'
                                then 'backRelation' else 'relation' end;
            for v_record_id in
              select r.id
              from public.entity_records r
              where r.entity_id = v_action ->> 'entityId'
                and v_link_mode = 'backRelation'
                and v_trigger_record = any(public.er_relation_ids(r.field_values ->> v_link_field))
              union all
              select r.id
              from unnest(public.er_relation_ids(v_values ->> v_link_field)) with ordinality as u(id, n)
              join public.entity_records r on r.id = u.id
              where v_link_mode = 'relation'
                and r.entity_id = v_action ->> 'entityId'
            loop
              perform public.automation_action_patch_record(
                p_viewer,
                v_record_id,
                public.automation_action_apply_mappings(
                  v_action -> 'mappings', v_target_def, v_values,
                  p_actor_user_id, v_trigger_entity, v_trigger_record, v_created
                )
              );
              v_logs := v_logs || jsonb_build_object(
                'kind', 'updateRecords', 'recordId', v_record_id, 'linkMode', v_link_mode
              );
            end loop;
          end if;

        when 'copyFields' then
          select t.entity_id, t.record_id into v_target_entity, v_target_record
          from public.automation_action_target_record(
            v_action ->> 'targetRelationFieldId', v_values, v_trigger_entity, v_trigger_record
          ) as t;
          if v_target_record is not null then
            perform public.automation_action_patch_record(
              p_viewer,
              v_target_record,
              public.automation_action_apply_mappings(
                v_action -> 'mappings', public.er_entity_def(v_target_entity), v_values,
                p_actor_user_id, v_trigger_entity, v_trigger_record, v_created
              )
            );
            v_logs := v_logs || jsonb_build_object('kind', 'copyFields', 'recordId', v_target_record);
          end if;

        when 'setRelation' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := public.automation_action_resolve_for_field(
            coalesce(v_action ->> 'value', ''), v_values, p_actor_user_id,
            v_trigger_entity, v_trigger_record, null, v_created
          );
          perform public.automation_action_patch_record(
            p_viewer,
            v_trigger_record,
            jsonb_build_object(
              v_field_id,
              case when strpos(v_value, '[') > 0 then v_value
                   else public.automation_action_serialize_ids(array[v_value]) end
            )
          );
          v_logs := v_logs || jsonb_build_object('kind', 'setRelation', 'fieldId', v_field_id);

        when 'addRelation' then
          v_field_id := coalesce(v_action ->> 'fieldId', '');
          v_value := public.automation_action_resolve_for_field(
            coalesce(v_action ->> 'value', ''), v_values, p_actor_user_id,
            v_trigger_entity, v_trigger_record, null, v_created
          );
          v_ids := public.er_relation_ids(v_value);
          v_extras := case
            when cardinality(v_ids) > 0 then v_ids
            when btrim(v_value) <> '' then array[btrim(v_value)]
            else array[]::text[]
          end;
          perform public.automation_action_patch_record(
            p_viewer,
            v_trigger_record,
            jsonb_build_object(
              v_field_id,
              public.automation_action_serialize_ids(
                public.er_relation_ids(v_values ->> v_field_id) || v_extras
              )
            )
          );
          v_logs := v_logs || jsonb_build_object('kind', 'addRelation', 'fieldId', v_field_id);

        when 'notify' then
          v_recipients := coalesce(
            public.automation_resolve_assignees(
              v_action -> 'recipient', v_values, p_actor_user_id, v_trigger_record
            ),
            array[]::text[]
          );
          v_message := public.automation_action_render_message(
            v_action ->> 'message',
            v_values,
            case when coalesce(v_action ->> 'message', '') = '' then 'Уведомление'
                 else v_action ->> 'message' end
          );
          foreach v_user in array v_recipients loop
            perform public.create_notification(
              v_user, 'Уведомление', v_message, 'action', null,
              v_trigger_entity, v_trigger_record, null, true
            );
          end loop;
          v_logs := v_logs || jsonb_build_object(
            'kind', 'notify', 'message', v_message, 'recipients', to_jsonb(v_recipients)
          );

        when 'startProcess', 'spawnTasks', 'attachToFolder' then
          v_logs := v_logs || jsonb_build_object('kind', v_kind, 'deferred', true);
          if v_kind = 'startProcess'
             and coalesce(v_action ->> 'enterFieldId', '') <> ''
             and coalesce(v_action ->> 'enterOptionId', '') <> '' then
            select t.entity_id, t.record_id into v_target_entity, v_target_record
            from public.automation_action_target_record(
              v_action ->> 'targetRelationFieldId', v_values, v_trigger_entity, v_trigger_record
            ) as t;
            -- Нет связанной записи — процесс запускается на самой записи.
            v_target_record := coalesce(v_target_record, v_trigger_record);
            perform public.automation_action_patch_record(
              p_viewer,
              v_target_record,
              jsonb_build_object(v_action ->> 'enterFieldId', v_action ->> 'enterOptionId')
            );
            v_logs := v_logs || jsonb_build_object(
              'kind', 'startProcess',
              'processId', v_action -> 'processId',
              'recordId', v_target_record
            );
          end if;
      end case;
    exception when others then
      v_error := coalesce(nullif(sqlerrm, ''), 'Ошибка действия автоматизации');
      v_errors := v_errors || v_error;
      v_logs := v_logs || jsonb_build_object('kind', v_kind, 'error', v_error);
    end;
  end loop;

  if cardinality(v_errors) > 0 then
    raise exception '%', array_to_string(v_errors, '; ');
  end if;

  insert into public.automation_runs (id, cause, entity_id, record_id, task_id, actions_log, status)
  values ('arun-' || gen_random_uuid()::text, 'richActions', v_trigger_entity, v_trigger_record, v_task.id, v_logs, 'ok');

  return jsonb_build_object('logs', v_logs, 'values', v_values, 'createdRecordIds', to_jsonb(v_created));
end;
$$;

revoke all on function public.automation_action_resolve_for_field(text, jsonb, text, text, text, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.automation_action_apply_mappings(jsonb, jsonb, jsonb, text, text, text, text[]) from public, anon, authenticated;
revoke all on function public.automation_create_normalize(jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_mappings_have_targets(jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_link_field(text, text) from public, anon, authenticated;
revoke all on function public.automation_create_records_linked_by_field(text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_linked_tab_ids(jsonb, text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_linked_to_parent(text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_find_linked_child(text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_related_parents(text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_parent_hosts(jsonb, text) from public, anon, authenticated;
revoke all on function public.automation_create_ask_field_ids(jsonb, text[]) from public, anon, authenticated;
revoke all on function public.automation_create_ask_values(jsonb, text[], text) from public, anon, authenticated;
revoke all on function public.automation_create_draft_count(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_value_present(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_values_meaningful(jsonb, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.automation_create_spawn_payloads(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_insert(jsonb, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_append_link(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_write_back(jsonb, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_with_parent_links(text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_create_mapped(jsonb, text, jsonb, jsonb, jsonb, boolean, jsonb, text[], text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_patch_reused(jsonb, text, text, jsonb, jsonb, jsonb, jsonb, text[], text, text, text) from public, anon, authenticated;
revoke all on function public.automation_create_record(jsonb, jsonb, text, text, jsonb, jsonb, text[], boolean, text) from public, anon, authenticated;
revoke all on function public.automation_create_unsupported_reason(jsonb) from public, anon, authenticated;
revoke all on function public.automation_apply_rich_actions_for(jsonb, text, text, jsonb, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
