import { Square } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { useNow } from "@/shared/hooks/use-now";
import { cn } from "@/shared/lib/cn";
import { formatElapsed } from "@/shared/lib/datetime";
import { notifyError } from "@/shared/lib/notify";
import {
  stopAutomationTaskTimeSession,
  useRunningAutomationTimers,
  type RunningAutomationTaskTimer,
} from "@/entities/automation";
import {
  resolveRelationRecordLabel,
  stopRunningTimer,
  useRunningTimer,
  type EntityRunningTimer,
} from "@/entities/entity";

type TimerCardItem = {
  key: string;
  kindLabel: string;
  title: string;
  startedAt: Date;
  onOpen?: () => void;
  onStop: () => void | Promise<void>;
};

function toEntityItem(
  running: EntityRunningTimer,
  onOpenRecord?: (entityId: string, recordId: string) => void,
): TimerCardItem {
  const title = running.record
    ? (resolveRelationRecordLabel(running.entity, running.record.id) ??
      "Без названия")
    : "Запись удалена";
  const entityLabel =
    running.entity.name.trim() || running.entity.namePlural.trim();
  const record = running.record;
  return {
    key: `entity:${running.entry.id}`,
    kindLabel: `Таймер · ${entityLabel}`,
    title,
    startedAt: running.startedAt,
    onOpen:
      record && onOpenRecord
        ? () => onOpenRecord(running.entity.id, record.id)
        : undefined,
    onStop: async () => {
      try {
        await stopRunningTimer();
      } catch (error) {
        notifyError("Не удалось остановить таймер", error);
      }
    },
  };
}

function toAutomationItem(
  timer: RunningAutomationTaskTimer,
  onOpenTask?: (taskId: string) => void,
): TimerCardItem {
  return {
    key: `task:${timer.sessionId}`,
    kindLabel: "Таймер · Задание",
    title: timer.taskName.trim() || "Задание",
    startedAt: timer.startedAt,
    onOpen: onOpenTask ? () => onOpenTask(timer.taskId) : undefined,
    onStop: async () => {
      try {
        await stopAutomationTaskTimeSession(timer.sessionId);
      } catch (error) {
        notifyError("Не удалось остановить таймер", error);
      }
    },
  };
}

function TimerCard({
  item,
  now,
  compact,
}: {
  item: TimerCardItem;
  now: number;
  compact?: boolean;
}) {
  const elapsed = formatElapsed(now - item.startedAt.getTime());

  return (
    <div
      className={cn(
        "rounded-lg border border-sidebar-border bg-sidebar-accent/60 p-2.5",
        compact ? "min-w-[9.5rem] flex-1" : "w-full",
      )}
    >
      <button
        type="button"
        className="flex w-full min-w-0 flex-col gap-0.5 text-left disabled:cursor-default"
        disabled={!item.onOpen}
        onClick={item.onOpen}
      >
        <span className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-sidebar-foreground/60 uppercase">
          <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          <span className="truncate">{item.kindLabel}</span>
        </span>
        <span className="truncate text-xs font-medium text-sidebar-foreground">
          {item.title}
        </span>
      </button>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-sidebar-foreground tabular-nums">
          {elapsed}
        </span>
        <Button
          type="button"
          size="sm"
          className="h-7 gap-1 px-2.5 text-xs"
          onClick={() => {
            void item.onStop();
          }}
        >
          <Square className="size-3 fill-current" />
          Стоп
        </Button>
      </div>
    </div>
  );
}

/** Running timers of the signed-in user: entity + automation tasks, in a row. */
export function RunningTimerCard({
  collapsed,
  onOpenRecord,
  onOpenTask,
}: {
  collapsed: boolean;
  onOpenRecord?: (entityId: string, recordId: string) => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const entityRunning = useRunningTimer();
  const automationTimers = useRunningAutomationTimers();
  const items: TimerCardItem[] = [];
  if (entityRunning) items.push(toEntityItem(entityRunning, onOpenRecord));
  for (const timer of automationTimers) {
    items.push(toAutomationItem(timer, onOpenTask));
  }

  const active = items.length > 0;
  const now = useNow(1000, active);
  if (!active) return null;

  if (collapsed) {
    return (
      <div className="mx-auto mb-2 flex flex-col items-center gap-1">
        {items.map((item) => {
          const elapsed = formatElapsed(now - item.startedAt.getTime());
          return (
            <Button
              key={item.key}
              type="button"
              size="icon-sm"
              className="flex size-9 rounded-full"
              aria-label={`Остановить таймер «${item.title}» (${elapsed})`}
              title={`${item.title} · ${elapsed}`}
              onClick={() => {
                void item.onStop();
              }}
            >
              <Square className="size-3 fill-current" />
            </Button>
          );
        })}
      </div>
    );
  }

  const many = items.length > 1;

  return (
    <div
      className={cn(
        "mx-2 mb-2",
        many ? "flex flex-row flex-wrap gap-2" : "flex flex-col",
      )}
    >
      {items.map((item) => (
        <TimerCard key={item.key} item={item} now={now} compact={many} />
      ))}
    </div>
  );
}
