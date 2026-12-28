import { AsyncValue } from "@/shared/ui/async-value";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Clock3, RotateCcw } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  automationTasksScope,
  filterAutomationTasksForRole,
  useCurrentRole,
  viewerAutomationAssigneeUserIds,
} from "@/entities/access";
import {
  completeAutomationTask,
  completePendingSilentAutomationTasksForRecord,
  fetchAutomationTasks,
  isAutomationSilentTaskKind,
  registerOverdueAutomationTasksRpc,
  subscribeAutomationTasks,
  useAutomationTasksChanges,
  type AutomationTask,
} from "@/entities/automation";
import {
  useCurrentUserRecordId,
  useEnsureRecordsByIds,
  useEntityConfig,
  useEntityValueContext,
} from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import { cn } from "@/shared/lib/cn";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { flushRelatedAskPersists } from "../lib/apply-related-ask-field-change";
import { TaskWorkspace } from "./TaskWorkspace";

export function TaskInbox({
  onOpenRecord,
}: {
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const sessionUser = useSessionUser();
  const role = useCurrentRole();
  const userRecordId = useCurrentUserRecordId();
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const visible = useMemo(
    () =>
      (async () =>
        (
          await filterAutomationTasksForRole(role, tasks, {
            authUserId: sessionUser?.id ?? null,
            userRecordId,
            entities,
            valueContext,
          })
        ).filter((task) => !isAutomationSilentTaskKind(task.config.kind)))(),
    [role, tasks, sessionUser?.id, userRecordId, entities, valueContext],
  );

  // By-id working-set load for each task's subject record, so inbox rows resolve
  // labels and role/scope filtering sees the records even when unloaded.
  useEnsureRecordsByIds(tasks.map((task) => task.recordId));

  const reload = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        setError(null);
        try {
          // Wait for role — null defaults scope to «all» and would pull
          // every open task before ACL can hide them.
          if (!role) {
            if (!cancelled) setTasks([]);
            return;
          }
          const ownOnly = automationTasksScope(role) === "own";
          const assigneeUserIds = ownOnly
            ? viewerAutomationAssigneeUserIds({
                authUserId: sessionUser?.id,
                userRecordId,
              })
            : null;
          if (ownOnly && (assigneeUserIds?.length ?? 0) === 0) {
            if (!cancelled) setTasks([]);
            return;
          }
          const next = await fetchAutomationTasks({
            status: ["pending", "returned"],
            ...(assigneeUserIds ? { assigneeUserIds } : {}),
          });
          if (!cancelled) setTasks(next);
        } catch (err: unknown) {
          if (!cancelled) {
            setError(
              err instanceof Error
                ? err.message
                : "Не удалось загрузить задачи",
            );
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [reloadToken, role, sessionUser?.id, userRecordId]);

  // Mark overdue tasks once on mount — not inside the reload path, where the
  // write would echo back via realtime and retrigger an endless reload loop.
  useEffect(() => {
    void registerOverdueAutomationTasksRpc().catch(() => null);
  }, []);

  // Changes from other tabs arrive through realtime, own RPCs — locally.
  useAutomationTasksChanges(reload);
  useEffect(() => subscribeAutomationTasks(reload), [reload]);

  return (
    <AsyncValue promise={visible}>
      {(visibleTasks) => (
        <TaskInboxContent
          visibleTasks={visibleTasks}
          loading={loading}
          error={error}
          clearError={() => setError(null)}
          reload={reload}
          onOpenRecord={onOpenRecord}
        />
      )}
    </AsyncValue>
  );
}

function TaskInboxContent({
  visibleTasks,
  loading,
  error,
  clearError,
  reload,
  onOpenRecord,
}: {
  visibleTasks: AutomationTask[];
  loading: boolean;
  error: string | null;
  clearError: () => void;
  reload: () => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const sessionUser = useSessionUser();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [silentReadyRecordId, setSilentReadyRecordId] = useState<string | null>(
    null,
  );
  const selected = visibleTasks.find((task) => task.id === selectedId) ?? null;
  const selectedRecordId = selected?.recordId ?? null;
  const selectedReady =
    selected != null &&
    selectedRecordId != null &&
    silentReadyRecordId === selectedRecordId;

  // Finish silent autofill for this record before the interactive form mounts.
  useEffect(() => {
    if (!selectedRecordId) return;
    let cancelled = false;
    void (async () => {
      try {
        await completePendingSilentAutomationTasksForRecord(
          selectedRecordId,
          sessionUser?.id ?? null,
        );
      } catch (err: unknown) {
        // Soft-fail: still open the interactive task (Host shows one toast).
        console.error("[automation] silent prep in inbox failed", err);
      }
      if (!cancelled) setSilentReadyRecordId(selectedRecordId);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedRecordId, sessionUser?.id]);

  return (
    <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <h2 className="text-sm font-semibold">Задачи автоматизаций</h2>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={reload}
          >
            Обновить
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {loading ? (
            <div className="h-24 animate-pulse rounded-lg bg-muted/40" />
          ) : error ? (
            <p className="px-2 py-4 text-sm text-destructive">{error}</p>
          ) : visibleTasks.length === 0 ? (
            <p className="px-2 py-8 text-center text-sm text-muted-foreground">
              Нет активных задач
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {visibleTasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className={cn(
                      "flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                      selectedId === task.id
                        ? "border-primary bg-primary/5"
                        : "border-transparent hover:bg-muted/40",
                    )}
                    onClick={() => {
                      setSelectedId(task.id);
                      setSilentReadyRecordId(null);
                      clearError();
                    }}
                  >
                    <span className="truncate text-sm font-medium">
                      {task.name}
                    </span>
                    <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                      {task.isBlocking ? (
                        <Clock3 className="size-3" />
                      ) : (
                        <CheckCircle2 className="size-3" />
                      )}
                      Шаг {task.stepOrder}
                      {task.dueAt
                        ? ` · до ${formatTimestampDisplay(task.dueAt)}`
                        : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="min-h-0 overflow-auto rounded-xl border border-border bg-card p-4">
        {selected && selectedReady ? (
          <TaskWorkspace
            task={selected}
            onOpenRecord={onOpenRecord}
            onCompleted={() => {
              setSelectedId(null);
              reload();
            }}
            onComplete={async (outcomeId, formValues) => {
              await flushRelatedAskPersists();
              await completeAutomationTask(
                selected.id,
                outcomeId,
                sessionUser?.id ?? null,
                formValues,
              );
              await completePendingSilentAutomationTasksForRecord(
                selected.recordId,
                sessionUser?.id ?? null,
              );
            }}
          />
        ) : selected ? (
          <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <RotateCcw className="size-5 animate-spin opacity-50" />
            Выполняется автозаполнение…
          </div>
        ) : (
          <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <RotateCcw className="size-5 opacity-50" />
            Выберите задачу слева
          </div>
        )}
      </div>
    </div>
  );
}
