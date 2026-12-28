import { useState } from "react";
import { Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/cn";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useNow } from "@/shared/hooks/use-now";
import { formatElapsed } from "@/shared/lib/datetime";
import { getLocalTimestampParts } from "@/shared/lib/format-date";
import { fetchPayrollClock, payrollClock } from "../api/payroll-rpc";
import type { PayrollClockStatus } from "../model/types";

function clockLabel(data: PayrollClockStatus): string {
  if (data.canStop) return "На работе";
  if (data.endedAt) return "День закрыт";
  return "День не начат";
}

function clockTime(value: string | null): string | null {
  if (!value) return null;
  return getLocalTimestampParts(value)?.time ?? null;
}

function clockElapsed(data: PayrollClockStatus, now: number): string | null {
  if (!data.canStop || !data.startedAt) return null;
  const started = new Date(data.startedAt).getTime();
  if (!Number.isFinite(started)) return null;
  return formatElapsed(Math.max(0, now - started));
}

function clockStatusText(
  data: PayrollClockStatus,
  elapsed: string | null,
): string {
  const label = clockLabel(data);
  if (elapsed) return `${label} · ${elapsed}`;
  const closedAt = clockTime(data.endedAt);
  if (closedAt) return `${label} · ${closedAt}`;
  const startedAt = clockTime(data.startedAt);
  if (startedAt) return `${label} · ${startedAt}`;
  return label;
}

function ClockActionButton({
  canStop,
  busy,
  actionLabel,
  onClick,
}: {
  canStop: boolean;
  busy: boolean;
  actionLabel: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant={canStop ? "outline" : "default"}
      className={cn(
        "h-6 shrink-0 px-2 text-[11px]",
        canStop &&
          "border-sidebar-border bg-transparent text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      )}
      disabled={busy}
      aria-label={actionLabel}
      onClick={onClick}
    >
      {canStop ? "Завершить" : "Начать"}
    </Button>
  );
}

export function AttendanceClockCard({ collapsed }: { collapsed: boolean }) {
  const [tick, setTick] = useState(0);
  const clock = useAsyncValue(async () => {
    void tick;
    return fetchPayrollClock();
  }, [tick]);
  const [busy, setBusy] = useState(false);
  const working = clock.status === "ready" && clock.value.canStop;
  const now = useNow(1000, working);

  if (clock.status !== "ready") return null;
  const data = clock.value;
  const label = clockLabel(data);
  const elapsed = clockElapsed(data, now);
  const startedAt = clockTime(data.startedAt);
  const endedAt = clockTime(data.endedAt);
  const idleMeta = data.canStop ? null : (endedAt ?? startedAt);
  const statusText = clockStatusText(data, elapsed);
  const actionLabel = data.canStop ? "Завершить работу" : "Начать работу";
  const canAct = data.canStart || data.canStop;

  async function run(action: "start" | "stop") {
    setBusy(true);
    try {
      await payrollClock(action);
      setTick((value) => value + 1);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось отметить день",
      );
    } finally {
      setBusy(false);
    }
  }

  const onAction = () => void run(data.canStop ? "stop" : "start");

  if (collapsed) {
    return (
      <div className="flex w-full flex-col items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={busy || !canAct}
          aria-label={actionLabel}
          title={statusText}
          className="size-7 shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          onClick={onAction}
        >
          <Clock className={cn("size-3.5", data.canStop && "text-primary")} />
        </Button>
        {elapsed ? (
          <span
            className="max-w-full text-center text-[9px] leading-none font-medium tracking-tight text-sidebar-foreground tabular-nums"
            title={statusText}
          >
            {elapsed}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mt-2 border-t border-sidebar-border pt-2">
      {elapsed ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-sidebar-foreground/70">
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" />
            <span className="truncate">{label}</span>
            {startedAt ? (
              <span className="shrink-0 text-sidebar-foreground/45 tabular-nums">
                с {startedAt}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <span
              className="min-w-0 flex-1 text-sm leading-none font-semibold tracking-tight text-sidebar-foreground tabular-nums"
              aria-label={`Отработано ${elapsed}`}
              title={statusText}
            >
              {elapsed}
            </span>
            {canAct ? (
              <ClockActionButton
                canStop
                busy={busy}
                actionLabel={actionLabel}
                onClick={onAction}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-sidebar-foreground/80">
            <span className="size-1.5 shrink-0 rounded-full bg-sidebar-foreground/40" />
            <span className="truncate" title={statusText}>
              {label}
            </span>
            {idleMeta ? (
              <span className="shrink-0 text-sidebar-foreground/55 tabular-nums">
                {idleMeta}
              </span>
            ) : null}
          </span>
          {canAct ? (
            <ClockActionButton
              canStop={false}
              busy={busy}
              actionLabel={actionLabel}
              onClick={onAction}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
