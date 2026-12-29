-- B-13 (поток B): аудитория опроса считается на сервере.
--
-- Раньше браузер разворачивал цели аудитории (юрлица / филиалы / сотрудники) в
-- список auth user id по записям стора и отправлял его в `feed_replace_poll`.
-- В холодном режиме стора в браузере нет — список выходил неполным. Теперь он
-- считается здесь, по правилам `expand-poll-audience.ts`:
--  * сотрудники — активные пользователи (запись каталога «Пользователи» с auth id,
--    видимая публикующему); id цели — auth id или id записи;
--  * филиалы — пользователи, у которых поле-связи «Филиал» / «Офис» указывает
--    на выбранный филиал;
--  * юрлица — пользователи, связанные с выбранным юрлицом
--    (`er_collect_record_legal_entity_ids`); пустой список целей — все.
-- Список от клиента (`eligible_user_ids`) больше не нужен. Ответы RPC отдают и
-- подписи целей (юрлицо, филиал) — клиенту не нужен стор ради подписей.
--
-- Опросы без снимка аудитории (опубликованы до снимков) остаются доступными
-- всем, как и раньше: `feed_poll_user_eligible`.

create or replace function public.feed_poll_audience_expand(
  p_viewer jsonb,
  p_mode text,
  p_targets jsonb
) returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_branch_names constant text[] := array[
    'филиалы', 'филиал', 'офисы', 'офис', 'branches', 'branch', 'offices', 'office'
  ];
  v_branch_field_keys constant text[] := array[
    'филиал', 'филиалы', 'офис', 'офисы', 'branch', 'branches', 'office', 'offices'
  ];
  v_users_id text := public.er_system_entities() ->> 'users';
  v_legal_id text := public.er_system_entities() ->> 'legalEntities';
  v_kind text;
  v_target_ids text[] := array[]::text[];
  v_target jsonb;
  v_id text;
  v_branches_id text;
  v_link_fields text[] := array[]::text[];
  v_named_fields text[] := array[]::text[];
  v_field jsonb;
  v_field_name text;
  v_user public.entity_records%rowtype;
  v_legal_ids text[];
  v_out text[] := array[]::text[];
