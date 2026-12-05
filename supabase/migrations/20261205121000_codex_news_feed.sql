begin;

-- A reserved ID lets Storage receive the files before a post becomes visible.
-- The browser entry point keeps its signature and still generates its own ID.
create or replace function private.feed_create_post_with_id(
  p_id text, p_title text, p_body text, p_targets_all boolean,
  p_legal_entity_ids text[], p_links jsonb, p_poll jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_title text := nullif(btrim(p_title), '');
  v_body text := nullif(btrim(p_body), '');
begin
  if not coalesce((v_ctx ->> 'can_access')::boolean, false) then
    raise exception 'Нет доступа к ленте';
  end if;
  if not coalesce((v_ctx ->> 'can_create')::boolean, false)
     and not coalesce((v_ctx ->> 'is_admin')::boolean, false) then
    raise exception 'Нет права создавать публикации';
  end if;
  if v_title is null then raise exception 'Укажите заголовок'; end if;
  if v_body is null then raise exception 'Укажите текст публикации'; end if;

  insert into public.feed_posts (id, author_id, title, body, targets_all)
  values (p_id, v_ctx ->> 'user_id', v_title, v_body, coalesce(p_targets_all, false));
  perform public.feed_replace_audience(p_id, coalesce(p_targets_all, false), p_legal_entity_ids);
  perform public.feed_replace_links(p_id, p_links);
  perform public.feed_replace_poll(p_id, p_poll);
  perform public.feed_audit('post.create', p_id, null, jsonb_build_object('title', v_title));
  return public.feed_build_post_json(p_id, v_ctx);
end;
$$;

revoke all on function private.feed_create_post_with_id(text, text, text, boolean, text[], jsonb, jsonb)
  from public, anon, authenticated, service_role;

create or replace function public.feed_create_post(
  p_title text,
  p_body text,
  p_targets_all boolean default false,
  p_legal_entity_ids text[] default array[]::text[],
  p_links jsonb default '[]'::jsonb,
  p_poll jsonb default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.feed_create_post_with_id(
    gen_random_uuid()::text, p_title, p_body, p_targets_all, p_legal_entity_ids, p_links, p_poll
  );
$$;

-- A PATCH from MCP can leave audience, links or poll intact. The browser
-- wrapper retains the existing replacement and keep-poll semantics.
create or replace function private.feed_update_post_fields(
  p_id text, p_title text, p_body text, p_targets_all boolean,
  p_legal_entity_ids text[], p_links jsonb, p_poll jsonb,
  p_keep_voted_poll boolean, p_preserve_poll boolean
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_title text := nullif(btrim(p_title), '');
  v_body text := nullif(btrim(p_body), '');
begin
  perform 1 from public.feed_posts where id = p_id for update;
  if not public.feed_can_manage_post(p_id, v_ctx) then
    raise exception 'Нет права редактировать публикацию';
  end if;
  if v_title is null then raise exception 'Укажите заголовок'; end if;
  if v_body is null then raise exception 'Укажите текст публикации'; end if;

  update public.feed_posts
  set title = v_title, body = v_body, edited_at = now(), updated_at = now()
  where id = p_id;
  if p_targets_all is not null then
    perform public.feed_replace_audience(p_id, p_targets_all, p_legal_entity_ids);
  end if;
  if p_links is not null then perform public.feed_replace_links(p_id, p_links); end if;
  if not p_preserve_poll then
    perform 1 from public.feed_polls where post_id = p_id for update;
    if not coalesce(p_keep_voted_poll, false) or not exists (
      select 1 from public.feed_polls p
      join public.feed_poll_votes v on v.poll_id = p.id where p.post_id = p_id
    ) then
      perform public.feed_replace_poll(p_id, p_poll);
    end if;
  end if;
  perform public.feed_audit('post.update', p_id, null, jsonb_build_object('title', v_title));
  return public.feed_build_post_json(p_id, v_ctx);
end;
$$;

revoke all on function private.feed_update_post_fields(text, text, text, boolean, text[], jsonb, jsonb, boolean, boolean)
  from public, anon, authenticated, service_role;

create or replace function public.feed_update_post(
  p_id text,
  p_title text,
  p_body text,
  p_targets_all boolean default false,
  p_legal_entity_ids text[] default array[]::text[],
  p_links jsonb default '[]'::jsonb,
  p_poll jsonb default null,
  p_keep_poll boolean default false
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.feed_update_post_fields(
    p_id, p_title, p_body, coalesce(p_targets_all, false), p_legal_entity_ids,
    coalesce(p_links, '[]'::jsonb), p_poll, p_keep_poll, false
  );
$$;

-- Serialize attachment limits across the browser and MCP upload finalization.
create or replace function private.feed_guard_attachment_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.feed_posts where id = new.post_id for update;
  if (select count(*) from public.feed_attachments where post_id = new.post_id) >= 10 then
    raise exception 'Не более 10 вложений на публикацию';
  end if;
  return new;
end;
$$;

revoke all on function private.feed_guard_attachment_limit() from public, anon, authenticated, service_role;
drop trigger if exists feed_guard_attachment_limit on public.feed_attachments;
create trigger feed_guard_attachment_limit before insert on public.feed_attachments
  for each row execute function private.feed_guard_attachment_limit();

create index if not exists feed_posts_page_idx
  on public.feed_posts (created_at desc, id desc) where deleted_at is null;

create or replace function public.codex_feed_list_page(
  p_token text, p_limit int, p_before timestamptz, p_before_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ctx jsonb;
begin
  perform private.codex_require(p_token);
  v_ctx := public.feed_viewer_context();
  if not coalesce((v_ctx ->> 'can_access')::boolean, false) then
    raise exception 'Нет доступа к ленте';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'title', p.title, 'body', left(p.body, 500), 'createdAt', p.created_at
    ) order by p.created_at desc, p.id desc), '[]'::jsonb)
    from (
      select f.id, f.title, f.body, f.created_at
      from public.feed_posts f
      where f.deleted_at is null
        and (p_before is null or (f.created_at, f.id) < (p_before, p_before_id))
        and public.feed_post_visible_to_viewer(f.id, v_ctx)
      order by f.created_at desc, f.id desc
      limit least(greatest(coalesce(p_limit, 10), 1), 30)
    ) p
  );
end;
$$;

create or replace function public.codex_feed_get(p_token text, p_post_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.codex_require(p_token);
  return public.feed_get_post(p_post_id);
end;
$$;

create or replace function private.codex_feed_replay(p_id uuid, p_user uuid, p_kind text)
returns jsonb
language plpgsql
set search_path = ''
as $$
begin
  if p_id is null then
    raise exception 'Укажите requestId' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  return private.codex_replay(p_id, p_user, p_kind);
end;
$$;

create or replace function private.codex_feed_upload_prefix(p_post_id text, p_user uuid, p_request_id uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select p_post_id || '/codex/' || p_user::text || '/' || p_request_id::text || '/';
$$;

revoke all on function private.codex_feed_replay(uuid, uuid, text),
  private.codex_feed_upload_prefix(text, uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.codex_feed_upload_target(
  p_token text, p_request_id uuid, p_post_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_kind text := case when p_post_id is null then 'feed_publish' else 'feed_update' end;
  v_result jsonb := private.codex_feed_replay(p_request_id, v_user, v_kind);
  v_ctx jsonb := public.feed_viewer_context();
  v_post_id text := coalesce(p_post_id, p_request_id::text);
  v_count int := 0;
begin
  if v_result is not null then
    return jsonb_build_object('result', v_result);
  end if;
  if p_post_id is null then
    if not coalesce((v_ctx ->> 'can_access')::boolean, false)
       or not (coalesce((v_ctx ->> 'can_create')::boolean, false)
               or coalesce((v_ctx ->> 'is_admin')::boolean, false)) then
      raise exception 'Нет права создавать публикации' using errcode = '42501';
    end if;
  else
    if not public.feed_can_manage_post(p_post_id, v_ctx) then
      raise exception 'Нет права добавлять вложения' using errcode = '42501';
    end if;
    select count(*) into v_count from public.feed_attachments where post_id = p_post_id;
  end if;
  return jsonb_build_object(
    'prefix', private.codex_feed_upload_prefix(v_post_id, v_user, p_request_id),
    'remaining', greatest(10 - v_count, 0)
  );
end;
$$;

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
      'png', 'jpg', 'jpeg', 'gif', 'webp'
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

create or replace function public.codex_feed_write(
  p_token text, p_request_id uuid, p_post_id text, p_changes jsonb, p_files jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_kind text := case when p_post_id is null then 'feed_publish' else 'feed_update' end;
  v_result jsonb := private.codex_feed_replay(p_request_id, v_user, v_kind);
  v_post_id text := coalesce(p_post_id, p_request_id::text);
  v_row public.feed_posts%rowtype;
  v_ctx jsonb := public.feed_viewer_context();
  v_targets_all boolean;
  v_legal_ids text[];
begin
  if v_result is not null then return v_result; end if;
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'Некорректные поля публикации' using errcode = '22023';
  end if;
  if p_changes ? 'legalEntityIds' then
    v_legal_ids := array(select jsonb_array_elements_text(p_changes -> 'legalEntityIds'));
    v_targets_all := cardinality(v_legal_ids) = 0;
  end if;

  if p_post_id is null then
    perform private.feed_create_post_with_id(
      v_post_id, p_changes ->> 'title', p_changes ->> 'body',
      coalesce(v_targets_all, true), coalesce(v_legal_ids, array[]::text[]),
      p_changes -> 'links', p_changes -> 'poll'
    );
  else
    select * into v_row from public.feed_posts where id = p_post_id for update;
    if not found or not public.feed_can_manage_post(p_post_id, v_ctx) then
      raise exception 'Нет права редактировать публикацию' using errcode = '42501';
    end if;
    if p_changes <> '{}'::jsonb then
      if p_changes ? 'poll' then
        perform 1 from public.feed_polls where post_id = p_post_id for update;
        if exists (
          select 1 from public.feed_polls p
          join public.feed_poll_votes v on v.poll_id = p.id where p.post_id = p_post_id
        ) then
          raise exception 'Опрос уже содержит голоса' using errcode = '22023';
        end if;
      end if;
      perform private.feed_update_post_fields(
        p_post_id, coalesce(p_changes ->> 'title', v_row.title), coalesce(p_changes ->> 'body', v_row.body),
        v_targets_all, v_legal_ids, p_changes -> 'links', p_changes -> 'poll', true, not (p_changes ? 'poll')
      );
    end if;
  end if;

  perform private.codex_feed_attach_files(v_post_id, v_user, p_request_id, p_files);
  v_result := jsonb_build_object(
    'postId', v_post_id,
    'title', (select title from public.feed_posts where id = v_post_id),
    'attachmentCount', jsonb_array_length(p_files)
  );
  return private.codex_remember(p_request_id, v_user, v_kind, v_result);
end;
$$;

create or replace function public.codex_feed_action(
  p_token text, p_request_id uuid, p_action text, p_id text, p_body text, p_option_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.codex_require(p_token);
  v_kind text := 'feed_' || p_action;
  v_result jsonb := private.codex_feed_replay(p_request_id, v_user, v_kind);
  v_path text;
begin
  if v_result is not null then return v_result; end if;
  case p_action
    when 'delete_post' then
      perform public.feed_soft_delete_post(p_id);
      v_result := jsonb_build_object('postId', p_id, 'deleted', true);
    when 'add_comment' then
      v_result := public.feed_add_comment(p_id, p_body);
    when 'edit_comment' then
      v_result := public.feed_edit_comment(p_id, p_body);
    when 'delete_comment' then
      perform public.feed_delete_comment(p_id);
      v_result := jsonb_build_object('commentId', p_id, 'deleted', true);
    when 'vote' then
      v_result := public.feed_vote_poll(p_id, p_option_ids);
    when 'remove_attachment' then
      select a.storage_path into v_path
      from public.feed_attachments a where a.id = p_id for update;
      perform public.feed_remove_attachment(p_id);
      -- Older data can have multiple attachment rows referencing the same object.
      if exists (select 1 from public.feed_attachments where storage_path = v_path) then
        v_path := null;
      end if;
      v_result := jsonb_build_object('attachmentId', p_id, 'deleted', true, 'path', v_path);
    else
      raise exception 'Неизвестное действие ленты' using errcode = '22023';
  end case;
  return private.codex_remember(p_request_id, v_user, v_kind, v_result);
end;
$$;

create or replace function public.codex_feed_attachment(p_token text, p_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attachment public.feed_attachments%rowtype;
begin
  perform private.codex_require(p_token);
  select * into v_attachment from public.feed_attachments where id = p_id;
  if not found or not public.feed_can_access_post(v_attachment.post_id) then
    raise exception 'Вложение недоступно' using errcode = '42501';
  end if;
  return jsonb_build_object('path', v_attachment.storage_path, 'fileName', v_attachment.file_name);
end;
$$;

-- Staged objects are private until an attachment row links them to the post.
create or replace function public.feed_can_read_file(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.feed_can_access_post(split_part(p_path, '/', 1))
    and (split_part(p_path, '/', 2) <> 'codex' or exists (
      select 1 from public.feed_attachments
      where post_id = split_part(p_path, '/', 1) and storage_path = p_path
    ));
$$;

revoke all on function public.feed_can_read_file(text) from public, anon;
grant execute on function public.feed_can_read_file(text) to authenticated, service_role;
drop policy if exists feed_files_select on storage.objects;
create policy feed_files_select on storage.objects for select to authenticated
  using (bucket_id = 'feed-files' and public.feed_can_read_file(name));

-- The existing browser uses paths <postId>/<uuid>[.<ext>].
-- Only the Edge Function and its signed upload links may write its reserved paths.
drop policy if exists feed_files_insert on storage.objects;
create policy feed_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'feed-files' and split_part(name, '/', 2) <> 'codex'
    and public.feed_can_manage_post(split_part(name, '/', 1)));
drop policy if exists feed_files_update on storage.objects;
create policy feed_files_update on storage.objects for update to authenticated
  using (bucket_id = 'feed-files' and split_part(name, '/', 2) <> 'codex'
    and public.feed_can_manage_post(split_part(name, '/', 1)))
  with check (bucket_id = 'feed-files' and split_part(name, '/', 2) <> 'codex'
    and public.feed_can_manage_post(split_part(name, '/', 1)));
drop policy if exists feed_files_delete on storage.objects;
create policy feed_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'feed-files' and split_part(name, '/', 2) <> 'codex'
    and public.feed_can_manage_post(split_part(name, '/', 1)));

revoke all on function public.codex_feed_list_page(text, int, timestamptz, text),
  public.codex_feed_get(text, text), public.codex_feed_upload_target(text, uuid, text),
  public.codex_feed_write(text, uuid, text, jsonb, jsonb),
  public.codex_feed_action(text, uuid, text, text, text, text[]),
  public.codex_feed_attachment(text, text)
  from public, anon, authenticated;
grant execute on function public.codex_feed_list_page(text, int, timestamptz, text),
  public.codex_feed_get(text, text), public.codex_feed_upload_target(text, uuid, text),
  public.codex_feed_write(text, uuid, text, jsonb, jsonb),
  public.codex_feed_action(text, uuid, text, text, text, text[]),
  public.codex_feed_attachment(text, text)
  to service_role;

notify pgrst, 'reload schema';
commit;
