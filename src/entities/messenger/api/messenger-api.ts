import { uploadStorageObjectResumable } from "@/shared/api/storage-resumable-upload";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { getEntityConfig } from "@/entities/entity";
import { resolveMessengerChatTitles } from "../lib/crm-entities";
import {
  assertMessengerFileAllowed,
  getFileExtension,
} from "../lib/file-policy";
import {
  normalizeAttachment,
  normalizeChat,
  normalizeMember,
  normalizeMessage,
  normalizePoll,
  normalizeReaction,
  type MessengerAttachment,
  type MessengerAttachmentMeta,
  type MessengerChat,
  type MessengerMember,
  type MessengerMessage,
  type MessengerPoll,
  type MessengerPollInput,
  type MessengerReaction,
} from "../model/types";

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  return supabase;
}

async function countUnreadForChat(
  chatId: string,
  lastReadAt: string | null,
  authUserId: string,
): Promise<number> {
  const client = requireClient();
  let query = client
    .from("messenger_messages")
    .select("id", { count: "exact", head: true })
    .eq("chat_id", chatId)
    .in("kind", ["text", "poll"])
    .is("deleted_at", null)
    .neq("author_id", authUserId);
  if (lastReadAt) {
    query = query.gt("created_at", lastReadAt);
  }
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

type ChatPreviewRow = {
  chat_id: string;
  last_message_at: string | null;
  last_message_preview: string | null;
  last_message_has_attachment: boolean;
  /** Current name of the chat's CRM record (B-12); null for chats without one. */
  record_label: string | null;
};

/** Latest message of each chat as the current user sees it. */
async function fetchChatPreviews(
  chatIds: string[],
): Promise<Map<string, ChatPreviewRow>> {
  const client = requireClient();
  const { data, error } = await client.rpc("messenger_chat_previews", {
    p_chat_ids: chatIds,
  });
  if (error) throw error;
  const rows = (data ?? []) as ChatPreviewRow[];
  return new Map(rows.map((row) => [row.chat_id, row]));
}

export async function fetchMessengerChats(
  authUserId: string,
): Promise<MessengerChat[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const client = requireClient();

  const { data: memberships, error: memError } = await client
    .from("messenger_members")
    .select("*")
    .eq("user_id", authUserId)
    .eq("status", "active");
  if (memError) throw memError;
  const myMembers = (memberships ?? [])
    .map((row) => normalizeMember(row as Record<string, unknown>))
    .filter((item): item is MessengerMember => item != null);
  if (myMembers.length === 0) return [];

  const chatIds = myMembers.map((m) => m.chatId);
  const { data: chatRows, error: chatError } = await client
    .from("messenger_chats")
    .select("*")
    .in("id", chatIds)
    .neq("status", "deleted");
  if (chatError) throw chatError;

  const { data: allMembers, error: allMemError } = await client
    .from("messenger_members")
    .select("*")
    .in("chat_id", chatIds)
    .eq("status", "active");
  if (allMemError) throw allMemError;

  const membersByChat = new Map<string, string[]>();
  for (const row of allMembers ?? []) {
    const member = normalizeMember(row as Record<string, unknown>);
    if (!member) continue;
    const list = membersByChat.get(member.chatId) ?? [];
    list.push(member.userId);
    membersByChat.set(member.chatId, list);
  }

  const myByChat = new Map(myMembers.map((m) => [m.chatId, m]));
  const previews = await fetchChatPreviews(chatIds);
  const chats: MessengerChat[] = [];

  for (const row of chatRows ?? []) {
    const mine = myByChat.get(String((row as { id: string }).id));
    if (!mine) continue;
    const preview = previews.get(mine.chatId);
    // The stored last_message_* is shared by all members and goes stale after
    // edits and deletions: show the latest message this user can see instead.
    // The record's name comes with the preview as well (B-12).
    const raw: Record<string, unknown> = {
      ...(row as Record<string, unknown>),
      ...resolveMessengerChatTitles(
        row as Record<string, unknown>,
        preview?.record_label,
        getEntityConfig().entities,
      ),
      last_message_at: preview?.last_message_at ?? null,
      last_message_preview: preview?.last_message_preview ?? null,
      last_message_has_attachment:
        preview?.last_message_has_attachment ?? false,
    };
    const unreadCount = await countUnreadForChat(
      mine.chatId,
      mine.lastReadAt,
      authUserId,
    );
    const chat = normalizeChat(raw, {
      myRole: mine.role,
      myLastReadAt: mine.lastReadAt,
      myIsPinned: mine.isPinned,
      myIsMuted: mine.isMuted,
      unreadCount,
      memberIds: membersByChat.get(mine.chatId) ?? [],
    });
    if (chat) chats.push(chat);
  }

  return chats;
}

export async function fetchChatMembers(
  chatId: string,
): Promise<MessengerMember[]> {
  const client = requireClient();
  const { data, error } = await client
    .from("messenger_members")
    .select("*")
    .eq("chat_id", chatId)
    .eq("status", "active")
    .order("joined_at", { ascending: true });
  if (error) throw error;
  return (data ?? [])
    .map((row) => normalizeMember(row as Record<string, unknown>))
    .filter((item): item is MessengerMember => item != null);
}

export async function fetchMessagesPage(
  chatId: string,
  options?: { before?: string | null; limit?: number },
): Promise<{ messages: MessengerMessage[]; hasMore: boolean }> {
  const client = requireClient();
  const limit = options?.limit ?? 40;
  let query = client
    .from("messenger_messages")
    .select("*")
    .eq("chat_id", chatId)
    // Deleted for everyone: the message disappears from the thread entirely.
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit + 1);
  if (options?.before) {
    query = query.lt("created_at", options.before);
  }
  const { data, error } = await query;
  if (error) throw error;
  const rows = data ?? [];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const messageIds = page.map((row) => String((row as { id: string }).id));

  let attachments: MessengerAttachment[] = [];
  const reactionsByMessage = new Map<string, MessengerReaction[]>();
  const pollsByMessage = new Map<string, MessengerPoll>();
  if (messageIds.length > 0) {
    const { data: attRows, error: attError } = await client
      .from("messenger_attachments")
      .select("*")
      .in("message_id", messageIds);
    if (attError) throw attError;
    attachments = (attRows ?? [])
      .map((row) => normalizeAttachment(row as Record<string, unknown>))
      .filter((item): item is MessengerAttachment => item != null);

    // Reactions are optional: missing table / RLS must not blank the thread.
    const { data: reactionRows, error: reactionError } = await client
      .from("messenger_reactions")
      .select("message_id, user_id, emoji, created_at")
      .in("message_id", messageIds);
    if (reactionError) {
      console.warn("[messenger] load reactions failed", reactionError.message);
    } else {
      for (const row of reactionRows ?? []) {
        const raw = row as Record<string, unknown>;
        const messageId = String(raw.message_id ?? "");
        const reaction = normalizeReaction(raw);
        if (!messageId || !reaction) continue;
        const list = reactionsByMessage.get(messageId) ?? [];
        list.push(reaction);
        reactionsByMessage.set(messageId, list);
      }
    }

    const { data: pollMap, error: pollError } = await client.rpc(
      "messenger_polls_for_messages",
      { p_message_ids: messageIds },
    );
    if (pollError) {
      console.warn("[messenger] load polls failed", pollError.message);
    } else if (
      pollMap &&
      typeof pollMap === "object" &&
      !Array.isArray(pollMap)
    ) {
      for (const [messageId, raw] of Object.entries(
        pollMap as Record<string, unknown>,
      )) {
        const poll = normalizePoll(raw);
        if (!poll) continue;
        pollsByMessage.set(messageId, poll);
      }
    }
  }

  const byMessage = new Map<string, MessengerAttachment[]>();
  for (const att of attachments) {
    const list = byMessage.get(att.messageId) ?? [];
    list.push(att);
    byMessage.set(att.messageId, list);
  }

  const messages = page
    .map((row) => {
      const raw = row as Record<string, unknown>;
      const id = String(raw.id);
      return normalizeMessage(
        raw,
        byMessage.get(id) ?? [],
        reactionsByMessage.get(id) ?? [],
        pollsByMessage.get(id) ?? null,
      );
    })
    .filter((item): item is MessengerMessage => item != null)
    .reverse();

  return { messages, hasMore };
}

