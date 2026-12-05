-- Use the same files and notes stored on a task record by the CRM.
begin;

create function private.codex_task_file_prefix(p_entity text, p_task text, p_user uuid, p_request uuid)
returns text
language sql immutable set search_path = ''
as $$
  select p_entity || '/' || p_task || '/codex/' || p_user || '/' || p_request || '/';
$$;

create function private.codex_task_owns_file_path(p_entity text, p_task text, p_path text)
returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(starts_with(p_path, p_entity || '/' || p_task || '/')
    and p_path ~ '^[A-Za-z0-9._/-]+$' and p_path !~ '(^|/)\.{1,2}(/|$)', false);
$$;

create function public.codex_task_upload_target(p_token text, p_task_id text, p_request_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity();
  v_task_id text := coalesce(p_task_id, 'record-codex-' || p_request_id);
begin
  if p_request_id is null or v_entity.id is null then
    raise exception 'Не указан идентификатор запроса или не найдена сущность задач' using errcode = '22023';
  end if;
  if p_task_id is not null then
    perform private.codex_task_record(p_task_id);
  end if;
  if exists (select 1 from private.codex_requests where request_id = p_request_id) then
    raise exception 'Запрос уже сохранён. Для новой загрузки укажите другой requestId' using errcode = '22023';
  end if;
  return jsonb_build_object('prefix', private.codex_task_file_prefix(v_entity.id, v_task_id, v_user, p_request_id));
end;
$$;

create function public.codex_task_write_result(p_token text, p_request_id uuid, p_kind text)
returns jsonb
language sql security definer set search_path = ''
as $$
  select jsonb_build_object('result', private.codex_replay(p_request_id, private.codex_require(p_token), p_kind));
$$;

-- Storage is the source of truth for size; clients cannot attach arbitrary paths.
create function private.codex_task_uploaded_files(
  p_entity text, p_task text, p_user uuid, p_request uuid, p_files jsonb
)
returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v_prefix text := private.codex_task_file_prefix(p_entity, p_task, p_user, p_request);
  v_file jsonb;
  v_id uuid;
  v_name text;
  v_path text;
  v_metadata jsonb;
  v_size bigint;
  v_total bigint := 0;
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
    v_size := case when v_metadata ->> 'size' ~ '^[0-9]{1,10}$' then (v_metadata ->> 'size')::bigint else 0 end;
    if v_size not between 1 and 26214400 then
      raise exception 'Размер файла «%» должен быть от 1 байта до 25 МБ', v_name using errcode = '22023';
    end if;
    v_total := v_total + v_size;
    if v_total > 26214400 then
      raise exception 'Общий размер файлов в одном запросе превышает 25 МБ' using errcode = '22023';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid(), 'name', v_name, 'storagePath', v_path, 'size', v_size,
      'mimeType', coalesce(nullif(v_metadata ->> 'mimetype', ''), 'application/octet-stream')
    ));
  end loop;
  return v_result;
end;
$$;

create function private.codex_task_files_tab(p_def jsonb, p_tab_id text)
returns jsonb
language sql immutable set search_path = ''
as $$
  select t
  from jsonb_array_elements(p_def -> 'tabs') with ordinality as tabs(t, ord)
  where t ->> 'kind' = 'files' and (p_tab_id is null or t ->> 'id' = p_tab_id)
  order by ord limit 1;
$$;

-- A configured folder is identified by its name in the record and by its
-- default folder ID in the tab definition. CRM assigns separate IDs to each.
create function private.codex_task_default_folder_name(p_tab jsonb, p_folder text)
returns text
language sql immutable set search_path = ''
as $$
  select d ->> 'name' from jsonb_array_elements(p_tab -> 'defaultFolders') d where d ->> 'id' = p_folder
  limit 1;
$$;

create function private.codex_task_default_folder_entry(p_entries jsonb, p_name text)
returns text
language sql immutable set search_path = ''
as $$
  select f ->> 'id' from jsonb_array_elements(p_entries) f
  where f ->> 'kind' = 'folder' and nullif(f ->> 'parentId', '') is null
    and lower(btrim(f ->> 'name')) = lower(btrim(p_name))
  limit 1;
$$;

