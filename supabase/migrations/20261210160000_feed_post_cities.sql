-- Post visibility by employee city (Users.«Город»), independent of юрлица.
-- targets_all_cities = true → no city filter (default, keeps legacy posts visible).

alter table public.feed_posts
  add column if not exists targets_all_cities boolean not null default true;

create table if not exists public.feed_post_cities (
  post_id text not null references public.feed_posts (id) on delete cascade,
  city_id text not null,
  primary key (post_id, city_id)
);

create index if not exists feed_post_cities_city_id_idx
  on public.feed_post_cities (city_id);

alter table public.feed_post_cities enable row level security;

drop policy if exists "feed_post_cities_deny" on public.feed_post_cities;
create policy "feed_post_cities_deny"
  on public.feed_post_cities
  for all to authenticated
  using (false)
  with check (false);

grant select, insert, update, delete on public.feed_post_cities to service_role;

-- Resolve Users city field id from entity schema (name «Город» / city).
create or replace function public.feed_users_city_field_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select f->>'id'
  from public.entities e,
       lateral jsonb_array_elements(coalesce(e.definition->'fields', '[]'::jsonb)) as f
  where e.id = 'entity-system-users'
    and (
      lower(btrim(coalesce(f->>'name', ''))) in ('город', 'city')
      or lower(btrim(coalesce(f->>'name', ''))) like '%город%'
      or lower(btrim(coalesce(f->>'name', ''))) like '%city%'
    )
  order by
    case
      when lower(btrim(coalesce(f->>'name', ''))) in ('город', 'city') then 0
      else 1
    end,
    f->>'id'
  limit 1;
$$;

create or replace function public.feed_viewer_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_auth uuid := auth.uid();
  v_uid text;
  v_role_raw text;
  v_role_id text;
  v_roles jsonb;
  v_role jsonb;
  v_perms jsonb;
  v_is_admin boolean := false;
  v_can_access boolean := true;
  v_can_create boolean := false;
  v_legal_ids text[] := array[]::text[];
  v_legal_json jsonb;
  v_item text;
  v_city_field text;
  v_city_ids text[] := array[]::text[];
begin
  if v_auth is null then
    raise exception 'Необходима авторизация';
  end if;
  v_uid := v_auth::text;

  select nullif(trim(coalesce(r.field_values ->> 'field-system-users-role', '')), '')
  into v_role_raw
  from public.entity_records r
  where r.entity_id = 'entity-system-users'
    and r.auth_user_id = v_auth
  order by r.created_at asc nulls last
  limit 1;

  v_city_field := public.feed_users_city_field_id();
  if v_city_field is not null then
    select public.pts_ids(r.field_values ->> v_city_field)
    into v_city_ids
    from public.entity_records r
    where r.entity_id = 'entity-system-users'
      and r.auth_user_id = v_auth
    order by r.created_at asc nulls last
    limit 1;
    v_city_ids := coalesce(v_city_ids, array[]::text[]);
  end if;

  v_role_id := public.feed_parse_role_id(v_role_raw);
  if v_role_id is null or v_role_id = '' then
    v_role_id := 'role-system-employee';
  end if;

  select value -> 'roles'
  into v_roles
  from public.app_documents
  where key = 'roles'
  limit 1;

  if v_roles is null or jsonb_typeof(v_roles) <> 'array' then
    v_roles := '[]'::jsonb;
  end if;

  select elem
  into v_role
  from jsonb_array_elements(v_roles) as elem
  where elem ->> 'id' = v_role_id
  limit 1;

  v_perms := coalesce(v_role -> 'permissions', '{}'::jsonb);
  v_is_admin := v_role_id = 'role-system-admin';

  if v_is_admin then
    v_can_access := true;
    v_can_create := true;
    v_legal_ids := array[]::text[];
  else
    v_can_access := coalesce((v_perms ->> 'canAccessNewsFeed')::boolean, true);
    if v_perms ? 'canCreateNewsPosts' then
      v_can_create := coalesce((v_perms ->> 'canCreateNewsPosts')::boolean, false);
    else
      v_can_create := false;
    end if;

    v_legal_json := v_perms -> 'legalEntityIds';
    if jsonb_typeof(v_legal_json) = 'array' then
      for v_item in
        select trim(value)
        from jsonb_array_elements_text(v_legal_json) as t(value)
        where trim(value) <> ''
      loop
        v_legal_ids := array_append(v_legal_ids, v_item);
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'user_id', v_uid,
    'role_id', v_role_id,
    'is_admin', v_is_admin,
    'can_access', v_can_access,
    'can_create', v_can_create,
    'legal_entity_ids', to_jsonb(coalesce(v_legal_ids, array[]::text[])),
    'city_ids', to_jsonb(coalesce(v_city_ids, array[]::text[]))
  );