begin
  if v_users_id is null or p_mode not in ('legal_entities', 'branches', 'employees') then
    return v_out;
  end if;

  v_kind := case p_mode
    when 'legal_entities' then 'legal_entity'
    when 'branches' then 'branch'
    else 'employee'
  end;
  if jsonb_typeof(p_targets) = 'array' then
    for v_target in select * from jsonb_array_elements(p_targets)
    loop
      if (v_target ->> 'kind') is distinct from v_kind then
        continue;
      end if;
      v_id := nullif(btrim(coalesce(v_target ->> 'id', '')), '');
      if v_id is null then
        continue;
      end if;
      if not (v_id = any (v_target_ids)) then
        v_target_ids := v_target_ids || v_id;
      end if;
    end loop;
  end if;

  if p_mode = 'branches' and cardinality(v_target_ids) > 0 then
    -- Каталог филиалов: по имени, иначе — цель поля «Филиал» на каталоге
    -- пользователей (branches.ts: findBranchesEntity).
    select e.id into v_branches_id
    from public.entities e
    where lower(btrim(coalesce(e.id, ''))) = any (v_branch_names)
       or lower(btrim(coalesce(e.definition ->> 'name', ''))) = any (v_branch_names)
       or lower(btrim(coalesce(e.definition ->> 'namePlural', ''))) = any (v_branch_names)
    order by e.created_at asc, e.id asc
    limit 1;

    if v_branches_id is null then
      for v_field in
        select f
        from jsonb_array_elements(
          public.er_entity_fields(public.er_entity_def(v_users_id))
        ) with ordinality as t(f, ord)
        order by t.ord
      loop
        v_field_name := lower(btrim(coalesce(public.er_field_display_name(v_field), '')));
        continue when not exists (
          select 1 from unnest(v_branch_field_keys) as k(key)
          where v_field_name = k.key or position(k.key in v_field_name) > 0
        );
        v_branches_id := public.er_field_relation_target(v_field);
        exit when v_branches_id is not null;
      end loop;
    end if;
    if v_branches_id is null then
      return v_out;
    end if;

    -- Поля-связи пользователей на филиалы; предпочитаются названные «Филиал».
    for v_field in
      select f
      from jsonb_array_elements(
        public.er_entity_fields(public.er_entity_def(v_users_id))
      ) with ordinality as t(f, ord)
      order by t.ord
    loop
      if public.er_field_relation_target(v_field) is distinct from v_branches_id then
        continue;
      end if;
      v_link_fields := v_link_fields || (v_field ->> 'id');
      v_field_name := lower(btrim(coalesce(public.er_field_display_name(v_field), '')));
      if exists (
        select 1 from unnest(v_branch_field_keys) as k(key)
        where v_field_name = k.key or position(k.key in v_field_name) > 0
      ) then
        v_named_fields := v_named_fields || (v_field ->> 'id');
      end if;
    end loop;
    if cardinality(v_named_fields) > 0 then
      v_link_fields := v_named_fields;
    end if;
  end if;

  for v_user in
    select r.*
    from public.entity_records r
    where r.entity_id = v_users_id
      and nullif(btrim(r.auth_user_id::text), '') is not null
      and public.er_record_visible(p_viewer, r)
  loop
    v_id := null;
    if p_mode = 'employees' then
      if v_user.auth_user_id::text = any (v_target_ids) or v_user.id = any (v_target_ids) then
        v_id := v_user.auth_user_id::text;
      end if;
    elsif p_mode = 'branches' then
      if exists (
        select 1
        from unnest(v_link_fields) as f(field_id)
        where v_target_ids && public.er_relation_ids(v_user.field_values ->> f.field_id)
      ) then
        v_id := v_user.auth_user_id::text;
      end if;
    elsif cardinality(v_target_ids) = 0 then
      -- Пустой список юрлиц — все активные пользователи.
      v_id := v_user.auth_user_id::text;
    elsif v_legal_id is not null then
      v_legal_ids := public.er_collect_record_legal_entity_ids(
        v_user, v_legal_id, 0, array[]::text[]
      );
      if v_legal_ids && v_target_ids then
        v_id := v_user.auth_user_id::text;
      end if;
    end if;
    if v_id is not null and not (v_id = any (v_out)) then
      v_out := v_out || v_id;
    end if;
  end loop;

  select coalesce(array_agg(x order by x), array[]::text[]) into v_out
  from unnest(v_out) as t(x);
  return v_out;
end;
$$;

/** Кто может голосовать: тот же список, что запишет `feed_replace_poll`. */
create or replace function public.feed_poll_audience_preview(
  p_mode text,
  p_targets jsonb
) returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with ids as (
    select public.feed_poll_audience_expand(
      public.er_viewer_context(), p_mode, p_targets
    ) as user_ids
  )
  select jsonb_build_object(
    'eligible_user_ids', to_jsonb(ids.user_ids),
    'eligible_count', cardinality(ids.user_ids)
  )
  from ids;
$$;

