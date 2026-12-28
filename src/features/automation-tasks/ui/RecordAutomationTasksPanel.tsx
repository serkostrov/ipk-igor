import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock3, Lock } from "lucide-react";
import {
  automationTaskKeys,
  isAutomationSilentTaskKind,
  registerOverdueAutomationTasksRpc,
  useAutomationTasks,
  type AutomationTask,
  type AutomationTaskStatus,
} from "@/entities/automation";
import { useEntityConfig, useErUid } from "@/entities/entity";
import { formatWorkingDurationBetween } from "@/entities/work-calendar";
import { cn } from "@/shared/lib/cn";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import {
  formatOverdueDuration,
  isTimestampOverdue,
} from "@/shared/lib/format-overdue";
import { taskLocation, useAppNavigate } from "@/shared/lib/navigation";
import { isEmptyRichText, richTextToPlainText } from "@/shared/lib/rich-text";
import { deptCalcApprovalDisplayDescription } from "@/features/hardcode";
import { linkedTkpRecordIds } from "../lib/linked-tkp-record-ids";
import { AppLocationLink } from "@/shared/ui/app-location-link";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { automationTaskStatusLabel } from "../lib/task-status-label";
import { compareAutomationTasksForOpen } from "../lib/task-open-order";
import { resolveTaskAssigneeName } from "../lib/task-people";

const EMPTY_TASKS: AutomationTask[] = [];
const ACTIVE_STATUSES: AutomationTaskStatus[] = ["pending", "returned"];
const ARCHIVE_STATUSES: AutomationTaskStatus[] = ["completed", "cancelled"];

type Scope = "active" | "archive";

const headClass =
  "h-9 border-b border-border bg-foreground/[0.045] px-3 text-[11px] font-semibold tracking-wide text-foreground/65 uppercase";

function StatusBadge({ task }: { task: AutomationTask }) {
  const status = task.status;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        status === "pending" && "bg-primary/10 text-primary",
        status === "returned" &&
          "bg-amber-500/10 text-amber-700 dark:text-amber-400",
        status === "completed" && "bg-muted text-muted-foreground",
        status === "cancelled" && "bg-muted text-muted-foreground",
      )}
    >
      {automationTaskStatusLabel(task)}
    </span>
  );
}

function taskDescriptionPreview(task: AutomationTask): string | null {
  const description = deptCalcApprovalDisplayDescription(task.description);
  if (isEmptyRichText(description)) return null;
  const plain = richTextToPlainText(description).trim();
  if (!plain) return null;
  return plain.length > 120 ? `${plain.slice(0, 117)}…` : plain;
}

function outcomeLabel(task: AutomationTask): string | null {
  if (!task.outcomeId) return null;
  return (
    task.config.outcomes.find((item) => item.id === task.outcomeId)?.label ??
    null
  );
}

function isTaskOpen(task: AutomationTask) {
  return task.status === "pending" || task.status === "returned";
}

function taskOverdueMeta(task: AutomationTask, now: number) {
  if (!task.dueAt) return null;
  if (isTaskOpen(task)) {
    if (!isTimestampOverdue(task.dueAt, now)) return null;
    return {
      active: true as const,
      duration: formatOverdueDuration(task.dueAt, now),
    };
  }
  if (!task.completedAt) return null;
  const duration = formatOverdueDuration(task.dueAt, task.completedAt);
  if (!duration) return null;
  return { active: false as const, duration };
}

/** Working-days duration: live for open tasks, created→completed for archive. */
function taskWorkingDuration(task: AutomationTask, now: number): string | null {
  if (isTaskOpen(task)) {
    return formatWorkingDurationBetween(task.createdAt, now);
  }
  if (!task.completedAt) return null;
  return formatWorkingDurationBetween(task.createdAt, task.completedAt);
}

