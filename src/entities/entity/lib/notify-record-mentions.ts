import { createNotification } from "@/entities/notification";
import { richTextToPlainText } from "@/shared/lib/rich-text";
import type { Entity, EntityTabRecordMention } from "../model/types";
import { getCurrentUserRecordId } from "../store/entity-store";
import {
  extractNewMentionedUserIds,
  listMentionableUsers,
} from "./record-mentions";

export type NotifyRecordMentionsInput = {
  entities: readonly Entity[];
  entityId: string;
  recordId: string;
  text: string;
  previousText?: string;
  mentions?: readonly EntityTabRecordMention[];
  previousMentions?: readonly EntityTabRecordMention[];
  /** Users-record id of the author — excluded from recipients. */
  authorId?: string | null;
  entityName?: string;
  tabId?: string | null;
  commentId?: string | null;
};

/**
 * Notify users newly mentioned via `@имя` in a records-tab note.
 * Uses auth user id when linked, otherwise the users-record id
 * (inbox listens to both).
 */
export async function notifyRecordMentions(
  input: NotifyRecordMentionsInput,
): Promise<void> {
  const users = listMentionableUsers(input.entities);
  const plainText = richTextToPlainText(input.text);
  const previousPlain = richTextToPlainText(input.previousText ?? "");
  const newIds = extractNewMentionedUserIds(
    previousPlain,
    plainText,
    users,
    input.previousMentions,
    input.mentions,
  );
  if (newIds.length === 0) return;

  const authorId =
    input.authorId?.trim() || getCurrentUserRecordId()?.trim() || null;
  const author = authorId
    ? users.find((item) => item.id === authorId)
    : undefined;
  const authorAuthId = author?.authUserId?.trim() || null;
  const preview = plainText.trim().slice(0, 160);
  const where = input.entityName?.trim()
    ? `в «${input.entityName.trim()}»`
    : "в записи";

  await Promise.all(
    newIds.map(async (userId) => {
      if (authorId && userId === authorId) return;
      const user = users.find((item) => item.id === userId);
      if (!user) return;
      const recipientId = user.authUserId?.trim() || user.id;
      if (authorId && recipientId === authorId) return;
      if (authorAuthId && recipientId === authorAuthId) return;
      try {
        await createNotification({
          userId: recipientId,
          title: "Вас упомянули",
          message: `Упоминание ${where}: ${preview}`,
          source: "action",
          entityId: input.entityId,
          recordId: input.recordId,
          tabId: input.tabId ?? null,
          commentId: input.commentId ?? null,
          showToast: true,
        });
      } catch (error: unknown) {
        console.error("[entity] mention notification failed", error);
      }
    }),
  );
}
