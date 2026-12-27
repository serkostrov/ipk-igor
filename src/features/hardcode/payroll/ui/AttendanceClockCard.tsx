import { useState } from "react";
import { Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/cn";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { fetchPayrollClock, payrollClock } from "../api/payroll-rpc";

export function AttendanceClockCard({ collapsed }: { collapsed: boolean }) {
  const [tick, setTick] = useState(0);
  const clock = useAsyncValue(async () => {
    void tick;
    return fetchPayrollClock();
  }, [tick]);
  const [busy, setBusy] = useState(false);

  if (clock.status !== "ready") return null;
  const data = clock.value;
  const working = data.canStop;

  async function run(action: "start" | "stop") {
    setBusy(true);
    try {
      await payrollClock(action);
      setTick((value) => value + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось отметить день");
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
        disabled={busy}
        aria-label={working ? "Завершить работу" : "Начать работу"}
        onClick={() => void run(working ? "stop" : "start")}
      >
        <Clock className={cn("size-4", working && "text-primary")} />
      </Button>
    );
  }

  return (
    <div className="mx-2 mb-2 rounded-lg border border-sidebar-border bg-background/60 p-2">
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Clock className="size-3.5" />
        {working ? "Рабочий день открыт" : data.endedAt ? "День закрыт" : "День не начат"}
      </div>
      <Button
        type="button"
        size="sm"
        className="w-full"
        disabled={busy || (!data.canStart && !data.canStop)}
        onClick={() => void run(working ? "stop" : "start")}
      >
        {working ? "Завершить работу" : "Начать работу"}
      </Button>
    </div>
  );
}
