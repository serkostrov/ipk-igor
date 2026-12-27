-- Связанный лид получает поля основного лида и сразу задание на принятие решения.
-- Менеджер — менеджер основного лида, заказчик — юрлицо основного лида,
-- ГИП совпадает с главным инженером связанного лида.
-- Заполнение обязательных полей для связанного лида не выпускается.

CREATE OR REPLACE FUNCTION public.related_leads_sync(p_tkp_record_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cfg jsonb := public.related_leads_config();
  v_tkp_entity text := public.related_leads_entity_id(array['Разбор ТКП', 'Разборы ТКП']);
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_dept_entity text := public.related_leads_entity_id(array['Отдел', 'Отделы']);
  v_tkp public.entity_records%rowtype;
  v_lead public.entity_records%rowtype;
  v_groups jsonb;
  v_lead_link jsonb;
  v_parent_legal text;
  v_dept_ids text[];
  v_dept_id text;
  v_dept_name text;
  v_row jsonb;
  v_legal_id text;
  v_groups_by_legal jsonb := '{}'::jsonb;
  v_legal_key text;
  v_bucket jsonb;
  v_child_id text;
  v_child public.entity_records%rowtype;
  v_created boolean;
  v_funnel_id text;
  v_gi text;
  v_short text;
  v_parent_name text;
  v_title text;
  v_cp_id text;
  v_contact_id text;
  v_manager_name text;
  v_author_name text;
  v_desired jsonb;
  v_last jsonb;
  v_patch jsonb;
  v_field_id text;
  v_current text;
  v_prev text;
  v_next text;
  v_sync_ids text[];
  v_stage jsonb;
  v_draft text;
  v_decision text;
  v_stage_now text;
  v_has_tasks boolean;
  v_error text;
  v_result jsonb := '[]'::jsonb;
  v_legal_row jsonb;
  v_dept_row jsonb;
  v_ipk_legal text := nullif(v_cfg ->> 'ipkLegalEntityId', '');
  v_ipk_funnel text := nullif(v_cfg ->> 'ipkForeignFunnelId', '');
  v_name_field jsonb;
  v_funnel_field jsonb;
  v_manager_field jsonb;
  v_cp_field jsonb;
  v_contact_field jsonb;
  v_deadline_field jsonb;
  v_start_field jsonb;
  v_issue_field jsonb;
  v_comment_field jsonb;
  v_gip_comment_field jsonb;
  v_category_field jsonb;
  v_stage_dept_field jsonb;
  v_directions_field jsonb;
  v_parent_field jsonb;
  v_gip_field jsonb;
  v_watchers_field jsonb;
  v_parent_manager text;
  v_status_field jsonb;
  v_published int;
  v_always_ids text[];
  v_dept_ids_for_legal text[];
  v_protocol text;
begin
  if auth.uid() is null then
    raise exception 'Недостаточно прав для синхронизации связанных лидов';
  end if;
  if current_setting('related_leads.syncing', true) = '1' then
    return '[]'::jsonb;
  end if;
  perform set_config('related_leads.syncing', '1', true);

  if v_tkp_entity is null or v_lead_entity is null then
    return jsonb_build_array(jsonb_build_object('error', 'Не найдены сущности лида или разбора ТКП'));
  end if;

  select * into v_tkp
  from public.entity_records
  where id = p_tkp_record_id and entity_id = v_tkp_entity;
  if not found then
    raise exception 'Разбор ТКП не найден';
  end if;

  v_groups := public.related_leads_field(v_tkp_entity, 'Стадия/отделы', 'relationGroups');
  v_lead_link := public.related_leads_field(v_tkp_entity, 'Лид', 'relation');
  if v_groups is null or v_lead_link is null then
    return jsonb_build_array(jsonb_build_object('error', 'На разборе ТКП нет поля отделов или лида'));
  end if;

  select * into v_lead
  from public.entity_records
  where id = (public.er_relation_ids(v_tkp.field_values ->> (v_lead_link ->> 'id')))[1]
    and entity_id = v_lead_entity;
  if not found then
    return '[]'::jsonb;
  end if;

  -- Связанный лид сам ведёт свой цикл и не порождает следующий уровень.
  v_parent_field := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  if v_parent_field is not null
     and coalesce((public.er_relation_ids(v_lead.field_values ->> (v_parent_field ->> 'id')))[1], '') <> '' then
    return '[]'::jsonb;
  end if;

  v_parent_legal := public.related_leads_lead_legal_id(v_lead);
  v_dept_ids := public.automation_relation_groups_leaf_ids(
    v_tkp.field_values ->> (v_groups ->> 'id')
  );

  foreach v_dept_id in array coalesce(v_dept_ids, array[]::text[])
  loop
    select d.field_values ->> (public.related_leads_name_field(v_dept_entity) ->> 'id')
      into v_dept_name
    from public.entity_records d
    where d.id = v_dept_id and d.entity_id = v_dept_entity;
    if public.related_leads_norm(v_dept_name) = 'гип' then
      continue;
    end if;

    v_row := null;
    select value into v_row
    from jsonb_array_elements(coalesce(v_cfg -> 'departments', '[]'::jsonb))
    where value ->> 'departmentId' = v_dept_id
    limit 1;
    if v_row is null then
      continue;
    end if;
    v_legal_id := nullif(v_row ->> 'legalEntityId', '');
    if v_legal_id is null or v_legal_id = v_parent_legal then
      continue;
    end if;

    v_bucket := coalesce(v_groups_by_legal -> v_legal_id, jsonb_build_object(
      'departmentIds', '[]'::jsonb,
      'funnelId', '',
      'chiefEngineerUserId', '',
      'shortName', ''
    ));
    v_bucket := jsonb_set(
      v_bucket,
      '{departmentIds}',
      coalesce(v_bucket -> 'departmentIds', '[]'::jsonb) || jsonb_build_array(v_dept_id)
    );
    if coalesce(v_bucket ->> 'funnelId', '') = '' then
      v_bucket := jsonb_set(v_bucket, '{funnelId}', to_jsonb(coalesce(v_row ->> 'funnelId', '')));
    end if;
    if coalesce(v_bucket ->> 'chiefEngineerUserId', '') = '' then
      v_bucket := jsonb_set(
        v_bucket,
        '{chiefEngineerUserId}',
        to_jsonb(coalesce(v_row ->> 'chiefEngineerUserId', ''))
      );
    end if;
    if coalesce(v_bucket ->> 'shortName', '') = '' then
      v_bucket := jsonb_set(v_bucket, '{shortName}', to_jsonb(coalesce(v_row ->> 'shortName', v_dept_name, '')));
    end if;
    v_groups_by_legal := jsonb_set(v_groups_by_legal, array[v_legal_id], v_bucket, true);
  end loop;

  v_name_field := public.related_leads_name_field(v_lead_entity);
  v_funnel_field := public.related_leads_field(v_lead_entity, 'Воронка', 'relation');
  v_manager_field := public.related_leads_field(v_lead_entity, 'Менеджер', 'relation');
  v_cp_field := public.related_leads_field(v_lead_entity, 'Контрагент', 'relation');
  v_contact_field := public.related_leads_field(v_lead_entity, 'Контакт', 'relation');
  v_deadline_field := public.related_leads_field(v_lead_entity, 'Желаемый срок предоставления ТКП заказчику', 'datetime');
  v_start_field := public.related_leads_field(v_lead_entity, 'Дата старта проекта', 'datetime');
  v_issue_field := public.related_leads_field(v_lead_entity, 'Срок выдачи документации', 'datetime');
  v_comment_field := public.related_leads_field(v_lead_entity, 'Комментарий менеджера', 'textarea');
  v_gip_comment_field := public.related_leads_field(v_lead_entity, 'Комментарий ГИПу', 'textarea');
  v_category_field := public.related_leads_field(v_lead_entity, 'Категория запроса', 'list');
  v_stage_dept_field := public.related_leads_field(v_lead_entity, 'Стадия/отделы', 'relationGroups');
  v_directions_field := public.related_leads_field(v_lead_entity, 'Направления связанного лида', 'relation');
  v_gip_field := public.related_leads_field(v_lead_entity, 'ГИП', 'relation');
  v_watchers_field := public.related_leads_field(v_lead_entity, 'Наблюдатели', 'relation');
  v_stage := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_draft := public.related_leads_option_id(v_stage, 'Черновик');
  v_decision := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_parent_name := coalesce(v_lead.field_values ->> (v_name_field ->> 'id'), 'Лид');
  v_protocol := public.related_leads_protocol_note(v_lead.id);

  select coalesce(array_agg(value), array[]::text[])
    into v_sync_ids
  from jsonb_array_elements_text(coalesce(v_cfg -> 'syncFieldIds', '[]'::jsonb));

  v_always_ids := array_remove(array[
    v_parent_field ->> 'id',
    v_manager_field ->> 'id',
    v_cp_field ->> 'id',
    v_contact_field ->> 'id',
    v_gip_field ->> 'id'
  ], null);

  for v_legal_key, v_bucket in
    select key, value from jsonb_each(v_groups_by_legal)
  loop
    v_created := false;
    v_error := null;
    v_child_id := null;
    begin
      select l.child_lead_id, l.last_synced
        into v_child_id, v_last
      from public.related_lead_links l
      where l.parent_lead_id = v_lead.id
        and l.legal_entity_id = v_legal_key;

      if v_child_id is not null then
        select * into v_child from public.entity_records where id = v_child_id;
        if not found then
          v_child_id := null;
        end if;
      end if;

      if v_child_id is null and v_parent_field is not null then
        select r.id into v_child_id
        from public.entity_records r
        join public.related_lead_links l
          on l.child_lead_id = r.id
        where l.parent_lead_id = v_lead.id
          and l.legal_entity_id = v_legal_key
        limit 1;
      end if;

      v_funnel_id := nullif(v_bucket ->> 'funnelId', '');
      v_gi := nullif(v_bucket ->> 'chiefEngineerUserId', '');
      v_short := coalesce(nullif(v_bucket ->> 'shortName', ''), 'Лид');

      select value into v_legal_row
      from jsonb_array_elements(coalesce(v_cfg -> 'legalEntities', '[]'::jsonb))
      where value ->> 'legalEntityId' = v_legal_key
      limit 1;
      if v_funnel_id is null then
        v_funnel_id := nullif(v_legal_row ->> 'defaultFunnelId', '');
      end if;
      if v_ipk_legal is not null
         and v_legal_key = v_ipk_legal
         and v_parent_legal is distinct from v_ipk_legal
         and v_ipk_funnel is not null then
        v_funnel_id := v_ipk_funnel;
      end if;

      -- Контрагент связанного лида — юрлицо основного лида как внутренний заказчик.
      v_cp_id := null;
      select nullif(value ->> 'counterpartyId', '') into v_cp_id
      from jsonb_array_elements(coalesce(v_cfg -> 'legalEntities', '[]'::jsonb))
      where value ->> 'legalEntityId' = v_parent_legal
      limit 1;

      -- Менеджер связанного лида — менеджер основного лида.
      -- Контакт — контакт с ФИО этого менеджера у внутреннего заказчика.
      -- Если такого контакта нет, поле остаётся пустым и на карточке скрыто.
      v_parent_manager := null;
      if v_manager_field is not null then
        v_parent_manager := (public.er_relation_ids(v_lead.field_values ->> (v_manager_field ->> 'id')))[1];
      end if;
      v_manager_name := public.related_leads_user_name(v_parent_manager);
      v_contact_id := public.related_leads_find_contact(v_cp_id, v_manager_name);

      if v_funnel_id is null then
        raise exception 'В настройках связанных лидов не задана воронка для юрлица';
      end if;
      if v_gi is null then
        raise exception 'В настройках связанных лидов не задан главный инженер';
      end if;

      select coalesce(array_agg(value), array[]::text[])
        into v_dept_ids_for_legal
      from jsonb_array_elements_text(coalesce(v_bucket -> 'departmentIds', '[]'::jsonb));

      v_title := v_short || '_' || v_parent_name;
      v_desired := jsonb_build_object();
      if v_name_field is not null then
        v_desired := v_desired || jsonb_build_object(v_name_field ->> 'id', v_title);
      end if;
      if v_funnel_field is not null then
        v_desired := v_desired || jsonb_build_object(v_funnel_field ->> 'id', v_funnel_id);
      end if;
      if v_manager_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_manager_field ->> 'id',
          coalesce(v_parent_manager, '')
        );
      end if;
      if v_cp_field is not null then
        v_desired := v_desired || jsonb_build_object(v_cp_field ->> 'id', coalesce(v_cp_id, ''));
      end if;
      if v_contact_field is not null then
        v_desired := v_desired || jsonb_build_object(v_contact_field ->> 'id', coalesce(v_contact_id, ''));
      end if;
      if v_gip_field is not null then
        -- ГИ связанного лида и есть его ГИП: выбирать ГИПа отдельно не нужно.
        v_desired := v_desired || jsonb_build_object(v_gip_field ->> 'id', v_gi);
      end if;
      if v_watchers_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_watchers_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_watchers_field ->> 'id'), '')
        );
      end if;
      if v_deadline_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_deadline_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_deadline_field ->> 'id'), '')
        );
      end if;
      if v_start_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_start_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_start_field ->> 'id'), '')
        );
      end if;
      if v_issue_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_issue_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_issue_field ->> 'id'), '')
        );
      end if;
      if v_comment_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_comment_field ->> 'id',
          coalesce(
            nullif(v_lead.field_values ->> (v_comment_field ->> 'id'), ''),
            v_protocol,
            ''
          )
        );
        if coalesce(v_desired ->> (v_comment_field ->> 'id'), '') = '' and v_protocol <> '' then
          v_desired := jsonb_set(v_desired, array[v_comment_field ->> 'id'], to_jsonb(v_protocol));
        elsif v_protocol <> ''
          and position(v_protocol in coalesce(v_desired ->> (v_comment_field ->> 'id'), '')) = 0
          and coalesce(v_lead.field_values ->> (v_comment_field ->> 'id'), '') = '' then
          v_desired := jsonb_set(v_desired, array[v_comment_field ->> 'id'], to_jsonb(v_protocol));
        end if;
      end if;
      if v_gip_comment_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_gip_comment_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_gip_comment_field ->> 'id'), '')
        );
      end if;
      if v_category_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_category_field ->> 'id',
          coalesce(v_lead.field_values ->> (v_category_field ->> 'id'), '')
        );
      end if;
      if v_stage_dept_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_stage_dept_field ->> 'id',
          public.related_leads_filter_groups(
            v_tkp.field_values ->> (v_groups ->> 'id'),
            v_dept_ids_for_legal
          )
        );
      end if;
      if v_directions_field is not null then
        v_desired := v_desired || jsonb_build_object(
          v_directions_field ->> 'id',
          array_to_string(v_dept_ids_for_legal, ',')
        );
      end if;
      if v_parent_field is not null then
        v_desired := v_desired || jsonb_build_object(v_parent_field ->> 'id', v_lead.id);
      end if;

      if v_child_id is null then
        v_child_id := 'record-' || gen_random_uuid()::text;
        v_published := coalesce(
          (select published_version from public.entities where id = v_lead_entity),
          1
        );
        insert into public.entity_records (
          id, entity_id, field_values, schema_version, created_by, auth_user_id
        ) values (
          v_child_id,
          v_lead_entity,
          v_desired || jsonb_build_object(
            coalesce(v_stage ->> 'id', 'stage'),
            coalesce(v_draft, '')
          ),
          v_published,
          v_lead.created_by,
          v_lead.auth_user_id
        );
        v_created := true;
        v_last := '{}'::jsonb;
      else
        select * into v_child from public.entity_records where id = v_child_id;
        v_patch := '{}'::jsonb;
        for v_field_id, v_next in select key, value from jsonb_each_text(v_desired)
        loop
          if cardinality(v_sync_ids) > 0
             and not (v_field_id = any (v_sync_ids))
             and not (v_field_id = any (v_always_ids)) then
            continue;
          end if;
          v_current := coalesce(v_child.field_values ->> v_field_id, '');
          v_prev := coalesce(v_last ->> v_field_id, '');
          if v_current = '' or v_current = v_prev or v_created then
            v_patch := v_patch || jsonb_build_object(v_field_id, coalesce(v_next, ''));
          end if;
        end loop;
        if v_patch <> '{}'::jsonb then
          update public.entity_records
          set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
              updated_at = now()
          where id = v_child_id;
        end if;
      end if;

      select * into v_child from public.entity_records where id = v_child_id;
      v_stage_now := coalesce(v_child.field_values ->> (v_stage ->> 'id'), '');
      select exists (
        select 1 from public.automation_tasks t where t.record_id = v_child_id
      ) into v_has_tasks;

      if v_decision is not null
         and (v_stage_now = '' or v_stage_now = v_draft or not v_has_tasks) then
        if v_stage_now = v_decision and not v_has_tasks and v_draft is not null then
          update public.entity_records
          set field_values = field_values || jsonb_build_object(v_stage ->> 'id', v_draft),
              updated_at = now()
          where id = v_child_id;
        end if;
        update public.entity_records
        set field_values = field_values || jsonb_build_object(v_stage ->> 'id', v_decision),
            updated_at = now()
        where id = v_child_id;
      end if;

      perform public.related_leads_write_child_status(v_child_id, 'Создан', '');

      insert into public.related_lead_links (
        parent_lead_id, legal_entity_id, child_lead_id, status, error, last_synced, updated_at
      ) values (
        v_lead.id, v_legal_key, v_child_id, 'created', null, v_desired, now()
      )
      on conflict (parent_lead_id, legal_entity_id) do update
        set child_lead_id = excluded.child_lead_id,
            status = 'created',
            error = null,
            last_synced = excluded.last_synced,
            updated_at = now();

      v_result := v_result || jsonb_build_array(jsonb_build_object(
        'parentLeadId', v_lead.id,
        'legalEntityId', v_legal_key,
        'childLeadId', v_child_id,
        'created', v_created,
        'status', 'created',
        'error', null
      ));
    exception when others then
      v_error := SQLERRM;
      if v_child_id is not null then
        perform public.related_leads_write_child_status(v_child_id, 'Ошибка', v_error);
      end if;
      insert into public.related_lead_links (
        parent_lead_id, legal_entity_id, child_lead_id, status, error, last_synced, updated_at
      ) values (
        v_lead.id, v_legal_key, v_child_id, 'error', v_error, coalesce(v_last, '{}'::jsonb), now()
      )
      on conflict (parent_lead_id, legal_entity_id) do update
        set child_lead_id = coalesce(excluded.child_lead_id, public.related_lead_links.child_lead_id),
            status = 'error',
            error = excluded.error,
            updated_at = now();
      v_result := v_result || jsonb_build_array(jsonb_build_object(
        'parentLeadId', v_lead.id,
        'legalEntityId', v_legal_key,
        'childLeadId', v_child_id,
        'created', false,
        'status', 'error',
        'error', v_error
      ));
    end;
  end loop;

  return v_result;