end;
$$;

create or replace function public.feed_post_visible_to_viewer(
  p_post_id text,
  p_ctx jsonb default null
) returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := coalesce(p_ctx, public.feed_viewer_context());
  v_targets_all boolean;
  v_targets_all_cities boolean;
  v_deleted timestamptz;
  v_author text;
  v_legal text[];
  v_viewer_legal text[];
  v_cities text[];
  v_viewer_cities text[];
begin
  if not coalesce((v_ctx ->> 'can_access')::boolean, false) then
    return false;
  end if;

  select targets_all, targets_all_cities, deleted_at, author_id
  into v_targets_all, v_targets_all_cities, v_deleted, v_author
  from public.feed_posts
  where id = p_post_id;

  if not found or v_deleted is not null then
    return false;
  end if;

  if coalesce((v_ctx ->> 'is_admin')::boolean, false) then
    return true;
  end if;

  -- Authors always see their own posts (even if city/юрлицо miss).
  if v_author is not null and v_author = (v_ctx ->> 'user_id') then
    return true;
  end if;

  -- Legal-entity axis (role allowlist).
  if not coalesce(v_targets_all, false) then
    select coalesce(array_agg(legal_entity_id), array[]::text[])
    into v_legal
    from public.feed_post_legal_entities
    where post_id = p_post_id;

    select coalesce(
      array(select jsonb_array_elements_text(v_ctx -> 'legal_entity_ids')),
      array[]::text[]
    ) into v_viewer_legal;

    -- Empty viewer allowlist = unrestricted (same as role.legalEntityIds []).
    if coalesce(cardinality(v_viewer_legal), 0) > 0 then
      if not exists (
        select 1
        from unnest(v_legal) as le(id)
        where le.id = any (v_viewer_legal)
      ) then
        return false;
      end if;
    end if;
  end if;

  -- City axis (Users.«Город» on the viewer profile).
  if not coalesce(v_targets_all_cities, true) then
    select coalesce(array_agg(city_id), array[]::text[])
    into v_cities
    from public.feed_post_cities
    where post_id = p_post_id;

    select coalesce(
      array(select jsonb_array_elements_text(v_ctx -> 'city_ids')),
      array[]::text[]
    ) into v_viewer_cities;

    if coalesce(cardinality(v_viewer_cities), 0) = 0 then
      return false;
    end if;

    if not exists (
      select 1
      from unnest(v_cities) as c(id)
      where c.id = any (v_viewer_cities)
    ) then
      return false;
    end if;
  end if;

  return true;
end;
$$;

