-- C-10, PR 2: поля связанных записей в `automation_complete_task`.
--
-- Порт веток браузерного `completeAutomationTask` (`complete-task.ts`), которые
-- в PR 1 сервер отклонял (AUTOMATION_COMPLETE_UNSUPPORTED):
--   * «комм.» связанных полей → заметка на вкладку «Записи» связанной записи
--     (appendRelatedOutcomeFieldComments, одна заметка на запись);
--   * причина возврата из связанного поля → подсветка на новых задачах
--     (resolveReturnReasonSnapshot);
--   * возврат без сохранения данных: очистка связанных полей шаблонов этапа
--     назначения (clearDestinationStageAskFields).
-- Связанные записи ищутся как resolveAskRelatedTarget: прямая связь или
-- вкладка-сущность плюс дети, ссылающиеся на запись задачи.
--
-- Пока остаётся в браузере (сервер отвечает AUTOMATION_COMPLETE_UNSUPPORTED):
--   * связанные поля «Расчётов отделов» — их строки раскладываются по паре
--     стадия×отдел (C-05);
--   * «комм.» из полей групп и зависимостей (как у полей самой записи).

-- PR 1 отклонял очистку связанных полей; проверка больше не нужна.
drop function if exists public.automation_complete_destination_has_related(text, text);

-- ---- нормализация строк связанных полей -----------------------------------------