end;
$function$;


-- Задание «Заполнить обязательные поля» нужно только основному лиду.
-- У связанного лида поля уже приходят из основного, сразу выпускается принятие решения.
do $fill_condition$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent jsonb := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_rule jsonb;
begin
  if v_parent is null then
    return;
  end if;
  v_rule := jsonb_build_object(
    'kind', 'rule',
    'id', 'ac-related-lead-skip-fill',
    'fieldId', v_parent ->> 'id',
    'operator', 'empty'
  );
  update public.automation_task_templates t
  set launch_conditions = jsonb_build_object(
        'version', 1,
        'match', 'all',
        'rules', jsonb_build_array(v_rule)
      ),
      updated_at = now()
  where public.related_leads_norm(t.name) = public.related_leads_norm('Заполнить обязательные поля в лиде')
    and exists (
      select 1
      from public.automation_scenarios s
      join public.automation_processes p on p.id = s.process_id
      where s.id = t.scenario_id
        and p.entity_id = v_lead_entity
    )
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(t.launch_conditions -> 'rules', '[]'::jsonb)) r
      where r ->> 'id' = 'ac-related-lead-skip-fill'
    );
end;
$fill_condition$;

-- Контакт связанного лида скрыт: на карточке остаётся менеджер основного лида.
do $hide_contact$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent jsonb := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_def jsonb;
  v_fields jsonb := '[]'::jsonb;
  v_field jsonb;
  v_changed boolean := false;
  v_next int;
  v_condition jsonb;
