-- Messenger polls: kind=poll messages with options + votes (chat members).

-- Allow poll messages.
alter table public.messenger_messages
  drop constraint if exists messenger_messages_kind_check;

alter table public.messenger_messages
  add constraint messenger_messages_kind_check
  check (kind in ('text', 'system', 'poll'));

create table if not exists public.messenger_polls (
  id text primary key default ('mpl-' || gen_random_uuid()::text),
  message_id text not null unique references public.messenger_messages (id) on delete cascade,
  question text not null,
  allow_multiple boolean not null default false,
  ends_at timestamptz null,
  created_at timestamptz not null default now()
);

create table if not exists public.messenger_poll_options (
  id text primary key default ('mpo-' || gen_random_uuid()::text),
  poll_id text not null references public.messenger_polls (id) on delete cascade,
  label text not null,
  sort_order int not null default 0
);

create index if not exists messenger_poll_options_poll_idx
  on public.messenger_poll_options (poll_id, sort_order, id);

create table if not exists public.messenger_poll_votes (
  poll_id text not null references public.messenger_polls (id) on delete cascade,
  option_id text not null references public.messenger_poll_options (id) on delete cascade,
  user_id text not null,
  created_at timestamptz not null default now(),
  primary key (poll_id, option_id, user_id)
);

create index if not exists messenger_poll_votes_user_idx
  on public.messenger_poll_votes (poll_id, user_id);

alter table public.messenger_polls enable row level security;
alter table public.messenger_poll_options enable row level security;
alter table public.messenger_poll_votes enable row level security;

grant select on public.messenger_polls to authenticated;
grant select on public.messenger_poll_options to authenticated;
grant select on public.messenger_poll_votes to authenticated;

drop policy if exists messenger_polls_select on public.messenger_polls;
create policy messenger_polls_select on public.messenger_polls
  for select to authenticated
  using (
    exists (
      select 1
      from public.messenger_messages msg
      where msg.id = messenger_polls.message_id
        and public.messenger_is_active_member(msg.chat_id)
    )
  );

drop policy if exists messenger_poll_options_select on public.messenger_poll_options;
create policy messenger_poll_options_select on public.messenger_poll_options
  for select to authenticated
  using (
    exists (
      select 1
      from public.messenger_polls p
      join public.messenger_messages msg on msg.id = p.message_id
      where p.id = messenger_poll_options.poll_id
        and public.messenger_is_active_member(msg.chat_id)
    )
  );

drop policy if exists messenger_poll_votes_select on public.messenger_poll_votes;
create policy messenger_poll_votes_select on public.messenger_poll_votes
  for select to authenticated
  using (
    exists (
      select 1
      from public.messenger_polls p
      join public.messenger_messages msg on msg.id = p.message_id
      where p.id = messenger_poll_votes.poll_id
        and public.messenger_is_active_member(msg.chat_id)
    )
  );

create or replace function public.messenger_build_poll_json(
  p_poll_id text,
  p_user_id text
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_poll public.messenger_polls%rowtype;
  v_options jsonb := '[]'::jsonb;
  v_my_votes text[];
  v_total int := 0;
  v_ended boolean;
  v_has_voted boolean;
  v_show_results boolean;
begin
  select * into v_poll from public.messenger_polls where id = p_poll_id;
  if not found then
    return null;
  end if;

  select coalesce(array_agg(option_id), array[]::text[])
  into v_my_votes
  from public.messenger_poll_votes
  where poll_id = p_poll_id and user_id = p_user_id;

  v_has_voted := coalesce(cardinality(v_my_votes), 0) > 0;
  v_ended := v_poll.ends_at is not null and v_poll.ends_at <= now();
  v_show_results := v_has_voted or v_ended;

  select coalesce(count(*)::int, 0) into v_total
  from public.messenger_poll_votes
  where poll_id = p_poll_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'label', o.label,
      'sort_order', o.sort_order,
      'vote_count', case when v_show_results then (
        select count(*)::int from public.messenger_poll_votes v
        where v.poll_id = p_poll_id and v.option_id = o.id
      ) else 0 end,
      'selected', o.id = any (v_my_votes)
    ) order by o.sort_order, o.id
  ), '[]'::jsonb)
  into v_options
  from public.messenger_poll_options o
  where o.poll_id = p_poll_id;

  return jsonb_build_object(
    'id', v_poll.id,
    'message_id', v_poll.message_id,
    'question', v_poll.question,
    'allow_multiple', v_poll.allow_multiple,
    'ends_at', v_poll.ends_at,
    'ended', v_ended,
    'has_voted', v_has_voted,
    'show_results', v_show_results,
    'can_vote', not v_has_voted and not v_ended,
    'total_votes', case when v_show_results then v_total else 0 end,
    'my_option_ids', to_jsonb(coalesce(v_my_votes, array[]::text[])),
    'options', v_options
  );
