import type { MessengerReaction } from "../model/types";

/** Fixed set of reactions available in the picker (must match DB check). */
export const MESSENGER_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "🔥",
  "😂",
  "😮",
  "😢",
  "🎉",
  "👏",
  "✅",
  "👀",
] as const;

export type MessengerReactionEmoji = (typeof MESSENGER_REACTION_EMOJIS)[number];

export type MessengerReactionGroup = {
  emoji: string;
  count: number;
  reactedByMe: boolean;
  userIds: string[];
};

export function isMessengerReactionEmoji(
  value: string,
): value is MessengerReactionEmoji {
  return (MESSENGER_REACTION_EMOJIS as readonly string[]).includes(value);
}

/** Aggregate raw reaction rows for chips under a message. */
export function groupMessengerReactions(
  reactions: readonly MessengerReaction[] | null | undefined,
  myUserId: string | null,
): MessengerReactionGroup[] {
  const order = new Map<string, number>();
  const byEmoji = new Map<string, string[]>();

  for (const reaction of reactions ?? []) {
    if (!byEmoji.has(reaction.emoji)) {
      order.set(reaction.emoji, order.size);
      byEmoji.set(reaction.emoji, []);
    }
    byEmoji.get(reaction.emoji)!.push(reaction.userId);
  }

  return [...byEmoji.entries()]
    .sort(
      (a, b) =>
        (order.get(a[0]) ?? 0) - (order.get(b[0]) ?? 0) ||
        b[1].length - a[1].length,
    )
    .map(([emoji, userIds]) => ({
      emoji,
      count: userIds.length,
      reactedByMe: myUserId != null && userIds.includes(myUserId),
      userIds,
    }));
}

/**
 * Optimistic local toggle: one reaction per user.
 * Same emoji removes; another emoji replaces the previous one.
 */
export function toggleReactionInList(
  reactions: readonly MessengerReaction[],
  emoji: string,
  userId: string,
): MessengerReaction[] {
  const mine = reactions.find((item) => item.userId === userId);
  if (mine?.emoji === emoji) {
    return reactions.filter((item) => item.userId !== userId);
  }
  return [
    ...reactions.filter((item) => item.userId !== userId),
    {
      emoji,
      userId,
      createdAt: new Date().toISOString(),
    },
  ];
}
