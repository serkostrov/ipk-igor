/**
 * Уведомления из базы через `notification_inbox_page` / `notification_unread_count`
 * (B-11): видимость — на сервере, стор записей не читается.
 */

import { useMemo } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRecordChanges } from "@/entities/entity";
import { erQueryHash } from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { useSessionUser } from "@/entities/session";
import type { Notification } from "../model/types";

const NOTIFICATION_KEYS = {
  all: (uid: string | null) => ["notifications", uid] as const,
  page: (uid: string | null, hash: string) =>
    ["notifications", uid, "page", hash] as const,
  unread: (uid: string | null) => ["notifications", uid, "unread"] as const,
};

type InboxRowData = {
  id: string;
  userId: string;
  title: string;
  message: string;
  source: string;
  ruleId: string | null;
  entityId: string | null;
  recordId: string | null;
  taskId: string | null;
  showToast: boolean;
  readAt: string | null;
  createdAt: string;
};

type InboxPageData = {
  rows: InboxRowData[];
  total: number;
  hasMore: boolean;
};

/** Строки входящих: серверная страница с видимостью (B-11). */
export function useNotificationInboxPage(limit = 50): {
  rows: Notification[];
  total: number;
  hasMore: boolean;
  isPending: boolean;
  isError: boolean;
} {
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;
  const hash = erQueryHash({ offset: 0, limit });

  const query = useQuery({
    queryKey: NOTIFICATION_KEYS.page(uid, hash),
    queryFn: async (): Promise<InboxPageData> => {
      if (!isSupabaseConfigured || !supabase) {
        return { rows: [], total: 0, hasMore: false };
      }
      const { data, error } = await supabase.rpc("notification_inbox_page", {
        p_offset: 0,
        p_limit: limit,
      });
      if (error) throw new Error(error.message);
      return data as InboxPageData;
    },
    enabled: isSupabaseConfigured && uid != null,
    placeholderData: keepPreviousData,
  });

  const rows = useMemo<Notification[]>(
    () =>
      (query.data?.rows ?? []).map((row) => ({
        id: row.id,
        userId: row.userId,
        title: row.title,
        message: row.message,
        source: row.source as Notification["source"],
        ruleId: row.ruleId,
        entityId: row.entityId,
        recordId: row.recordId,
        taskId: row.taskId,
        showToast: row.showToast,
        readAt: row.readAt,
        createdAt: row.createdAt,
      })),
    [query.data],
  );

  return {
    rows,
    total: query.data?.total ?? 0,
    hasMore: query.data?.hasMore ?? false,
    isPending: query.isPending,
    isError: query.isError,
  };
}

/** Непрочитанные уведомления зрителя (серверный счётчик). */
export function useNotificationUnreadCount(): number {
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;
  const query = useQuery({
    queryKey: NOTIFICATION_KEYS.unread(uid),
    queryFn: async (): Promise<number> => {
      if (!isSupabaseConfigured || !supabase) return 0;
      const { data, error } = await supabase.rpc("notification_unread_count");
      if (error) throw new Error(error.message);
      return data ?? 0;
    },
    enabled: isSupabaseConfigured && uid != null,
  });
  return query.data ?? 0;
}

/** Реалтайм + инвалидация ключей уведомлений (B-03 подписки + B-11). */
export function useNotificationInvalidations(): void {
  const queryClient = useQueryClient();
  const sessionUser = useSessionUser();
  const uid = sessionUser?.id ?? null;

  useRecordChanges(
    useMemo(() => [{ kind: "table", table: "notifications" } as const], []),
    () => {
      void queryClient.invalidateQueries({
        queryKey: NOTIFICATION_KEYS.all(uid),
      });
    },
  );
}
