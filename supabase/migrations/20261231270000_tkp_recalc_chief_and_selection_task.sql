-- Главный инженер на лиде — lookup через воронку.
-- Задание выбора отделов версии не должно сниматься как стандартное.

create or replace function public.tkp_recalc_map_user_id(p_value text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text := nullif(btrim(coalesce(p_value, '')), '');
  v_users text;
  v_name_field text;
  v_id text;
  v_count int;
begin
  if v_raw is null then
    return null;
  end if;

  v_users := coalesce(
    nullif(public.tkp_recalc_config() ->> 'usersEntityId', ''),
    'entity-system-users'
  );

  if exists (
    select 1
    from public.entity_records er
    where er.entity_id = v_users
      and er.id = v_raw
  ) then
    return v_raw;
  end if;

  if to_regprocedure('public.automation_system_user_id(text)') is not null then
    v_id := public.automation_system_user_id(v_raw);
    if v_id is not null then
      return v_id;
    end if;
  end if;

  select f ->> 'id' into v_name_field
  from public.entities e,
       lateral jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) as f
  where e.id = v_users
    and (
      f ->> 'id' = 'field-system-users-name'
      or lower(replace(coalesce(f ->> 'name', ''), 'ё', 'е')) in ('имя', 'фио', 'name', 'название')
    )
  order by case when f ->> 'id' = 'field-system-users-name' then 0 else 1 end
  limit 1;
  if v_name_field is null then
    return case when v_raw like 'record-%' then v_raw else null end;
  end if;

  select min(er.id), count(*)
    into v_id, v_count
  from public.entity_records er
  where er.entity_id = v_users
    and lower(replace(btrim(coalesce(er.field_values ->> v_name_field, '')), 'ё', 'е'))
      = lower(replace(v_raw, 'ё', 'е'));

  if v_count = 1 then
    return v_id;
  end if;
  return null;
end;
$$;

create or replace function public.tkp_recalc_lead_chief_id(p_lead_id text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_field jsonb;
  v_raw text;
  v_mapped text;
  v_relation_field text;
  v_via_field text;
  v_funnel_id text;
  v_funnel public.entity_records;
begin
  if p_lead_id is null then
    return null;
  end if;

  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId';
  if v_lead.id is null then
    return null;
  end if;

  v_raw := v_lead.field_values ->> (v_cfg ->> 'leadChiefFieldId');
  v_mapped := public.tkp_recalc_map_user_id((public.tkp_recalc_ids(v_raw))[1]);
  if v_mapped is not null then
    return v_mapped;
  end if;
  v_mapped := public.tkp_recalc_map_user_id(v_raw);
  if v_mapped is not null then
    return v_mapped;
  end if;

  select f into v_field
  from public.entities e,
       lateral jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) as f
  where e.id = v_cfg ->> 'leadEntityId'
    and f ->> 'id' = v_cfg ->> 'leadChiefFieldId'
  limit 1;

  v_relation_field := nullif(btrim(coalesce(v_field -> 'lookup' ->> 'relationFieldId', '')), '');
  v_via_field := nullif(btrim(coalesce(v_field -> 'lookup' ->> 'viaFieldId', '')), '');
  if v_relation_field is null or v_via_field is null then
    return null;
  end if;

  v_funnel_id := (public.tkp_recalc_ids(
    v_lead.field_values ->> v_relation_field
  ))[1];
  if v_funnel_id is null then
    return null;
  end if;

  select * into v_funnel
  from public.entity_records
  where id = v_funnel_id;
  if v_funnel.id is null then
    return null;
  end if;

  return public.tkp_recalc_map_user_id(
    (public.tkp_recalc_ids(v_funnel.field_values ->> v_via_field))[1]
  );
end;
$$;

create or replace function public.tkp_recalc_is_dedicated_selection_task(p_name text)
returns boolean
language sql
immutable
as $$
  select public.tkp_recalc_norm(p_name) like 'выбрать отделы для расчета — версия%'
      or public.tkp_recalc_norm(p_name) like 'выбрать руководителей отделов для расчета — версия%';
$$;