begin
  if v_lead_entity is null or v_parent is null then
    return;
  end if;
  v_condition := jsonb_build_object(
    'id', 'cond-related-lead-contact-empty-parent',
    'fieldId', v_parent ->> 'id',
    'operator', 'empty'
  );

  select definition into v_def
  from public.entities
  where id = v_lead_entity
  for update;
  if v_def is null then
    return;
  end if;

  for v_field in
    select value
    from jsonb_array_elements(coalesce(v_def -> 'fields', '[]'::jsonb))
  loop
    if public.related_leads_norm(v_field ->> 'name') in ('контакт', 'контакт (тех)')
       and not exists (
         select 1
         from jsonb_array_elements(coalesce(v_field -> 'visibilityConditions', '[]'::jsonb)) c
         where c ->> 'id' = 'cond-related-lead-contact-empty-parent'
       ) then
      v_field := jsonb_set(
        v_field,
        '{visibilityConditions}',
        coalesce(v_field -> 'visibilityConditions', '[]'::jsonb) || jsonb_build_array(v_condition),
        true
      );
      v_changed := true;
    end if;
    v_fields := v_fields || jsonb_build_array(v_field);
  end loop;

  if not v_changed then
    return;
  end if;

  v_def := jsonb_set(v_def, '{fields}', v_fields, true);
  v_next := coalesce(
    (select published_version from public.entities where id = v_lead_entity),
    1
  ) + 1;
  update public.entities
  set definition = v_def,
      published_version = v_next,
      updated_at = now()
  where id = v_lead_entity;
  insert into public.entity_schema_versions (entity_id, version, definition, message)
  values (
    v_lead_entity,
    v_next,
    v_def,
    'Контакт связанного лида скрыт, менеджер берётся из основного лида'
  )
  on conflict (entity_id, version) do nothing;
