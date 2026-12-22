-- Reply-to for news feed comments (chat-style quotes).

alter table public.feed_comments
  add column if not exists reply_to_id text
    references public.feed_comments (id) on delete set null;

create index if not exists feed_comments_reply_to_idx
  on public.feed_comments (reply_to_id)
  where reply_to_id is not null and deleted_at is null;

-- Include reply_to_id in post payloads.
create or replace function public.feed_build_post_json(p_post_id text, p_ctx jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_post public.feed_posts%rowtype;
  v_user text := p_ctx ->> 'user_id';
  v_legal jsonb;
  v_cities jsonb;
  v_attachments jsonb;
  v_links jsonb;
  v_comments jsonb;
  v_poll_id text;
  v_poll jsonb;
  v_comment_count int;
begin
  select * into v_post from public.feed_posts where id = p_post_id;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x), '[]'::jsonb)
  into v_legal
  from (
    select legal_entity_id as x
    from public.feed_post_legal_entities
    where post_id = p_post_id
    order by legal_entity_id
  ) s;

  select coalesce(jsonb_agg(to_jsonb(x) order by x), '[]'::jsonb)
  into v_cities
  from (
    select city_id as x
    from public.feed_post_cities
    where post_id = p_post_id
    order by city_id
  ) s;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', a.id,
      'file_name', a.file_name,
      'extension', a.extension,
      'size_bytes', a.size_bytes,
      'mime_type', a.mime_type,
      'storage_path', a.storage_path,
      'sort_order', a.sort_order,
      'created_at', a.created_at
    ) order by a.sort_order, a.created_at
  ), '[]'::jsonb)
  into v_attachments
  from public.feed_attachments a
  where a.post_id = p_post_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', l.id,
      'kind', l.kind,
      'url', l.url,
      'title', l.title,
      'sort_order', l.sort_order
    ) order by l.sort_order, l.created_at
  ), '[]'::jsonb)
  into v_links
  from public.feed_links l
  where l.post_id = p_post_id;

  select count(*)::int into v_comment_count
  from public.feed_comments c
  where c.post_id = p_post_id and c.deleted_at is null;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'author_id', c.author_id,
      'body', c.body,
      'reply_to_id', c.reply_to_id,
      'edited_at', c.edited_at,
      'created_at', c.created_at
    ) order by c.created_at asc
  ), '[]'::jsonb)
  into v_comments
  from public.feed_comments c
  where c.post_id = p_post_id and c.deleted_at is null;

  select id into v_poll_id from public.feed_polls where post_id = p_post_id;
  if v_poll_id is not null then
    v_poll := public.feed_build_poll_json(v_poll_id, v_user);
  else
    v_poll := null;
  end if;

  return jsonb_build_object(
    'id', v_post.id,
    'author_id', v_post.author_id,
    'title', v_post.title,
    'body', v_post.body,
    'targets_all', v_post.targets_all,
    'legal_entity_ids', coalesce(v_legal, '[]'::jsonb),
    'targets_all_cities', coalesce(v_post.targets_all_cities, true),
    'city_ids', coalesce(v_cities, '[]'::jsonb),
    'created_at', v_post.created_at,
    'updated_at', v_post.updated_at,
    'edited_at', v_post.edited_at,
    'attachments', coalesce(v_attachments, '[]'::jsonb),
    'links', coalesce(v_links, '[]'::jsonb),
    'poll', v_poll,
    'comments', coalesce(v_comments, '[]'::jsonb),
    'comment_count', coalesce(v_comment_count, 0),
    'can_manage', public.feed_can_manage_post(p_post_id, p_ctx)
  );
end;
$$;

-- Recreate add-comment with optional reply target (keeps 2-arg callers working).
drop function if exists public.feed_add_comment(text, text);

create or replace function public.feed_add_comment(
  p_post_id text,
  p_body text,
  p_reply_to_id text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_uid text := v_ctx ->> 'user_id';
  v_body text := nullif(trim(coalesce(p_body, '')), '');
  v_reply_to text := nullif(trim(coalesce(p_reply_to_id, '')), '');
  v_id text;
  v_created_at timestamptz;
begin
  if not public.feed_post_visible_to_viewer(p_post_id, v_ctx) then
    raise exception 'Публикация недоступна';
  end if;
  if v_body is null then
    raise exception 'Введите текст комментария';
  end if;

  if v_reply_to is not null and not exists (
    select 1
    from public.feed_comments c
    where c.id = v_reply_to
      and c.post_id = p_post_id
      and c.deleted_at is null
  ) then
    raise exception 'Комментарий для ответа не найден';
  end if;

  insert into public.feed_comments (post_id, author_id, body, reply_to_id)
  values (p_post_id, v_uid, v_body, v_reply_to)
  returning id, created_at into v_id, v_created_at;

  perform public.feed_audit('comment.create', p_post_id, v_id);

  return jsonb_build_object(
    'id', v_id,
    'author_id', v_uid,
    'body', v_body,
    'reply_to_id', v_reply_to,
    'edited_at', null,
    'created_at', v_created_at
  );
end;
$$;

create or replace function public.feed_edit_comment(
  p_comment_id text,
  p_body text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_uid text := v_ctx ->> 'user_id';
  v_body text := nullif(trim(coalesce(p_body, '')), '');
  v_row public.feed_comments%rowtype;
  v_edited_at timestamptz;
begin
  select * into v_row from public.feed_comments where id = p_comment_id;
  if not found or v_row.deleted_at is not null then
    raise exception 'Комментарий не найден';
  end if;
  if not public.feed_post_visible_to_viewer(v_row.post_id, v_ctx) then
    raise exception 'Публикация недоступна';
  end if;
  if v_row.author_id is distinct from v_uid
     and not coalesce((v_ctx ->> 'is_admin')::boolean, false) then
    raise exception 'Можно редактировать только свой комментарий';
  end if;
  if v_body is null then
    raise exception 'Введите текст комментария';
  end if;

  update public.feed_comments
  set body = v_body, edited_at = now()
  where id = p_comment_id
  returning edited_at into v_edited_at;

  perform public.feed_audit('comment.edit', v_row.post_id, p_comment_id);

  return jsonb_build_object(
    'id', p_comment_id,
    'author_id', v_row.author_id,
    'body', v_body,
    'reply_to_id', v_row.reply_to_id,
    'edited_at', v_edited_at,
    'created_at', v_row.created_at
  );
end;
$$;

grant execute on function public.feed_add_comment(text, text, text)
  to authenticated, service_role;
grant execute on function public.feed_edit_comment(text, text)
  to authenticated, service_role;
grant execute on function public.feed_build_post_json(text, jsonb)
  to authenticated, service_role;
