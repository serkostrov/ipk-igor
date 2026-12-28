import { useEffect } from "react";
import { toast } from "sonner";
import {
  formatNotificationCopy,
  setNotificationToastHandler,
  startNotificationRealtime,
  stopNotificationRealtime,
  type Notification,
} from "@/entities/notification";
import { useNotificationInvalidations } from "@/entities/notification/hooks/use-notification-page";
import { getCurrentUserRecordId, useEntityConfig } from "@/entities/entity";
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
  const profileId = getCurrentUserRecordId();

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

  // Реалтайм — на сессию и id профиля: чужие вставки не должны попадать
  // ни в тост, ни в локальный стор.
  useEffect(() => {
    if (!sessionUserId) {
      stopNotificationRealtime();
      return;
    }
    startNotificationRealtime(
      profileId && profileId !== sessionUserId
        ? [sessionUserId, profileId]
        : [sessionUserId],
    );
    return () => stopNotificationRealtime();
  }, [sessionUserId, profileId]);

  // Инвалидация react-query ключей уведомлений (B-11).
  useNotificationInvalidations();

  return <Toaster />;
}