end;
$hide_contact$;

-- ГИП и наблюдатели связанного лида тоже приходят из правил связанного лида.
do $sync_settings$
declare
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_cfg jsonb := public.related_leads_config();
  v_sync jsonb := coalesce(v_cfg -> 'syncFieldIds', '[]'::jsonb);
  v_owned jsonb := coalesce(v_cfg -> 'ownedFieldIds', '[]'::jsonb);
  v_field jsonb;
  v_id text;
begin
  if v_lead_entity is null or v_cfg = '{}'::jsonb then
    return;
  end if;
  for v_field in
    select f
    from public.entities e,
      jsonb_array_elements(coalesce(e.definition -> 'fields', '[]'::jsonb)) f
    where e.id = v_lead_entity
      and public.related_leads_norm(f ->> 'name') in ('гип', 'наблюдатели', 'менеджер', 'контрагент', 'контакт')
  loop
    v_id := v_field ->> 'id';
    if v_id is null then
      continue;
    end if;
    if not (v_sync @> jsonb_build_array(v_id)) then
      v_sync := v_sync || jsonb_build_array(v_id);
    end if;
    select coalesce(jsonb_agg(value), '[]'::jsonb)
      into v_owned
    from jsonb_array_elements_text(v_owned) as t(value)
    where t.value <> v_id;
  end loop;

  update public.app_documents
  set value = jsonb_set(
        jsonb_set(value, '{syncFieldIds}', v_sync, true),
        '{ownedFieldIds}', v_owned, true
      ),
      updated_at = now()
  where key = 'related_leads_settings';
