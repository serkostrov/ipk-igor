-- Назначение ГИПа на пересчет и копия протокола новой версии.

create or replace function public.tkp_recalc_open_version(p_lead_id text)
returns public.tkp_calc_versions
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row public.tkp_calc_versions;
begin
  select * into v_row
  from public.tkp_calc_versions
  where lead_id = p_lead_id
    and status = 'in_progress'
  order by version_no desc
  limit 1;
  return v_row;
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
  v_chief := (public.tkp_recalc_ids(
    v_lead.field_values ->> (v_cfg ->> 'leadChiefFieldId')
  ))[1];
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
  -- Шаблон ищется по префиксу имени, если точного совпадения нет.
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

grant execute on function public.tkp_recalc_assign_gip(text, text) to authenticated;
