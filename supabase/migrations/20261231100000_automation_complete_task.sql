-- C-10, PR 1: команда завершения задания `automation_complete_task`.
--
-- Одна транзакция на середину браузерного пайплайна `completeAutomationTask`
-- (`complete-task.ts`), порядок и тексты ошибок те же:
--   обязательные поля записи и действия «Обязательные поля»
--   → комментарии «комм.» на вкладку «Записи» (+ упоминания)
--   → богатые действия исхода (C-09, `automation_apply_rich_actions_for`)
--   → шлюз этапа «Если / Иначе» (этап назначения)
--   → очистка полей этапа назначения при возврате без сохранения данных
--   → `complete_automation_task` (порядок, «Изменить поле», ожидание
--     соисполнителей, уведомления, следующая задача)
--   → подсветка «Причина возврата» на новых задачах.
-- Ответ — ответ `complete_automation_task` (`fieldValues` после триггеров).
-- Повтор с тем же `p_request_id` возвращает сохранённый ответ.
--
-- До команды в браузере остаются: файлы результата → вкладка «Файлы»,
-- обязательные вложения, учёт времени, хуки жёсткого кода «до» и «перед
-- переходом» (C-05/C-06), ранняя подсветка обязательных полей.
-- После — хуки «после», продвижения этапа `beforeEnter` / по решению и тихие
-- задания (C-10 PR 4).
--
-- Поля связанных записей (комментарии, причина возврата, очистка) — C-10 PR 2:
-- такие исходы браузер выполняет прежним путём, сервер отвечает
-- AUTOMATION_COMPLETE_UNSUPPORTED.