end;
$sync_settings$;

-- Уже созданные связанные лиды: поля из основного, ГИП = ГИ, вместо заполнения — принятие решения.
do $backfill$
declare
  v_cfg jsonb := public.related_leads_config();
  v_lead_entity text := public.related_leads_entity_id(array['Лид', 'Лиды']);
  v_parent_field jsonb := public.related_leads_field(v_lead_entity, 'Основной лид', 'relation');
  v_manager_field jsonb := public.related_leads_field(v_lead_entity, 'Менеджер', 'relation');
  v_cp_field jsonb := public.related_leads_field(v_lead_entity, 'Контрагент', 'relation');
  v_contact_field jsonb := public.related_leads_field(v_lead_entity, 'Контакт', 'relation');
  v_gip_field jsonb := public.related_leads_field(v_lead_entity, 'ГИП', 'relation');
  v_watchers_field jsonb := public.related_leads_field(v_lead_entity, 'Наблюдатели', 'relation');
  v_stage jsonb := public.related_leads_field(v_lead_entity, 'Стадия', 'list');
  v_decision text := public.related_leads_option_id(v_stage, 'Принятие решения / выбор ГИПа');
  v_link record;
  v_parent public.entity_records%rowtype;
  v_child public.entity_records%rowtype;
  v_parent_legal text;
  v_parent_manager text;
  v_cp_id text;
  v_contact_id text;
  v_gi text;
  v_patch jsonb;
  v_fill_ids text[];
  v_decision_tmpl public.automation_task_templates%rowtype;
  v_process_id text;