export async function getOrCreateDirectChat(
  otherUserId: string,
): Promise<string> {
  const client = requireClient();
  const { data, error } = await client.rpc("messenger_get_or_create_direct", {
    p_other_user_id: otherUserId,
  });
  if (error) throw error;
  return String(data);
}

export async function createGroupChat(input: {
  title: string;
  memberIds: string[];
  entityId?: string | null;
  recordId?: string | null;
  entityTitle?: string | null;
}): Promise<string> {
  const client = requireClient();
  const { data, error } = await client.rpc("messenger_create_group", {
    p_title: input.title,
    p_member_ids: input.memberIds,
    p_entity_id: input.entityId ?? null,
    p_record_id: input.recordId ?? null,
    p_entity_title: input.entityTitle ?? null,
  });
  if (error) throw error;
  return String(data);
}

export async function findChatForRecord(
  entityId: string,
  recordId: string,
): Promise<string | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase
    .from("messenger_chats")
    .select("id")
    .eq("entity_id", entityId)
    .eq("record_id", recordId)
    .neq("status", "deleted")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.id ? String(data.id) : null;
}

export async function addChatMembers(
  chatId: string,
  memberIds: string[],
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_add_members", {
    p_chat_id: chatId,
    p_member_ids: memberIds,
  });
  if (error) throw error;
}