end;
$$;

create or replace function public.messenger_polls_for_messages(
  p_message_ids text[]
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
  v_result jsonb := '{}'::jsonb;
  v_row record;
  v_poll jsonb;
begin
  if v_me is null then
    raise exception 'Необходима авторизация';
  end if;
  if p_message_ids is null or coalesce(cardinality(p_message_ids), 0) = 0 then
    return '{}'::jsonb;
  end if;

  for v_row in
    select p.id, p.message_id
    from public.messenger_polls p
    join public.messenger_messages msg on msg.id = p.message_id
    where p.message_id = any (p_message_ids)
      and public.messenger_is_active_member(msg.chat_id, v_me)
  loop
    v_poll := public.messenger_build_poll_json(v_row.id, v_me);
    if v_poll is not null then
      v_result := v_result || jsonb_build_object(v_row.message_id, v_poll);
    end if;
  end loop;

  return v_result;
end;
$$;

-- Extend send: optional poll payload (question + options).
-- Drop the 4-arg version first: CREATE OR REPLACE cannot remove its parameter defaults,
-- and the 5-arg form (with defaults) covers the previous call sites.
drop function if exists public.messenger_send_message(text, text, text, jsonb);

create or replace function public.messenger_send_message(
  p_chat_id text,
  p_body text,
  p_reply_to_id text default null,
  p_attachment_meta jsonb default null,
  p_poll jsonb default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
  v_id text;
  v_body text := coalesce(p_body, '');
  v_has_att boolean := false;
  v_has_poll boolean := false;
  v_att jsonb;
  v_preview text;
  v_kind text := 'text';
  v_question text;
  v_allow_multiple boolean := false;
  v_ends_at timestamptz := null;
  v_options text[];
  v_option text;
  v_poll_id text;
  v_ord int := 0;
begin
  if not public.messenger_is_active_member(p_chat_id, v_me) then
    raise exception 'У вас недостаточно прав для выполнения данного действия.';
  end if;

  if p_attachment_meta is not null and jsonb_typeof(p_attachment_meta) = 'array'
     and jsonb_array_length(p_attachment_meta) > 0 then
    v_has_att := true;
  end if;

  if p_poll is not null and jsonb_typeof(p_poll) = 'object' then
    v_question := nullif(btrim(coalesce(p_poll->>'question', '')), '');
    v_allow_multiple := coalesce((p_poll->>'allow_multiple')::boolean, false);
    if nullif(btrim(coalesce(p_poll->>'ends_at', '')), '') is not null then
      begin
        v_ends_at := (p_poll->>'ends_at')::timestamptz;
      exception when others then
        raise exception 'Некорректный срок опроса';
      end;
    end if;
    v_options := array(
      select trim(x)
      from jsonb_array_elements_text(coalesce(p_poll->'options', '[]'::jsonb))
        with ordinality as t(x, ord)
      where trim(x) <> ''
      order by ord
    );
    if v_question is null then
      raise exception 'Укажите вопрос опроса';
    end if;
    if coalesce(cardinality(v_options), 0) < 2 then
      raise exception 'Добавьте минимум два варианта ответа';
    end if;
    if coalesce(cardinality(v_options), 0) > 12 then
      raise exception 'Слишком много вариантов ответа';
    end if;
    if v_ends_at is not null and v_ends_at <= now() then
      raise exception 'Срок опроса должен быть в будущем';
    end if;
    v_has_poll := true;
    v_kind := 'poll';
  end if;

  if v_has_poll and v_has_att then
    raise exception 'К опросу нельзя прикреплять файлы';
  end if;

  if trim(v_body) = '' and not v_has_att and not v_has_poll then
    raise exception 'Сообщение не может быть пустым';
  end if;

  if p_reply_to_id is not null and not exists (
    select 1 from public.messenger_messages
    where id = p_reply_to_id and chat_id = p_chat_id
  ) then
    raise exception 'Исходное сообщение не найдено';
  end if;

  insert into public.messenger_messages (
    chat_id, author_id, kind, body, reply_to_id
  ) values (
    p_chat_id, v_me, v_kind, v_body, p_reply_to_id
  )
  returning id into v_id;

  if v_has_att then
    for v_att in select * from jsonb_array_elements(p_attachment_meta)
    loop
      insert into public.messenger_attachments (
        message_id,
        file_name,
        extension,
        size_bytes,
        mime_type,
        storage_path,
        uploaded_by
      ) values (
        v_id,
        coalesce(v_att->>'file_name', 'file'),
        coalesce(v_att->>'extension', ''),
        coalesce((v_att->>'size_bytes')::bigint, 0),
        coalesce(v_att->>'mime_type', 'application/octet-stream'),
        coalesce(v_att->>'storage_path', ''),
        v_me
      );
    end loop;
  end if;

  if v_has_poll then
    insert into public.messenger_polls (
      message_id, question, allow_multiple, ends_at
    ) values (
      v_id, v_question, v_allow_multiple, v_ends_at
    )
    returning id into v_poll_id;

    foreach v_option in array v_options
    loop
      v_ord := v_ord + 1;
      insert into public.messenger_poll_options (poll_id, label, sort_order)
      values (v_poll_id, left(v_option, 200), v_ord);
    end loop;
  end if;

  v_preview := case
    when v_has_poll then left('Опрос: ' || v_question, 240)
    when trim(v_body) <> '' then left(v_body, 240)
    when v_has_att then 'Вложение'
    else ''
  end;

  update public.messenger_chats
  set
    last_message_at = now(),
    last_message_preview = v_preview,
    last_message_has_attachment = v_has_att,
    updated_at = now(),
    status = case when status = 'archived' then 'active' else status end
  where id = p_chat_id;

  update public.messenger_members
  set last_read_at = now()
  where chat_id = p_chat_id and user_id = v_me;

  perform public.messenger_audit('message.send', p_chat_id, v_id, null, '{}'::jsonb);

  return v_id;
end;
$$;

create or replace function public.messenger_vote_poll(
  p_poll_id text,
  p_option_ids text[]
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
  v_poll public.messenger_polls%rowtype;
  v_chat_id text;
  v_ids text[];
  v_id text;
  v_valid int;
begin
  if v_me is null then
    raise exception 'Необходима авторизация';
  end if;

  select * into v_poll from public.messenger_polls where id = p_poll_id;
  if not found then
    raise exception 'Опрос не найден';
  end if;

  select chat_id into v_chat_id
  from public.messenger_messages
  where id = v_poll.message_id and deleted_at is null;

  if v_chat_id is null then
    raise exception 'Сообщение не найдено';
  end if;
  if not public.messenger_is_active_member(v_chat_id, v_me) then
    raise exception 'У вас недостаточно прав для выполнения данного действия.';
  end if;
  if v_poll.ends_at is not null and v_poll.ends_at <= now() then
    raise exception 'Опрос завершён';
  end if;
  if exists (
    select 1 from public.messenger_poll_votes
    where poll_id = p_poll_id and user_id = v_me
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
  from public.messenger_poll_options
  where poll_id = p_poll_id and id = any (v_ids);
  if v_valid is distinct from cardinality(v_ids) then
    raise exception 'Некорректный вариант ответа';
  end if;

  foreach v_id in array v_ids
  loop
    insert into public.messenger_poll_votes (poll_id, option_id, user_id)
    values (p_poll_id, v_id, v_me);
  end loop;

  return public.messenger_build_poll_json(p_poll_id, v_me);
end;
$$;

-- Polls count toward read receipts like text messages.
create or replace function public.messenger_mark_read(
  p_chat_id text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
begin
  update public.messenger_members
  set last_read_at = now()
  where chat_id = p_chat_id and user_id = v_me and status = 'active';
  if not found then
    return;
  end if;

  insert into public.messenger_message_reads (message_id, user_id, read_at)
  select m.id, v_me, now()
  from public.messenger_messages m
  where m.chat_id = p_chat_id
    and m.deleted_at is null
    and m.kind in ('text', 'poll')
    and (m.author_id is distinct from v_me)
    and m.created_at <= now()
  on conflict (message_id, user_id) do update
    set read_at = excluded.read_at;
end;
$$;

grant execute on function public.messenger_build_poll_json(text, text) to authenticated;
grant execute on function public.messenger_polls_for_messages(text[]) to authenticated;
grant execute on function public.messenger_send_message(text, text, text, jsonb, jsonb) to authenticated;
grant execute on function public.messenger_vote_poll(text, text[]) to authenticated;
grant execute on function public.messenger_mark_read(text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'messenger_poll_votes'
    ) then
      alter publication supabase_realtime add table public.messenger_poll_votes;
    end if;
  end if;
end $$;
