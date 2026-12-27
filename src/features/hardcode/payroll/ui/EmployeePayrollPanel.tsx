import { useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { fetchPayrollEmployeeCard } from "../api/payroll-rpc";
import { currentPayrollMonth, formatPayrollMoney } from "../lib/month";
import {
  PAYROLL_PAYOUT_PERIODS,
  PAYROLL_PAYOUT_STATUSES,
  payrollStatusLabel,
} from "../model/labels";
import { PAYROLL_DAY_LABELS } from "../model/types";
import { PayrollStatusBadge } from "./PayrollStatusBadge";

export function EmployeePayrollPanel({ employeeId }: { employeeId: string }) {
  const [month] = useState(currentPayrollMonth);
  const card = useAsyncValue(
    () => fetchPayrollEmployeeCard(employeeId, month),
    [employeeId, month],
  );

  if (card.status === "loading") {
    return (
      <p className="text-sm text-muted-foreground">Загрузка кадровых данных…</p>
    );
  }
  if (card.status === "error") {
    return (
      <p className="text-sm text-destructive">
        Не удалось загрузить расчёт. Сформируйте табель на странице «Табель
        учёта рабочего времени».
      </p>
    );
  }

  const data = card.value;
  const timesheet = data.timesheet;
  const accrual = data.accrual;

  return (
    <div className="grid gap-4">
      <div className="grid gap-3 md:grid-cols-4">
        <Metric label="Норма часов" value={String(timesheet?.normHours ?? 0)} />
        <Metric label="Факт часов" value={String(timesheet?.factHours ?? 0)} />
        <Metric
          label="К выплате"
          value={data.canSeeMoney ? formatPayrollMoney(accrual?.payable) : "—"}
        />
        <Metric
          label="Долг"
          value={data.canSeeMoney ? formatPayrollMoney(accrual?.debt) : "—"}
        />
      </div>
      {timesheet?.days?.length ? (
        <div className="overflow-auto rounded-xl border border-border bg-card">
          <table className="min-w-full text-xs">
            <thead className="bg-muted/60">
              <tr>
                {timesheet.days.map((day) => (
                  <th key={day.date} className="px-1 py-2 font-medium">
                    {day.date.slice(8)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {timesheet.days.map((day) => (
                  <td
                    key={day.date}
                    className="px-1 py-1.5 text-center"
                    title={PAYROLL_DAY_LABELS[day.code] ?? day.code}
                  >
                    {day.code}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="rounded-xl border border-border bg-card p-3 text-sm">
        <div className="font-medium">Тариф</div>
        <div className="mt-1 text-muted-foreground">
          Оклад {formatPayrollMoney(data.tariff.salary)} · премия{" "}
          {formatPayrollMoney(data.tariff.premium)}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-card p-3 text-sm">
        <div className="font-medium">Выплаты</div>
        {data.payouts.length === 0 ? (
          <p className="mt-1 text-muted-foreground">Выплат за месяц ещё нет.</p>
        ) : (
          <ul className="mt-2 grid gap-2">
            {data.payouts.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {payrollStatusLabel(PAYROLL_PAYOUT_PERIODS, row.period)}:{" "}
                  {formatPayrollMoney(row.amount)}
                </span>
                <PayrollStatusBadge
                  status={row.status}
                  labels={PAYROLL_PAYOUT_STATUSES}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          window.location.assign("/payroll");
        }}
      >
        Открыть кадровый табель и расчёт
      </Button>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}