export async function removeChatMember(
  chatId: string,
  userId: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_remove_member", {
    p_chat_id: chatId,
    p_user_id: userId,
  });
  if (error) throw error;
}

export async function leaveChat(
  chatId: string,
  newAdminId?: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_leave", {
    p_chat_id: chatId,
    p_new_admin_id: newAdminId ?? null,
  });
  if (error) throw error;
}

export async function setChatTitle(
  chatId: string,
  title: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_set_title", {
    p_chat_id: chatId,
    p_title: title,
  });
  if (error) throw error;
}

export async function setChatAvatar(
  chatId: string,
  avatarPath: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_set_avatar", {
    p_chat_id: chatId,
    p_avatar_path: avatarPath,
  });
  if (error) throw error;
}

export async function bindChatEntity(
  chatId: string,
  entityId: string,
  recordId: string,
  entityTitle?: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_bind_entity", {
    p_chat_id: chatId,
    p_entity_id: entityId,
    p_record_id: recordId,
    p_entity_title: entityTitle ?? null,
  });
  if (error) throw error;
}

export async function setChatArchived(
  chatId: string,
  archived: boolean,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_set_archived", {
    p_chat_id: chatId,
    p_archived: archived,
  });
  if (error) throw error;
}

export async function setMemberPinned(
  chatId: string,
  pinned: boolean,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_set_member_pinned", {
    p_chat_id: chatId,
    p_pinned: pinned,
  });
  if (error) throw error;
}

export async function pinMessage(
  chatId: string,
  messageId: string | null,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_pin_message", {
    p_chat_id: chatId,
    p_message_id: messageId,
  });
  if (error) throw error;
}

export async function setChatAdmin(
  chatId: string,
  userId: string,
  isAdmin: boolean,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_set_admin", {
    p_chat_id: chatId,
    p_user_id: userId,
    p_is_admin: isAdmin,
  });
  if (error) throw error;
}

