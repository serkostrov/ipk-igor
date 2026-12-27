import type { ReactNode } from "react";
import { Square } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { AppLocationLink, RecordLink } from "@/shared/ui/app-location-link";
import { useNow } from "@/shared/hooks/use-now";
import { cn } from "@/shared/lib/cn";
import { formatElapsed } from "@/shared/lib/datetime";
import { taskLocation } from "@/shared/lib/navigation";
import { notifyError } from "@/shared/lib/notify";
import { stopAutomationTaskTimeSession } from "@/entities/automation";
import { parseLocalDatetime } from "@/shared/lib/datetime";
import {
  stopRunningTimer,
  useEntityConfig,
  useRunningTimers,
  type RunningTimerRow,
} from "@/entities/entity";

type TimerCardItem = {
  key: string;
  kindLabel: string;
  title: string;
  startedAt: Date;
  openLink?: ReactNode;
  onStop: () => void | Promise<void>;
};

function toEntityItem(
  row: Extract<RunningTimerRow, { kind: "journal" }>,
  entityLabel: string,
  onOpenRecord?: (entityId: string, recordId: string) => void,
): TimerCardItem {
  const title = row.recordLabel ?? "Без названия";
  return {
    key: `entity:${row.journalEntryId}`,
    kindLabel: `Таймер · ${entityLabel}`,
    title,
    startedAt: parseLocalDatetime(row.startedAt) ?? new Date(),
    openLink:
      onOpenRecord && row.recordId ? (
        <RecordLink
          entityId={row.entityId}
          recordId={row.recordId}
          onNavigate={() => onOpenRecord(row.entityId, row.recordId)}
          className="flex w-full min-w-0 flex-col gap-0.5 text-left"
        >
          <TimerCardLabel kindLabel={`Таймер · ${entityLabel}`} title={title} />
        </RecordLink>
      ) : undefined,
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
  row: Extract<RunningTimerRow, { kind: "task" }>,
  onOpenTask?: (taskId: string) => void,
): TimerCardItem {
  const title = row.taskName.trim() || "Задание";
  return {
    key: `task:${row.sessionId}`,
    kindLabel: "Таймер · Задание",
    title,
    startedAt: new Date(row.startedAt),
    openLink: onOpenTask ? (
      <AppLocationLink
        location={taskLocation(row.taskId)}
        onNavigate={() => onOpenTask(row.taskId)}
        className="flex w-full min-w-0 flex-col gap-0.5 text-left"
      >
        <TimerCardLabel kindLabel="Таймер · Задание" title={title} />
      </AppLocationLink>
    ) : undefined,
    onStop: async () => {
      try {
        await stopAutomationTaskTimeSession(row.sessionId);
      } catch (error) {
        notifyError("Не удалось остановить таймер", error);
      }
    },
  };
}

function TimerCardLabel({
  kindLabel,
  title,
}: {
  kindLabel: string;
  title: string;
}) {
  return (
    <>
      <span className="flex items-center gap-1.5 text-[10px] font-medium tracking-wide text-sidebar-foreground/60 uppercase">
        <span className="size-1.5 animate-pulse rounded-full bg-primary" />
        <span className="truncate">{kindLabel}</span>
      </span>
      <span className="truncate text-xs font-medium text-sidebar-foreground">
        {title}
      </span>
    </>
  );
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
      {item.openLink ? (
        item.openLink
      ) : (
        <div className="flex w-full min-w-0 flex-col gap-0.5 text-left">
          <TimerCardLabel kindLabel={item.kindLabel} title={item.title} />
        </div>
      )}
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
  const timers = useRunningTimers();
  const { entities } = useEntityConfig();
  const items: TimerCardItem[] = timers.rows.map((row) =>
    row.kind === "journal"
      ? toEntityItem(
          row,
          (() => {
            const entity = entities.find((item) => item.id === row.entityId);
            return entity?.name.trim() || entity?.namePlural.trim() || "";
          })(),
          onOpenRecord,
        )
      : toAutomationItem(row, onOpenTask),
  );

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
