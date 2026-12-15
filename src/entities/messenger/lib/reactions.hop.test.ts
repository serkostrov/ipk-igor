/**
 * Messenger reaction helpers.
 * Run: npx --yes vite-node src/entities/messenger/lib/reactions.hop.test.ts
 */
import {
  groupMessengerReactions,
  isMessengerReactionEmoji,
  toggleReactionInList,
} from "./reactions";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  assert(isMessengerReactionEmoji("👍"), "like allowed");
  assert(!isMessengerReactionEmoji("🚀"), "rocket not in set");

  const grouped = groupMessengerReactions(
    [
      { emoji: "👍", userId: "a", createdAt: "1" },
      { emoji: "👍", userId: "b", createdAt: "2" },
      { emoji: "🔥", userId: "a", createdAt: "3" },
    ],
    "a",
  );
  assert(grouped.length === 2, "two emoji groups");
  assert(grouped[0]?.emoji === "👍" && grouped[0].count === 2, "like first");
  assert(grouped[0]?.reactedByMe === true, "my like");
  assert(grouped[1]?.emoji === "🔥" && grouped[1].reactedByMe, "my fire");

  const added = toggleReactionInList([], "🎉", "u1");
  assert(added.length === 1 && added[0]?.emoji === "🎉", "add reaction");
  const removed = toggleReactionInList(added, "🎉", "u1");
  assert(removed.length === 0, "remove reaction");

  const replaced = toggleReactionInList(
    [{ emoji: "🔥", userId: "u1", createdAt: "1" }],
    "👏",
    "u1",
  );
  assert(
    replaced.length === 1 && replaced[0]?.emoji === "👏",
    "one reaction replaces previous",
  );

  console.log("reactions.hop.test.ts: ok");
}

main();