export async function uploadMessengerFile(
  chatId: string,
  file: File,
): Promise<MessengerAttachmentMeta> {
  assertMessengerFileAllowed(file);
  const extension = getFileExtension(file.name);
  const objectName = `${chatId}/${crypto.randomUUID()}${extension ? `.${extension}` : ""}`;
  await uploadStorageObjectResumable({
    bucket: "messenger-files",
    objectName,
    file,
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  return {
    file_name: file.name,
    extension,
    size_bytes: file.size,
    mime_type: file.type || "application/octet-stream",
    storage_path: objectName,
  };
}

export async function getMessengerFileUrl(
  storagePath: string,
): Promise<string> {
  const client = requireClient();
  const { data, error } = await client.storage
    .from("messenger-files")
    .createSignedUrl(storagePath, 60 * 60);
  if (error) throw error;
  if (!data?.signedUrl) throw new Error("Не удалось получить ссылку на файл");
  return data.signedUrl;
}

/** Read messenger attachment bytes via Storage for Unicode-safe Save As. */
export async function downloadMessengerFileBlob(
  storagePath: string,
): Promise<Blob> {
  const client = requireClient();
  const { data, error } = await client.storage
    .from("messenger-files")
    .download(storagePath);
  if (error) throw error;
  if (!data) throw new Error("Не удалось скачать файл");
  return data;
}

export async function sendMessage(input: {
  chatId: string;
  body: string;
  replyToId?: string | null;
  files?: File[];
  poll?: MessengerPollInput | null;
}): Promise<string> {
  const client = requireClient();
  const metas: MessengerAttachmentMeta[] = [];
  for (const file of input.files ?? []) {
    metas.push(await uploadMessengerFile(input.chatId, file));
  }
  const poll = input.poll
    ? {
        question: input.poll.question.trim(),
        allow_multiple: input.poll.allowMultiple,
        ends_at: input.poll.endsAt,
        options: input.poll.options.map((item) => item.trim()).filter(Boolean),
      }
    : null;
  const { data, error } = await client.rpc("messenger_send_message", {
    p_chat_id: input.chatId,
    p_body: input.body,
    p_reply_to_id: input.replyToId ?? null,
    p_attachment_meta: metas.length > 0 ? metas : null,
    p_poll: poll,
  });
  if (error) throw error;
  return String(data);
}

export async function voteMessengerPoll(
  pollId: string,
  optionIds: readonly string[],
): Promise<MessengerPoll> {
  const client = requireClient();
  const { data, error } = await client.rpc("messenger_vote_poll", {
    p_poll_id: pollId,
    p_option_ids: [...optionIds],
  });
  if (error) throw error;
  const poll = normalizePoll(data);
  if (!poll) throw new Error("Не удалось обновить опрос");
  return poll;
}

export async function editMessage(
  messageId: string,
  body: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_edit_message", {
    p_message_id: messageId,
    p_body: body,
  });
  if (error) throw error;
}

export async function softDeleteMessage(messageId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_soft_delete_message", {
    p_message_id: messageId,
  });
  if (error) throw error;
}

export async function hideMessage(messageId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_hide_message", {
    p_message_id: messageId,
  });
  if (error) throw error;
}

/** Toggle a reaction; returns true if it is now set, false if removed. */
export async function toggleMessageReaction(
  messageId: string,
  emoji: string,
): Promise<boolean> {
  const client = requireClient();
  const { data, error } = await client.rpc("messenger_toggle_reaction", {
    p_message_id: messageId,
    p_emoji: emoji,
  });
  if (error) throw error;
  return Boolean(data);
}

export async function markChatRead(chatId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("messenger_mark_read", {
    p_chat_id: chatId,
  });
  if (error) throw error;
}

export async function fetchMessageReads(
  messageId: string,
): Promise<{ userId: string; readAt: string }[]> {
  const client = requireClient();
  const { data, error } = await client
    .from("messenger_message_reads")
    .select("user_id, read_at")
    .eq("message_id", messageId)
    .order("read_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    userId: String((row as { user_id: string }).user_id),
    readAt: String((row as { read_at: string }).read_at),
  }));
}

export function subscribeMessenger(
  onChange: (payload?: { table?: string; eventType?: string }) => void,
): () => void {
  if (!isSupabaseConfigured || !supabase) return () => {};
  const channel = supabase
    .channel(`messenger:${crypto.randomUUID()}`)
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "messenger_chats" },
      (payload) =>
        onChange({ table: "messenger_chats", eventType: payload.eventType }),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "messenger_members" },
      (payload) =>
        onChange({ table: "messenger_members", eventType: payload.eventType }),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "messenger_messages" },
      (payload) =>
        onChange({ table: "messenger_messages", eventType: payload.eventType }),
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "messenger_reactions" },
      (payload) =>
        onChange({
          table: "messenger_reactions",
          eventType: payload.eventType,
        }),
    )
    .subscribe((status, err) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn("[messenger] realtime", status, err?.message ?? err);
      }
    });
  return () => {
    void supabase?.removeChannel(channel);
  };
}