-- normalizeAskRelatedFields: { id, relationFieldId, linkedTabId, fieldId }.
create or replace function public.automation_complete_related_asks(p_source jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_item jsonb;
  v_relation text;
  v_tab text;
  v_field text;
  v_id text;
  v_ids text[] := array[]::text[];
  v_asks jsonb := '[]'::jsonb;
begin
  for v_item in
    select i from jsonb_array_elements(
      case when jsonb_typeof(p_source) = 'array' then p_source else '[]'::jsonb end
    ) as x(i)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      continue;
    end if;
    v_relation := btrim(coalesce(
      case when jsonb_typeof(v_item -> 'relationFieldId') = 'string' then v_item ->> 'relationFieldId' end,
      case when jsonb_typeof(v_item -> 'relation_field_id') = 'string' then v_item ->> 'relation_field_id' end,
      ''
    ));
    v_tab := btrim(coalesce(
      case when jsonb_typeof(v_item -> 'linkedTabId') = 'string' then v_item ->> 'linkedTabId' end,
      case when jsonb_typeof(v_item -> 'linked_tab_id') = 'string' then v_item ->> 'linked_tab_id' end,
      ''
    ));
    v_field := btrim(coalesce(
      case when jsonb_typeof(v_item -> 'fieldId') = 'string' then v_item ->> 'fieldId' end,
      case when jsonb_typeof(v_item -> 'field_id') = 'string' then v_item ->> 'field_id' end,
      ''
    ));
    if v_field = '' or (v_relation = '' and v_tab = '') then
      continue;
    end if;
    v_id := case
      when jsonb_typeof(v_item -> 'id') = 'string' and btrim(v_item ->> 'id') <> '' then btrim(v_item ->> 'id')
      when v_tab <> '' then 'related-tab-' || v_tab || '-' || v_field
      else 'related-' || v_relation || '-' || v_field
    end;
    if v_id = any(v_ids) then
      continue;
    end if;
    v_ids := v_ids || v_id;
    v_asks := v_asks || jsonb_build_array(jsonb_build_object(
      'id', v_id,
      'relationFieldId', case when v_tab <> '' then '' else v_relation end,
      'linkedTabId', nullif(v_tab, ''),
      'fieldId', v_field
    ));
  end loop;
  return v_asks;
end;
$$;

create or replace function public.automation_complete_related_ask_ids(p_source jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(a ->> 'id' order by n), array[]::text[])
  from jsonb_array_elements(public.automation_complete_related_asks(p_source)) with ordinality as x(a, n);
$$;

-- normalizeAutomationOutcomeFieldAccess: то, что нужно завершению
-- (+ строки связанных полей `relatedAsks`).
create or replace function public.automation_complete_field_access(p_access jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_a jsonb := case when jsonb_typeof(p_access) = 'object' then p_access else '{}'::jsonb end;
  v_visible text[] := public.automation_complete_id_list(
    public.automation_complete_pick(v_a, 'visibleFieldIds', 'visible_field_ids')
  );
  v_record jsonb := public.automation_complete_pick(v_a, 'recordFieldIds', 'record_field_ids');
  v_explicit jsonb := public.automation_complete_pick(v_a, 'relatedVisibleFields', 'related_visible_fields');
  v_legacy jsonb := public.automation_complete_pick(v_a, 'relatedFields', 'related_fields');
  v_related_asks jsonb;
  v_related_ids text[];
  v_reason_raw jsonb := public.automation_complete_pick(v_a, 'reasonFieldId', 'reason_field_id');
  v_related_reason_raw jsonb := public.automation_complete_pick(v_a, 'relatedReasonId', 'related_reason_id');
  v_reason text;
  v_related_reason text;
begin
  v_related_asks := public.automation_complete_related_asks(
    case
      when jsonb_typeof(v_explicit) = 'array' and jsonb_array_length(v_explicit) > 0 then v_explicit
      when jsonb_typeof(v_legacy) = 'array' and jsonb_array_length(v_legacy) > 0 then v_legacy
      else coalesce(v_explicit, v_legacy, '[]'::jsonb)
    end
  );
  v_related_ids := array(select a ->> 'id' from jsonb_array_elements(v_related_asks) as x(a));
  v_reason := case
    when jsonb_typeof(v_reason_raw) = 'string' and btrim(v_reason_raw #>> '{}') = any(v_visible)
      then btrim(v_reason_raw #>> '{}')
  end;
  v_related_reason := case
    when v_reason is null
         and jsonb_typeof(v_related_reason_raw) = 'string'
         and btrim(v_related_reason_raw #>> '{}') = any(v_related_ids)
      then btrim(v_related_reason_raw #>> '{}')
  end;
  return jsonb_build_object(
    'requiredFieldIds', to_jsonb(public.automation_complete_id_list(
      public.automation_complete_pick(v_a, 'requiredFieldIds', 'required_field_ids')
    )),
    'visibleFieldIds', to_jsonb(v_visible),
    'commentFieldIds', to_jsonb(public.automation_complete_id_list(
      public.automation_complete_pick(v_a, 'commentFieldIds', 'comment_field_ids')
    )),
    'recordFieldIds', to_jsonb(case
      when jsonb_typeof(v_record) = 'array' then public.automation_complete_id_list(v_record)
      else v_visible
    end),
    'relatedAsks', v_related_asks,
    'relatedAskIds', to_jsonb(v_related_ids),
    'relatedCommentIds', to_jsonb(array(
      select x from unnest(public.automation_complete_id_list(
        public.automation_complete_pick(v_a, 'relatedCommentIds', 'related_comment_ids')
      )) as x
      where x = any(v_related_ids)
    )),
    'reasonFieldId', v_reason,
    'relatedReasonId', v_related_reason
  );
end;
$$;

-- resolveReturnReasonFieldAccess: причина возврата — поле исхода, иначе шаблона
-- (со строками связанных полей шаблона, если у исхода их нет), иначе
-- единственное обязательное текстовое поле исхода.
create or replace function public.automation_complete_reason_access(
  p_def jsonb,
  p_outcome_access jsonb,
  p_template_access jsonb
)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_texts text[];
begin
  if p_outcome_access ->> 'reasonFieldId' is not null or p_outcome_access ->> 'relatedReasonId' is not null then
    return p_outcome_access;
  end if;
  if p_template_access ->> 'reasonFieldId' is not null or p_template_access ->> 'relatedReasonId' is not null then
    return p_outcome_access || jsonb_build_object(
      'reasonFieldId', p_template_access -> 'reasonFieldId',
      'relatedReasonId', p_template_access -> 'relatedReasonId',
      'relatedAsks', case
        when jsonb_array_length(coalesce(p_outcome_access -> 'relatedAsks', '[]'::jsonb)) > 0
          then p_outcome_access -> 'relatedAsks'
        else coalesce(p_template_access -> 'relatedAsks', '[]'::jsonb)
      end
    );
  end if;
  select coalesce(array_agg(x), array[]::text[]) into v_texts
  from jsonb_array_elements_text(p_outcome_access -> 'requiredFieldIds') as t(x)
  where public.er_field_def(p_def, x) ->> 'type' in ('text', 'textarea');
  if cardinality(v_texts) <> 1 then
    return p_outcome_access;
  end if;
  return p_outcome_access || jsonb_build_object('reasonFieldId', v_texts[1], 'relatedReasonId', null);
end;
$$;

-- ---- связанные записи строки ------------------------------------------------------

-- resolveAskRelatedTarget: { entityId, scopeKey, recordIds } или null.
--   вкладка-сущность — дети вкладки + дети, ссылающиеся на запись задачи
--     (своё поле родителя, иначе первая связь на сущность задачи);
--   прямая связь — id из значения связи + дети, ссылающиеся на запись задачи.
create or replace function public.automation_complete_related_target(
  p_trigger_entity_id text,
  p_trigger_record_id text,
  p_values jsonb,
  p_ask jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_trigger jsonb := public.er_entity_def(p_trigger_entity_id);
  v_tab_id text := btrim(coalesce(p_ask ->> 'linkedTabId', ''));
  v_relation_id text := btrim(coalesce(p_ask ->> 'relationFieldId', ''));
  v_tab jsonb;
  v_field jsonb;
  v_related text;
  v_related_def jsonb;
  v_link jsonb;
  v_ids text[] := array[]::text[];
  v_id text;
begin
  if v_trigger is null then
    return null;
  end if;

  if v_tab_id <> '' then
    select t into v_tab
    from jsonb_array_elements(coalesce(v_trigger -> 'tabs', '[]'::jsonb)) as x(t)
    where t ->> 'id' = v_tab_id
    limit 1;
    if v_tab is null or coalesce(v_tab ->> 'kind', '') <> 'entity'
       or btrim(coalesce(v_tab ->> 'linkedEntityId', '')) = '' then
      return null;
    end if;
    v_related := v_tab ->> 'linkedEntityId';
    v_related_def := public.er_entity_def(v_related);
    if v_related_def is null then
      return null;
    end if;
    v_ids := public.automation_create_linked_tab_ids(
      v_tab, v_related, p_trigger_entity_id, p_trigger_record_id
    );
    -- collectRecordsLinkedToParent без хоста.
    if btrim(coalesce(v_related_def ->> 'parentEntityId', '')) = p_trigger_entity_id then
      select f into v_link
      from jsonb_array_elements(public.er_entity_fields(v_related_def)) with ordinality as y(f, n)
      where f ->> 'type' = 'relation'
        and public.er_field_relation_target(f) = p_trigger_entity_id
      order by n
      limit 1;
    end if;
    if v_link is null then
      select f into v_link
      from jsonb_array_elements(public.er_entity_fields(v_related_def)) with ordinality as y(f, n)
      where f ->> 'type' in ('relation', 'belonging')
        and public.er_field_relation_target(f) = p_trigger_entity_id
      order by n
      limit 1;
    end if;
    if v_link is not null and btrim(coalesce(p_trigger_record_id, '')) <> '' then
      foreach v_id in array public.automation_create_records_linked_by_field(
        v_related, v_link ->> 'id', p_trigger_record_id
      ) loop
        if v_id <> p_trigger_record_id and not (v_id = any(v_ids)) then
          v_ids := v_ids || v_id;
        end if;
      end loop;
    end if;
    return jsonb_build_object('entityId', v_related, 'scopeKey', 'tab:' || v_tab_id, 'recordIds', to_jsonb(v_ids));
  end if;

  v_field := public.er_field_def(v_trigger, nullif(v_relation_id, ''));
  if v_field is null then
    return null;
  end if;
  v_related := public.er_field_relation_target(v_field);
  if v_related is null or public.er_entity_def(v_related) is null then
    return null;
  end if;
  foreach v_id in array public.er_relation_ids(coalesce(p_values, '{}'::jsonb) ->> v_relation_id) loop
    if not (v_id = any(v_ids)) then
      v_ids := v_ids || v_id;
    end if;
  end loop;
  foreach v_id in array public.automation_create_linked_to_parent(
    v_related, p_trigger_entity_id, p_trigger_record_id
  ) loop
    if not (v_id = any(v_ids)) then
      v_ids := v_ids || v_id;
    end if;
  end loop;
  return jsonb_build_object('entityId', v_related, 'scopeKey', v_relation_id, 'recordIds', to_jsonb(v_ids));
end;
$$;

-- Связанная строка, которую сервер пока не ведёт: «Расчёты отделов» (C-05).
create or replace function public.automation_complete_related_guard(p_target jsonb)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if p_target is not null
     and public.tkp_is_dept_calculations_def(public.er_entity_def(p_target ->> 'entityId')) then
    raise exception 'AUTOMATION_COMPLETE_UNSUPPORTED: поля связанных «Расчётов отделов»'
      using errcode = 'P0001', detail = 'automation_complete_unsupported';
  end if;
end;
$$;

-- ---- «комм.» связанных полей ------------------------------------------------------

-- appendRelatedOutcomeFieldComments: строки «Поле: значение» из формы,
-- одна заметка на связанную запись (порядок первой строки).
create or replace function public.automation_complete_related_comments(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_values jsonb,
  p_asks jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ask jsonb;
  v_target jsonb;
  v_related text;
  v_def jsonb;
  v_field jsonb;
  v_record record;
  v_raw text;
  v_text text;
  v_key text;
  v_keys text[] := array[]::text[];
  v_lines jsonb := '{}'::jsonb;
begin
  for v_ask in select a from jsonb_array_elements(coalesce(p_asks, '[]'::jsonb)) as x(a) loop
    v_target := public.automation_complete_related_target(p_entity_id, p_record_id, p_values, v_ask);
    if v_target is null then
      continue;
    end if;
    perform public.automation_complete_related_guard(v_target);
    v_related := v_target ->> 'entityId';
    v_def := public.er_entity_def(v_related);
    if not exists (
      select 1 from jsonb_array_elements(coalesce(v_def -> 'tabs', '[]'::jsonb)) as y(t)
      where t ->> 'kind' = 'records'
    ) then
      continue;
    end if;
    v_field := public.er_field_def(v_def, v_ask ->> 'fieldId');
    if v_field is null then
      continue;
    end if;
    if v_field ->> 'type' in ('relationGroups', 'dependencies') then
      raise exception 'AUTOMATION_COMPLETE_UNSUPPORTED: комментарий из поля групп или зависимостей'
        using errcode = 'P0001', detail = 'automation_complete_unsupported';
    end if;
    for v_record in
      select r.id, r.field_values
      from jsonb_array_elements_text(v_target -> 'recordIds') with ordinality as u(id, n)
      join public.entity_records r on r.id = u.id and r.entity_id = v_related
      order by u.n
    loop
      v_raw := p_values ->> ('related:' || (v_target ->> 'scopeKey') || ':' || v_record.id || ':' || (v_field ->> 'id'));
      if btrim(coalesce(v_raw, '')) = '' then
        continue;
      end if;
      v_text := public.automation_complete_field_text(
        v_related, v_def,
        coalesce(v_record.field_values, '{}'::jsonb) || jsonb_build_object(v_field ->> 'id', v_raw),
        v_field
      );
      if coalesce(v_text, '') in ('', '—') then
        continue;
      end if;
      v_key := v_related || E'\x1f' || v_record.id;
      if not (v_key = any(v_keys)) then
        v_keys := v_keys || v_key;
      end if;
      v_lines := v_lines || jsonb_build_object(
        v_key,
        coalesce(v_lines -> v_key, '[]'::jsonb)
          || to_jsonb(public.er_field_display_name(v_field) || ': ' || v_text)
      );
    end loop;
  end loop;

  foreach v_key in array v_keys loop
    perform public.automation_complete_append_comment(
      p_viewer,
      split_part(v_key, E'\x1f', 1),
      split_part(v_key, E'\x1f', 2),
      (select string_agg(l, E'\n' order by n)
       from jsonb_array_elements_text(v_lines -> v_key) with ordinality as z(l, n))
    );
  end loop;
end;
$$;

-- ---- причина возврата из связанного поля -------------------------------------------

-- resolveReturnReasonSnapshot (связанная строка): значение формы, иначе
-- значение связанной записи; первая запись с текстом.
create or replace function public.automation_complete_related_reason(
  p_entity_id text,
  p_record_id text,
  p_values jsonb,
  p_ask jsonb,
  p_source_task_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_target jsonb;
  v_related text;
  v_def jsonb;
  v_field jsonb;
  v_id text;
  v_text text;
begin
  if p_ask is null then
    return null;
  end if;
  v_target := public.automation_complete_related_target(p_entity_id, p_record_id, p_values, p_ask);
  if v_target is null then
    return null;
  end if;
  perform public.automation_complete_related_guard(v_target);
  v_related := v_target ->> 'entityId';
  v_def := public.er_entity_def(v_related);
  v_field := public.er_field_def(v_def, p_ask ->> 'fieldId');
  if v_field is null or coalesce(v_field ->> 'type', '') not in ('text', 'textarea') then
    return null;
  end if;
  for v_id in select x from jsonb_array_elements_text(v_target -> 'recordIds') with ordinality as u(x, n) order by n loop
    v_text := coalesce(
      nullif(btrim(coalesce(
        p_values ->> ('related:' || (v_target ->> 'scopeKey') || ':' || v_id || ':' || (v_field ->> 'id')),
        ''
      )), ''),
      (select nullif(btrim(coalesce(r.field_values ->> (v_field ->> 'id'), '')), '')
       from public.entity_records r
       where r.id = v_id and r.entity_id = v_related)
    );
    if v_text is not null then
      return jsonb_build_object(
        'kind', 'return_reason',
        'title', 'Причина возврата',
        'text', v_text,
        'fieldLabel', public.er_field_display_name(v_field),
        'sourceTaskId', p_source_task_id
      );
    end if;
  end loop;
  return null;
end;
$$;

-- ---- очистка связанных полей этапа назначения --------------------------------------

-- clearDestinationStageAskFields (связанные строки): поля связанных записей
-- шаблонов этапа назначения, кроме сохраняемых и «принадлежит».
create or replace function public.automation_complete_clear_related(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_scenario_id text,
  p_destination text,
  p_preserve text[],
  p_values jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_access jsonb;
  v_ask jsonb;
  v_field_id text;
  v_target jsonb;
  v_related text;
  v_field jsonb;
  v_id text;
  v_key text;
  v_keys text[] := array[]::text[];
  v_patches jsonb := '{}'::jsonb;
begin
  for v_access in
    select public.automation_complete_field_access(t.field_access)
    from public.automation_task_templates t
    where t.scenario_id = p_scenario_id
      and coalesce(t.enabled, true)
      and coalesce(t.kind, '') not in ('autofill', 'actions')
      and public.automation_complete_stage_id(t.trigger_option_id) <> ''
      and public.automation_complete_stage_id(t.trigger_option_id) = p_destination
    order by t.step_order, t.id
  loop
    for v_ask in select a from jsonb_array_elements(v_access -> 'relatedAsks') as x(a) loop
      v_field_id := v_ask ->> 'fieldId';
      if v_field_id = any(p_preserve) then
        continue;
      end if;
      v_target := public.automation_complete_related_target(p_entity_id, p_record_id, p_values, v_ask);
      if v_target is null then
        continue;
      end if;
      perform public.automation_complete_related_guard(v_target);
      v_related := v_target ->> 'entityId';
      v_field := public.er_field_def(public.er_entity_def(v_related), v_field_id);
      if v_field is null or v_field ->> 'type' = 'belonging' then
        continue;
      end if;
      for v_id in
        select u.id
        from jsonb_array_elements_text(v_target -> 'recordIds') with ordinality as u(id, n)
        join public.entity_records r on r.id = u.id and r.entity_id = v_related
        order by u.n
      loop
        v_key := v_related || E'\x1f' || v_id;
        if not (v_key = any(v_keys)) then
          v_keys := v_keys || v_key;
        end if;
        v_patches := v_patches || jsonb_build_object(
          v_key, coalesce(v_patches -> v_key, '{}'::jsonb) || jsonb_build_object(v_field_id, '')
        );
      end loop;
    end loop;
  end loop;

  foreach v_key in array v_keys loop
    perform public.automation_action_patch_record(
      p_viewer, split_part(v_key, E'\x1f', 2), v_patches -> v_key
    );
  end loop;
end;
$$;

-- ---- команда ------------------------------------------------------------------

create or replace function public.automation_complete_task_for(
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
  v_task public.automation_tasks;
  v_outcome jsonb;
  v_actions jsonb;
  v_def jsonb;
  v_record_values jsonb;
  v_form jsonb := case when jsonb_typeof(p_values) = 'object' then p_values else '{}'::jsonb end;
  v_values jsonb;
  v_comment_values jsonb;
  v_template_access jsonb;
  v_outcome_access jsonb;
  v_flags jsonb;
  v_reason_access jsonb;
  v_required text[];
  v_checked text[] := array[]::text[];
  v_missing text[];
  v_field_id text;
  v_field jsonb;
  v_raw text;
  v_action jsonb;
  v_comment text;
  v_trigger_field text;
  v_current_stage text;
  v_destination text := '';
  v_stage_changes boolean := false;
  v_returns boolean;
  v_resolution jsonb;
  v_preserve text[];
  v_clear jsonb;
  v_reason_note jsonb;
  v_note jsonb;
  v_stage_filter text;
  v_actor text := coalesce(nullif(btrim(coalesce(p_actor_user_id, '')), ''), p_viewer -> 'profile' ->> 'id');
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
  v_actions := case when jsonb_typeof(v_outcome -> 'actions') = 'array' then v_outcome -> 'actions' else '[]'::jsonb end;

  v_def := public.er_entity_def(v_task.entity_id);
  select coalesce(r.field_values, '{}'::jsonb) into v_record_values
  from public.entity_records r
  where r.id = v_task.record_id;
  v_record_values := coalesce(v_record_values, '{}'::jsonb);
  v_values := v_record_values || v_form;

  v_template_access := public.automation_complete_field_access(
    public.automation_complete_pick(v_task.config, 'fieldAccess', 'field_access')
  );
  v_outcome_access := public.automation_complete_field_access(v_outcome -> 'fieldAccess');
  v_flags := public.automation_complete_outcome_flags(v_outcome, v_outcome_access);

  select nullif(btrim(coalesce(p.trigger_field_id, '')), '') into v_trigger_field
  from public.automation_processes p
  where p.id = v_task.process_id;
  v_current_stage := public.automation_complete_stage_id(v_task.trigger_option_id);
  v_destination := public.automation_complete_stage_id(
    public.automation_complete_outcome_stage(v_actions, v_trigger_field)
  );
  v_stage_changes := v_destination <> '' and v_destination <> v_current_stage;
  if not v_stage_changes then
    v_destination := '';
  end if;
  v_returns := (v_flags ->> 'isReturn')::boolean and v_stage_changes;
  v_reason_access := case
    when (v_flags ->> 'isReturn')::boolean
      then public.automation_complete_reason_access(v_def, v_outcome_access, v_template_access)
    else v_outcome_access
  end;

  -- «комм.» из полей групп и зависимостей — прежним путём в браузере.
  if exists (
    select 1 from jsonb_array_elements_text(v_outcome_access -> 'commentFieldIds') as t(x)
    where public.er_field_def(v_def, x) ->> 'type' in ('relationGroups', 'dependencies')
  ) then
    raise exception 'AUTOMATION_COMPLETE_UNSUPPORTED: комментарий из поля групп или зависимостей'
      using errcode = 'P0001', detail = 'automation_complete_unsupported';
  end if;

  -- ---- обязательные поля (шаблон + исход + «Обязательные поля») ---------------
  select a into v_action
  from jsonb_array_elements(v_actions) with ordinality as x(a, n)
  where a ->> 'kind' = 'requireFields'
  order by n
  limit 1;
  -- mergeAutomationFieldAccessForCompletion обрезает id; «Обязательные поля» — как есть.
  v_required := array(
    select btrim(x) from jsonb_array_elements_text(v_template_access -> 'requiredFieldIds') as a(x)
    union all
    select btrim(x) from jsonb_array_elements_text(v_outcome_access -> 'requiredFieldIds') as b(x)
  ) || array(
    select f #>> '{}'
    from jsonb_array_elements(
      case when jsonb_typeof(v_action -> 'fieldIds') = 'array' then v_action -> 'fieldIds' else '[]'::jsonb end
    ) with ordinality as y(f, n)
    where jsonb_typeof(f) = 'string'
    order by n
  );
  v_missing := array[]::text[];
  foreach v_field_id in array v_required loop
    if v_field_id = any(v_checked) then
      continue;
    end if;
    v_checked := v_checked || v_field_id;
    v_field := public.er_field_def(v_def, v_field_id);
    -- Нет поля, вычисляемое или флажок — не проверяем.
    if v_field is null
       or public.er_is_computed_field_type(v_field ->> 'type')
       or v_field ->> 'type' = 'boolean' then
      continue;
    end if;
    v_raw := coalesce(v_values ->> v_field_id, '');
    if (v_field ->> 'type' = 'relationGroups' and not public.automation_complete_groups_filled(
          v_raw,
          case when jsonb_typeof(v_field -> 'relationGroups' -> 'levels') = 'array'
               then jsonb_array_length(v_field -> 'relationGroups' -> 'levels') else 2 end
        ))
       or (v_field ->> 'type' <> 'relationGroups' and btrim(v_raw) = '') then
      v_missing := v_missing || coalesce(nullif(public.er_field_display_name(v_field), ''), 'поле');
    end if;
  end loop;
  if cardinality(v_missing) > 0 then
    raise exception 'Не заполнены обязательные поля: %', array_to_string(v_missing, ', ');
  end if;

  -- ---- причина возврата из поля записи (снимок до записи) ----------------------
  if v_returns and v_reason_access ->> 'reasonFieldId' is not null then
    v_field := public.er_field_def(v_def, v_reason_access ->> 'reasonFieldId');
    v_raw := coalesce(
      nullif(btrim(coalesce(v_form ->> (v_field ->> 'id'), '')), ''),
      nullif(btrim(coalesce(v_record_values ->> (v_field ->> 'id'), '')), '')
    );
    if v_field ->> 'type' in ('text', 'textarea') and v_raw is not null then
      v_reason_note := jsonb_build_object(
        'kind', 'return_reason',
        'title', 'Причина возврата',
        'text', v_raw,
        'fieldLabel', public.er_field_display_name(v_field),
        'sourceTaskId', v_task.id
      );
    end if;
  end if;

  -- ---- комментарии «комм.» (с будущими значениями setField) -----------------
  v_comment_values := v_values;
  if v_def is not null then
    for v_action in
      select a from jsonb_array_elements(v_actions) as x(a)
      where a ->> 'kind' = 'setField'
        and jsonb_typeof(a -> 'fieldId') = 'string'
        and btrim(a ->> 'fieldId') <> ''
    loop
      v_comment_values := v_comment_values || jsonb_build_object(
        v_action ->> 'fieldId',
        public.automation_action_resolve_for_field(
          case when jsonb_typeof(v_action -> 'value') = 'string' then v_action ->> 'value' else '' end,
          v_values, v_actor, v_task.entity_id, v_task.record_id,
          public.er_field_def(v_def, v_action ->> 'fieldId'),
          array[]::text[]
        )
      );
    end loop;
    if exists (select 1 from public.entity_records r where r.id = v_task.record_id) then
      v_comment := public.automation_complete_comment_text(
        v_task.entity_id, v_def, v_record_values || v_comment_values,
        array(select jsonb_array_elements_text(v_outcome_access -> 'commentFieldIds'))
      );
      if v_comment is not null then
        perform public.automation_complete_append_comment(p_viewer, v_task.entity_id, v_task.record_id, v_comment);
      end if;
      perform public.automation_complete_related_comments(
        p_viewer, v_task.entity_id, v_task.record_id, v_record_values || v_comment_values,
        coalesce((
          select jsonb_agg(a order by n)
          from jsonb_array_elements(v_outcome_access -> 'relatedAsks') with ordinality as x(a, n)
          where (a ->> 'id') in (select jsonb_array_elements_text(v_outcome_access -> 'relatedCommentIds'))
        ), '[]'::jsonb)
      );
    end if;
  end if;

  -- ---- богатые действия (C-09) ----------------------------------------------
  if exists (
    select 1 from jsonb_array_elements(v_actions) as x(a)
    where not (coalesce(a ->> 'kind', '') = any(c_skipped))
  ) then
    perform public.automation_apply_rich_actions_for(
      p_viewer, v_task.id, v_outcome ->> 'id', v_form, p_actor_user_id
    );
  end if;

  -- ---- причина возврата из связанного поля (после действий, как в браузере) --
  if v_returns and v_def is not null and v_reason_access ->> 'relatedReasonId' is not null then
    v_reason_note := public.automation_complete_related_reason(
      v_task.entity_id, v_task.record_id, v_values,
      (select a from jsonb_array_elements(v_reason_access -> 'relatedAsks') as x(a)
       where a ->> 'id' = v_reason_access ->> 'relatedReasonId'
       limit 1),
      v_task.id
    );
  end if;

  -- ---- шлюз этапа: этап назначения (значения формы до действий) -------------
  if v_stage_changes and v_trigger_field is not null and v_current_stage <> '' then
    v_resolution := public.automation_complete_stage_resolution(
      v_task.entity_id, v_trigger_field, v_current_stage, v_destination, v_values, v_record_values
    );
    if v_resolution ->> 'kind' = 'block' then
      raise exception '%', v_resolution ->> 'message';
    end if;
    v_destination := public.automation_complete_stage_id(v_resolution ->> 'optionId');
  end if;

  -- ---- возврат без сохранения данных: стереть поля этапа назначения ---------
  if v_returns
     and v_destination <> ''
     and not (v_flags ->> 'keepFilledData')::boolean
     and v_def is not null
     and btrim(coalesce(v_task.scenario_id, '')) <> '' then
    v_preserve := case
      when v_reason_access ->> 'reasonFieldId' is not null then array[v_reason_access ->> 'reasonFieldId']
      else array(select jsonb_array_elements_text(v_reason_access -> 'requiredFieldIds'))
    end;
    v_clear := public.automation_complete_clear_patch(v_def, v_task.scenario_id, v_destination, v_preserve);
    if v_clear <> '{}'::jsonb then
      perform public.automation_action_patch_record(p_viewer, v_task.record_id, v_clear);
    end if;
    perform public.automation_complete_clear_related(
      p_viewer, v_task.entity_id, v_task.record_id, v_task.scenario_id, v_destination, v_preserve, v_values
    );
  end if;

  -- ---- завершение -----------------------------------------------------------
  v_result := public.complete_automation_task(v_task.id, v_outcome ->> 'id', p_actor_user_id);

  -- ---- подсветка «Причина возврата» на новых задачах -------------------------
  v_note := coalesce(
    v_reason_note,
    case when v_task.highlight_note ->> 'kind' = 'return_reason' then v_task.highlight_note end
  );
  if v_note is not null then
    v_stage_filter := case
      when v_reason_note is not null then v_destination
      else public.automation_complete_stage_id(coalesce(
        nullif(btrim(coalesce(v_task.config ->> 'triggerOptionId', '')), ''),
        nullif(btrim(coalesce(v_task.config ->> 'trigger_option_id', '')), ''),
        v_task.trigger_option_id
      ))
    end;
    update public.automation_tasks t
    set highlight_note = v_note
    where t.record_id = v_task.record_id
      and t.status in ('pending', 'returned')
      and t.id <> v_task.id
      and t.process_id is not distinct from v_task.process_id
      and t.highlight_note is null
      and t.created_at >= now() - interval '15 seconds'
      and (
        v_stage_filter = ''
        or public.automation_complete_stage_id(t.trigger_option_id) = v_stage_filter
        or public.automation_complete_stage_id(coalesce(
             t.config ->> 'triggerOptionId', t.config ->> 'trigger_option_id', ''
           )) = v_stage_filter
      );
  end if;

  return v_result;
end;
$$;

revoke all on function public.automation_complete_related_asks(jsonb) from public, anon;
revoke all on function public.automation_complete_related_ask_ids(jsonb) from public, anon;
revoke all on function public.automation_complete_field_access(jsonb) from public, anon;
revoke all on function public.automation_complete_reason_access(jsonb, jsonb, jsonb) from public, anon;
revoke all on function public.automation_complete_related_target(text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_related_guard(jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_related_comments(jsonb, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_related_reason(text, text, jsonb, jsonb, text) from public, anon, authenticated;
revoke all on function public.automation_complete_clear_related(jsonb, text, text, text, text, text[], jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_task_for(jsonb, text, text, jsonb, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
