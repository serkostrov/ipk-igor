import { useState } from "react";
import { toast } from "sonner";
import { invalidateErEntityRecords } from "@/entities/entity";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  fillPayrollPaymentRequest,
  markPayrollPaidFromRequest,
} from "../api/payroll-rpc";
import { currentPayrollMonth } from "../lib/month";

const PERIOD_LABELS: Record<string, string> = {
  month: "Весь месяц",
  advance: "Аванс 1–15",
  salary: "Зарплата 16–31",
};

export function PaymentRequestFillButton({
  requestId,
  entityId,
  paymentRequestEntityId,
  visible,
}: {
  requestId: string;
  entityId: string;
  paymentRequestEntityId?: string | null;
  visible?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(currentPayrollMonth);
  const [period, setPeriod] = useState("month");
  if (visible === false) return null;
  if (paymentRequestEntityId && entityId !== paymentRequestEntityId) return null;
  if (!paymentRequestEntityId) return null;

  async function fill() {
    setBusy(true);
    try {
      const result = await fillPayrollPaymentRequest(
        requestId,
        month,
        null,
        period === "month" ? null : period,
      );
      invalidateErEntityRecords(entityId, [requestId]);
      toast.success(`Заявка заполнена: ${Number(result.amount).toFixed(2)}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось заполнить заявку");
    } finally {
      setBusy(false);
    }
  }

  async function markPaid() {
    setBusy(true);
    try {
      const result = await markPayrollPaidFromRequest(requestId);
      invalidateErEntityRecords(entityId, [requestId]);
      if (result.ok) {
        toast.success("Факт выплаты обновлён");
      } else {
        toast.error(
          result.reason === "not_paid"
            ? "Заявка ещё не в статусе «Оплачено»"
            : "Выплата по этой заявке не найдена",
        );
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Не удалось отметить выплату");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-xs text-muted-foreground">
        Месяц
        <Input
          type="month"
          className="w-40"
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        />
      </label>
      <label className="grid gap-1 text-xs text-muted-foreground">
        Период
        <Select value={period} onValueChange={(value) => setPeriod(value ?? "month")}>
          <SelectTrigger className="w-44">
            <SelectValue>{PERIOD_LABELS[period] ?? "Весь месяц"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="month">Весь месяц</SelectItem>
            <SelectItem value="advance">Аванс 1–15</SelectItem>
            <SelectItem value="salary">Зарплата 16–31</SelectItem>
          </SelectContent>
        </Select>
      </label>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void fill()}>
        Заполнить автоматически
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void markPaid()}>
        Учесть оплату в зарплате
      </Button>
    </div>
  );
}
