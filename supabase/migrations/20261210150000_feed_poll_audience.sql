-- Poll voting audience: legal entities / branches / employees.
-- Post visibility stays on feed_posts; voting is gated by feed_poll_eligible_users.

alter table public.feed_polls
  add column if not exists audience_mode text not null default 'legal_entities';

alter table public.feed_polls
  drop constraint if exists feed_polls_audience_mode_check;

alter table public.feed_polls
  add constraint feed_polls_audience_mode_check
  check (audience_mode in ('legal_entities', 'branches', 'employees'));

create table if not exists public.feed_poll_audience_targets (
  poll_id text not null references public.feed_polls (id) on delete cascade,
  kind text not null check (kind in ('legal_entity', 'branch', 'employee')),
  target_id text not null,
  primary key (poll_id, kind, target_id)
);

create index if not exists feed_poll_audience_targets_poll_id_idx
  on public.feed_poll_audience_targets (poll_id);

create table if not exists public.feed_poll_eligible_users (
  poll_id text not null references public.feed_polls (id) on delete cascade,
  user_id text not null,
  primary key (poll_id, user_id)
);

create index if not exists feed_poll_eligible_users_user_id_idx
  on public.feed_poll_eligible_users (user_id);

alter table public.feed_poll_audience_targets enable row level security;
alter table public.feed_poll_eligible_users enable row level security;

drop policy if exists "feed_poll_audience_targets_deny" on public.feed_poll_audience_targets;
create policy "feed_poll_audience_targets_deny"
  on public.feed_poll_audience_targets
  for all to authenticated
  using (false)
  with check (false);

drop policy if exists "feed_poll_eligible_users_deny" on public.feed_poll_eligible_users;
create policy "feed_poll_eligible_users_deny"
  on public.feed_poll_eligible_users
  for all to authenticated
  using (false)
  with check (false);

grant select, insert, update, delete on public.feed_poll_audience_targets
  to service_role;
grant select, insert, update, delete on public.feed_poll_eligible_users
  to service_role;

create or replace function public.feed_poll_user_eligible(
  p_poll_id text,
  p_user_id text
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not exists (
      select 1 from public.feed_poll_eligible_users where poll_id = p_poll_id
    ) then true -- legacy polls without audience snapshot
    else exists (
      select 1
      from public.feed_poll_eligible_users
      where poll_id = p_poll_id and user_id = p_user_id
    )
  end;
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
  v_eligible jsonb;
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

  v_targets := p_poll -> 'audience_targets';
  if v_targets is not null and jsonb_typeof(v_targets) = 'array' then
    for v_target in select * from jsonb_array_elements(v_targets)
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
    end loop;
  end if;

  v_eligible := p_poll -> 'eligible_user_ids';
  if v_eligible is null or jsonb_typeof(v_eligible) <> 'array' then
    raise exception 'Укажите участников опроса';
  end if;

  for v_user_id in
    select distinct nullif(trim(x #>> '{}'), '')
    from jsonb_array_elements(v_eligible) as t(x)
    where jsonb_typeof(x) = 'string'
  loop
    if v_user_id is null then
      continue;
    end if;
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
  v_eligible_count int := 0;
  v_targets jsonb := '[]'::jsonb;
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
  v_show_results := v_has_voted or v_ended;
  v_can_vote := public.feed_poll_user_eligible(p_poll_id, p_user_id);

  select coalesce(count(*)::int, 0) into v_total
  from public.feed_poll_votes
  where poll_id = p_poll_id;

  select coalesce(count(*)::int, 0) into v_eligible_count
  from public.feed_poll_eligible_users
  where poll_id = p_poll_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'kind', t.kind,
      'id', t.target_id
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
      'selected', o.id = any (v_my_votes)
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

create or replace function public.feed_vote_poll(
  p_poll_id text,
  p_option_ids text[]
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_uid text := v_ctx ->> 'user_id';
  v_poll public.feed_polls%rowtype;
  v_ids text[];
  v_id text;
  v_valid int;
begin
  select * into v_poll from public.feed_polls where id = p_poll_id;
  if not found then
    raise exception 'Опрос не найден';
  end if;
  if not public.feed_post_visible_to_viewer(v_poll.post_id, v_ctx) then
    raise exception 'Публикация недоступна';
  end if;
  if not public.feed_poll_user_eligible(p_poll_id, v_uid) then
    raise exception 'Вы не входите в аудиторию опроса';
  end if;
  if v_poll.ends_at is not null and v_poll.ends_at <= now() then
    raise exception 'Опрос завершён';
  end if;
  if exists (
    select 1 from public.feed_poll_votes where poll_id = p_poll_id and user_id = v_uid
  ) then
    raise exception 'Вы уже проголосовали';
  end if;

  v_ids := array(
    select distinct trim(x)
    from unnest(coalesce(p_option_ids, array[]::text[])) as t(x)
    where trim(x) <> ''
  );
  if coalesce(cardinality(v_ids), 0) = 0 then
    raise exception 'Выберите вариант ответа';
  end if;
  if not v_poll.allow_multiple and cardinality(v_ids) > 1 then
    raise exception 'Можно выбрать только один вариант';
  end if;

  select count(*)::int into v_valid
  from public.feed_poll_options
  where poll_id = p_poll_id and id = any (v_ids);
  if v_valid is distinct from cardinality(v_ids) then
    raise exception 'Некорректный вариант ответа';
  end if;

  foreach v_id in array v_ids
  loop
    insert into public.feed_poll_votes (poll_id, option_id, user_id)
    values (p_poll_id, v_id, v_uid);
  end loop;

  perform public.feed_audit(
    'poll.vote',
    v_poll.post_id,
    null,
    jsonb_build_object('poll_id', p_poll_id, 'option_ids', to_jsonb(v_ids))
  );

  return public.feed_build_poll_json(p_poll_id, v_uid);
end;
$$;

grant execute on function public.feed_poll_user_eligible(text, text)
  to authenticated, service_role;
grant execute on function public.feed_replace_poll(text, jsonb)
  to authenticated, service_role;
grant execute on function public.feed_build_poll_json(text, text)
  to authenticated, service_role;
grant execute on function public.feed_vote_poll(text, text[])
  to authenticated, service_role;
