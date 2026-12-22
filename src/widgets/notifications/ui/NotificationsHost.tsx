import { useEffect, useRef } from "react";
import { toast } from "sonner";
import {
  formatNotificationCopy,
  setNotificationToastHandler,
  startNotificationRealtime,
  stopNotificationRealtime,
  type Notification,
} from "@/entities/notification";
import { useNotificationInvalidations } from "@/entities/notification/hooks/use-notification-page";
import { useEntityConfig } from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import { Toaster } from "@/shared/ui/sonner";

/**
 * Bootstraps inbox realtime + toast host for the signed-in user.
 * Идентификаторы получателя и канал — один раз на сессию (без `entities` в
 * зависимостях: изменение схем больше не перезагружает уведомления, B-11).
 * Тост-текст рендерится сервером при вставке; `formatNotificationCopy`
 * только подставляет названия сущностей (по схемам, не по записям).
 */
export function NotificationsHost() {
  const sessionUser = useSessionUser();
  const { entities } = useEntityConfig();
  const sessionUserId = sessionUser?.id;

  // Тост-обработчик: перерегистрация при смене схем (переименование
  // сущности) — без перезагрузки входящих.
  useEffect(() => {
    setNotificationToastHandler((notification: Notification) => {
      const copy = formatNotificationCopy({
        title: notification.title,
        message: notification.message,
        entityId: notification.entityId,
        recordId: notification.recordId,
        entities,
      });
      toast(copy.title || "Уведомление", {
        description: copy.message || undefined,
        duration: 6000,
      });
    });
    return () => setNotificationToastHandler(null);
  }, [entities]);

  // Реалтайм — один раз на сессию (не на entities).
  const startedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionUserId) {
      stopNotificationRealtime();
      startedFor.current = null;
      return;
    }
    if (startedFor.current === sessionUserId) return;
    startedFor.current = sessionUserId;
    startNotificationRealtime();
    return () => stopNotificationRealtime();
  }, [sessionUserId]);

  // Инвалидация react-query ключей уведомлений (B-11).
  useNotificationInvalidations();

  return <Toaster />;
}
