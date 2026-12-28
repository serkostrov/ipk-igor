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

function clockMeta(data: PayrollClockStatus, now: number): string | null {
  if (data.canStop && data.startedAt) {
    const started = new Date(data.startedAt).getTime();
    if (Number.isFinite(started)) {
      return formatElapsed(Math.max(0, now - started));
    }
  }
  if (data.endedAt) {
    return getLocalTimestampParts(data.endedAt)?.time ?? null;
  }
  if (data.startedAt) {
    return getLocalTimestampParts(data.startedAt)?.time ?? null;
  }
  return null;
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
  const meta = clockMeta(data, now);
  const statusText = meta ? `${label} · ${meta}` : label;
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

  if (collapsed) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={busy || !canAct}
        aria-label={actionLabel}
        title={statusText}
        className="size-7 shrink-0 text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        onClick={() => void run(data.canStop ? "stop" : "start")}
      >
        <Clock className={cn("size-3.5", data.canStop && "text-primary")} />
      </Button>
    );
  }

  return (
    <div className="mt-2 flex items-center gap-2 border-t border-sidebar-border pt-2">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-sidebar-foreground/80">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            data.canStop ? "bg-primary" : "bg-sidebar-foreground/40",
          )}
        />
        <span className="truncate" title={statusText}>
          {statusText}
        </span>
      </span>
      {canAct ? (
        <Button
          type="button"
          size="xs"
          variant={data.canStop ? "outline" : "default"}
          className={cn(
            "h-6 shrink-0 px-2 text-[11px]",
            data.canStop &&
              "border-sidebar-border bg-transparent text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
          disabled={busy}
          aria-label={actionLabel}
          onClick={() => void run(data.canStop ? "stop" : "start")}
        >
          {data.canStop ? "Завершить" : "Начать"}
        </Button>
      ) : null}
    </div>
  );
}
