-- Messenger: chat list preview per user. messenger_chats.last_message_* is
-- shared by all members and only updated on send, so it went stale after
-- "delete for everyone", "delete for me" and edits. This returns the latest
-- message each chat shows to the caller.
--
-- security invoker: messenger_messages_select applies, so messages the caller
-- cannot read or has hidden are skipped; deleted ones are filtered here.

create or replace function public.messenger_chat_previews(
  p_chat_ids text[]
) returns table (
  chat_id text,
  last_message_at timestamptz,
  last_message_preview text,
  last_message_has_attachment boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  -- One index walk per chat (messenger_messages_chat_created_idx), stopping at
  -- the first message visible to the caller.
  select
    c.chat_id,
    m.created_at,
    case
      when trim(m.body) <> '' then left(m.body, 240)
      when att.has_attachment then 'Вложение'
      else ''
    end,
    att.has_attachment
  from unnest(p_chat_ids) as c (chat_id)
  cross join lateral (
    select msg.id, msg.body, msg.created_at
    from public.messenger_messages msg
    where msg.chat_id = c.chat_id
      and msg.deleted_at is null
    order by msg.created_at desc
    limit 1
  ) m
  cross join lateral (
    select exists (
      select 1 from public.messenger_attachments a where a.message_id = m.id
    ) as has_attachment
  ) att;
$$;

grant execute on function public.messenger_chat_previews(text[]) to authenticated;