create table if not exists private.automation_complete_requests (
  request_id uuid primary key,
  task_id text not null,
  outcome_id text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.automation_complete_requests enable row level security;
revoke all on table private.automation_complete_requests
  from public, anon, authenticated, service_role;

-- ---- нормализация настроек (как `model/types.ts`) -----------------------------

-- `a ?? b` для jsonb: JSON null — тоже «нет значения».
create or replace function public.automation_complete_pick(
  p_object jsonb,
  p_key text,
  p_alias text
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when p_object -> p_key is not null and jsonb_typeof(p_object -> p_key) <> 'null'
      then p_object -> p_key
    else p_object -> p_alias
  end;
$$;

-- normalizeStringIdList: строки массива, кроме пустых (как есть, без обрезки).
create or replace function public.automation_complete_id_list(p_value jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(x #>> '{}' order by n), array[]::text[])
  from jsonb_array_elements(
    case when jsonb_typeof(p_value) = 'array' then p_value else '[]'::jsonb end
  ) with ordinality as t(x, n)
  where jsonb_typeof(x) = 'string' and btrim(x #>> '{}') <> '';
$$;

-- normalizeOutcomeFlag.
create or replace function public.automation_complete_flag(p_value jsonb, p_default boolean)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case
    when p_value in ('true'::jsonb, '"true"'::jsonb, '1'::jsonb, '"1"'::jsonb) then true
    when p_value in ('false'::jsonb, '"false"'::jsonb, '0'::jsonb, '"0"'::jsonb) then false
    else p_default
  end;
$$;

-- id строк normalizeAskRelatedFields (связанные поля формы).
create or replace function public.automation_complete_related_ask_ids(p_source jsonb)
returns text[]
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
    if not (v_id = any(v_ids)) then
      v_ids := v_ids || v_id;
    end if;
  end loop;
  return v_ids;
end;
$$;

-- normalizeAutomationOutcomeFieldAccess: то, что нужно завершению.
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
  v_related_ids text[];
  v_reason_raw jsonb := public.automation_complete_pick(v_a, 'reasonFieldId', 'reason_field_id');
  v_related_reason_raw jsonb := public.automation_complete_pick(v_a, 'relatedReasonId', 'related_reason_id');
  v_reason text;
  v_related_reason text;
begin
  v_related_ids := public.automation_complete_related_ask_ids(
    case
      when jsonb_typeof(v_explicit) = 'array' and jsonb_array_length(v_explicit) > 0 then v_explicit
      when jsonb_typeof(v_legacy) = 'array' and jsonb_array_length(v_legacy) > 0 then v_legacy
      else coalesce(v_explicit, v_legacy, '[]'::jsonb)
    end
  );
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

-- normalizeOutcome: признаки возврата.
create or replace function public.automation_complete_outcome_flags(p_outcome jsonb, p_access jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_explicit jsonb := public.automation_complete_pick(p_outcome, 'isReturn', 'is_return');
  v_is_return boolean;
begin
  v_is_return := case
    when v_explicit is not null and jsonb_typeof(v_explicit) <> 'null'
      then public.automation_complete_flag(v_explicit, false)
    else p_access ->> 'reasonFieldId' is not null or p_access ->> 'relatedReasonId' is not null
  end;
  return jsonb_build_object(
    'isReturn', v_is_return,
    'keepFilledData', case
      when v_is_return then public.automation_complete_flag(
        public.automation_complete_pick(p_outcome, 'keepFilledData', 'keep_filled_data'), true
      )
      else true
    end
  );
end;
$$;

-- normalizeProcessStageOptionId.
create or replace function public.automation_complete_stage_id(p_value text)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce((public.er_relation_ids(p_value))[1], btrim(coalesce(p_value, '')));
$$;

-- getOutcomeStageOptionId: значение первого setField на поле этапа.
create or replace function public.automation_complete_outcome_stage(p_actions jsonb, p_trigger_field text)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce((
    select case when jsonb_typeof(a -> 'value') = 'string' then a ->> 'value' else '' end
    from jsonb_array_elements(
      case when jsonb_typeof(p_actions) = 'array' then p_actions else '[]'::jsonb end
    ) with ordinality as x(a, n)
    where coalesce(p_trigger_field, '') <> ''
      and a ->> 'kind' = 'setField'
      and jsonb_typeof(a -> 'fieldId') = 'string'
      and a ->> 'fieldId' = p_trigger_field
    order by n
    limit 1
  ), '');
$$;

-- isEntityRelationGroupsFilled(value, 'full', levelCount): после разбора
-- дерево не глубже двух уровней (clampRelationGroupsDepth).
create or replace function public.automation_complete_groups_filled(p_value text, p_level_count integer)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  v_parsed jsonb;
  v_max_depth integer := greatest(0, coalesce(p_level_count, 2) - 1);
  v_node jsonb;
  v_roots integer := 0;
  v_children integer;
begin
  begin
    v_parsed := btrim(coalesce(p_value, ''))::jsonb;
  exception when others then
    return false;
  end;
  if jsonb_typeof(v_parsed) <> 'array' then
    return false;
  end if;
  for v_node in select n from jsonb_array_elements(v_parsed) as x(n) loop
    if jsonb_typeof(v_node) <> 'object' then
      continue;
    end if;
    if jsonb_typeof(v_node -> 'id') = 'string' and btrim(v_node ->> 'id') <> '' then
      select count(*) into v_children
      from jsonb_array_elements(
        case when jsonb_typeof(v_node -> 'children') = 'array' then v_node -> 'children' else '[]'::jsonb end
      ) as c(child)
      where jsonb_typeof(child) = 'object'
        and (
          (jsonb_typeof(child -> 'id') = 'string' and btrim(child ->> 'id') <> '')
          or (jsonb_typeof(child -> 'itemId') = 'string' and btrim(child ->> 'itemId') <> '')
        );
    elsif jsonb_typeof(v_node -> 'itemId') = 'string' and btrim(v_node ->> 'itemId') <> '' then
      v_children := cardinality(public.automation_complete_id_list(v_node -> 'nestedIds'));
    else
      continue;
    end if;
    v_roots := v_roots + 1;
    if v_max_depth >= 1 and v_children = 0 then
      return false;
    end if;
  end loop;
  if v_roots = 0 then
    return false;
  end if;
  -- Глубже второго уровня ничего нет: третий уровень не заполнить.
  return v_max_depth <= 1;
end;
$$;

-- ---- шлюз этапа ---------------------------------------------------------------

-- resolveStageTransition по сценарию процесса (resolveProcessScenarioForStageGate):
-- { kind: allow | redirect | block, optionId, message? }.
create or replace function public.automation_complete_stage_resolution(
  p_entity_id text,
  p_trigger_field text,
  p_from text,
  p_to text,
  p_values jsonb,
  p_previous jsonb
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from text := btrim(coalesce(p_from, ''));
  v_to text := btrim(coalesce(p_to, ''));
  v_process record;
  v_scenario public.automation_scenarios;
  v_first jsonb;
  v_transitions jsonb;
  v_edge jsonb;
  v_st jsonb;
  v_branches jsonb;
  v_branch jsonb;
  v_else text;
  v_target text;
  v_values jsonb;
  v_previous jsonb;
begin
  if v_from = '' or v_to = '' or v_from = v_to then
    return jsonb_build_object('kind', 'allow', 'optionId', v_to);
  end if;

  for v_process in
    select p.id
    from public.automation_processes p
    where p.enabled = true
      and p.entity_id = p_entity_id
      and p.trigger_field_id = p_trigger_field
    order by p.created_at, p.id
  loop
    v_scenario := public.automation_pick_scenario_for_stage_gate(v_process.id, p_values, p_previous);
    if v_scenario.id is null then
      continue;
    end if;
    v_first := coalesce(v_first, coalesce(v_scenario.stage_transitions, '[]'::jsonb));
    if jsonb_array_length(coalesce(v_scenario.stage_transitions, '[]'::jsonb)) > 0 then
      v_transitions := v_scenario.stage_transitions;
      exit;
    end if;
  end loop;
  v_transitions := coalesce(v_transitions, v_first, '[]'::jsonb);

  -- findStageGatewayForMove: ребро из этапа, среди целей которого есть p_to.
  for v_st in select t from jsonb_array_elements(v_transitions) as x(t) loop
    if btrim(coalesce(v_st ->> 'fromOptionId', v_st ->> 'from_option_id', '')) <> v_from then
      continue;
    end if;
    v_branches := case
      when jsonb_typeof(v_st -> 'branches') = 'array' and jsonb_array_length(v_st -> 'branches') > 0
        then (
          select coalesce(jsonb_agg(b order by n), '[]'::jsonb)
          from jsonb_array_elements(v_st -> 'branches') with ordinality as y(b, n)
          where btrim(coalesce(b ->> 'toOptionId', b ->> 'to_option_id', '')) <> ''
        )
      when btrim(coalesce(v_st ->> 'toOptionId', v_st ->> 'to_option_id', '')) <> ''
        then jsonb_build_array(jsonb_build_object(
          'toOptionId', btrim(coalesce(v_st ->> 'toOptionId', v_st ->> 'to_option_id')),
          'conditions', coalesce(v_st -> 'conditions', '{"match":"all","rules":[],"version":1}'::jsonb)
        ))
      else '[]'::jsonb
    end;
    v_else := btrim(coalesce(v_st ->> 'elseOptionId', v_st ->> 'else_option_id', ''));
    if v_to = v_else or exists (
      select 1 from jsonb_array_elements(v_branches) as y(b)
      where btrim(coalesce(b ->> 'toOptionId', b ->> 'to_option_id', '')) = v_to
    ) then
      v_edge := jsonb_build_object('branches', v_branches, 'elseOptionId', v_else);
      exit;
    end if;
  end loop;

  if v_edge is null or jsonb_array_length(v_edge -> 'branches') = 0 then
    return jsonb_build_object('kind', 'allow', 'optionId', v_to);
  end if;
  -- Одна ветка без условий — заглушка, переход свободный.
  if jsonb_array_length(v_edge -> 'branches') = 1
     and jsonb_array_length(coalesce(v_edge -> 'branches' -> 0 -> 'conditions' -> 'rules', '[]'::jsonb)) = 0 then
    return jsonb_build_object('kind', 'allow', 'optionId', v_to);
  end if;

  -- Условия видят значения подстановок, как в редакторе (и триггер шлюза).
  v_values := public.automation_enrich_lookup_values(p_entity_id, coalesce(p_values, '{}'::jsonb));
  v_previous := public.automation_enrich_lookup_values(p_entity_id, coalesce(p_previous, '{}'::jsonb));
  for v_branch in select b from jsonb_array_elements(v_edge -> 'branches') as y(b) loop
    v_target := btrim(coalesce(v_branch ->> 'toOptionId', v_branch ->> 'to_option_id', ''));
    if v_target = '' or v_target = v_from then
      continue;
    end if;
    if jsonb_array_length(coalesce(v_branch -> 'conditions' -> 'rules', '[]'::jsonb)) > 0
       and not public.automation_conditions_match(v_branch -> 'conditions', v_values, v_previous) then
      continue;
    end if;
    return jsonb_build_object(
      'kind', case when v_target = v_to then 'allow' else 'redirect' end,
      'optionId', v_target
    );
  end loop;

  v_else := v_edge ->> 'elseOptionId';
  if v_else <> '' and v_else <> v_from then
    return jsonb_build_object(
      'kind', case when v_else = v_to then 'allow' else 'redirect' end,
      'optionId', v_else
    );
  end if;
  return jsonb_build_object(
    'kind', 'block',
    'optionId', '',
    'message', 'Условия перехода на эту стадию не выполнены'
  );
end;
$$;

-- ---- комментарии «комм.» ------------------------------------------------------

-- formatRecordFieldValue для полей формы задания.
create or replace function public.automation_complete_field_text(
  p_entity_id text,
  p_def jsonb,
  p_values jsonb,
  p_field jsonb
)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_field ->> 'type' in ('list', 'relation', 'belonging', 'lookup', 'textarea', 'file', 'formula')
      then public.er_condition_field_display(p_entity_id, p_def, p_values, p_field)
    else public.er_format_scalar_label(p_field, p_values ->> (p_field ->> 'id'))
  end;
$$;

-- Строки «Поле: значение» для заметки (appendOutcomeFieldComments).
create or replace function public.automation_complete_comment_text(
  p_entity_id text,
  p_def jsonb,
  p_values jsonb,
  p_field_ids text[]
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_field_id text;
  v_field jsonb;
  v_text text;
  v_lines text[] := array[]::text[];
begin
  foreach v_field_id in array coalesce(p_field_ids, array[]::text[]) loop
    v_field := public.er_field_def(p_def, v_field_id);
    if v_field is null or btrim(coalesce(p_values ->> v_field_id, '')) = '' then
      continue;
    end if;
    v_text := public.automation_complete_field_text(p_entity_id, p_def, p_values, v_field);
    if coalesce(v_text, '') in ('', '—') then
      continue;
    end if;
    v_lines := v_lines || (public.er_field_display_name(v_field) || ': ' || v_text);
  end loop;
  if cardinality(v_lines) = 0 then
    return null;
  end if;
  return array_to_string(v_lines, E'\n');
end;
$$;

-- notifyRecordMentions: «@Имя» в тексте заметки (extractMentionedUserIds).
create or replace function public.automation_complete_notify_mentions(
  p_entity_id text,
  p_entity_name text,
  p_record_id text,
  p_tab_id text,
  p_comment_id text,
  p_text text,
  p_author_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lower text := public.er_lower_ru(coalesce(p_text, ''));
  v_users jsonb;
  v_user jsonb;
  v_found text[] := array[]::text[];
  v_pos integer;
  v_prev text;
  v_next text;
  v_name text;
  v_author_auth text;
  v_recipient text;
  v_where text := case
    when btrim(coalesce(p_entity_name, '')) <> '' then 'в «' || btrim(p_entity_name) || '»'
    else 'в записи'
  end;
begin
  if strpos(coalesce(p_text, ''), '@') = 0 then
    return;
  end if;
  -- listMentionableUsers: длинные имена первыми.
  select coalesce(jsonb_agg(u order by length(u ->> 'name') desc, u ->> 'name'), '[]'::jsonb)
  into v_users
  from (
    select jsonb_build_object(
      'id', r.id,
      'authUserId', r.auth_user_id::text,
      'name', btrim(public.er_record_label_text(r.entity_id, r.field_values, 0))
    ) as u
    from public.entity_records r
    where r.entity_id = 'entity-system-users'
  ) as x
  where coalesce(u ->> 'name', '') not in ('', 'Без названия');

  for v_pos in
    select g from generate_series(1, length(p_text)) as g
    where substr(p_text, g, 1) = '@'
  loop
    if v_pos > 1 then
      v_prev := substr(p_text, v_pos - 1, 1);
      if not (v_prev ~ '\s' or v_prev in ('(', '[', '«')) then
        continue;
      end if;
    end if;
    for v_user in select u from jsonb_array_elements(v_users) as y(u) loop
      v_name := public.er_lower_ru(btrim(v_user ->> 'name'));
      if v_name = '' or substr(v_lower, v_pos + 1, length(v_name)) <> v_name then
        continue;
      end if;
      v_next := substr(p_text, v_pos + 1 + length(v_user ->> 'name'), 1);
      if v_next <> '' and not (v_next ~ '[\s.,;:!?)\]»]') then
        continue;
      end if;
      if not ((v_user ->> 'id') = any(v_found)) then
        v_found := v_found || (v_user ->> 'id');
      end if;
      exit;
    end loop;
  end loop;

  select r.auth_user_id::text into v_author_auth
  from public.entity_records r
  where r.id = p_author_id and r.entity_id = 'entity-system-users';
  for v_user in
    select u from jsonb_array_elements(v_users) as y(u) where (u ->> 'id') = any(v_found)
  loop
    if p_author_id is not null and v_user ->> 'id' = p_author_id then
      continue;
    end if;
    v_recipient := coalesce(nullif(btrim(coalesce(v_user ->> 'authUserId', '')), ''), v_user ->> 'id');
    if v_recipient = p_author_id or v_recipient = v_author_auth then
      continue;
    end if;
    perform public.create_notification(
      v_recipient,
      'Вас упомянули',
      'Упоминание ' || v_where || ': ' || left(btrim(p_text), 160),
      'action', null, p_entity_id, p_record_id, null, true, p_tab_id, p_comment_id
    );
  end loop;
end;
$$;

-- Заметка на первую вкладку «Записи» записи (persistEntityTabRecordEntries).
create or replace function public.automation_complete_append_comment(
  p_viewer jsonb,
  p_entity_id text,
  p_record_id text,
  p_text text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def jsonb := public.er_entity_def(p_entity_id);
  v_tab text;
  v_key text;
  v_stored text;
  v_current jsonb;
  v_author text := p_viewer -> 'profile' ->> 'id';
  v_entry_id text := gen_random_uuid()::text;
begin
  if v_def is null or btrim(coalesce(p_text, '')) = '' then
    return;
  end if;
  select t ->> 'id' into v_tab
  from jsonb_array_elements(coalesce(v_def -> 'tabs', '[]'::jsonb)) with ordinality as x(t, n)
  where t ->> 'kind' = 'records'
  order by n
  limit 1;
  if v_tab is null then
    return;
  end if;
  v_key := '__tab_records__:' || v_tab;
  select r.field_values ->> v_key into v_stored
  from public.entity_records r
  where r.id = p_record_id;
  begin
    v_current := btrim(coalesce(v_stored, ''))::jsonb;
  exception when others then
    v_current := null;
  end;
  if v_current is null or jsonb_typeof(v_current) <> 'array' then
    v_current := '[]'::jsonb;
  end if;
  perform public.automation_action_patch_record(
    p_viewer,
    p_record_id,
    jsonb_build_object(v_key, (
      jsonb_build_array(jsonb_build_object(
        'id', v_entry_id,
        'text', p_text,
        'createdAt', to_char(clock_timestamp() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'authorId', v_author,
        'editedAt', null
      )) || v_current
    )::text)
  );
  perform public.automation_complete_notify_mentions(
    p_entity_id, v_def ->> 'name', p_record_id, v_tab, v_entry_id, p_text, v_author
  );
end;
$$;

-- ---- возврат ------------------------------------------------------------------

-- resolveReturnReasonFieldAccess: причина возврата — поле исхода, иначе шаблона,
-- иначе единственное обязательное текстовое поле исхода.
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
      'relatedReasonId', p_template_access -> 'relatedReasonId'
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

-- Поля этапа назначения, которые стираются при возврате без сохранения данных
-- (clearDestinationStageAskFields, поля самой записи).
create or replace function public.automation_complete_clear_patch(
  p_def jsonb,
  p_scenario_id text,
  p_destination text,
  p_preserve text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_access jsonb;
  v_field_id text;
  v_field jsonb;
  v_patch jsonb := '{}'::jsonb;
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
    for v_field_id in
      select jsonb_array_elements_text(v_access -> 'visibleFieldIds')
      union all select jsonb_array_elements_text(v_access -> 'requiredFieldIds')
      union all select jsonb_array_elements_text(v_access -> 'commentFieldIds')
      union all select jsonb_array_elements_text(v_access -> 'recordFieldIds')
    loop
      v_field := public.er_field_def(p_def, v_field_id);
      -- Связь «принадлежит» не стираем: запись осиротеет.
      if v_field is null or v_field_id = any(p_preserve) or v_field ->> 'type' = 'belonging' then
        continue;
      end if;
      v_patch := v_patch || jsonb_build_object(v_field_id, '');
    end loop;
  end loop;
  return v_patch;
end;
$$;

-- True, когда у шаблонов этапа назначения есть поля связанных записей.
create or replace function public.automation_complete_destination_has_related(
  p_scenario_id text,
  p_destination text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.automation_task_templates t
    where t.scenario_id = p_scenario_id
      and coalesce(t.enabled, true)
      and coalesce(t.kind, '') not in ('autofill', 'actions')
      and public.automation_complete_stage_id(t.trigger_option_id) <> ''
      and public.automation_complete_stage_id(t.trigger_option_id) = p_destination
      and jsonb_array_length(public.automation_complete_field_access(t.field_access) -> 'relatedAskIds') > 0
  );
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
  v_unsupported text[] := array[]::text[];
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
  v_reason_access := case
    when (v_flags ->> 'isReturn')::boolean
      then public.automation_complete_reason_access(v_def, v_outcome_access, v_template_access)
    else v_outcome_access
  end;

  -- Поля связанных записей — прежним путём в браузере (C-10 PR 2).
  if jsonb_array_length(v_outcome_access -> 'relatedCommentIds') > 0 then
    v_unsupported := v_unsupported || 'комментарии связанных записей'::text;
  end if;
  if (v_flags ->> 'isReturn')::boolean and v_stage_changes and v_reason_access ->> 'relatedReasonId' is not null then
    v_unsupported := v_unsupported || 'причина возврата из связанной записи'::text;
  end if;
  if exists (
    select 1 from jsonb_array_elements_text(v_outcome_access -> 'commentFieldIds') as t(x)
    where public.er_field_def(v_def, x) ->> 'type' in ('relationGroups', 'dependencies')
  ) then
    v_unsupported := v_unsupported || 'комментарий из поля групп или зависимостей'::text;
  end if;
  if cardinality(v_unsupported) > 0 then
    raise exception 'AUTOMATION_COMPLETE_UNSUPPORTED: %', array_to_string(v_unsupported, ', ')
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

  -- ---- причина возврата (снимок до записи) ---------------------------------
  if (v_flags ->> 'isReturn')::boolean and v_stage_changes and v_reason_access ->> 'reasonFieldId' is not null then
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
    v_comment := public.automation_complete_comment_text(
      v_task.entity_id, v_def, v_record_values || v_comment_values,
      array(select jsonb_array_elements_text(v_outcome_access -> 'commentFieldIds'))
    );
    if v_comment is not null and exists (select 1 from public.entity_records r where r.id = v_task.record_id) then
      perform public.automation_complete_append_comment(p_viewer, v_task.entity_id, v_task.record_id, v_comment);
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
  if (v_flags ->> 'isReturn')::boolean
     and v_stage_changes
     and v_destination <> ''
     and not (v_flags ->> 'keepFilledData')::boolean
     and v_def is not null
     and btrim(coalesce(v_task.scenario_id, '')) <> '' then
    if public.automation_complete_destination_has_related(v_task.scenario_id, v_destination) then
      raise exception 'AUTOMATION_COMPLETE_UNSUPPORTED: очистка полей связанных записей'
        using errcode = 'P0001', detail = 'automation_complete_unsupported';
    end if;
    v_preserve := case
      when v_reason_access ->> 'reasonFieldId' is not null then array[v_reason_access ->> 'reasonFieldId']
      else array(select jsonb_array_elements_text(v_reason_access -> 'requiredFieldIds'))
    end;
    v_clear := public.automation_complete_clear_patch(v_def, v_task.scenario_id, v_destination, v_preserve);
    if v_clear <> '{}'::jsonb then
      perform public.automation_action_patch_record(p_viewer, v_task.record_id, v_clear);
    end if;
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

-- RPC: повтор с тем же `p_request_id` возвращает первый ответ.
create or replace function public.automation_complete_task(
  p_task_id text,
  p_outcome_id text,
  p_values jsonb,
  p_request_id uuid,
  p_actor_user_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_saved private.automation_complete_requests;
  v_result jsonb;
begin
  if p_request_id is null then
    raise exception 'p_request_id is required';
  end if;
  -- Один запрос за раз: параллельный повтор ждёт первый.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select * into v_saved
  from private.automation_complete_requests
  where request_id = p_request_id;
  if found then
    if v_saved.task_id <> p_task_id or v_saved.outcome_id <> coalesce(p_outcome_id, '') then
      raise exception 'Request id is already used for another task';
    end if;
    return v_saved.result;
  end if;

  v_result := public.automation_complete_task_for(
    public.er_viewer_context(), p_task_id, p_outcome_id, p_values, p_actor_user_id
  );
  insert into private.automation_complete_requests (request_id, task_id, outcome_id, result)
  values (p_request_id, p_task_id, coalesce(p_outcome_id, ''), v_result);
  return v_result;
end;
$$;

revoke all on function public.automation_complete_pick(jsonb, text, text) from public, anon;
revoke all on function public.automation_complete_id_list(jsonb) from public, anon;
revoke all on function public.automation_complete_flag(jsonb, boolean) from public, anon;
revoke all on function public.automation_complete_related_ask_ids(jsonb) from public, anon;
revoke all on function public.automation_complete_field_access(jsonb) from public, anon;
revoke all on function public.automation_complete_outcome_flags(jsonb, jsonb) from public, anon;
revoke all on function public.automation_complete_stage_id(text) from public, anon;
revoke all on function public.automation_complete_outcome_stage(jsonb, text) from public, anon;
revoke all on function public.automation_complete_groups_filled(text, integer) from public, anon;
revoke all on function public.automation_complete_stage_resolution(text, text, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_field_text(text, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.automation_complete_comment_text(text, jsonb, jsonb, text[]) from public, anon, authenticated;
revoke all on function public.automation_complete_notify_mentions(text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.automation_complete_append_comment(jsonb, text, text, text) from public, anon, authenticated;
revoke all on function public.automation_complete_reason_access(jsonb, jsonb, jsonb) from public, anon;
revoke all on function public.automation_complete_clear_patch(jsonb, text, text, text[]) from public, anon, authenticated;
revoke all on function public.automation_complete_destination_has_related(text, text) from public, anon, authenticated;
revoke all on function public.automation_complete_task_for(jsonb, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.automation_complete_task(text, text, jsonb, uuid, text) from public, anon;
grant execute on function public.automation_complete_task(text, text, jsonb, uuid, text) to authenticated;

notify pgrst, 'reload schema';
