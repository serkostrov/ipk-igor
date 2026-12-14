-- Fix for 20261214170000_messenger_hide_message: the messages select policy
-- read messenger_hidden_messages as the calling role, which has no table
-- privileges ("permission denied for table messenger_hidden_messages").
-- Like messenger_can_read_message, the check now runs in a security definer
-- helper, so clients still never touch the table directly.

create or replace function public.messenger_is_message_hidden(
  p_message_id text,
  p_user_id text default auth.uid()::text
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.messenger_hidden_messages h
    where h.message_id = p_message_id
      and h.user_id = coalesce(p_user_id, auth.uid()::text)
  );
$$;

grant execute on function public.messenger_is_message_hidden(text, text) to authenticated;

drop policy if exists messenger_messages_select on public.messenger_messages;
create policy messenger_messages_select on public.messenger_messages
  for select to authenticated
  using (
    public.messenger_can_read_message(chat_id, created_at)
    and not public.messenger_is_message_hidden(id)
  );