create or replace function public.tkp_recalc_can_view_history(p_lead_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_user text := public.tkp_recalc_current_user_id();
  v_gip text;
  v_chief text;
begin
  if public.tkp_recalc_is_admin() then
    return true;
  end if;
  if v_user is null or p_lead_id is null then
    return false;
  end if;
  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId';
  if v_lead.id is null then
    return false;
  end if;
  if public.tkp_recalc_can_start(v_lead) then
    return true;
  end if;
  v_gip := (public.tkp_recalc_ids(
    v_lead.field_values ->> (v_cfg ->> 'leadGipFieldId')
  ))[1];
  if v_gip = v_user then
    return true;
  end if;
  v_chief := public.tkp_recalc_lead_chief_id(p_lead_id);
  if v_chief = v_user then
    return true;
  end if;
  return exists (
    select 1
    from public.tkp_calc_versions v
    join public.tkp_calc_version_departments d on d.version_id = v.id
    where v.lead_id = p_lead_id
      and d.manager_user_id = v_user
  );
end;
$$;

create or replace function public.tkp_recalc_start(
  p_lead_id text,
  p_reason text,
  p_comment text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_review public.entity_records;
  v_protocol public.entity_records;
  v_open public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_comment text := btrim(coalesce(p_comment, ''));
  v_stage text;
  v_groups text;
  v_version_no integer;
  v_version_id text;
  v_cancel jsonb;
  v_chief text;
  v_task_id text;
  v_gip text;
  v_closed text;
begin
  if auth.uid() is null and not public.tkp_recalc_is_admin() then
    raise exception 'Нужна авторизация';
  end if;
  if v_reason = '' then
    raise exception 'Укажите причину пересчета';
  end if;

  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId'
  for update;
  if v_lead.id is null then
    raise exception 'Лид не найден';
  end if;
  if not public.tkp_recalc_can_start(v_lead) then
    raise exception 'Недостаточно прав для запуска пересчета';
  end if;

  select * into v_open
  from public.tkp_calc_versions
  where lead_id = p_lead_id and status = 'in_progress'
  limit 1;
  if v_open.id is not null then
    raise exception 'Пересчет уже запущен';
  end if;

  v_review := public.tkp_recalc_find_review(p_lead_id);
  if v_review.id is null then
    raise exception 'Сначала нужен разбор ТКП';
  end if;
  v_groups := coalesce(
    v_review.field_values ->> (v_cfg ->> 'tkpGroupsFieldId'),
    v_lead.field_values ->> (v_cfg ->> 'leadStageDepartmentsFieldId'),
    ''
  );
  if not public.tkp_recalc_groups_filled(v_groups) then
    raise exception 'Сначала выберите отделы в разборе ТКП';
  end if;
  if not public.tkp_recalc_heads_filled(v_groups) then
    raise exception 'Сначала назначьте руководителей отделов';
  end if;

  v_stage := v_lead.field_values ->> (v_cfg ->> 'leadStageFieldId');
  if v_stage = v_cfg ->> 'draftStageOptionId'
    and v_review.id is null
  then
    raise exception 'Черновик без разбора нельзя отправить на пересчет';
  end if;
  v_closed := public.tkp_recalc_option_id(
    v_cfg ->> 'leadEntityId',
    'Стадия',
    'Качественный лид'
  );
  if v_closed is not null and v_stage = v_closed then
    raise exception 'Пересчет недоступен на конечной стадии лида';
  end if;
  v_closed := public.tkp_recalc_option_id(
    v_cfg ->> 'leadEntityId',
    'Стадия',
    'Некачественный лид'
  );
  if v_closed is not null and v_stage = v_closed then
    raise exception 'Пересчет недоступен на конечной стадии лида';
  end if;

  v_protocol := public.tkp_recalc_find_protocol(p_lead_id);
  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = p_lead_id
  order by version_no desc
  limit 1;

  if v_prev.id is null then
    v_version_id := 'tkp-recalc-ver-' || replace(gen_random_uuid()::text, '-', '');
    v_gip := (public.tkp_recalc_ids(
      v_lead.field_values ->> (v_cfg ->> 'leadGipFieldId')
    ))[1];
    insert into public.tkp_calc_versions (
      id, lead_id, version_no, status, protocol_id, review_id, gip_user_id,
      reason, comment, started_by, frozen_at
    ) values (
      v_version_id, p_lead_id, 1, 'frozen', v_protocol.id, v_review.id, v_gip,
      v_reason, v_comment, public.tkp_recalc_current_user_id(), now()
    );
    perform public.tkp_recalc_freeze_version(p_lead_id, v_review, v_protocol, 1);
    perform public.tkp_recalc_snapshot_departments(v_version_id, v_review);
    perform public.tkp_recalc_add_event(
      v_version_id, p_lead_id, 'freeze',
      jsonb_build_object('versionNo', 1, 'reason', v_reason)
    );
    v_version_no := 2;
  else
    if v_prev.status <> 'frozen' then
      update public.tkp_calc_versions
      set status = 'frozen', frozen_at = now(), updated_at = now(),
          protocol_id = coalesce(v_protocol.id, protocol_id),
          review_id = coalesce(v_review.id, review_id)
      where id = v_prev.id;
      perform public.tkp_recalc_freeze_version(
        p_lead_id, v_review, v_protocol, v_prev.version_no
      );
      perform public.tkp_recalc_snapshot_departments(v_prev.id, v_review);
    elsif v_review.id is not null
      and not public.tkp_recalc_record_frozen(v_review.entity_id, v_review.field_values)
    then
      perform public.tkp_recalc_freeze_version(
        p_lead_id, v_review, v_protocol, v_prev.version_no
      );
    end if;
    v_version_no := v_prev.version_no + 1;
  end if;

  v_cancel := public.tkp_recalc_cancel_cycle_tasks(
    p_lead_id, v_review.id, v_protocol.id
  );

  perform public.tkp_recalc_patch_record(
    p_lead_id,
    jsonb_strip_nulls(jsonb_build_object(
      v_cfg ->> 'leadStageFieldId', v_cfg ->> 'recalcStageOptionId',
      v_cfg ->> 'recalcReasonFieldId', v_reason,
      v_cfg ->> 'recalcCommentFieldId', nullif(v_comment, ''),
      v_cfg ->> 'recalcStartedAtFieldId', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      v_cfg ->> 'recalcVersionFieldId', v_version_no::text,
      v_cfg ->> 'protocolVersionFieldId', v_version_no::text
    ))
  );

  v_version_id := 'tkp-recalc-ver-' || replace(gen_random_uuid()::text, '-', '');
  insert into public.tkp_calc_versions (
    id, lead_id, version_no, status, reason, comment, started_by
  ) values (
    v_version_id,
    p_lead_id,
    v_version_no,
    'in_progress',
    v_reason,
    v_comment,
    public.tkp_recalc_current_user_id()
  );

  perform public.tkp_recalc_add_event(
    v_version_id,
    p_lead_id,
    'start',
    jsonb_build_object(
      'reason', v_reason,
      'comment', v_comment,
      'annulledTaskIds', v_cancel -> 'annulledTaskIds',
      'releasedTaskIds', v_cancel -> 'releasedTaskIds'
    )
  );

  v_chief := public.tkp_recalc_lead_chief_id(p_lead_id);
  v_task_id := public.tkp_recalc_spawn_named_task(
    'Лид · автоматизация',
    'Назначить ГИПа на пересчет',
    v_cfg ->> 'leadEntityId',
    p_lead_id,
    v_chief,
    'Назначить ГИПа на пересчет',
    'Версия расчета: ' || v_version_no::text
      || E'\nПредыдущая версия: ' || (v_version_no - 1)::text
      || E'\nПричина: ' || v_reason
      || case when v_comment = '' then '' else E'\nКомментарий: ' || v_comment end
      || E'\nЗапуск: ' || to_char(now() at time zone 'utc', 'DD.MM.YYYY HH24:MI')
      || E'\nОткройте задание, чтобы увидеть прошлый протокол, разбор ТКП и расчеты отделов.'
  );

  return jsonb_build_object(
    'leadId', p_lead_id,
    'versionId', v_version_id,
    'versionNo', v_version_no,
    'frozenVersionNo', v_version_no - 1,
    'chiefTaskId', v_task_id,
    'cancel', v_cancel
  );
end;
$$;

create or replace function public.tkp_recalc_assign_gip(
  p_lead_id text,
  p_gip_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead public.entity_records;
  v_open public.tkp_calc_versions;
  v_prev public.tkp_calc_versions;
  v_prev_proto public.entity_records;
  v_new_id text;
  v_values jsonb;
  v_gip text := btrim(coalesce(p_gip_user_id, ''));
  v_chief text;
  v_user text := public.tkp_recalc_current_user_id();
  v_task_id text;
  v_name text;
begin
  if v_gip = '' then
    raise exception 'Укажите ГИПа';
  end if;
  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId'
  for update;
  if v_lead.id is null then
    raise exception 'Лид не найден';
  end if;
  v_chief := public.tkp_recalc_lead_chief_id(p_lead_id);
  if not public.tkp_recalc_is_admin()
    and v_user is distinct from v_chief
  then
    raise exception 'Назначить ГИПа может главный инженер';
  end if;

  v_open := public.tkp_recalc_open_version(p_lead_id);
  if v_open.id is null then
    raise exception 'Нет открытого пересчета';
  end if;
  if v_open.protocol_id is not null then
    return jsonb_build_object(
      'leadId', p_lead_id,
      'versionId', v_open.id,
      'versionNo', v_open.version_no,
      'protocolId', v_open.protocol_id,
      'reused', true
    );
  end if;

  select * into v_prev
  from public.tkp_calc_versions
  where lead_id = p_lead_id
    and version_no = v_open.version_no - 1
  limit 1;
  if v_prev.protocol_id is not null then
    select * into v_prev_proto
    from public.entity_records
    where id = v_prev.protocol_id;
  end if;
  if v_prev_proto.id is null then
    v_prev_proto := public.tkp_recalc_find_protocol(p_lead_id);
  end if;

  perform public.tkp_recalc_patch_record(
    p_lead_id,
    jsonb_strip_nulls(jsonb_build_object(
      v_cfg ->> 'leadGipFieldId', v_gip,
      v_cfg ->> 'leadGipAssignDateFieldId',
        to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ))
  );

  v_values := coalesce(v_prev_proto.field_values, '{}'::jsonb);
  v_values := v_values
    - coalesce(v_cfg ->> 'protocolTkpFieldId', '')
    || jsonb_strip_nulls(jsonb_build_object(
      v_cfg ->> 'protocolLeadFieldId', p_lead_id,
      v_cfg ->> 'protocolVersionNoFieldId', v_open.version_no::text,
      v_cfg ->> 'protocolFrozenFieldId', 'false',
      v_cfg ->> 'protocolNameFieldId',
        coalesce(
          nullif(v_values ->> (v_cfg ->> 'protocolNameFieldId'), ''),
          'Протокол запуска'
        ) || ' — версия ' || v_open.version_no::text
    ));

  v_new_id := 'record-' || gen_random_uuid()::text;
  perform set_config('tkp_recalc.bypass_freeze', '1', true);
  insert into public.entity_records (id, entity_id, field_values)
  values (v_new_id, v_cfg ->> 'protocolEntityId', v_values);

  update public.tkp_calc_versions
  set protocol_id = v_new_id,
      gip_user_id = v_gip,
      updated_at = now()
  where id = v_open.id;

  perform public.tkp_recalc_add_event(
    v_open.id,
    p_lead_id,
    'assign_gip',
    jsonb_build_object(
      'gipUserId', v_gip,
      'protocolId', v_new_id,
      'previousProtocolId', v_prev_proto.id
    )
  );

  v_name := 'Заполнить протокол запуска проекта — версия ' || v_open.version_no::text;
  v_task_id := public.tkp_recalc_spawn_named_task(
    'Лид · автоматизация',
    'Заполнить протокол запуска проекта — версия',
    v_cfg ->> 'protocolEntityId',
    v_new_id,
    v_gip,
    v_name,
    'Заполните протокол версии ' || v_open.version_no::text
      || '. Предыдущий протокол доступен только для чтения.'
  );
  if v_task_id is null then
    v_task_id := public.tkp_recalc_spawn_named_task(
      'Лид · автоматизация',
      'Ознакомиться с ТЗ и заполнить шаблон запуска проекта',
      v_cfg ->> 'protocolEntityId',
      v_new_id,
      v_gip,
      v_name,
      'Заполните протокол версии ' || v_open.version_no::text
    );
  end if;

  if v_task_id is not null then
    perform public.tkp_recalc_add_event(
      v_open.id,
      p_lead_id,
      'spawn_task',
      jsonb_build_object('taskId', v_task_id, 'name', v_name)
    );
  end if;

  return jsonb_build_object(
    'leadId', p_lead_id,
    'versionId', v_open.id,
    'versionNo', v_open.version_no,
    'protocolId', v_new_id,
    'gipUserId', v_gip,
    'taskId', v_task_id
  );
end;
$$;

do $$
begin
  if to_regclass('public.automation_tasks') is null
    or to_regclass('public.tkp_calc_versions') is null
  then
    return;
  end if;

  update public.automation_tasks t
  set status = 'pending',
      updated_at = now()
  from public.tkp_calc_versions v
  where v.status = 'in_progress'
    and t.record_id = v.review_id
    and t.status = 'cancelled'
    and public.tkp_recalc_is_dedicated_selection_task(t.name)
    and coalesce(t.description, '') like 'Выберите отделы заново.%'
    and not exists (
      select 1
      from public.tkp_calc_version_departments d
      where d.version_id = v.id
    );
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.tkp_recalc_map_user_id(text)',
    'public.tkp_recalc_lead_chief_id(text)',
    'public.tkp_recalc_is_dedicated_selection_task(text)',
    'public.tkp_recalc_can_view_history(text)',
    'public.tkp_recalc_start(text, text, text)',
    'public.tkp_recalc_assign_gip(text, text)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end;
$$;
