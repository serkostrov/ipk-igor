import { useState } from "react";
import { Bell } from "lucide-react";
import {
  formatNotificationCopy,
  markNotificationRead,
  type Notification,
} from "@/entities/notification";
import {
  useErNotificationUnreadCount,
  useNotificationInboxPage,
} from "@/entities/notification";
import { isEntityInternal, useEntityConfig } from "@/entities/entity";
import { canEntity, useCurrentRole } from "@/entities/access";
import { useAppNavigate } from "@/shared/lib/navigation";
import { NOTIFICATIONS_ITEM_ID } from "@/entities/menu";
import { AppLocationLink, MenuLink } from "@/shared/ui/app-location-link";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { cn } from "@/shared/lib/cn";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { notificationAppLocation } from "./notification-location";

export function NotificationBell({
  onOpenAll,
  onOpenRecord,
  onOpenTasks,
}: {
  onOpenAll?: () => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
  onOpenTasks?: () => void;
}) {
  const unread = useErNotificationUnreadCount() ?? 0;
  const inboxPage = useNotificationInboxPage(8);
  const { entities } = useEntityConfig();
  const role = useCurrentRole();
  const { go } = useAppNavigate();
  const [open, setOpen] = useState(false);
  const recent = inboxPage.rows.slice(0, 8);

  function handleOpen(item: Notification) {
    if (item.readAt == null) {
      void markNotificationRead(item.id);
    }
    setOpen(false);
    if (item.entityId && item.recordId) {
      if (role && !canEntity(role, item.entityId, "read")) return;
      const entity = entities.find((row) => row.id === item.entityId);
      if (entity && isEntityInternal(entity) && onOpenRecord) {
        onOpenRecord(item.entityId, item.recordId);
        return;
      }
      go(notificationAppLocation(item));
      return;
    }
    if (item.taskId && onOpenTasks) {
      onOpenTasks();
      return;
    }
    onOpenAll?.();
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="relative shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            aria-label={
              unread > 0
                ? `Уведомления, непрочитанных: ${unread}`
                : "Уведомления"
            }
          />
        }
      >
        <Bell className="size-4" aria-hidden />
        {unread > 0 ? (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold text-primary-foreground">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-80 gap-0 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <p className="text-sm font-semibold">Уведомления</p>
          <MenuLink
            menuId={NOTIFICATIONS_ITEM_ID}
            onNavigate={() => {
              setOpen(false);
              onOpenAll?.();
            }}
            className="inline-flex h-7 items-center rounded-md px-2 text-xs font-medium hover:bg-muted"
          >
            Все
          </MenuLink>
        </div>
        <div className="max-h-80 overflow-auto p-1">
          {inboxPage.isError ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              Не удалось загрузить уведомления
            </p>
          ) : recent.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              Пока тихо
            </p>
          ) : (
            recent.map((item) => {
              const copy = formatNotificationCopy({
                title: item.title,
                message: item.message,
                entityId: item.entityId,
                recordId: item.recordId,
                entities,
              });
              return (
                <AppLocationLink
                  key={item.id}
                  location={notificationAppLocation(item)}
                  onNavigate={() => handleOpen(item)}
                  className={cn(
                    "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-muted/70",
                    item.readAt == null && "bg-accent/30",
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-medium">
                      {copy.title || "Уведомление"}
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {formatTimestampDisplay(item.createdAt)}
                    </span>
                  </div>
                  {copy.message ? (
                    <span className="line-clamp-2 text-[11px] text-muted-foreground">
                      {copy.message}
                    </span>
                  ) : null}
                </AppLocationLink>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
