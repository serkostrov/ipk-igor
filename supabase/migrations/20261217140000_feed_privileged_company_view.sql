-- Founder and Administrator can view all published feed posts within their
-- company (legal-entity) scope, even when excluded from city/office audience.
-- View-only: does not change audience, notifications, or manage rights.

create or replace function public.feed_role_is_founder(
  p_role_id text,
  p_role_name text
) returns boolean
language sql
immutable
as $$
  select
    coalesce(nullif(trim(p_role_id), ''), '') = 'role-d7a00690-ba19-4c81-a997-4a473e91e13b'
    or (
      position(
        'учредитель' in lower(replace(coalesce(p_role_name, ''), 'ё', 'е'))
      ) > 0
      and position(
        'ассистен' in lower(replace(coalesce(p_role_name, ''), 'ё', 'е'))
      ) = 0
    );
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
  v_is_founder boolean := false;
  v_is_privileged_viewer boolean := false;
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
  v_is_founder := public.feed_role_is_founder(v_role_id, v_role ->> 'name');
  v_is_privileged_viewer := v_is_admin or v_is_founder;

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
    'is_founder', v_is_founder,
    'is_privileged_viewer', v_is_privileged_viewer,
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

  -- Legal-entity axis (role allowlist). Privileged viewers stay in company scope.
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

  -- Founder (and admin via flag): view all posts in company scope regardless of
  -- city/office audience. Does not change notifications or manage rights.
  if coalesce((v_ctx ->> 'is_privileged_viewer')::boolean, false) then
    return true;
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

grant execute on function public.feed_role_is_founder(text, text)
  to authenticated, service_role;
grant execute on function public.feed_viewer_context()
  to authenticated, service_role;
grant execute on function public.feed_post_visible_to_viewer(text, jsonb)
  to authenticated, service_role;
