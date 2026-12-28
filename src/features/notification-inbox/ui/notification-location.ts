import {
  recordLocation,
  taskLocation,
  type AppLocation,
} from "@/shared/lib/navigation";
import type { Notification } from "@/entities/notification";

/** Best in-app destination for a notification (for real href / new tab). */
export function notificationAppLocation(item: Notification): AppLocation {
  if (item.entityId && item.recordId) {
    return recordLocation(
      item.entityId,
      item.recordId,
      item.tabId ?? undefined,
      item.commentId ?? undefined,
    );
  }
  if (item.taskId) {
    return taskLocation(item.taskId);
  }
  return { type: "notifications" };
}
