-- Remove upload size limits for feed, messenger, mail and storage buckets.
-- Type and count restrictions stay in place.

update storage.buckets
set file_size_limit = null
where id in ('feed-files', 'messenger-files', 'mail-attachments', 'entity-files');

create or replace function public.feed_add_attachment(
  p_post_id text,
  p_file_name text,
  p_extension text,
  p_size_bytes bigint,
  p_mime_type text,
  p_storage_path text,
  p_sort_order int default 0
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_uid text := v_ctx ->> 'user_id';
  v_count int;
  v_id text;
  v_ext text := lower(trim(coalesce(p_extension, '')));
  v_name text := nullif(trim(coalesce(p_file_name, '')), '');
  v_path text := nullif(trim(coalesce(p_storage_path, '')), '');
begin
  if not public.feed_can_manage_post(p_post_id, v_ctx) then
    raise exception 'Нет права добавлять вложения';
  end if;
  if v_name is null or v_path is null then
    raise exception 'Некорректное вложение';
  end if;
  if coalesce(p_size_bytes, 0) <= 0 then
    raise exception 'Некорректное вложение';
  end if;
  if v_ext in ('exe', 'bat', 'cmd', 'com', 'msi', 'scr', 'js', 'vbs', 'ps1', 'sh', 'dmg', 'apk') then
    raise exception 'Данный тип файла запрещен для загрузки';
  end if;

  select count(*)::int into v_count
  from public.feed_attachments
  where post_id = p_post_id;
  if v_count >= 10 then
    raise exception 'Не более 10 вложений на публикацию';
  end if;

  if split_part(v_path, '/', 1) is distinct from p_post_id then
    raise exception 'Некорректный путь файла';
  end if;

  insert into public.feed_attachments (
    post_id, file_name, extension, size_bytes, mime_type, storage_path, uploaded_by, sort_order
  ) values (
    p_post_id,
    v_name,
    v_ext,
    p_size_bytes,
    coalesce(nullif(trim(p_mime_type), ''), 'application/octet-stream'),
    v_path,
    v_uid,
    coalesce(p_sort_order, v_count)
  )
  returning id into v_id;

  update public.feed_posts set updated_at = now() where id = p_post_id;
  perform public.feed_audit('attachment.add', p_post_id, null, jsonb_build_object('attachment_id', v_id));

  return jsonb_build_object(
    'id', v_id,
    'file_name', v_name,
    'extension', v_ext,
    'size_bytes', p_size_bytes,
    'mime_type', coalesce(nullif(trim(p_mime_type), ''), 'application/octet-stream'),
    'storage_path', v_path,
    'sort_order', coalesce(p_sort_order, v_count)
  );
end;
$$;

grant execute on function public.feed_add_attachment(text, text, text, bigint, text, text, int)
  to authenticated, service_role;

CREATE OR REPLACE FUNCTION private.codex_task_uploaded_files(p_entity text, p_task text, p_user uuid, p_request uuid, p_files jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_prefix text := private.codex_task_file_prefix(p_entity, p_task, p_user, p_request);
  v_file jsonb;
  v_id uuid;
  v_name text;
  v_path text;
  v_metadata jsonb;
  v_size bigint;
  v_seen uuid[] := '{}';
  v_result jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) > 10 then
    raise exception 'За один запрос можно прикрепить до 10 файлов' using errcode = '22023';
  end if;
  for v_file in select * from jsonb_array_elements(p_files) loop
    v_name := btrim(v_file ->> 'fileName');
    if coalesce(v_file ->> 'uploadId', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       or coalesce(length(v_name), 0) not between 1 and 255
       or strpos(v_name, '/') > 0 or strpos(v_name, chr(92)) > 0 or v_name ~ '[[:cntrl:]]' then
      raise exception 'Укажите идентификатор загрузки и имя файла' using errcode = '22023';
    end if;
    v_id := (v_file ->> 'uploadId')::uuid;
    if v_id = any(v_seen) then
      raise exception 'Файл указан дважды' using errcode = '22023';
    end if;
    v_seen := array_append(v_seen, v_id);
    v_path := v_prefix || v_id;
    select metadata into v_metadata from storage.objects where bucket_id = 'entity-files' and name = v_path;
    if not found then
      raise exception 'Файл «%» ещё не загружен для этой задачи и запроса', v_name using errcode = '22023';
    end if;
    v_size := case when v_metadata ->> 'size' ~ '^[0-9]{1,20}$' then (v_metadata ->> 'size')::bigint else 0 end;
    if v_size <= 0 then
      raise exception 'Файл «%» пустой', v_name using errcode = '22023';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid(), 'name', v_name, 'storagePath', v_path, 'size', v_size,
      'mimeType', coalesce(nullif(v_metadata ->> 'mimetype', ''), 'application/octet-stream')
    ));
  end loop;
  return v_result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.codex_employee_attach_documents(p_token text, p_employee_id text, p_documents jsonb, p_dry_run boolean DEFAULT true, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.codex_require(p_token);
  v_permissions jsonb := private.codex_crm_permissions();
  v_entity public.entities := private.codex_employee_entity();
  v_grant jsonb;
  v_docs_tab jsonb;
  v_tab_id text;
  v_key text;
  v_record public.entity_records;
  v_entries jsonb;
  v_replay jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_prefix text;
  v_doc jsonb;
  v_doc_kind text;
  v_file_name text;
  v_upload_id text;
  v_sha text;
  v_contract_key text;
  v_contract_folder_id text;
  v_contract_entry_id text;
  v_folder_id text;
  v_folder_name text;
  v_td_root_id text;
  v_td_default_name text;
  v_target_folder_id text;
  v_target_folder_path text;
  v_path text;
  v_metadata jsonb;
  v_size bigint;
  v_mime text;
  v_etag text;
  v_dup_entry_id text;
  v_dup_file_name text;
  v_dup_reason text;
  v_existing_folder_matches text[];
  v_new_entry_id text;
  v_final_name text;
  v_stem text;
  v_ext text;
  v_suffix integer;
  v_plan jsonb := '[]'::jsonb;
  v_cleanup_paths jsonb := '[]'::jsonb;
  v_uploaded_count integer := 0;
  v_duplicate_count integer := 0;
  v_blocked_count integer := 0;
  v_entries_changed boolean := false;
  v_name_id text;
  v_seen_uploads text[] := '{}';
  v_result jsonb;
  v_contract_folders_map jsonb := '{}'::jsonb; -- lower(contract_key) -> folderId created/found in this batch
  v_contract_entries_map jsonb := '{}'::jsonb; -- lower(contract_key) -> contract entryId in this batch
begin
  if v_entity.id is null then
    raise exception 'Сущность сотрудников не найдена в CRM' using errcode = '22023';
  end if;

  v_grant := private.codex_employee_grant(v_permissions, v_entity.id);
  v_docs_tab := private.codex_employee_docs_tab(v_entity.definition);
  if v_docs_tab is null then
    raise exception 'Вкладка «Документы» не найдена в карточке сотрудника' using errcode = '22023';
  end if;
  v_tab_id := v_docs_tab ->> 'id';

  if not private.codex_employee_tab_may(v_grant, v_tab_id, 'edit') then
    raise exception 'У вашей роли нет права загружать кадровые документы сотрудника' using errcode = '42501';
  end if;

  if p_documents is null or jsonb_typeof(p_documents) <> 'array'
    or jsonb_array_length(p_documents) not between 1 and 20 then
    raise exception 'Передайте от 1 до 20 документов в массиве documents' using errcode = '22023';
  end if;

  if not coalesce(p_dry_run, true) then
    if p_request_id is null then
      raise exception 'Для загрузки документов передайте requestId (UUID)' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
    v_replay := private.codex_replay(p_request_id, v_user, 'employee_attach_documents');
    if v_replay is not null then
      return v_replay;
    end if;
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id
    for update;
  else
    select * into v_record
    from public.entity_records r
    where r.id = p_employee_id and r.entity_id = v_entity.id;
  end if;

  if not found or not private.codex_employee_record_visible(v_permissions, v_grant, v_entity.definition, v_record, v_user) then
    raise exception 'Карточка сотрудника не найдена или недоступна для вашей роли' using errcode = '42501';
  end if;

  v_key := '__tab_files__:' || v_tab_id;
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  v_name_id := public.pts_name_field(v_entity.id);

  if not coalesce(p_dry_run, true) then
    v_prefix := private.codex_employee_file_prefix(v_entity.id, v_record.id, v_user, p_request_id);
  end if;

  -- Locate (or prepare to create) root «Трудовой договор» folder
  select e ->> 'id' into v_td_root_id
  from jsonb_array_elements(v_entries) e
  where e ->> 'kind' = 'folder'
    and nullif(e ->> 'parentId', '') is null
    and lower(btrim(coalesce(e ->> 'name', ''))) like '%трудов%договор%'
  limit 1;

  select df ->> 'name' into v_td_default_name
  from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
  where lower(btrim(coalesce(df ->> 'name', ''))) like '%трудов%договор%'
  limit 1;
  v_td_default_name := coalesce(v_td_default_name, 'Трудовой договор');

  -- Pre-populate map of existing contract folders inside «Трудовой договор»
  if v_td_root_id is not null then
    select coalesce(jsonb_object_agg(lower(btrim(e ->> 'name')), e ->> 'id'), '{}'::jsonb)
    into v_contract_folders_map
    from jsonb_array_elements(v_entries) e
    where e ->> 'kind' = 'folder' and e ->> 'parentId' = v_td_root_id;
  end if;

  -- Process employment contracts first, then addenda, then other files (so an addendum
  -- in the same batch can link cleanly to a contract uploaded in the same batch).
  for v_doc in
    select d
    from jsonb_array_elements(p_documents) with ordinality as docs(d, ord)
    order by
      case coalesce(d ->> 'documentKind', 'other')
        when 'employment_contract' then 0
        when 'addendum' then 1
        else 2
      end,
      ord
  loop
    v_doc_kind := coalesce(nullif(btrim(v_doc ->> 'documentKind'), ''), 'other');
    if v_doc_kind not in ('employment_contract', 'addendum', 'other') then
      raise exception 'Неизвестный тип документа «%». Используйте employment_contract, addendum или other',
        v_doc_kind using errcode = '22023';
    end if;

    v_file_name := btrim(coalesce(v_doc ->> 'fileName', ''));
    if length(v_file_name) not between 1 and 255
      or strpos(v_file_name, '/') > 0 or strpos(v_file_name, chr(92)) > 0 or v_file_name ~ '[[:cntrl:]]' then
      raise exception 'Некорректное имя файла «%»', v_file_name using errcode = '22023';
    end if;

    v_sha := nullif(lower(btrim(coalesce(v_doc ->> 'contentSha256', ''))), '');
    v_contract_key := nullif(btrim(coalesce(v_doc ->> 'contractKey', '')), '');
    v_contract_folder_id := nullif(btrim(coalesce(v_doc ->> 'contractFolderId', '')), '');
    v_contract_entry_id := nullif(btrim(coalesce(v_doc ->> 'contractEntryId', '')), '');
    v_folder_id := nullif(btrim(coalesce(v_doc ->> 'folderId', '')), '');
    v_folder_name := nullif(btrim(coalesce(v_doc ->> 'folderName', '')), '');
    v_upload_id := nullif(btrim(coalesce(v_doc ->> 'uploadId', '')), '');
    v_target_folder_id := null;
    v_target_folder_path := null;
    v_dup_entry_id := null;
    v_dup_file_name := null;
    v_dup_reason := null;
    v_path := null;
    v_etag := null;
    v_size := case when coalesce(v_doc ->> 'size', '') ~ '^[0-9]{1,20}$' then (v_doc ->> 'size')::bigint else 0 end;
    v_mime := coalesce(nullif(btrim(coalesce(v_doc ->> 'mimeType', '')), ''), 'application/octet-stream');

    -- Verify uploaded object in Storage when applying
    if not coalesce(p_dry_run, true) then
      if v_upload_id is null or v_upload_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception 'Для файла «%» нужен корректный uploadId', v_file_name using errcode = '22023';
      end if;
      if v_upload_id = any(v_seen_uploads) then
        raise exception 'Файл с uploadId «%» указан дважды в одном запросе', v_upload_id using errcode = '22023';
      end if;
      v_seen_uploads := array_append(v_seen_uploads, v_upload_id);
      v_path := v_prefix || v_upload_id;
      select metadata into v_metadata
      from storage.objects
      where bucket_id = 'entity-files' and name = v_path;
      if not found then
        raise exception 'Файл «%» ещё не загружен в хранилище для этого сотрудника и requestId', v_file_name using errcode = '22023';
      end if;
      v_size := case when v_metadata ->> 'size' ~ '^[0-9]{1,20}$' then (v_metadata ->> 'size')::bigint else 0 end;
      if v_size <= 0 then
        raise exception 'Файл «%» пустой', v_file_name using errcode = '22023';
      end if;
      v_mime := coalesce(nullif(v_metadata ->> 'mimetype', ''), v_mime);
      v_etag := nullif(btrim(coalesce(v_metadata ->> 'eTag', '')), '');
    end if;

    -- Resolve target folder according to documentKind
    if v_doc_kind = 'employment_contract' then
      if v_contract_key is null then
        if coalesce(p_dry_run, true) then
          v_blocked_count := v_blocked_count + 1;
          v_plan := v_plan || jsonb_build_array(jsonb_build_object(
            'fileName', v_file_name,
            'documentKind', v_doc_kind,
            'status', 'needs_clarification',
            'reason', 'Укажите contractKey (например, «ТД №12 от 01.03.2026») для трудового договора'
          ));
          continue;
        else
          raise exception 'Для трудового договора «%» укажите contractKey (например, «ТД №12 от 01.03.2026»)',
            v_file_name using errcode = '22023';
        end if;
      end if;

      -- Ensure root «Трудовой договор» exists
      if v_td_root_id is null then
        v_td_root_id := gen_random_uuid()::text;
        if not coalesce(p_dry_run, true) then
          v_entries := v_entries || jsonb_build_array(jsonb_build_object(
            'id', v_td_root_id,
            'name', v_td_default_name,
            'kind', 'folder',
            'parentId', null,
            'createdAt', v_now,
            'color', '#f59e0b'
          ));
          v_entries_changed := true;
        end if;
      end if;

      -- Find or create subfolder for this contract
      v_target_folder_id := v_contract_folders_map ->> lower(v_contract_key);
      if v_target_folder_id is null then
        v_target_folder_id := gen_random_uuid()::text;
        v_contract_folders_map := v_contract_folders_map || jsonb_build_object(lower(v_contract_key), v_target_folder_id);
        if not coalesce(p_dry_run, true) then
          v_entries := v_entries || jsonb_build_array(jsonb_build_object(
            'id', v_target_folder_id,
            'name', v_contract_key,
            'kind', 'folder',
            'parentId', v_td_root_id,
            'createdAt', v_now,
            'color', '#f59e0b'
          ));
          v_entries_changed := true;
        end if;
      end if;
      v_target_folder_path := v_td_default_name || ' / ' || v_contract_key;

    elsif v_doc_kind = 'addendum' then
      -- Addendum MUST unambiguously link to an existing contract (or one in this same batch).
      if v_contract_folder_id is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_contract_key
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and e ->> 'id' = v_contract_folder_id
        limit 1;
      elsif v_contract_entry_id is not null then
        select coalesce(m.folder_id, e ->> 'parentId'), coalesce(m.contract_key, pf ->> 'name')
        into v_target_folder_id, v_contract_key
        from jsonb_array_elements(v_entries) e
        left join private.codex_employee_documents m
          on m.record_id = v_record.id and m.tab_id = v_tab_id and m.entry_id = e ->> 'id'
        left join jsonb_array_elements(v_entries) pf
          on pf ->> 'kind' = 'folder' and pf ->> 'id' = e ->> 'parentId'
        where e ->> 'kind' = 'file' and e ->> 'id' = v_contract_entry_id
        limit 1;
      elsif v_contract_key is not null then
        -- Exact match first (including contracts from current batch)
        v_target_folder_id := v_contract_folders_map ->> lower(v_contract_key);
        if v_target_folder_id is null and v_td_root_id is not null then
          -- Try unambiguous substring match among existing contract folders
          select array_agg(e ->> 'id') into v_existing_folder_matches
          from jsonb_array_elements(v_entries) e
          where e ->> 'kind' = 'folder'
            and e ->> 'parentId' = v_td_root_id
            and lower(coalesce(e ->> 'name', '')) like '%' || lower(v_contract_key) || '%';
          if coalesce(array_length(v_existing_folder_matches, 1), 0) = 1 then
            v_target_folder_id := v_existing_folder_matches[1];
            select e ->> 'name' into v_contract_key
            from jsonb_array_elements(v_entries) e
            where e ->> 'id' = v_target_folder_id limit 1;
          elsif coalesce(array_length(v_existing_folder_matches, 1), 0) > 1 then
            if coalesce(p_dry_run, true) then
              v_blocked_count := v_blocked_count + 1;
              v_plan := v_plan || jsonb_build_array(jsonb_build_object(
                'fileName', v_file_name,
                'documentKind', v_doc_kind,
                'status', 'needs_clarification',
                'reason', format('Допсоглашение «%s»: по ключу «%s» найдено %s договоров — уточните contractFolderId',
                  v_file_name, v_contract_key, array_length(v_existing_folder_matches, 1))
              ));
              continue;
            else
              raise exception 'Допсоглашение «%» неоднозначно: по «%» найдено % договоров. Уточните contractFolderId.',
                v_file_name, v_contract_key, array_length(v_existing_folder_matches, 1) using errcode = '22023';
            end if;
          end if;
        end if;
      end if;

      if v_target_folder_id is null then
        if coalesce(p_dry_run, true) then
          v_blocked_count := v_blocked_count + 1;
          v_plan := v_plan || jsonb_build_array(jsonb_build_object(
            'fileName', v_file_name,
            'documentKind', v_doc_kind,
            'status', 'needs_clarification',
            'reason', format('Не найден трудовой договор для привязки допсоглашения «%s». Сначала загрузите договор или укажите contractFolderId / contractKey.', v_file_name)
          ));
          continue;
        else
          raise exception 'Невозможно прикрепить допсоглашение «%»: трудовой договор не определён однозначно. Укажите существующий contractFolderId или загрузите договор вместе с допсоглашением.',
            v_file_name using errcode = '22023';
        end if;
      end if;

      -- Resolve contract_entry_id if not passed explicitly
      if v_contract_entry_id is null and v_contract_key is not null then
        v_contract_entry_id := v_contract_entries_map ->> lower(v_contract_key);
      end if;
      if v_contract_entry_id is null then
        select m.entry_id into v_contract_entry_id
        from private.codex_employee_documents m
        where m.record_id = v_record.id
          and m.tab_id = v_tab_id
          and m.folder_id = v_target_folder_id
          and m.doc_kind = 'employment_contract'
          and exists (
            select 1 from jsonb_array_elements(v_entries) e
            where e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
          )
        order by m.created_at desc
        limit 1;
      end if;

      v_target_folder_path := v_td_default_name || ' / ' || coalesce(v_contract_key, v_target_folder_id);

    else
      -- documentKind = 'other': optional folderId or folderName (existing or defaultFolder)
      if v_folder_id is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_folder_name
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and e ->> 'id' = v_folder_id
        limit 1;
        if v_target_folder_id is null then
          select df ->> 'name' into v_folder_name
          from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
          where df ->> 'id' = v_folder_id
          limit 1;
          if v_folder_name is null then
            raise exception 'Папка с ID «%» не найдена во вкладке «Документы»', v_folder_id using errcode = '22023';
          end if;
        end if;
      end if;

      if v_target_folder_id is null and v_folder_name is not null then
        select e ->> 'id', e ->> 'name' into v_target_folder_id, v_folder_name
        from jsonb_array_elements(v_entries) e
        where e ->> 'kind' = 'folder' and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_folder_name)
        limit 1;
        if v_target_folder_id is null then
          -- Match configured defaultFolders by name
          select df ->> 'name' into v_folder_name
          from jsonb_array_elements(coalesce(v_docs_tab -> 'defaultFolders', '[]'::jsonb)) df
          where lower(btrim(coalesce(df ->> 'name', ''))) = lower(v_folder_name)
          limit 1;
          if v_folder_name is null then
            raise exception 'Папка «%» не найдена среди папок вкладки «Документы»',
              coalesce(v_doc ->> 'folderName', v_folder_id) using errcode = '22023';
          end if;
          v_target_folder_id := gen_random_uuid()::text;
          if not coalesce(p_dry_run, true) then
            v_entries := v_entries || jsonb_build_array(jsonb_build_object(
              'id', v_target_folder_id,
              'name', v_folder_name,
              'kind', 'folder',
              'parentId', null,
              'createdAt', v_now,
              'color', '#f59e0b'
            ));
            v_entries_changed := true;
          end if;
        end if;
      end if;

      v_target_folder_path := coalesce(v_folder_name, v_docs_tab ->> 'name');
    end if;

    -- ── Deduplication check against LIVE entries in __tab_files__ ──
    -- 1) Exact SHA-256 match (within this employee's documents tab)
    if v_sha is not null then
      select m.entry_id, e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from private.codex_employee_documents m
      join jsonb_array_elements(v_entries) e
        on e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
      where m.record_id = v_record.id
        and m.tab_id = v_tab_id
        and m.content_sha256 = v_sha
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Точно такой же файл (по содержимому SHA-256) уже загружен в карточку';
      end if;
    end if;

    -- 2) Storage eTag + size match (when uploaded via PUT without explicit SHA-256)
    if v_dup_entry_id is null and v_etag is not null and v_size > 0 then
      select m.entry_id, e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from private.codex_employee_documents m
      join jsonb_array_elements(v_entries) e
        on e ->> 'kind' = 'file' and e ->> 'id' = m.entry_id
      where m.record_id = v_record.id
        and m.tab_id = v_tab_id
        and m.storage_etag = v_etag
        and m.file_size = v_size
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Точно такой же файл уже загружен в карточку';
      end if;
    end if;

    -- 3) Same folder + same filename + same size (also catches files uploaded manually via UI)
    if v_dup_entry_id is null and v_size > 0 then
      select e ->> 'id', e ->> 'name'
      into v_dup_entry_id, v_dup_file_name
      from jsonb_array_elements(v_entries) e
      where e ->> 'kind' = 'file'
        and nullif(e ->> 'parentId', '') is not distinct from v_target_folder_id
        and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_file_name)
        and case when e ->> 'size' ~ '^[0-9]+$' then (e ->> 'size')::bigint else -1 end = v_size
      limit 1;
      if v_dup_entry_id is not null then
        v_dup_reason := 'Файл с таким же именем и размером уже есть в целевой папке';
      end if;
    end if;

    if v_dup_entry_id is not null then
      v_duplicate_count := v_duplicate_count + 1;
      if v_path is not null then
        v_cleanup_paths := v_cleanup_paths || to_jsonb(v_path);
      end if;
      -- Remember existing contract entryId so addenda in same batch can link to it
      if v_doc_kind = 'employment_contract' and v_contract_key is not null then
        v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), v_dup_entry_id);
      end if;
      v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'fileName', v_file_name,
        'documentKind', v_doc_kind,
        'status', 'duplicate_skipped',
        'targetFolderId', v_target_folder_id,
        'targetFolderPath', v_target_folder_path,
        'contractKey', v_contract_key,
        'existingEntryId', v_dup_entry_id,
        'existingFileName', v_dup_file_name,
        'reason', v_dup_reason
      )));
      continue;
    end if;

    if coalesce(p_dry_run, true) then
      v_uploaded_count := v_uploaded_count + 1;
      if v_doc_kind = 'employment_contract' and v_contract_key is not null then
        v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), 'planned:' || v_file_name);
      end if;
      v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'fileName', v_file_name,
        'documentKind', v_doc_kind,
        'status', 'ready_to_upload',
        'targetFolderId', v_target_folder_id,
        'targetFolderPath', v_target_folder_path,
        'contractKey', v_contract_key,
        'linkedContractEntryId', v_contract_entry_id,
        'addendumNumber', nullif(btrim(coalesce(v_doc ->> 'addendumNumber', '')), ''),
        'addendumDate', nullif(btrim(coalesce(v_doc ->> 'addendumDate', '')), '')
      )));
      continue;
    end if;

    -- Ensure unique display filename within the target folder (never overwrites existing files!)
    v_final_name := v_file_name;
    v_ext := coalesce(substring(v_final_name from '(\.[^.]{1,16})$'), '');
    v_stem := left(v_final_name, length(v_final_name) - length(v_ext));
    if v_stem = '' then v_stem := v_final_name; v_ext := ''; end if;
    v_suffix := 2;
    while exists (
      select 1 from jsonb_array_elements(v_entries) e
      where nullif(e ->> 'parentId', '') is not distinct from v_target_folder_id
        and lower(btrim(coalesce(e ->> 'name', ''))) = lower(v_final_name)
    ) loop
      v_final_name := left(v_stem, 250 - length(v_suffix::text) - length(v_ext)) || ' ' || v_suffix || v_ext;
      v_suffix := v_suffix + 1;
    end loop;

    v_new_entry_id := gen_random_uuid()::text;
    v_entries := v_entries || jsonb_build_array(jsonb_build_object(
      'id', v_new_entry_id,
      'name', v_final_name,
      'kind', 'file',
      'parentId', v_target_folder_id,
      'createdAt', v_now,
      'mimeType', v_mime,
      'size', v_size,
      'storagePath', v_path
    ));
    v_entries_changed := true;
    v_uploaded_count := v_uploaded_count + 1;

    if v_doc_kind = 'employment_contract' and v_contract_key is not null then
      v_contract_entries_map := v_contract_entries_map || jsonb_build_object(lower(v_contract_key), v_new_entry_id);
    end if;

    insert into private.codex_employee_documents (
      record_id, tab_id, entry_id, folder_id, doc_kind,
      contract_key, contract_entry_id, addendum_number, addendum_date,
      file_name, file_size, mime_type, content_sha256, storage_etag, storage_path, created_by
    ) values (
      v_record.id, v_tab_id, v_new_entry_id, v_target_folder_id, v_doc_kind,
      v_contract_key, v_contract_entry_id,
      nullif(btrim(coalesce(v_doc ->> 'addendumNumber', '')), ''),
      nullif(btrim(coalesce(v_doc ->> 'addendumDate', '')), ''),
      v_final_name, v_size, v_mime, v_sha, v_etag, v_path, v_user
    );

    v_plan := v_plan || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'entryId', v_new_entry_id,
      'fileName', v_final_name,
      'documentKind', v_doc_kind,
      'status', 'uploaded',
      'size', v_size,
      'mimeType', v_mime,
      'targetFolderId', v_target_folder_id,
      'targetFolderPath', v_target_folder_path,
      'contractKey', v_contract_key,
      'linkedContractEntryId', v_contract_entry_id
    )));
  end loop;

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'dryRun', true,
      'applied', false,
      'employeeId', v_record.id,
      'entityId', v_entity.id,
      'name', coalesce(v_record.field_values ->> v_name_id, ''),
      'tabId', v_tab_id,
      'readyCount', v_uploaded_count,
      'duplicateCount', v_duplicate_count,
      'needsClarificationCount', v_blocked_count,
      'documents', v_plan
    );
  end if;

  if v_entries_changed then
    update public.entity_records
    set field_values = coalesce(field_values, '{}'::jsonb) || jsonb_build_object(v_key, v_entries::text),
        updated_at = now()
    where id = v_record.id
    returning * into v_record;
  end if;

  v_result := jsonb_build_object(
    'dryRun', false,
    'applied', true,
    'employeeId', v_record.id,
    'entityId', v_entity.id,
    'name', coalesce(v_record.field_values ->> v_name_id, ''),
    'tabId', v_tab_id,
    'uploadedCount', v_uploaded_count,
    'duplicateCount', v_duplicate_count,
    'documents', v_plan,
    'cleanupPaths', v_cleanup_paths
  );

  return private.codex_remember(p_request_id, v_user, 'employee_attach_documents', v_result);
end;
$function$
;

grant execute on function public.codex_employee_attach_documents(text, text, jsonb, boolean, uuid)
  to service_role;

notify pgrst, 'reload schema';
