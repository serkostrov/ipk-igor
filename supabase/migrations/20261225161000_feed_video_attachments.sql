-- Feed attachments: allow common video containers and a higher size limit
-- for video. Documents and images stay at 25 MB.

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
  v_max_bytes bigint := case
    when v_ext in (
      'mp4', 'm4v', 'mov', 'avi', 'mkv', 'webm',
      'mpg', 'mpeg', 'mpe', '3gp', '3g2', 'ogv', 'wmv', 'flv'
    ) then 104857600
    else 26214400
  end;
begin
  if not public.feed_can_manage_post(p_post_id, v_ctx) then
    raise exception 'Нет права добавлять вложения';
  end if;
  if v_name is null or v_path is null then
    raise exception 'Некорректное вложение';
  end if;
  if coalesce(p_size_bytes, 0) <= 0 or p_size_bytes > v_max_bytes then
    raise exception 'Файл превышает допустимый размер';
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

update storage.buckets
set file_size_limit = 104857600
where id = 'feed-files';

create or replace function private.codex_feed_attach_files(
  p_post_id text, p_user uuid, p_request_id uuid, p_files jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_file jsonb;
  v_upload_id uuid;
  v_name text;
  v_ext text;
  v_path text;
  v_metadata jsonb;
  v_order int;
begin
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) > 10 then
    raise exception 'Передайте до 10 вложений' using errcode = '22023';
  end if;
  if (select count(distinct (f ->> 'uploadId')::uuid) from jsonb_array_elements(p_files) f)
     <> jsonb_array_length(p_files) then
    raise exception 'В списке есть повторяющиеся или пустые идентификаторы загрузки' using errcode = '22023';
  end if;

  select coalesce(max(sort_order) + 1, 0) into v_order
  from public.feed_attachments where post_id = p_post_id;
  for v_file in select * from jsonb_array_elements(p_files)
  loop
    v_upload_id := (v_file ->> 'uploadId')::uuid;
    v_name := btrim(v_file ->> 'fileName');
    if v_name is null or char_length(v_name) not between 1 and 255
       or v_name ~ '[[:cntrl:]/\\]' then
      raise exception 'Некорректное имя файла' using errcode = '22023';
    end if;
    v_ext := lower(coalesce(substring(v_name from '\.([^.]+)$'), ''));
    if v_ext <> '' and v_ext not in (
      'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf',
      'png', 'jpg', 'jpeg', 'gif', 'webp',
      'mp4', 'm4v', 'mov', 'avi', 'mkv', 'webm',
      'mpg', 'mpeg', 'mpe', '3gp', '3g2', 'ogv', 'wmv', 'flv'
    ) then
      raise exception 'Данный тип файла запрещён для загрузки' using errcode = '22023';
    end if;

    v_path := private.codex_feed_upload_prefix(p_post_id, p_user, p_request_id) || v_upload_id::text;
    select metadata into v_metadata
    from storage.objects where bucket_id = 'feed-files' and name = v_path;
    if not found then
      raise exception 'Файл «%» ещё не загружен', v_name using errcode = '22023';
    end if;

    perform public.feed_add_attachment(
      p_post_id, v_name, v_ext, (v_metadata ->> 'size')::bigint,
      v_metadata ->> 'mimetype', v_path, v_order
    );
    v_order := v_order + 1;
  end loop;
end;
$$;

revoke all on function private.codex_feed_attach_files(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