begin
  if v_lead_entity is null or v_parent_field is null then
    return;
  end if;

  select coalesce(array_agg(t.id), array[]::text[])
    into v_fill_ids
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_lead_entity
    and public.related_leads_norm(t.name) = public.related_leads_norm('Заполнить обязательные поля в лиде');

  select t.*
    into v_decision_tmpl
  from public.automation_task_templates t
  join public.automation_scenarios s on s.id = t.scenario_id
  join public.automation_processes p on p.id = s.process_id
  where p.entity_id = v_lead_entity
    and public.related_leads_norm(t.name) = public.related_leads_norm('Принятие решения Главным инженером')
  order by t.created_at, t.id
  limit 1;

  select p.id
    into v_process_id
  from public.automation_processes p
  where p.entity_id = v_lead_entity
    and p.enabled = true
  order by p.id
  limit 1;

  for v_link in
    select l.parent_lead_id, l.legal_entity_id, l.child_lead_id, l.last_synced
    from public.related_lead_links l
    where l.child_lead_id is not null
  loop
    select * into v_parent from public.entity_records where id = v_link.parent_lead_id;
    select * into v_child from public.entity_records where id = v_link.child_lead_id;
    if v_parent.id is null or v_child.id is null then
      continue;
    end if;

    v_parent_legal := public.related_leads_lead_legal_id(v_parent);
    v_parent_manager := null;
    if v_manager_field is not null then
      v_parent_manager := (public.er_relation_ids(v_parent.field_values ->> (v_manager_field ->> 'id')))[1];
    end if;
    v_cp_id := null;
    select nullif(value ->> 'counterpartyId', '') into v_cp_id
    from jsonb_array_elements(coalesce(v_cfg -> 'legalEntities', '[]'::jsonb))
    where value ->> 'legalEntityId' = v_parent_legal
    limit 1;
    v_contact_id := public.related_leads_find_contact(
      v_cp_id,
      public.related_leads_user_name(v_parent_manager)
    );
    v_gi := null;
    select nullif(value ->> 'chiefEngineerUserId', '') into v_gi
    from jsonb_array_elements(coalesce(v_cfg -> 'departments', '[]'::jsonb))
    where value ->> 'legalEntityId' = v_link.legal_entity_id
      and nullif(value ->> 'chiefEngineerUserId', '') is not null
    limit 1;

    v_patch := '{}'::jsonb;
    if v_manager_field is not null then
      v_patch := v_patch || jsonb_build_object(v_manager_field ->> 'id', coalesce(v_parent_manager, ''));
    end if;
    if v_cp_field is not null then
      v_patch := v_patch || jsonb_build_object(v_cp_field ->> 'id', coalesce(v_cp_id, ''));
    end if;
    if v_contact_field is not null then
      v_patch := v_patch || jsonb_build_object(v_contact_field ->> 'id', coalesce(v_contact_id, ''));
    end if;
    if v_gip_field is not null and v_gi is not null
       and coalesce(v_child.field_values ->> (v_gip_field ->> 'id'), '') = '' then
      v_patch := v_patch || jsonb_build_object(v_gip_field ->> 'id', v_gi);
    end if;
    if v_watchers_field is not null then
      v_patch := v_patch || jsonb_build_object(
        v_watchers_field ->> 'id',
        coalesce(v_parent.field_values ->> (v_watchers_field ->> 'id'), '')
      );
    end if;

    if v_patch <> '{}'::jsonb then
      update public.entity_records
      set field_values = coalesce(field_values, '{}'::jsonb) || v_patch,
          updated_at = now()
      where id = v_child.id;
      update public.related_lead_links
      set last_synced = coalesce(last_synced, '{}'::jsonb) || v_patch,
          updated_at = now()
      where child_lead_id = v_child.id;
    end if;

    if cardinality(v_fill_ids) > 0 then
      update public.automation_tasks
      set status = 'cancelled',
          updated_at = now()
      where record_id = v_child.id
        and template_id = any (v_fill_ids)
        and status in ('pending', 'returned');
    end if;

    if v_decision is not null
       and v_decision_tmpl.id is not null
       and v_process_id is not null
       and coalesce(v_child.field_values ->> (v_stage ->> 'id'), '') = v_decision
       and not exists (
         select 1
         from public.automation_tasks t
         where t.record_id = v_child.id
           and t.template_id = v_decision_tmpl.id
           and t.status in ('pending', 'returned', 'completed')
       ) then
      select * into v_child from public.entity_records where id = v_child.id;
      perform public.automation_spawn_template_for_record(
        v_decision_tmpl,
        v_process_id,
        v_lead_entity,
        v_child.id,
        v_stage ->> 'id',
        v_decision,
        v_child.field_values,
        v_child.field_values,
        null
      );
    end if;
  end loop;
end;
$backfill$;

grant execute on function public.related_leads_sync(text) to authenticated;
