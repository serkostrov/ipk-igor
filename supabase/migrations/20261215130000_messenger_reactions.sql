-- Messenger: emoji reactions on messages (toggle via RPC).

create table if not exists public.messenger_reactions (
  message_id text not null references public.messenger_messages (id) on delete cascade,
  user_id text not null,
  emoji text not null,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id),
  constraint messenger_reactions_emoji_check check (
    emoji in ('👍', '❤️', '🔥', '😂', '😮', '😢', '🎉', '👏', '✅', '👀')
  )
);

create index if not exists messenger_reactions_message_idx
  on public.messenger_reactions (message_id);

alter table public.messenger_reactions enable row level security;

grant select on public.messenger_reactions to authenticated;

drop policy if exists messenger_reactions_select on public.messenger_reactions;
create policy messenger_reactions_select on public.messenger_reactions
  for select to authenticated
  using (
    exists (
      select 1
      from public.messenger_messages msg
      where msg.id = messenger_reactions.message_id
        and public.messenger_is_active_member(msg.chat_id)
    )
  );

-- Writes go through messenger_toggle_reaction only.

create or replace function public.messenger_toggle_reaction(
  p_message_id text,
  p_emoji text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
  v_chat_id text;
  v_created_at timestamptz;
  v_deleted timestamptz;
  v_exists boolean;
begin
  if p_emoji is null
     or p_emoji not in ('👍', '❤️', '🔥', '😂', '😮', '😢', '🎉', '👏', '✅', '👀')
  then
    raise exception 'Недопустимая реакция';
  end if;

  select chat_id, created_at, deleted_at
  into v_chat_id, v_created_at, v_deleted
  from public.messenger_messages
  where id = p_message_id;

  if v_chat_id is null then
    raise exception 'Сообщение не найдено';
  end if;
  if v_deleted is not null then
    raise exception 'Сообщение удалено';
  end if;
  if not public.messenger_can_read_message(v_chat_id, v_created_at, v_me) then
    raise exception 'У вас недостаточно прав для выполнения данного действия.';
  end if;

  -- One reaction per user per message: same emoji removes, otherwise replaces.
  select exists (
    select 1
    from public.messenger_reactions r
    where r.message_id = p_message_id
      and r.user_id = v_me
      and r.emoji = p_emoji
  ) into v_exists;

  if v_exists then
    delete from public.messenger_reactions
    where message_id = p_message_id
      and user_id = v_me;
    return false;
  end if;

  insert into public.messenger_reactions (message_id, user_id, emoji)
  values (p_message_id, v_me, p_emoji)
  on conflict (message_id, user_id) do update
    set emoji = excluded.emoji,
        created_at = now();
  return true;
end;
$$;

grant execute on function public.messenger_toggle_reaction(text, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'messenger_reactions'
    ) then
      alter publication supabase_realtime add table public.messenger_reactions;
    end if;
  end if;
end $$;
