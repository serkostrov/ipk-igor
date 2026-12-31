-- Доводка повторного расчёта ТКП под ТЗ: руководители отделов,
-- комментарии протокола, права шагов и истории, запрет удаления версий.

create or replace function public.tkp_recalc_heads_filled(p_groups text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_dept_id text;
  v_head text;
begin
  foreach v_dept_id in array public.tkp_recalc_department_ids(p_groups)
  loop
    select (public.tkp_recalc_ids(
      d.field_values ->> (v_cfg ->> 'departmentHeadFieldId')
    ))[1]
    into v_head
    from public.entity_records d
    where d.id = v_dept_id;
    if v_head is null or btrim(v_head) = '' then
      return false;
    end if;
  end loop;
  return public.tkp_recalc_groups_filled(p_groups);
end;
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
  v_chief := (public.tkp_recalc_ids(
    v_lead.field_values ->> (v_cfg ->> 'leadChiefFieldId')
  ))[1];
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

create or replace function public.tkp_recalc_assert_gip_or_admin(p_lead_id text)
returns void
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
  v_open public.tkp_calc_versions;
begin
  if public.tkp_recalc_is_admin() then
    return;
  end if;
  select * into v_lead
  from public.entity_records
  where id = p_lead_id
    and entity_id = v_cfg ->> 'leadEntityId';
  v_open := public.tkp_recalc_open_version(p_lead_id);
  v_gip := coalesce(
    v_open.gip_user_id,
    (public.tkp_recalc_ids(
      v_lead.field_values ->> (v_cfg ->> 'leadGipFieldId')
    ))[1]
  );
  if v_user is null or v_gip is null or v_user is distinct from v_gip then
    raise exception 'Действие доступно ГИПу или администратору';
  end if;
end;
$$;

do $$
declare
  v_proto text := public.tkp_recalc_entity_id(array['Протокол запуска']);
begin
  if v_proto is not null then
    perform public.tkp_recalc_ensure_field(
      v_proto,
      'Комментарий к исходным данным',
      'textarea'
    );
    perform public.tkp_recalc_ensure_field(
      v_proto,
      'Комментарий к изменениям протокола',
      'textarea'
    );
  end if;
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

  v_chief := (public.tkp_recalc_ids(
    v_lead.field_values ->> (v_cfg ->> 'leadChiefFieldId')
  ))[1];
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

create or replace function public.tkp_recalc_create_review(p_lead_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
  v_review_id text;
begin
  perform public.tkp_recalc_assert_gip_or_admin(p_lead_id);
  v_result := public.tkp_recalc_create_review_base(p_lead_id);
  v_review_id := v_result ->> 'reviewId';
  if v_review_id is not null then
    perform public.tkp_recalc_cancel_standard_recalc_tasks(v_review_id);
  end if;
  return v_result;
end;
$$;

do $$
begin
  if to_regprocedure('public.tkp_recalc_commit_departments_base(text)') is null
    and to_regprocedure('public.tkp_recalc_commit_departments(text)') is not null
  then
    alter function public.tkp_recalc_commit_departments(text)
      rename to tkp_recalc_commit_departments_base;
  end if;
end;
$$;

create or replace function public.tkp_recalc_commit_departments(p_review_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cfg jsonb := public.tkp_recalc_config();
  v_lead_id text;
begin
  select (public.tkp_recalc_ids(
    r.field_values ->> (v_cfg ->> 'tkpLeadFieldId')
  ))[1]
  into v_lead_id
  from public.entity_records r
  where r.id = p_review_id;
  perform public.tkp_recalc_assert_gip_or_admin(v_lead_id);
  return public.tkp_recalc_commit_departments_base(p_review_id);
end;
$$;

do $$
begin
  if to_regprocedure('public.tkp_recalc_history_base(text)') is null
    and to_regprocedure('public.tkp_recalc_history(text)') is not null
  then
    alter function public.tkp_recalc_history(text)
      rename to tkp_recalc_history_base;
  end if;
end;
$$;

create or replace function public.tkp_recalc_history(p_lead_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.tkp_recalc_can_view_history(p_lead_id) then
    raise exception 'Недостаточно прав для просмотра истории расчетов';
  end if;
  return public.tkp_recalc_history_base(p_lead_id);
end;
$$;

create or replace function public.tkp_recalc_task_status_label(
  p_status text,
  p_description text
)
returns text
language plpgsql
immutable
as $$
declare
  v_text text := coalesce(p_description, '');
begin
  if p_status = 'cancelled' and v_text like '%Исключено из новой версии%' then
    return 'Исключено из новой версии';
  end if;
  if p_status = 'cancelled' and v_text like '%Аннулировано в связи с пересчетом%' then
    return 'Аннулировано в связи с пересчетом';
  end if;
  if p_status = 'cancelled' and v_text like '%Снято с текущего цикла%' then
    return 'Снято с текущего цикла';
  end if;
  if p_status = 'completed' then
    return 'Выполнено';
  end if;
  if p_status = 'returned' then
    return 'В работе';
  end if;
  if p_status = 'pending' then
    return 'Не начато';
  end if;
  if p_status = 'cancelled' then
    return 'Отменена';
  end if;
  return coalesce(p_status, '—');
end;
$$;

create or replace function public.tkp_recalc_guard_frozen_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('tkp_recalc.bypass_freeze', true) = '1' then
    if TG_OP = 'DELETE' then
      return OLD;
    end if;
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    if public.tkp_recalc_record_frozen(OLD.entity_id, OLD.field_values) then
      raise exception 'Зафиксированную версию расчёта ТКП нельзя удалить';
    end if;
    return OLD;
  end if;

  if public.tkp_recalc_record_frozen(NEW.entity_id, OLD.field_values) then
    raise exception 'Зафиксированную версию расчёта ТКП нельзя изменить';
  end if;

  return NEW;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.tkp_recalc_heads_filled(text)',
    'public.tkp_recalc_can_view_history(text)',
    'public.tkp_recalc_assert_gip_or_admin(text)',
    'public.tkp_recalc_start(text, text, text)',
    'public.tkp_recalc_create_review(text)',
    'public.tkp_recalc_commit_departments(text)',
    'public.tkp_recalc_history(text)'
  ] loop
    execute format('revoke all on function %s from public', v_fn);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', v_fn);
    end if;
  end loop;
end;
$$;
