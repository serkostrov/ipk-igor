/**
 * Mention notifications must open the comment, not only the record card.
 * Run: npx --yes vite-node src/features/notification-inbox/ui/notification-location.test.ts
 */
import { toPath } from "@/shared/lib/navigation";
import type { Notification } from "@/entities/notification";
import { notificationAppLocation } from "./notification-location";

function assertSame(actual: unknown, expected: unknown, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`);
  }
}

function mention(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "ntf-1",
    userId: "user-1",
    title: "Вас упомянули",
    message: "Упоминание",
    source: "action",
    ruleId: null,
    entityId: "entity-deals",
    recordId: "record-1",
    taskId: null,
    tabId: "tab-comments",
    commentId: "note-42",
    showToast: true,
    readAt: null,
    createdAt: "2026-12-28T12:00:00.000Z",
    ...overrides,
  };
}

assertSame(
  toPath(notificationAppLocation(mention())),
  "/e/entity-deals/r/record-1/t/tab-comments#note-note-42",
  "mention opens the comment",
);
assertSame(
  toPath(notificationAppLocation(mention({ tabId: null, commentId: null }))),
  "/e/entity-deals/r/record-1",
  "record notification stays on the card",
);

console.log("notification-location: ok");
