-- C-06 п.4: «Зафиксировать отправку» ТКП заказчику — одна серверная команда.
-- Порт `assertTkpSendToCustomer` + `buildTkpSendToCustomerPatch` (assert-tkp-send-to-customer.ts)
-- и записей `TkpSendToCustomerPanel.handleSubmit`: проверки, мягкие ключи отправки
-- и сброс согласования на «Разборе ТКП», статус «Отправлено» (если нет открытого
-- задания отправки), стадия лида «ТКП на согласовании у заказчика» — в одной транзакции.
-- Задание отправки завершает браузер (`completeAutomationTask`, хуки «после» — C-10);
-- команда возвращает его id и выбранный результат.
--
-- Два режима, как в панели:
--   - с `taskId` (экран задания «Зафиксировать отправку»): задание открыто, это задание
--     отправки этой ТКП и оно в очереди зрителя; согласование считается полным, ключи
--     прошлой отправки (второй круг) не мешают — раньше их чистил эффект при открытии;
--   - без `taskId` (карточка ТКП): полное согласование — по `__tkp_approval_step__`.
-- Повтор с тем же `p_request_id` возвращает сохранённый ответ.

create table if not exists private.tkp_send_requests (
  request_id uuid primary key,
  record_id text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

alter table private.tkp_send_requests enable row level security;
revoke all on table private.tkp_send_requests
  from public, anon, authenticated, service_role;

-- isTkpReadyToSendStageName: «Готово к отправке заказчику», не «Отправлено…».
create or replace function public.tkp_send_is_ready_stage_name(p_name text)
returns boolean
language sql
immutable
set search_path = public
as $$
  with n as (select public.er_norm_name_e(p_name) as v)
  select case
    when n.v = '' then false
    when strpos(n.v, 'отправл') > 0 then false
    when strpos(n.v, 'отправ') > 0 and strpos(n.v, 'заказчик') > 0 then true
    else strpos(n.v, 'готов') > 0 and strpos(n.v, 'отправ') > 0
  end
  from n;
$$;

-- findTkpStatusField: первый список «Статус» / «Стадия» (по отображаемому имени).
create or replace function public.tkp_send_status_field(p_def jsonb)
returns jsonb
language sql
stable
set search_path = public
as $$
  select f
  from jsonb_array_elements(public.er_entity_fields(p_def)) with ordinality as t(f, n)
  where f ->> 'type' = 'list'
    and public.er_norm_name_e(public.er_field_display_name(f)) in ('статус', 'стадия')
  order by n
  limit 1;
$$;

-- isTkpSendToCustomerAutomationTask: задание «Разбора ТКП», запущенное этапом
-- «Готово к отправке», иначе — по имени «Зафиксировать … отправ…».
create or replace function public.tkp_send_is_task(p_task public.automation_tasks)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tkp_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_option text := btrim(coalesce(p_task.trigger_option_id, ''));
  v_status jsonb;
  v_name text;
begin
  if v_tkp_entity_id is null or p_task.entity_id <> v_tkp_entity_id then
    return false;
  end if;
  if v_option <> '' then
    v_status := public.tkp_send_status_field(public.er_entity_def(v_tkp_entity_id));
    if public.tkp_send_is_ready_stage_name(
      case when v_status is null then v_option
           else public.tkp_validate_option_name(v_status, v_option) end
    ) then
      return true;
    end if;
  end if;
  v_name := public.er_norm_name_e(p_task.name);
  if v_name = '' or strpos(v_name, 'переход') > 0 then
    return false;
  end if;
  return strpos(v_name, 'зафиксировать') > 0 and strpos(v_name, 'отправ') > 0;
end;
$$;

-- findOpenSendTask: самое новое открытое блокирующее задание отправки записи.
create or replace function public.tkp_send_open_task(p_entity_id text, p_record_id text)
returns public.automation_tasks
language sql
stable
security definer
set search_path = public
as $$
  select t.*
  from public.automation_tasks t
  where t.entity_id = p_entity_id
    and t.record_id = p_record_id
    and t.status in ('pending', 'returned')
    and t.is_blocking
    and coalesce(t.config ->> 'kind', '') not in ('autofill', 'actions')
    and public.tkp_send_is_task(t)
  order by t.created_at desc
  limit 1;
$$;

-- pickSendOutcomeId: «отправ» / «готов» / «зафиксир», не «верн» / «отклон»; иначе первый.
create or replace function public.tkp_send_outcome_id(p_task public.automation_tasks)
returns text
language sql
stable
set search_path = public
as $$
  with o as (
    select x ->> 'id' as id, public.er_norm_name_e(x ->> 'label') as label, n
    from jsonb_array_elements(
      case when jsonb_typeof(p_task.config -> 'outcomes') = 'array'
           then p_task.config -> 'outcomes' else '[]'::jsonb end
    ) with ordinality as t(x, n)
  )
  select coalesce(
    (
      select o.id from o
      where strpos(o.label, 'верн') = 0 and strpos(o.label, 'отклон') = 0
        and (strpos(o.label, 'отправ') > 0 or strpos(o.label, 'готов') > 0
             or strpos(o.label, 'зафиксир') > 0)
      order by o.n
      limit 1
    ),
    (select o.id from o order by o.n limit 1)
  );
$$;

-- findFieldByNames (лид): первое поле с точно таким отображаемым именем.
create or replace function public.tkp_send_field_by_names(p_def jsonb, p_names text[])
returns text
language sql
stable
set search_path = public
as $$
  select f ->> 'id'
  from jsonb_array_elements(public.er_entity_fields(p_def)) with ordinality as t(f, n)
  where public.er_norm_name_e(public.er_field_display_name(f)) in (
    select public.er_norm_name_e(x) from unnest(p_names) as x
  )
  order by n
  limit 1;
$$;

-- Текст даты (ISO из браузера) → момент; null, если не разбирается.
create or replace function public.tkp_send_parse_ts(p_raw text)
returns timestamptz
language plpgsql
immutable
set search_path = public
as $$
begin
  if nullif(btrim(coalesce(p_raw, '')), '') is null then
    return null;
  end if;
  return btrim(p_raw)::timestamptz;
exception when others then
  return null;
end;
$$;

create or replace function public.tkp_send_fail(p_message text)
returns void
language plpgsql
set search_path = public
as $$
begin
  raise exception '%', p_message using errcode = 'P0001', detail = 'er_validation';
end;
$$;

create or replace function public.tkp_fix_send_to_customer_for(
  p_viewer jsonb,
  p_record_id text,
  p_input jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_input jsonb := coalesce(p_input, '{}'::jsonb);
  v_tkp_entity_id text := public.er_system_entities() ->> 'tkpAnalysis';
  v_record_id text := btrim(coalesce(p_record_id, ''));
  v_task_id text := nullif(btrim(coalesce(v_input ->> 'taskId', '')), '');
  v_revision_id text := btrim(coalesce(v_input ->> 'revisionId', ''));
  v_sent_at text := btrim(coalesce(v_input ->> 'sentAt', ''));
  v_call_at text := btrim(coalesce(v_input ->> 'nextCallAt', ''));
  v_cleared_send constant jsonb := jsonb_build_object(
    '__tkp_sent_revision_id__', '',
    '__tkp_sent_at__', '',
    '__tkp_next_call_at__', ''
  );
  v_rec public.entity_records;
  v_task public.automation_tasks;
  v_open public.automation_tasks;
  v_def jsonb;
  v_values jsonb;
  v_approval_revision text;
  v_lead_field jsonb;
  v_lead_entity_id text;
  v_lead_id text;
  v_lead public.entity_records;
  v_lead_def jsonb;
  v_field_id text;
  v_sent_ts timestamptz;
  v_call_ts timestamptz;
  v_outcome_id text;
  v_patch jsonb;
  v_status jsonb;
  v_sent_option text;
  v_lead_stage jsonb;
  v_lead_option text;
  v_options jsonb;
begin
  select r.* into v_rec
  from public.entity_records r
  where r.id = v_record_id and r.entity_id = v_tkp_entity_id;
  if v_tkp_entity_id is null or v_rec.id is null then
    raise exception 'Record not found: %', v_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  if v_task_id is not null then
    select t.* into v_task from public.automation_tasks t where t.id = v_task_id;
    if v_task.id is null
       or v_task.record_id <> v_rec.id
       or v_task.status not in ('pending', 'returned')
       or not public.automation_task_in_viewer_queue(p_viewer, v_task)
       or not public.tkp_send_is_task(v_task) then
      raise exception 'Задание «Зафиксировать отправку» не найдено или уже закрыто'
        using errcode = 'P0001', detail = 'er_forbidden';
    end if;
  elsif not public.er_record_visible(p_viewer, v_rec) then
    raise exception 'Record not found: %', v_record_id
      using errcode = 'P0001', detail = 'er_not_found';
  end if;

  if v_revision_id = '' then
    perform public.tkp_send_fail('Нет согласованной ревизии ТКП');
  end if;

  v_def := public.er_entity_def(v_rec.entity_id);
  v_values := coalesce(v_rec.field_values, '{}'::jsonb);
  -- Второй круг на задании: ключи прошлой отправки не считаются.
  if v_task_id is not null then
    v_values := v_values || v_cleared_send;
  end if;

  if v_task_id is null
     and btrim(coalesce(v_values ->> '__tkp_approval_step__', '')) <> 'done' then
    perform public.tkp_send_fail('Отправку можно зафиксировать только после полного согласования');
  end if;

  v_approval_revision := btrim(coalesce(v_values ->> '__tkp_approval_revision_id__', ''));
  if v_approval_revision <> '' and v_approval_revision <> v_revision_id then
    perform public.tkp_send_fail('Отправляется не весь согласованный комплект или файл из другой версии');
  end if;

  if btrim(coalesce(v_values ->> '__tkp_sent_revision_id__', '')) = v_revision_id then
    perform public.tkp_send_fail('Отправка этой версии уже зафиксирована');
  end if;

  v_lead_field := public.er_tkp_lead_relation_field(v_def);
  if v_lead_field is null then
    perform public.tkp_send_fail('У разбора нет связи с лидом');
  end if;
  v_lead_entity_id := public.er_field_relation_target(v_lead_field);
  v_lead_id := (public.er_relation_ids(v_values ->> (v_lead_field ->> 'id')))[1];
  if v_lead_entity_id is not null and v_lead_id is not null then
    select r.* into v_lead
    from public.entity_records r
    where r.id = v_lead_id and r.entity_id = v_lead_entity_id;
    v_lead_def := public.er_entity_def(v_lead_entity_id);
  end if;
  if v_lead.id is null or v_lead_def is null then
    perform public.tkp_send_fail('У разбора нет менеджера / лида');
  end if;

  v_field_id := public.tkp_send_field_by_names(v_lead_def, array['Заказчик', 'Контрагент', 'Клиент']);
  if v_field_id is not null
     and (public.er_relation_ids(v_lead.field_values ->> v_field_id))[1] is null then
    perform public.tkp_send_fail('В лиде не указан заказчик');
  end if;
  v_field_id := public.tkp_send_field_by_names(v_lead_def, array['Менеджер']);
  if v_field_id is not null
     and (public.er_relation_ids(v_lead.field_values ->> v_field_id))[1] is null then
    perform public.tkp_send_fail('У разбора нет менеджера');
  end if;

  v_sent_ts := public.tkp_send_parse_ts(v_sent_at);
  v_call_ts := public.tkp_send_parse_ts(v_call_at);
  if v_sent_ts is null or v_call_ts is null then
    perform public.tkp_send_fail('Укажите дату отправки и дату следующего звонка');
  end if;
  if v_call_ts < v_sent_ts then
    perform public.tkp_send_fail('Дата звонка не может быть раньше даты отправки');
  end if;

  v_open := public.tkp_send_open_task(v_rec.entity_id, v_rec.id);
  if v_open.id is not null then
    v_outcome_id := public.tkp_send_outcome_id(v_open);
    if v_outcome_id is null then
      perform public.tkp_send_fail('В задании нет результата «Отправлено» для фиксации отправки');
    end if;
  end if;

  v_patch := jsonb_build_object(
    '__tkp_sent_revision_id__', v_revision_id,
    '__tkp_sent_at__', v_sent_at,
    '__tkp_next_call_at__', v_call_at,
    '__tkp_approval_revision_id__', '',
    '__tkp_approval_submitted_at__', '',
    '__tkp_approval_step__', '',
    '__tkp_approval_return_to_step__', '',
    '__tkp_approval_history__', ''
  );
  -- «Отправлено» — только без открытого задания (иначе AUTOMATION_BLOCKED);
  -- этап двигает завершение задания.
  if v_open.id is null then
    v_status := public.tkp_send_status_field(v_def);
    if v_status is not null then
      select o ->> 'id' into v_sent_option
      from jsonb_array_elements(public.er_resolve_list_options(v_status)) with ordinality as t(o, n)
      where public.er_norm_name_e(o ->> 'name') = 'отправлено'
         or strpos(public.er_norm_name_e(o ->> 'name'), 'ткп отправл') > 0
      order by n
      limit 1;
      if v_sent_option is null then
        select o ->> 'id' into v_sent_option
        from jsonb_array_elements(public.er_resolve_list_options(v_status)) with ordinality as t(o, n)
        where strpos(public.er_norm_name_e(o ->> 'name'), 'отправл') > 0
          and strpos(public.er_norm_name_e(o ->> 'name'), 'согласован') = 0
        order by n
        limit 1;
      end if;
      if v_sent_option is not null then
        v_patch := v_patch || jsonb_build_object(v_status ->> 'id', v_sent_option);
      end if;
    end if;
  end if;

  v_options := case when v_task_id is not null
                    then jsonb_build_object('taskId', v_task_id)
                    else '{}'::jsonb end;
  perform public.er_record_patch_internal(p_viewer, v_rec.id, v_patch, v_options);

  -- Лид: «Стадия» / «Статус» (по имени поля) → «ТКП на согласовании у заказчика».
  select f into v_lead_stage
  from jsonb_array_elements(public.er_entity_fields(v_lead_def)) with ordinality as t(f, n)
  where f ->> 'type' = 'list'
    and public.er_lower_ru(btrim(coalesce(f ->> 'name', ''))) in ('стадия', 'статус')
  order by n
  limit 1;
  if v_lead_stage is not null then
    select o ->> 'id' into v_lead_option
    from jsonb_array_elements(
      case when jsonb_typeof(v_lead_stage -> 'listOptions') = 'array'
           then v_lead_stage -> 'listOptions' else '[]'::jsonb end
    ) with ordinality as t(o, n)
    where strpos(public.er_norm_name_e(o ->> 'name'), 'ткп') > 0
      and strpos(public.er_norm_name_e(o ->> 'name'), 'заказчик') > 0
      and (strpos(public.er_norm_name_e(o ->> 'name'), 'согласован') > 0
           or strpos(public.er_norm_name_e(o ->> 'name'), 'отправ') > 0)
    order by n
    limit 1;
    if v_lead_option is not null
       and coalesce(v_lead.field_values ->> (v_lead_stage ->> 'id'), '') <> v_lead_option then
      perform public.er_record_patch_internal(
        p_viewer,
        v_lead.id,
        jsonb_build_object(v_lead_stage ->> 'id', v_lead_option),
        v_options
      );
    end if;
  end if;

  return jsonb_build_object(
    'recordId', v_rec.id,
    'openTaskId', v_open.id,
    'outcomeId', v_outcome_id
  );
end;
$$;

create or replace function public.tkp_fix_send_to_customer(
  p_record_id text,
  p_input jsonb,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_saved private.tkp_send_requests;
  v_result jsonb;
begin
  if p_request_id is null then
    raise exception 'p_request_id is required'
      using errcode = 'P0001', detail = 'er_bad_request';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));

  select * into v_saved from private.tkp_send_requests where request_id = p_request_id;
  if found then
    if v_saved.record_id <> btrim(coalesce(p_record_id, '')) then
      raise exception 'Request id is already used for another record'
        using errcode = 'P0001', detail = 'er_bad_request';
    end if;
    return v_saved.result;
  end if;

  v_result := public.tkp_fix_send_to_customer_for(public.er_viewer_context(), p_record_id, p_input);
  insert into private.tkp_send_requests (request_id, record_id, result)
  values (p_request_id, btrim(coalesce(p_record_id, '')), v_result);
  return v_result;
end;
$$;

do $$
begin
  revoke all on function public.tkp_send_is_ready_stage_name(text) from public;
  revoke all on function public.tkp_send_status_field(jsonb) from public;
  revoke all on function public.tkp_send_is_task(public.automation_tasks) from public;
  revoke all on function public.tkp_send_open_task(text, text) from public;
  revoke all on function public.tkp_send_outcome_id(public.automation_tasks) from public;
  revoke all on function public.tkp_send_field_by_names(jsonb, text[]) from public;
  revoke all on function public.tkp_send_parse_ts(text) from public;
  revoke all on function public.tkp_send_fail(text) from public;
  revoke all on function public.tkp_fix_send_to_customer_for(jsonb, text, jsonb) from public;
  revoke all on function public.tkp_fix_send_to_customer(text, jsonb, uuid) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.tkp_fix_send_to_customer(text, jsonb, uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.tkp_fix_send_to_customer_for(jsonb, text, jsonb) from authenticated';
    execute 'grant execute on function public.tkp_fix_send_to_customer(text, jsonb, uuid) to authenticated';
  end if;
end $$;

notify pgrst, 'reload schema';
