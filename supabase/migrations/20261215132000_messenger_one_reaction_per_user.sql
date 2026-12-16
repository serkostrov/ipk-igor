-- One emoji reaction per user per message (replace or toggle off).

-- Keep the newest reaction when a user already has several.
delete from public.messenger_reactions r
where r.ctid not in (
  select distinct on (message_id, user_id) ctid
  from public.messenger_reactions
  order by message_id, user_id, created_at desc
);

alter table public.messenger_reactions
  drop constraint if exists messenger_reactions_pkey;

alter table public.messenger_reactions
  add primary key (message_id, user_id);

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