create or replace function public.feed_replace_poll(
  p_post_id text,
  p_poll jsonb
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_poll_id text;
  v_question text;
  v_allow_multiple boolean;
  v_ends_at timestamptz;
  v_options jsonb;
  v_opt jsonb;
  v_label text;
  v_ord int := 0;
  v_opt_count int := 0;
  v_mode text;
  v_targets jsonb;
  v_target jsonb;
  v_kind text;
  v_target_id text;
  v_eligible text[];
  v_user_id text;
  v_eligible_count int := 0;
begin
  delete from public.feed_polls where post_id = p_post_id;

  if p_poll is null or jsonb_typeof(p_poll) <> 'object' then
    return;
  end if;

  v_question := nullif(trim(coalesce(p_poll ->> 'question', '')), '');
  if v_question is null then
    raise exception 'Укажите вопрос опроса';
  end if;

  v_allow_multiple := coalesce((p_poll ->> 'allow_multiple')::boolean, false);
  begin
    v_ends_at := nullif(trim(coalesce(p_poll ->> 'ends_at', '')), '')::timestamptz;
  exception when others then
    raise exception 'Некорректная дата окончания опроса';
  end;

  v_mode := coalesce(nullif(trim(p_poll ->> 'audience_mode'), ''), 'legal_entities');
  if v_mode not in ('legal_entities', 'branches', 'employees') then
    raise exception 'Некорректный тип аудитории опроса';
  end if;

  v_options := p_poll -> 'options';
  if v_options is null or jsonb_typeof(v_options) <> 'array' then
    raise exception 'Добавьте варианты ответа';
  end if;

  insert into public.feed_polls (post_id, question, allow_multiple, ends_at, audience_mode)
  values (p_post_id, v_question, v_allow_multiple, v_ends_at, v_mode)
  returning id into v_poll_id;

  for v_opt in select * from jsonb_array_elements(v_options)
  loop
    if jsonb_typeof(v_opt) = 'string' then
      v_label := nullif(trim(v_opt #>> '{}'), '');
    else
      v_label := nullif(trim(coalesce(v_opt ->> 'label', '')), '');
    end if;
    if v_label is null then
      continue;
    end if;
    insert into public.feed_poll_options (poll_id, label, sort_order)
    values (v_poll_id, v_label, v_ord);
    v_ord := v_ord + 1;
    v_opt_count := v_opt_count + 1;
  end loop;

  if v_opt_count < 2 then
    raise exception 'В опросе должно быть минимум 2 варианта';
  end if;

  -- Which targets were stored: the audience is computed from them (B-13).
  v_targets := '[]'::jsonb;
  if jsonb_typeof(p_poll -> 'audience_targets') = 'array' then
    for v_target in select * from jsonb_array_elements(p_poll -> 'audience_targets')
    loop
      v_kind := nullif(trim(coalesce(v_target ->> 'kind', '')), '');
      v_target_id := nullif(trim(coalesce(v_target ->> 'id', '')), '');
      if v_kind is null or v_target_id is null then
        continue;
      end if;
      if v_kind not in ('legal_entity', 'branch', 'employee') then
        continue;
      end if;
      insert into public.feed_poll_audience_targets (poll_id, kind, target_id)
      values (v_poll_id, v_kind, v_target_id)
      on conflict do nothing;
      v_targets := v_targets || jsonb_build_object('kind', v_kind, 'id', v_target_id);
    end loop;
  end if;

  v_eligible := public.feed_poll_audience_expand(
    public.er_viewer_context(), v_mode, v_targets
  );

  foreach v_user_id in array v_eligible
  loop
    insert into public.feed_poll_eligible_users (poll_id, user_id)
    values (v_poll_id, v_user_id)
    on conflict do nothing;
    v_eligible_count := v_eligible_count + 1;
  end loop;

  if v_eligible_count < 1 then
    raise exception 'В аудитории опроса нет участников';
  end if;
end;
$$;

create or replace function public.feed_build_poll_json(p_poll_id text, p_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_poll public.feed_polls%rowtype;
  v_options jsonb := '[]'::jsonb;
  v_my_votes text[];
  v_total int := 0;
  v_ended boolean;
  v_has_voted boolean;
  v_show_results boolean;
  v_can_vote boolean;
  v_can_manage boolean;
  v_eligible_count int := 0;
  v_targets jsonb := '[]'::jsonb;
  v_target_labels jsonb := '{}'::jsonb;
begin
  select * into v_poll from public.feed_polls where id = p_poll_id;
  if not found then
    return null;
  end if;

  select coalesce(array_agg(option_id), array[]::text[])
  into v_my_votes
  from public.feed_poll_votes
  where poll_id = p_poll_id and user_id = p_user_id;

  v_has_voted := coalesce(cardinality(v_my_votes), 0) > 0;
  v_ended := v_poll.ends_at is not null and v_poll.ends_at <= now();
  v_can_manage := public.feed_can_manage_post(v_poll.post_id);
  -- Managers always see tallies; others only after their vote or poll end.
  v_show_results := v_can_manage or v_has_voted or v_ended;
  v_can_vote := public.feed_poll_user_eligible(p_poll_id, p_user_id);

  select coalesce(count(*)::int, 0) into v_total
  from public.feed_poll_votes
  where poll_id = p_poll_id;

  select coalesce(count(*)::int, 0) into v_eligible_count
  from public.feed_poll_eligible_users
  where poll_id = p_poll_id;

  -- Names of legal entity and branch targets (B-13): the client does not
  -- read the local store for them. Employees are named from the «Пользователи»
  -- catalog on the client (contract §11.1).
  select public.er_labels(coalesce(array_agg(t.target_id), array[]::text[]))
  into v_target_labels
  from public.feed_poll_audience_targets t
  where t.poll_id = p_poll_id and t.kind in ('legal_entity', 'branch');

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'kind', t.kind,
      'id', t.target_id,
      'label', case
        when t.kind in ('legal_entity', 'branch')
          then v_target_labels -> t.target_id ->> 'label'
        else null
      end
    ) order by t.kind, t.target_id
  ), '[]'::jsonb)
  into v_targets
  from public.feed_poll_audience_targets t
  where t.poll_id = p_poll_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'label', o.label,
      'sort_order', o.sort_order,
      'vote_count', case when v_show_results then (
        select count(*)::int from public.feed_poll_votes v
        where v.poll_id = p_poll_id and v.option_id = o.id
      ) else 0 end,
      'selected', o.id = any (v_my_votes),
      'voter_user_ids', case when v_can_manage then (
        select coalesce(jsonb_agg(v.user_id order by v.user_id), '[]'::jsonb)
        from public.feed_poll_votes v
        where v.poll_id = p_poll_id and v.option_id = o.id
      ) else '[]'::jsonb end
    ) order by o.sort_order, o.id
  ), '[]'::jsonb)
  into v_options
  from public.feed_poll_options o
  where o.poll_id = p_poll_id;

  return jsonb_build_object(
    'id', v_poll.id,
    'question', v_poll.question,
    'allow_multiple', v_poll.allow_multiple,
    'ends_at', v_poll.ends_at,
    'ended', v_ended,
    'has_voted', v_has_voted,
    'show_results', v_show_results,
    'can_reveal_voters', v_can_manage,
    'can_vote', v_can_vote,
    'audience_mode', v_poll.audience_mode,
    'audience_targets', v_targets,
    'eligible_count', v_eligible_count,
    'total_votes', case when v_show_results then v_total else 0 end,
    'my_option_ids', to_jsonb(coalesce(v_my_votes, array[]::text[])),
    'options', v_options
  );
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
  v_legal_labeled jsonb;
  v_legal_labels jsonb := '{}'::jsonb;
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

  -- Names of the post's legal entities (B-13), for the client's labels.
  select public.er_labels(coalesce(array_agg(legal_entity_id), array[]::text[]))
  into v_legal_labels
  from public.feed_post_legal_entities
  where post_id = p_post_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', legal_entity_id,
      'label', v_legal_labels -> legal_entity_id ->> 'label'
    ) order by legal_entity_id
  ), '[]'::jsonb)
  into v_legal_labeled
  from public.feed_post_legal_entities
  where post_id = p_post_id;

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
    'legal_entities', coalesce(v_legal_labeled, '[]'::jsonb),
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

revoke all on function public.feed_poll_audience_expand(jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.feed_poll_audience_preview(text, jsonb)
  to authenticated, service_role;
grant execute on function public.feed_replace_poll(text, jsonb)
  to authenticated, service_role;
grant execute on function public.feed_build_poll_json(text, text)
  to authenticated, service_role;
grant execute on function public.feed_build_post_json(text, jsonb)
  to authenticated, service_role;
