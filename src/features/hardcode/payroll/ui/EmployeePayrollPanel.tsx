import { useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { fetchPayrollEmployeeCard } from "../api/payroll-rpc";
import { currentPayrollMonth, formatPayrollMoney } from "../lib/month";

export function EmployeePayrollPanel({ employeeId }: { employeeId: string }) {
  const [month] = useState(currentPayrollMonth);
  const card = useAsyncValue(
    () => fetchPayrollEmployeeCard(employeeId, month),
    [employeeId, month],
  );

  if (card.status === "loading") {
    return <p className="text-sm text-muted-foreground">Загрузка кадровых данных…</p>;
  }
  if (card.status === "error") {
    return (
      <p className="text-sm text-destructive">
        Не удалось загрузить расчёт. Сформируйте табель на странице «Табель учёта рабочего времени».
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
        <div className="overflow-auto rounded-lg border border-border">
          <table className="min-w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                {timesheet.days.map((day) => (
                  <th key={day.date} className="px-1 py-2">
                    {day.date.slice(8)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {timesheet.days.map((day) => (
                  <td key={day.date} className="px-1 py-1.5 text-center">
                    {day.code}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="rounded-lg border border-border p-3 text-sm">
        <div className="font-medium">Тариф</div>
        <div className="mt-1 text-muted-foreground">
          Оклад {formatPayrollMoney(data.tariff.salary)} · премия{" "}
          {formatPayrollMoney(data.tariff.premium)}
        </div>
      </div>
      <div className="rounded-lg border border-border p-3 text-sm">
        <div className="font-medium">Выплаты</div>
        {data.payouts.length === 0 ? (
          <p className="mt-1 text-muted-foreground">Выплат за месяц ещё нет.</p>
        ) : (
          <ul className="mt-2 grid gap-1">
            {data.payouts.map((row) => (
              <li key={row.id}>
                {row.period === "advance" ? "Аванс" : "Зарплата"}:{" "}
                {formatPayrollMoney(row.amount)} · {row.status}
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
    <div className="rounded-lg border border-border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}