create or replace function public.feed_replace_city_audience(
  p_post_id text,
  p_targets_all_cities boolean,
  p_city_ids text[]
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_id text;
begin
  delete from public.feed_post_cities where post_id = p_post_id;

  if coalesce(p_targets_all_cities, true) then
    update public.feed_posts
    set targets_all_cities = true
    where id = p_post_id;
    return;
  end if;

  v_ids := array(
    select distinct trim(x)
    from unnest(coalesce(p_city_ids, array[]::text[])) as t(x)
    where trim(x) <> ''
  );

  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Выберите хотя бы один город';
  end if;

  update public.feed_posts
  set targets_all_cities = false
  where id = p_post_id;

  foreach v_id in array v_ids
  loop
    insert into public.feed_post_cities (post_id, city_id)
    values (p_post_id, v_id)
    on conflict do nothing;
  end loop;
end;
$$;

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

-- Recreate create/update with city audience params.
-- Drop public SQL wrappers first (they depend on the private helpers).
drop function if exists public.feed_create_post(text, text, boolean, text[], jsonb, jsonb);
drop function if exists public.feed_create_post(text, text, boolean, text[], boolean, text[], jsonb, jsonb);
drop function if exists public.feed_create_post(text, text, boolean, text[], jsonb, jsonb, boolean, text[]);
drop function if exists public.feed_update_post(text, text, text, boolean, text[], jsonb, jsonb, boolean);
drop function if exists public.feed_update_post(text, text, text, boolean, text[], boolean, text[], jsonb, jsonb, boolean);
drop function if exists public.feed_update_post(text, text, text, boolean, text[], jsonb, jsonb, boolean, boolean, text[]);
drop function if exists private.feed_create_post_with_id(text, text, text, boolean, text[], jsonb, jsonb);
drop function if exists private.feed_create_post_with_id(text, text, text, boolean, text[], boolean, text[], jsonb, jsonb);
drop function if exists private.feed_update_post_fields(text, text, text, boolean, text[], jsonb, jsonb, boolean, boolean);
drop function if exists private.feed_update_post_fields(text, text, text, boolean, text[], boolean, text[], jsonb, jsonb, boolean, boolean);

create or replace function private.feed_create_post_with_id(
  p_id text,
  p_title text,
  p_body text,
  p_targets_all boolean,
  p_legal_entity_ids text[],
  p_targets_all_cities boolean,
  p_city_ids text[],
  p_links jsonb,
  p_poll jsonb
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

  insert into public.feed_posts (
    id, author_id, title, body, targets_all, targets_all_cities
  )
  values (
    p_id,
    v_ctx ->> 'user_id',
    v_title,
    v_body,
    coalesce(p_targets_all, false),
    coalesce(p_targets_all_cities, true)
  );
  perform public.feed_replace_audience(
    p_id, coalesce(p_targets_all, false), p_legal_entity_ids
  );
  perform public.feed_replace_city_audience(
    p_id, coalesce(p_targets_all_cities, true), p_city_ids
  );
  perform public.feed_replace_links(p_id, p_links);
  perform public.feed_replace_poll(p_id, p_poll);
  perform public.feed_audit(
    'post.create', p_id, null, jsonb_build_object('title', v_title)
  );
  return public.feed_build_post_json(p_id, v_ctx);
end;
$$;

revoke all on function private.feed_create_post_with_id(
  text, text, text, boolean, text[], boolean, text[], jsonb, jsonb
) from public, anon, authenticated, service_role;

create or replace function public.feed_create_post(
  p_title text,
  p_body text,
  p_targets_all boolean default false,
  p_legal_entity_ids text[] default array[]::text[],
  p_targets_all_cities boolean default true,
  p_city_ids text[] default array[]::text[],
  p_links jsonb default '[]'::jsonb,
  p_poll jsonb default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.feed_create_post_with_id(
    gen_random_uuid()::text,
    p_title,
    p_body,
    p_targets_all,
    p_legal_entity_ids,
    p_targets_all_cities,
    p_city_ids,
    p_links,
    p_poll
  );
$$;

create or replace function private.feed_update_post_fields(
  p_id text,
  p_title text,
  p_body text,
  p_targets_all boolean,
  p_legal_entity_ids text[],
  p_targets_all_cities boolean,
  p_city_ids text[],
  p_links jsonb,
  p_poll jsonb,
  p_keep_voted_poll boolean,
  p_preserve_poll boolean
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
  if p_targets_all_cities is not null then
    perform public.feed_replace_city_audience(
      p_id, p_targets_all_cities, p_city_ids
    );
  end if;
  if p_links is not null then
    perform public.feed_replace_links(p_id, p_links);
  end if;
  if not p_preserve_poll then
    perform 1 from public.feed_polls where post_id = p_id for update;
    if not coalesce(p_keep_voted_poll, false) or not exists (
      select 1 from public.feed_polls p
      join public.feed_poll_votes v on v.poll_id = p.id
      where p.post_id = p_id
    ) then
      perform public.feed_replace_poll(p_id, p_poll);
    end if;
  end if;
  perform public.feed_audit(
    'post.update', p_id, null, jsonb_build_object('title', v_title)
  );
  return public.feed_build_post_json(p_id, v_ctx);
end;
$$;

revoke all on function private.feed_update_post_fields(
  text, text, text, boolean, text[], boolean, text[], jsonb, jsonb, boolean, boolean
) from public, anon, authenticated, service_role;

create or replace function public.feed_update_post(
  p_id text,
  p_title text,
  p_body text,
  p_targets_all boolean default false,
  p_legal_entity_ids text[] default array[]::text[],
  p_targets_all_cities boolean default true,
  p_city_ids text[] default array[]::text[],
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
    p_id,
    p_title,
    p_body,
    coalesce(p_targets_all, false),
    p_legal_entity_ids,
    coalesce(p_targets_all_cities, true),
    p_city_ids,
    coalesce(p_links, '[]'::jsonb),
    p_poll,
    p_keep_poll,
    false
  );
$$;

grant execute on function public.feed_users_city_field_id()
  to authenticated, service_role;
grant execute on function public.feed_replace_city_audience(text, boolean, text[])
  to authenticated, service_role;
grant execute on function public.feed_viewer_context()
  to authenticated, service_role;
grant execute on function public.feed_post_visible_to_viewer(text, jsonb)
  to authenticated, service_role;
grant execute on function public.feed_build_post_json(text, jsonb)
  to authenticated, service_role;
grant execute on function public.feed_create_post(
  text, text, boolean, text[], boolean, text[], jsonb, jsonb
) to authenticated, service_role;
grant execute on function public.feed_update_post(
  text, text, text, boolean, text[], boolean, text[], jsonb, jsonb, boolean
) to authenticated, service_role;

-- Keep Codex MCP writer in sync with the new city audience args.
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
  v_targets_all_cities boolean;
  v_city_ids text[];
begin
  if v_result is not null then return v_result; end if;
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'Некорректные поля публикации' using errcode = '22023';
  end if;
  if p_changes ? 'legalEntityIds' then
    v_legal_ids := array(select jsonb_array_elements_text(p_changes -> 'legalEntityIds'));
    v_targets_all := cardinality(v_legal_ids) = 0;
  end if;
  if p_changes ? 'cityIds' then
    v_city_ids := array(select jsonb_array_elements_text(p_changes -> 'cityIds'));
    v_targets_all_cities := cardinality(v_city_ids) = 0;
  end if;

  if p_post_id is null then
    perform private.feed_create_post_with_id(
      v_post_id, p_changes ->> 'title', p_changes ->> 'body',
      coalesce(v_targets_all, true), coalesce(v_legal_ids, array[]::text[]),
      coalesce(v_targets_all_cities, true), coalesce(v_city_ids, array[]::text[]),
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
        p_post_id,
        coalesce(p_changes ->> 'title', v_row.title),
        coalesce(p_changes ->> 'body', v_row.body),
        v_targets_all,
        v_legal_ids,
        v_targets_all_cities,
        v_city_ids,
        p_changes -> 'links',
        p_changes -> 'poll',
        true,
        not (p_changes ? 'poll')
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

notify pgrst, 'reload schema';