export function RecordAutomationTasksPanel({
  entityId,
  recordId,
}: {
  entityId: string;
  recordId: string;
}) {
  const { entities } = useEntityConfig();
  const { openTask } = useAppNavigate();
  const [scope, setScope] = useState<Scope>("active");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void registerOverdueAutomationTasksRpc();
  }, []);

  useEffect(() => {
    // Live duration for active tasks (minute precision).
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Lead card also shows tasks of linked «Разбор ТКП» records. Keyed under
  // the task key: a process step may create the linked record, so task
  // changes re-resolve the links too.
  const uid = useErUid();
  const linkedQuery = useQuery({
    queryKey: [
      ...automationTaskKeys.all(uid),
      "linked-tkp",
      entityId,
      recordId,
    ],
    queryFn: () => linkedTkpRecordIds(entities, entityId, recordId),
    enabled: uid != null,
  });
  const recordIds = useMemo(
    () => (linkedQuery.data ? [recordId, ...linkedQuery.data] : null),
    [linkedQuery.data, recordId],
  );
  // Entity card tab is already gated by record + tab ACL. Show every
  // non-silent task on this record — do not apply inbox «Только свои».
  const tasksQuery = useAutomationTasks(
    useMemo(() => (recordIds ? { recordIds } : null), [recordIds]),
  );
  const tasks = useMemo(() => {
    if (!recordIds) return EMPTY_TASKS;
    const allowedRecords = new Set(recordIds);
    return (tasksQuery.data ?? EMPTY_TASKS)
      .filter((task) => allowedRecords.has(task.recordId))
      .filter((task) => !isAutomationSilentTaskKind(task.config.kind));
  }, [recordIds, tasksQuery.data]);
  const loading = linkedQuery.isPending || tasksQuery.isPending;
  const queryError = linkedQuery.error ?? tasksQuery.error;
  const error = queryError ? getAutomationErrorMessage(queryError) : null;

  const activeTasks = useMemo(
    () =>
      tasks
        .filter((task) => ACTIVE_STATUSES.includes(task.status))
        .sort(compareAutomationTasksForOpen),
    [tasks],
  );
  const archiveTasks = useMemo(
    () =>
      tasks
        .filter((task) => ARCHIVE_STATUSES.includes(task.status))
        .sort((left, right) => {
          const leftAt = left.completedAt ?? left.updatedAt ?? left.createdAt;
          const rightAt =
            right.completedAt ?? right.updatedAt ?? right.createdAt;
          return rightAt.localeCompare(leftAt);
        }),
    [tasks],
  );

  const shown = scope === "active" ? activeTasks : archiveTasks;
  const leadEntity = entities.find((entity) => entity.id === entityId);
  const showLinkedTkp =
    leadEntity != null &&
    [leadEntity.name, leadEntity.namePlural].some((name) => {
      const label = name.trim().toLocaleLowerCase("ru-RU");
      return label === "лид" || label === "лиды";
    });
  const overdueActiveCount = activeTasks.filter((task) =>
    Boolean(taskOverdueMeta(task, now)?.active),
  ).length;
  const columnCount = scope === "archive" ? 7 : 6;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground">
            Задания автоматизации
          </p>
          <p className="text-xs text-muted-foreground">
            {showLinkedTkp
              ? "Текущие шаги лида и связанного разбора ТКП, архив выполненных"
              : "Текущие шаги по этой карточке и архив выполненных"}
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-border bg-muted/30 p-0.5">
          {(
            [
              {
                id: "active" as const,
                label: "Активные",
                count: activeTasks.length,
              },
              {
                id: "archive" as const,
                label: "Архив",
                count: archiveTasks.length,
              },
            ] as const
          ).map((item) => {
            const selected = scope === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setScope(item.id)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm transition-colors",
                  selected
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
                <span
                  className={cn(
                    "tabular-nums text-[11px]",
                    selected ? "text-foreground/70" : "text-muted-foreground",
                    item.id === "active" &&
                      overdueActiveCount > 0 &&
                      "font-medium text-destructive",
                  )}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={cn(headClass, "min-w-[14rem]")}>
                Действие
              </TableHead>
              <TableHead className={cn(headClass, "w-[10rem]")}>
                Исполнитель
              </TableHead>
              <TableHead className={cn(headClass, "w-[9.5rem]")}>
                Поставлена
              </TableHead>
              <TableHead className={cn(headClass, "w-[9rem]")}>
                Продолжительность
              </TableHead>
              <TableHead className={cn(headClass, "w-[11rem]")}>Срок</TableHead>
              <TableHead className={cn(headClass, "w-[8rem]")}>
                Статус
              </TableHead>
              {scope === "archive" ? (
                <TableHead className={cn(headClass, "w-[9.5rem]")}>
                  Завершена
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="px-3 py-8 text-center text-sm text-muted-foreground"
                >
                  Загрузка заданий…
                </TableCell>
              </TableRow>
            ) : shown.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={columnCount}
                  className="px-3 py-8 text-center text-sm text-muted-foreground"
                >
                  {scope === "active"
                    ? "Активных заданий нет"
                    : "В архиве пока пусто"}
                </TableCell>
              </TableRow>
            ) : (
              shown.map((task) => {
                const overdue = taskOverdueMeta(task, now);
                const preview = taskDescriptionPreview(task);
                const outcome = outcomeLabel(task);
                const duration = taskWorkingDuration(task, now);
                return (
                  <TableRow
                    key={task.id}
                    className={cn(
                      "cursor-pointer",
                      overdue?.active && "bg-destructive/[0.04]",
                    )}
                    onClick={() => openTask(task.id)}
                  >
                    <TableCell className="max-w-[22rem] px-3 py-2.5">
                      <div className="flex min-w-0 items-start gap-1.5">
                        {task.isBlocking ? (
                          <Lock
                            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                            aria-label="Блокирующее"
                          />
                        ) : null}
                        <div className="min-w-0">
                          <AppLocationLink
                            location={taskLocation(task.id)}
                            onNavigate={() => openTask(task.id)}
                            onClick={(event) => event.stopPropagation()}
                            className="block truncate text-sm font-medium text-foreground"
                          >
                            {task.name.trim() || "Без названия"}
                          </AppLocationLink>
                          {preview ? (
                            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                              {preview}
                            </p>
                          ) : null}
                          {outcome ? (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              Исход: {outcome}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-sm text-foreground/90">
                      {resolveTaskAssigneeName(entities, task) || "—"}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-sm tabular-nums text-muted-foreground">
                      {formatTimestampDisplay(task.createdAt)}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 text-sm tabular-nums text-muted-foreground">
                      {duration ?? "—"}
                    </TableCell>
                    <TableCell className="px-3 py-2.5">
                      {task.dueAt ? (
                        <div
                          className={cn(
                            "text-sm tabular-nums",
                            overdue?.active
                              ? "font-medium text-destructive"
                              : "text-muted-foreground",
                          )}
                        >
                          <p>{formatTimestampDisplay(task.dueAt)}</p>
                          {overdue?.duration ? (
                            <p
                              className={cn(
                                "mt-0.5 inline-flex items-center gap-1 text-[11px]",
                                overdue.active
                                  ? "text-destructive"
                                  : "text-muted-foreground",
                              )}
                            >
                              <Clock3 className="size-3 shrink-0" aria-hidden />
                              {overdue.active
                                ? `Просрочено на ${overdue.duration}`
                                : `Было просрочено на ${overdue.duration}`}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2.5">
                      <StatusBadge task={task} />
                    </TableCell>
                    {scope === "archive" ? (
                      <TableCell className="px-3 py-2.5 text-sm tabular-nums text-muted-foreground">
                        {task.completedAt
                          ? formatTimestampDisplay(task.completedAt)
                          : "—"}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
