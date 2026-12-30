-- B-12 (поток B): мессенджер — подпись связанной CRM-записи чата с сервера.
--
-- `messenger_chats.entity_title` записывается один раз — при создании чата или
-- привязке записи — и не следует за переименованием записи. Превью чатов
-- отдают текущую подпись записи: клиент собирает из неё заголовок чата и
-- больше не подгружает записи чатов в стор ради подписи.
--
-- Подпись — `er_labels` (ядро): без фильтра видимости, как все метки ядра
-- (решение B4), с учётом шаблона имени. Строка превью есть у каждого чата,
-- даже без видимых сообщений — подпись от сообщений не зависит.

drop function if exists public.messenger_chat_previews(text[]);

create or replace function public.messenger_chat_previews(
  p_chat_ids text[]
) returns table (
  chat_id text,
  last_message_at timestamptz,
  last_message_preview text,
  last_message_has_attachment boolean,
  record_label text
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
      when m.id is null then null
      when trim(m.body) <> '' then left(m.body, 240)
      when att.has_attachment then 'Вложение'
      else ''
    end,
    att.has_attachment,
    nullif(btrim(l.label), '')
  from unnest(p_chat_ids) as c (chat_id)
  left join lateral (
    select msg.id, msg.body, msg.created_at
    from public.messenger_messages msg
    where msg.chat_id = c.chat_id
      and msg.deleted_at is null
    order by msg.created_at desc
    limit 1
  ) m on true
  left join lateral (
    select exists (
      select 1 from public.messenger_attachments a where a.message_id = m.id
    ) as has_attachment
  ) att on true
  left join lateral (
    select public.er_labels(array[ch.record_id]) -> ch.record_id ->> 'label' as label
    from public.messenger_chats ch
    where ch.id = c.chat_id
      and ch.record_id is not null
  ) l on true
$$;

revoke all on function public.messenger_chat_previews(text[]) from public, anon;
grant execute on function public.messenger_chat_previews(text[]) to authenticated;
