import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  countAutomationTasksForRecords,
  deleteAutomationTasksForRecords,
} from "@/entities/automation";
import {
  fetchEntityRecordCascadeDependents,
  getEntityConfig,
  type EntityRecord,
} from "@/entities/entity";
import {
  countNotificationsForRecords,
  deleteNotificationsForRecords,
} from "@/entities/notification";
import { pluralRu } from "@/shared/lib/plural";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import {
  countRecordDeleteContent,
  countRecordDetachedChildren,
  formatNestedRecordCount,
} from "../lib/record-delete-preview";

type RecordDeleteConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entityId: string | null;
  recordIds: string[];
  title: string;
  description: string;
  confirmLabel?: string;
  /**
   * Single open card: also lists its comments and files, and holds the
   * deletion while nested records would be left without their parent.
   */
  record?: EntityRecord;
  /** Deletes the entity record(s) (called after optional automation cleanup). */
  onConfirm: () => void | Promise<void>;
};

/**
 * Waits for automation-task / notification counts before showing the confirm UI,
 * so the «Удалить с автоматизацией» action never pops in a second later.
 *
 * Notifications for the records are always purged on confirm (and again in
 * removeEntityRecord). Automation tasks are removed only via the secondary action.
 */
export function RecordDeleteConfirmDialog({
  open,
  onOpenChange,
  entityId,
  recordIds,
  title,
  description,
  confirmLabel = "Удалить",
  record,
  onConfirm,
}: RecordDeleteConfirmDialogProps) {
  const idsKey = recordIds.length > 0 ? recordIds.join(",") : null;
  const fetchKey = open && entityId && idsKey ? `${entityId}:${idsKey}` : null;
  const previewNested = record != null;
  const entity = entityId
    ? getEntityConfig().entities.find((item) => item.id === entityId)
    : undefined;
  const [fetched, setFetched] = useState<{
    key: string;
    taskCount: number;
    notificationCount: number;
    /** Cascade dependents of the same entity (subtasks). */
    nestedCount: number;
    /** Cascade dependents of other entities. */
    linkedCount: number;
    /** Nested records left behind by a non-cascading parent field. */
    detachedCount: number;
  } | null>(null);

  useEffect(() => {
    if (!fetchKey || !entityId || !idsKey) return;

    const ids = idsKey.split(",");
    const host = getEntityConfig().entities.find(
      (item) => item.id === entityId,
    );
    let cancelled = false;
    void Promise.all([
      countAutomationTasksForRecords(entityId, ids),
      countNotificationsForRecords(entityId, ids),
      Promise.all(ids.map(fetchEntityRecordCascadeDependents)),
      host && previewNested && ids.length === 1
        ? countRecordDetachedChildren(host, ids[0])
        : Promise.resolve(0),
    ])
      .then(([taskCount, notificationCount, cascade, detachedCount]) => {
        if (cancelled) return;
        const deleted = new Set(ids);
        let nestedCount = 0;
        let linkedCount = 0;
        for (const row of cascade.flat()) {
          if (deleted.has(row.id)) continue;
          deleted.add(row.id);
          if (row.entityId === entityId) nestedCount += 1;
          else linkedCount += 1;
        }
        setFetched({
          key: fetchKey,
          taskCount,
          notificationCount,
          nestedCount,
          linkedCount,
          detachedCount,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setFetched({
            key: fetchKey,
            taskCount: 0,
            notificationCount: 0,
            nestedCount: 0,
            linkedCount: 0,
            detachedCount: 0,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fetchKey, entityId, idsKey, previewNested]);

  const ready = fetchKey != null && fetched?.key === fetchKey;
  const taskCount = ready ? fetched.taskCount : 0;
  const notificationCount = ready ? fetched.notificationCount : 0;
  const nestedCount = ready ? fetched.nestedCount : 0;
  const linkedCount = ready ? fetched.linkedCount : 0;
  const detachedCount = ready ? fetched.detachedCount : 0;
  const blocked = detachedCount > 0;
  const isBulk = recordIds.length > 1;
  const scopeLabel = isBulk ? "По выбранным записям" : "По записи";

  const content =
    entity && record ? countRecordDeleteContent(entity, record) : null;
  const deletedParts: string[] = [];
  if (nestedCount > 0) {
    deletedParts.push(formatNestedRecordCount(entity, nestedCount));
  }
  if (linkedCount > 0) {
    deletedParts.push(
      `${linkedCount} ${pluralRu(
        linkedCount,
        "связанная запись",
        "связанные записи",
        "связанных записей",
      )}`,
    );
  }
  if (content && content.comments > 0) {
    deletedParts.push(
      `${content.comments} ${pluralRu(content.comments, "комментарий", "комментария", "комментариев")}`,
    );
  }
  if (content && content.files > 0) {
    deletedParts.push(
      `${content.files} ${pluralRu(content.files, "файл", "файла", "файлов")}`,
    );
  }

  const relatedParts: string[] = [];
  if (taskCount > 0) {
    relatedParts.push(
      `${taskCount} ${pluralRu(taskCount, "задача", "задачи", "задач")} автоматизации`,
    );
  }
  if (notificationCount > 0) {
    relatedParts.push(
      `${notificationCount} ${pluralRu(notificationCount, "уведомление", "уведомления", "уведомлений")}`,
    );
  }

  const notes = [description];
  if (blocked) {
    notes.push(
      `Удаление недоступно: есть ${formatNestedRecordCount(entity, detachedCount)}. Сначала удалите их или перенесите в другую запись.`,
    );
  } else if (deletedParts.length > 0) {
    notes.push(`Вместе с ней будут удалены: ${deletedParts.join(", ")}.`);
  }
  if (!blocked && relatedParts.length > 0) {
    notes.push(`${scopeLabel} есть ${relatedParts.join(" и ")}.`);
  }
  const fullDescription = notes.join("\n\n");

  const secondaryLabel =
    !blocked && taskCount > 0
      ? notificationCount > 0
        ? "Удалить с автоматизацией и уведомлениями"
        : "Удалить с автоматизацией"
      : undefined;

  async function purgeNotifications() {
    if (!entityId || recordIds.length === 0 || notificationCount === 0) return;
    await deleteNotificationsForRecords(entityId, recordIds);
  }

  return (
    <ConfirmDialog
      open={open && ready}
      onOpenChange={onOpenChange}
      title={title}
      description={fullDescription}
      confirmLabel={confirmLabel}
      confirmDisabled={blocked}
      onConfirm={async () => {
        try {
          await purgeNotifications();
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : "Не удалось удалить уведомления",
          );
          throw error;
        }
        await onConfirm();
      }}
      secondaryConfirmLabel={secondaryLabel}
      onSecondaryConfirm={
        taskCount > 0
          ? async () => {
              if (!entityId || recordIds.length === 0) return;
              try {
                await deleteAutomationTasksForRecords(entityId, recordIds);
                await purgeNotifications();
                await onConfirm();
              } catch (error) {
                toast.error(
                  error instanceof Error
                    ? error.message
                    : "Не удалось удалить связанные данные",
                );
                throw error; // keep dialog open
              }
            }
          : undefined
      }
    />
  );
}