create function public.codex_task_attach_files(
  p_token text, p_task_id text, p_request_id uuid, p_tab_id text, p_folder_id text,
  p_files jsonb, p_create_fields jsonb
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity();
  v_task_id text := coalesce(p_task_id, 'record-codex-' || p_request_id);
  v_record public.entity_records;
  v_tab_id text := p_tab_id;
  v_folder_id text := p_folder_id;
  v_create_tab jsonb;
  v_tab jsonb;
  v_key text;
  v_entries jsonb;
  v_files jsonb;
  v_file jsonb;
  v_folder_name text;
  v_parent text;
  v_file_name text;
  v_stem text;
  v_extension text;
  v_suffix integer;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_result jsonb;
begin
  if p_request_id is null or v_entity.id is null then
    raise exception 'Не указан идентификатор запроса или не найдена сущность задач' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_attach_files');
  if v_result is not null then return v_result; end if;
  v_files := private.codex_task_uploaded_files(v_entity.id, v_task_id, v_user, p_request_id, p_files);
  if p_task_id is null then
    -- Match resolveEntityCreateUpload in the CRM create form.
    v_tab_id := nullif(btrim(v_entity.definition #>> '{createUpload,filesTabId}'), '');
    v_folder_id := null;
    if v_tab_id is not null then
      v_create_tab := private.codex_task_files_tab(v_entity.definition, v_tab_id);
      if v_create_tab is null then v_tab_id := null; end if;
    end if;
    if v_create_tab is not null then
      v_folder_id := nullif(btrim(v_entity.definition #>> '{createUpload,folderId}'), '');
      if v_folder_id is not null and private.codex_task_default_folder_name(v_create_tab, v_folder_id) is null then
        v_folder_id := v_create_tab #>> '{defaultFolders,0,id}';
      end if;
      if v_files = '[]'::jsonb and v_entity.definition #> '{createUpload,required}' = 'true'::jsonb
        and not exists (select 1 from public.entity_records where id = v_task_id and entity_id = v_entity.id) then
        raise exception 'Прикрепите хотя бы один файл, чтобы создать задачу' using errcode = '22023';
      end if;
    end if;
    if v_files = '[]'::jsonb then
      return public.codex_create_task(p_token, p_request_id, p_create_fields);
    end if;
  end if;
  if v_files = '[]'::jsonb then
    raise exception 'Прикрепите хотя бы один файл' using errcode = '22023';
  end if;
  v_tab := private.codex_task_files_tab(v_entity.definition, v_tab_id);
  if v_tab is null then
    raise exception 'Вкладка файлов не найдена' using errcode = '22023';
  end if;
  if p_task_id is null then
    perform public.codex_create_task(p_token, p_request_id, p_create_fields);
  end if;
  select * into v_record from public.entity_records where id = v_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_key := '__tab_files__:' || (v_tab ->> 'id');
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  if v_folder_id is not null then
    select f ->> 'id' into v_parent from jsonb_array_elements(v_entries) f
    where f ->> 'kind' = 'folder' and f ->> 'id' = v_folder_id;
    if v_parent is null then
      v_folder_name := private.codex_task_default_folder_name(v_tab, v_folder_id);
      if v_folder_name is null then raise exception 'Папка не найдена' using errcode = '22023'; end if;
      v_parent := private.codex_task_default_folder_entry(v_entries, v_folder_name);
      if v_parent is null then
        v_parent := gen_random_uuid()::text;
        v_entries := v_entries || jsonb_build_array(jsonb_build_object(
          'id', v_parent, 'name', v_folder_name, 'kind', 'folder', 'parentId', null, 'createdAt', v_now
        ));
      end if;
    end if;
  end if;
  for v_file in select * from jsonb_array_elements(v_files) loop
    v_file_name := v_file ->> 'name';
    v_extension := coalesce(substring(v_file_name from '(\.[^.]{1,16})$'), '');
    v_stem := left(v_file_name, length(v_file_name) - length(v_extension));
    if v_stem = '' then v_stem := v_file_name; v_extension := ''; end if;
    v_suffix := 2;
    while exists (select 1 from jsonb_array_elements(v_entries) f
      where nullif(f ->> 'parentId', '') is not distinct from v_parent and lower(f ->> 'name') = lower(v_file_name))
    loop
      v_file_name := left(v_stem, 254 - length(v_suffix::text) - length(v_extension))
        || ' ' || v_suffix || v_extension;
      v_suffix := v_suffix + 1;
    end loop;
    v_entries := v_entries || jsonb_build_array(v_file || jsonb_build_object(
      'name', v_file_name, 'kind', 'file', 'parentId', v_parent, 'createdAt', v_now
    ));
  end loop;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_key, v_entries::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  return private.codex_remember(p_request_id, v_user, 'task_attach_files',
    private.codex_task_summary(v_entity.definition, v_record)
    || jsonb_build_object('entityId', v_entity.id, 'tabId', v_tab ->> 'id', 'folderId', v_parent,
      'attachments', (
        select jsonb_agg(f - 'storagePath' - 'kind' - 'parentId' - 'createdAt' order by ord)
        from jsonb_array_elements(v_entries) with ordinality as entries(f, ord)
        where v_files @> jsonb_build_array(jsonb_build_object('id', f ->> 'id', 'storagePath', f ->> 'storagePath'))
      )));
end;
$$;

create function private.codex_task_file_tabs(p_def jsonb, p_values jsonb)
returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t ->> 'id', 'name', t ->> 'name', 'defaultFolders', coalesce(t -> 'defaultFolders', '[]'),
    'entries', (select coalesce(jsonb_agg(f - 'storagePath' - 'dataUrl' order by sort), '[]'::jsonb)
      from jsonb_array_elements(private.codex_comment_entries(p_values ->> ('__tab_files__:' || (t ->> 'id'))))
        with ordinality as entries(f, sort))
  ) order by ord), '[]'::jsonb)
  from jsonb_array_elements(p_def -> 'tabs') with ordinality as tabs(t, ord)
  where t ->> 'kind' = 'files';
$$;

-- Modify file metadata under the record lock. Physical removal is done by the
-- Storage API after the commit and can be retried with the same request ID.
create function public.codex_task_file_change(
  p_token text, p_task_id text, p_request_id uuid, p_action text, p_tab_id text,
  p_entry_id text, p_name text, p_parent_id text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_entity public.entities := private.codex_task_entity();
  v_record public.entity_records;
  v_tab jsonb := private.codex_task_files_tab(v_entity.definition, p_tab_id);
  v_key text := '__tab_files__:' || (v_tab ->> 'id');
  v_entries jsonb;
  v_entry jsonb;
  v_id text := p_entry_id;
  v_name text := btrim(p_name);
  v_path text;
  v_result jsonb;
begin
  if p_request_id is null or v_tab is null or p_action not in ('create_folder', 'rename', 'remove') then
    raise exception 'Укажите действие и вкладку файлов' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, 'task_file_' || p_action);
  if v_result is not null then return v_result; end if;
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_entries := private.codex_comment_entries(v_record.field_values ->> v_key);
  if p_action = 'create_folder' then
    if p_parent_id is not null and not exists (
      select 1 from jsonb_array_elements(v_entries) f where f ->> 'id' = p_parent_id and f ->> 'kind' = 'folder'
    ) then raise exception 'Родительская папка не найдена' using errcode = '22023'; end if;
    v_id := gen_random_uuid()::text;
    v_entry := jsonb_build_object('id', v_id, 'kind', 'folder', 'parentId', p_parent_id,
      'createdAt', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  else
    select f into v_entry from jsonb_array_elements(v_entries) f where f ->> 'id' = v_id;
    if not found then raise exception 'Файл или папка не найдены' using errcode = '22023'; end if;
  end if;
  if p_action = 'remove' then
    if exists (select 1 from jsonb_array_elements(v_entries) f where f ->> 'parentId' = v_id) then
      raise exception 'Сначала освободите папку' using errcode = '22023';
    end if;
    v_path := v_entry ->> 'storagePath';
    if not private.codex_task_owns_file_path(v_entity.id, v_record.id, v_path) then v_path := null; end if;
    select coalesce(jsonb_agg(f order by ord), '[]'::jsonb) into v_entries
    from jsonb_array_elements(v_entries) with ordinality as entries(f, ord) where f ->> 'id' <> v_id;
  else
    if coalesce(length(v_name), 0) not between 1 and 255 or strpos(v_name, '/') > 0
      or strpos(v_name, chr(92)) > 0 or v_name ~ '[[:cntrl:]]' then
      raise exception 'Укажите допустимое имя файла или папки' using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements(v_entries) f
      where f ->> 'id' <> v_id and f ->> 'parentId' is not distinct from v_entry ->> 'parentId'
        and lower(f ->> 'name') = lower(v_name)) then
      raise exception 'Это имя уже занято в папке' using errcode = '22023';
    end if;
    v_entry := v_entry || jsonb_build_object('name', v_name);
    if p_action = 'create_folder' then v_entries := v_entries || jsonb_build_array(v_entry);
    else
      select jsonb_agg(case when f ->> 'id' = v_id then v_entry else f end order by ord) into v_entries
      from jsonb_array_elements(v_entries) with ordinality as entries(f, ord);
    end if;
  end if;
  update public.entity_records
  set field_values = field_values || jsonb_build_object(v_key, v_entries::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  -- A mirrored file may still be referenced by a file field or another tab.
  if v_path is not null and exists (
    select 1 from jsonb_each_text(v_record.field_values) f where strpos(f.value, v_path) > 0
  ) then v_path := null; end if;
  return private.codex_remember(p_request_id, v_user, 'task_file_' || p_action, jsonb_build_object(
    'taskId', v_record.id, 'entityId', v_entity.id, 'tabId', v_tab ->> 'id', 'entryId', v_id,
    'name', v_entry ->> 'name', 'removed', p_action = 'remove', 'path', v_path
  ));
end;
$$;

create function public.codex_task_file_path(p_token text, p_task_id text, p_entry_id text, p_comment_id text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_record public.entity_records;
  v_entity public.entities := private.codex_task_entity();
  v_entry jsonb;
  v_path text;
begin
  perform private.codex_require(p_token);
  v_record := private.codex_task_record(p_task_id);
  if p_comment_id is not null then
    select a into v_entry
    from jsonb_array_elements(private.codex_comment_entries(v_record.field_values ->>
      ('__tab_records__:' || (private.codex_config() #>> '{task,commentsTab}')))) c
    cross join lateral jsonb_array_elements(coalesce(nullif(c -> 'attachments', 'null'), '[]')) a
    where c ->> 'id' = p_comment_id and a ->> 'id' = p_entry_id limit 1;
  else
    select f into v_entry
    from jsonb_array_elements(v_entity.definition -> 'tabs') t
    cross join lateral jsonb_array_elements(private.codex_comment_entries(
      v_record.field_values ->> ('__tab_files__:' || (t ->> 'id')))) f
    where t ->> 'kind' = 'files' and f ->> 'kind' = 'file' and f ->> 'id' = p_entry_id limit 1;
  end if;
  v_path := v_entry ->> 'storagePath';
  if not private.codex_task_owns_file_path(v_entity.id, v_record.id, v_path) then
    raise exception 'Файл задачи недоступен для скачивания' using errcode = '22023';
  end if;
  return jsonb_build_object('path', v_path, 'fileName', v_entry ->> 'name');
end;
$$;

create function public.codex_task_comment_write(
  p_token text, p_task_id text, p_request_id uuid, p_comment_id text, p_action text,
  p_text text, p_links jsonb, p_files jsonb, p_remove_attachment_ids text[]
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_profile text := private.codex_profile_id(v_user);
  v_entity public.entities := private.codex_task_entity();
  v_record public.entity_records;
  v_key text := '__tab_records__:' || (private.codex_config() #>> '{task,commentsTab}');
  v_comments jsonb;
  v_comment jsonb;
  v_attachments jsonb;
  v_links jsonb;
  v_body text;
  v_remove text[] := coalesce(p_remove_attachment_ids, '{}'::text[]);
  v_paths jsonb := '[]'::jsonb;
  v_now text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_kind text := case when p_action = 'add' then 'add_comment' else 'task_comment_' || p_action end;
  v_result jsonb;
begin
  if p_request_id is null or p_action not in ('add', 'edit', 'remove') or length(coalesce(p_text, '')) > 5000 then
    raise exception 'Неверные параметры комментария' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  v_result := private.codex_replay(p_request_id, v_user, v_kind);
  if v_result is not null then return v_result; end if;
  select * into v_record from public.entity_records where id = p_task_id and entity_id = v_entity.id for update;
  if not found then raise exception 'Задача не найдена' using errcode = '22023'; end if;
  v_comments := private.codex_comment_entries(v_record.field_values ->> v_key);
  if p_action = 'add' then
    p_comment_id := gen_random_uuid()::text;
    v_comment := jsonb_build_object('id', p_comment_id, 'authorId', v_profile, 'createdAt', v_now, 'editedAt', null);
  else
    select c into v_comment from jsonb_array_elements(v_comments) c where c ->> 'id' = p_comment_id;
    if not found then raise exception 'Комментарий не найден' using errcode = '22023'; end if;
    if v_profile is null or v_comment ->> 'authorId' is distinct from v_profile then
      raise exception 'Изменять можно только свои комментарии' using errcode = '42501';
    end if;
  end if;
  v_attachments := coalesce(nullif(v_comment -> 'attachments', 'null'), '[]');
  select coalesce(jsonb_agg(a ->> 'storagePath'), '[]'::jsonb) into v_paths
  from jsonb_array_elements(v_attachments) a
  where (p_action = 'remove' or a ->> 'id' = any(v_remove))
    and private.codex_task_owns_file_path(v_entity.id, v_record.id, a ->> 'storagePath');
  if p_action = 'remove' then
    select coalesce(jsonb_agg(c order by ord), '[]'::jsonb) into v_comments
    from jsonb_array_elements(v_comments) with ordinality as entries(c, ord) where c ->> 'id' <> p_comment_id;
  else
    select coalesce(jsonb_agg(a order by ord), '[]'::jsonb) into v_attachments
    from jsonb_array_elements(v_attachments) with ordinality as entries(a, ord) where not (a ->> 'id' = any(v_remove));
    v_attachments := v_attachments || private.codex_task_uploaded_files(v_entity.id, v_record.id, v_user, p_request_id, p_files);
    v_links := coalesce(nullif(v_comment -> 'links', 'null'), '[]');
    if p_links is not null then
      if jsonb_typeof(p_links) <> 'array' or jsonb_array_length(p_links) > 10 or exists (
        select 1 from jsonb_array_elements(p_links) l
        where coalesce(l ->> 'url', '') !~* '^https?://[^[:space:]]+$'
          or length(l ->> 'url') > 2048 or length(l ->> 'title') > 200
      ) then raise exception 'Укажите до 10 ссылок HTTP или HTTPS' using errcode = '22023'; end if;
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', gen_random_uuid(), 'url', l ->> 'url', 'title', nullif(l ->> 'title', '')
      ) order by ord), '[]'::jsonb) into v_links
      from jsonb_array_elements(p_links) with ordinality as links(l, ord);
    end if;
    v_body := coalesce(btrim(p_text), v_comment ->> 'text', '');
    if v_body = '' and v_attachments = '[]'::jsonb and v_links = '[]'::jsonb then
      raise exception 'Введите текст, добавьте файл или ссылку' using errcode = '22023';
    end if;
    v_comment := v_comment || jsonb_build_object('text', v_body, 'attachments', v_attachments, 'links', v_links);
    if p_action = 'add' then v_comments := jsonb_build_array(v_comment) || v_comments;
    else
      v_comment := v_comment || jsonb_build_object('editedAt', v_now);
      select jsonb_agg(case when c ->> 'id' = p_comment_id then v_comment else c end order by ord) into v_comments
      from jsonb_array_elements(v_comments) with ordinality as entries(c, ord);
    end if;
  end if;
  update public.entity_records set field_values = field_values || jsonb_build_object(v_key, v_comments::text), updated_at = now()
  where id = v_record.id returning * into v_record;
  select coalesce(jsonb_agg(distinct p), '[]'::jsonb) into v_paths from jsonb_array_elements_text(v_paths) p
  where not exists (select 1 from jsonb_each_text(v_record.field_values) f where strpos(f.value, p) > 0);
  return private.codex_remember(p_request_id, v_user, v_kind, jsonb_build_object(
    'taskId', v_record.id, 'entityId', v_entity.id, 'commentId', p_comment_id, 'deleted', p_action = 'remove', 'paths', v_paths
  ));
end;
$$;

revoke all on function private.codex_task_file_prefix(text, text, uuid, uuid),
  private.codex_task_owns_file_path(text, text, text),
  private.codex_task_uploaded_files(text, text, uuid, uuid, jsonb), private.codex_task_files_tab(jsonb, text),
  private.codex_task_default_folder_name(jsonb, text), private.codex_task_default_folder_entry(jsonb, text),
  private.codex_task_file_tabs(jsonb, jsonb) from public, anon, authenticated, service_role;

revoke all on function public.codex_task_upload_target(text, text, uuid),
  public.codex_task_write_result(text, uuid, text),
  public.codex_task_attach_files(text, text, uuid, text, text, jsonb, jsonb),
  public.codex_task_file_change(text, text, uuid, text, text, text, text, text),
  public.codex_task_file_path(text, text, text, text),
  public.codex_task_comment_write(text, text, uuid, text, text, text, jsonb, jsonb, text[])
from public, anon, authenticated, service_role;

grant execute on function public.codex_task_upload_target(text, text, uuid),
  public.codex_task_write_result(text, uuid, text),
  public.codex_task_attach_files(text, text, uuid, text, text, jsonb, jsonb),
  public.codex_task_file_change(text, text, uuid, text, text, text, text, text),
  public.codex_task_file_path(text, text, text, text),
  public.codex_task_comment_write(text, text, uuid, text, text, text, jsonb, jsonb, text[])
to service_role;

notify pgrst, 'reload schema';

commit;
