-- Messenger: "delete for me". A user hides any message they can read only for
-- themselves; "delete for everyone" stays messenger_soft_delete_message.

create table if not exists public.messenger_hidden_messages (
  message_id text not null references public.messenger_messages (id) on delete cascade,
  user_id text not null,
  hidden_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

alter table public.messenger_hidden_messages enable row level security;

drop policy if exists messenger_hidden_messages_select on public.messenger_hidden_messages;
create policy messenger_hidden_messages_select on public.messenger_hidden_messages
  for select to authenticated
  using (user_id = auth.uid()::text);

-- Writes go through messenger_hide_message only.

create or replace function public.messenger_hide_message(
  p_message_id text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := auth.uid()::text;
  v_chat_id text;
  v_created_at timestamptz;
begin
  select chat_id, created_at into v_chat_id, v_created_at
  from public.messenger_messages
  where id = p_message_id;

  if v_chat_id is null then
    raise exception 'Сообщение не найдено';
  end if;
  if not public.messenger_can_read_message(v_chat_id, v_created_at, v_me) then
    raise exception 'У вас недостаточно прав для выполнения данного действия.';
  end if;

  insert into public.messenger_hidden_messages (message_id, user_id)
  values (p_message_id, v_me)
  on conflict (message_id, user_id) do nothing;
end;
$$;

grant execute on function public.messenger_hide_message(text) to authenticated;

-- Hidden messages are filtered by the database: the thread, history pages,
-- unread counters and realtime never return them to the user who hid them.
drop policy if exists messenger_messages_select on public.messenger_messages;
create policy messenger_messages_select on public.messenger_messages
  for select to authenticated
  using (
    public.messenger_can_read_message(chat_id, created_at)
    and not exists (
      select 1
      from public.messenger_hidden_messages h
      where h.message_id = messenger_messages.id
        and h.user_id = auth.uid()::text
    )
  );
