import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Printer, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  getEntityValueContext,
  getSystemUserName,
  getSystemUsersEntity,
  parseEntityRelationIds,
  useEntityConfig,
  useErRecordsByIds,
} from "@/entities/entity";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  buildPayrollPayouts,
  calcPayrollMonth,
  createPayrollPaymentRequests,
  decidePayrollCorrection,
  fetchPayrollBootstrap,
  fetchPayrollControl,
  fetchPayrollPayouts,
  fetchPayrollRegister,
  fetchPayrollReports,
  fetchPayrollTimesheet,
  importPayrollHistory,
  rebuildPayrollTimesheet,
  requestPayrollCorrection,
  savePayrollAbsence,
  savePayrollSchedule,
  savePayrollSfr,
  setPayrollTimesheetStatus,
} from "../api/payroll-rpc";
import {
  exportPayrollRegister,
  exportPayrollTimesheet,
  printPayrollTimesheet,
} from "../lib/export";
import {
  currentPayrollMonth,
  formatPayrollMoney,
  shiftPayrollMonth,
} from "../lib/month";
import { PAYROLL_DAY_LABELS } from "../model/types";

const ABSENCE_KINDS = [
  "Ежегодный оплачиваемый отпуск",
  "Отпуск без сохранения зарплаты",
  "Больничный",
  "Беременность и роды",
  "Уход за ребёнком",
  "Административный отпуск",
  "Неявка без подтверждённого основания",
  "Увольнение",
  "Расчёт ТКП",
  "Простой",
];

const TIMESHEET_STATUSES: Record<string, string> = {
  forming: "Формируется",
  review: "На проверке",
  approved: "Согласован",
  closed: "Закрыт",
};

export function PayrollPage() {
  const [month, setMonth] = useState(currentPayrollMonth);
  const [tick, setTick] = useState(0);
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [legalFilter, setLegalFilter] = useState("all");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [dayFilter, setDayFilter] = useState("");
  const boot = useAsyncValue(async () => {
    void tick;
    return fetchPayrollBootstrap();
  }, [tick]);
  const timesheet = useAsyncValue(async () => {
    void tick;
    return fetchPayrollTimesheet(month);
  }, [month, tick]);
  const register = useAsyncValue(async () => {
    void tick;
    return fetchPayrollRegister(month);
  }, [month, tick]);
  const payouts = useAsyncValue(async () => {
    void tick;
    return fetchPayrollPayouts(month);
  }, [month, tick]);
  const reports = useAsyncValue(async () => {
    void tick;
    return fetchPayrollReports(month);
  }, [month, tick]);
  const control = useAsyncValue(async () => {
    void tick;
    return fetchPayrollControl(month);
  }, [month, tick]);
  const canEdit = boot.status === "ready" && boot.value.canEditHr;
  const canSeeMoney = boot.status === "ready" && boot.value.canSeeMoney;
  const employees = usePayrollEmployees();

  const rows = timesheet.status === "ready" ? timesheet.value.rows : [];
  const catalogIds = [
    ...new Set(
      rows.flatMap((row) => [
        ...parseEntityRelationIds(row.legalEntityId ?? ""),
        ...parseEntityRelationIds(row.departmentId ?? ""),
      ]),
    ),
  ];
  const catalog = useErRecordsByIds(catalogIds);
  const catalogLabel = (id: string | null) =>
    (id && catalog.data?.labels[id]?.label) || id || "—";
  const legalOptions = [
    ...new Set(rows.flatMap((row) => parseEntityRelationIds(row.legalEntityId ?? ""))),
  ];
  const departmentOptions = [
    ...new Set(rows.flatMap((row) => parseEntityRelationIds(row.departmentId ?? ""))),
  ];
  const visibleRows = rows.filter((row) => {
    if (employeeFilter !== "all" && row.employeeId !== employeeFilter) return false;
    if (
      legalFilter !== "all" &&
      !parseEntityRelationIds(row.legalEntityId ?? "").includes(legalFilter)
    ) {
      return false;
    }
    if (
      departmentFilter !== "all" &&
      !parseEntityRelationIds(row.departmentId ?? "").includes(departmentFilter)
    ) {
      return false;
    }
    return true;
  });
  const accrualRows = register.status === "ready" ? register.value.rows : [];
  const payoutRows = payouts.status === "ready" ? payouts.value.rows : [];

  async function run(label: string, action: () => Promise<unknown>) {
    try {
      await action();
      setTick((value) => value + 1);
      toast.success(label);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Операция не выполнена");
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Табель учёта рабочего времени
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Кадровый табель, начисления и выплаты. Проектный табель остаётся отдельным разделом.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="icon" onClick={() => setMonth(shiftPayrollMonth(month, -1))}>
            <ChevronLeft className="size-4" />
          </Button>
          <div className="min-w-24 text-center text-sm font-medium">{month}</div>
          <Button type="button" variant="outline" size="icon" onClick={() => setMonth(shiftPayrollMonth(month, 1))}>
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Select value={legalFilter} onValueChange={(value) => setLegalFilter(value ?? "all")}>
          <SelectTrigger className="w-56">
            <SelectValue placeholder="Все юрлица">
              {legalFilter === "all" ? "Все юрлица" : catalogLabel(legalFilter)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Все юрлица</SelectItem>
            {legalOptions.map((id) => (
              <SelectItem key={id} value={id}>
                {catalogLabel(id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={departmentFilter}
          onValueChange={(value) => setDepartmentFilter(value ?? "all")}
        >
          <SelectTrigger className="w-56">
            <SelectValue placeholder="Все отделы">
              {departmentFilter === "all" ? "Все отделы" : catalogLabel(departmentFilter)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Все отделы</SelectItem>
            {departmentOptions.map((id) => (
              <SelectItem key={id} value={id}>
                {catalogLabel(id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={employeeFilter} onValueChange={(value) => setEmployeeFilter(value ?? "all")}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="Все сотрудники">
              {employeeFilter === "all"
                ? "Все сотрудники"
                : employees.find((item) => item.id === employeeFilter)?.name ?? "Все сотрудники"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Все сотрудники</SelectItem>
            {employees.map((employee) => (
              <SelectItem key={employee.id} value={employee.id}>
                {employee.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          type="date"
          className="w-44"
          value={dayFilter}
          onChange={(event) => setDayFilter(event.target.value)}
        />
      </div>

      <Tabs defaultValue="timesheet" className="mt-6">
        <TabsList>
          <TabsTrigger value="timesheet">Табель</TabsTrigger>
          <TabsTrigger value="absences">Отсутствия</TabsTrigger>
          <TabsTrigger value="control">Контроль</TabsTrigger>
          <TabsTrigger value="payroll">Зарплата</TabsTrigger>
          <TabsTrigger value="payouts">Выплаты</TabsTrigger>
          <TabsTrigger value="reports">Отчёты</TabsTrigger>
        </TabsList>

        <TabsContent value="timesheet" className="mt-4 grid gap-3">
          <div className="flex flex-wrap gap-2">
            {canEdit ? (
              <Button type="button" onClick={() => void run("Табель сформирован", () => rebuildPayrollTimesheet(month))}>
                <RefreshCw className="size-4" />
                Сформировать табель
              </Button>
            ) : null}
            {canEdit
              ? (
                  [
                    ["review", "На проверку"],
                    ["approved", "Согласовать"],
                    ["closed", "Закрыть"],
                  ] as const
                ).map(([status, label]) => (
                  <Button
                    key={status}
                    type="button"
                    variant="outline"
                    onClick={() =>
                      void run(label, async () => {
                        for (const row of visibleRows) {
                          await setPayrollTimesheetStatus(month, row.employeeId, status);
                        }
                      })
                    }
                  >
                    {label}
                  </Button>
                ))
              : null}
            <Button type="button" variant="outline" onClick={() => exportPayrollTimesheet(month, visibleRows)}>
              Excel
            </Button>
            <Button type="button" variant="outline" onClick={() => printPayrollTimesheet(month, visibleRows)}>
              <Printer className="size-4" />
              Печать
            </Button>
          </div>
          <TimesheetTable rows={visibleRows} dayFilter={dayFilter} />
        </TabsContent>

        <TabsContent value="absences" className="mt-4 grid gap-6">
          <AbsenceForm
            canEdit={canEdit}
            employees={employees}
            viewerId={boot.status === "ready" ? boot.value.viewerId : null}
            onSaved={() => setTick((value) => value + 1)}
          />
          {control.status === "ready" ? (
            <SimpleTable
              headers={["Сотрудник", "Вид", "С", "По", "Статус"]}
              rows={control.value.absences.map((row) => [
                row.name,
                row.kind,
                row.from,
                row.to,
                row.status,
              ])}
              empty="Отсутствий за месяц нет."
            />
          ) : null}
        </TabsContent>

        <TabsContent value="control" className="mt-4 grid gap-6">
          <CorrectionForm
            attendance={control.status === "ready" ? control.value.attendance : []}
            onSaved={() => setTick((value) => value + 1)}
          />
          {control.status === "ready" ? (
            <>
              <SimpleTable
                headers={["Сотрудник", "Дата", "Начало", "Окончание", "Статус"]}
                rows={control.value.attendance.map((row) => [
                  row.name,
                  row.date,
                  formatStamp(row.startedAt),
                  formatStamp(row.endedAt),
                  row.status === "open" ? "Не закрыт" : "Закрыт",
                ])}
                empty="Отметок за месяц нет."
              />
              <div className="grid gap-2">
                <div className="font-medium">Запросы корректировки</div>
                {control.value.corrections.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Запросов нет.</p>
                ) : (
                  control.value.corrections.map((row) => (
                    <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                      <div>
                        {row.name} · {row.date} · {row.reason} · {row.status}
                      </div>
                      {canEdit && row.status === "requested" ? (
                        <div className="flex gap-2">
                          <Button type="button" size="sm" onClick={() => void run("Корректировка согласована", () => decidePayrollCorrection(row.id, true))}>
                            Согласовать
                          </Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => void run("Корректировка отклонена", () => decidePayrollCorrection(row.id, false))}>
                            Отклонить
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Загрузка контроля…</p>
          )}
        </TabsContent>

        <TabsContent value="payroll" className="mt-4 grid gap-3">
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void run("Расчёт выполнен", () => calcPayrollMonth(month))}>
                Рассчитать месяц
              </Button>
              <Button type="button" variant="outline" onClick={() => exportPayrollRegister(month, accrualRows)}>
                Excel
              </Button>
            </div>
          ) : null}
          {canSeeMoney ? <RegisterTable rows={accrualRows} /> : <p className="text-sm text-muted-foreground">Недостаточно прав для сумм зарплаты.</p>}
          {canEdit ? <HistoryImport employees={employees} onDone={() => setTick((value) => value + 1)} /> : null}
        </TabsContent>

        <TabsContent value="payouts" className="mt-4 grid gap-3">
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void run("Реестр выплат сформирован", () => buildPayrollPayouts(month))}>
                Сформировать реестр
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void run("Заявки созданы", () => createPayrollPaymentRequests(month, null))}
              >
                Создать заявки на оплату
              </Button>
            </div>
          ) : null}
          <SimpleTable
            headers={["Сотрудник", "Период", "Сумма", "Статус"]}
            rows={payoutRows.map((row) => [
              row.name,
              row.period === "advance" ? "Аванс" : "Зарплата",
              formatPayrollMoney(row.amount),
              row.status,
            ])}
            empty="Реестр выплат ещё не сформирован."
          />
        </TabsContent>

        <TabsContent value="reports" className="mt-4">
          {reports.status === "ready" ? (
            <ReportsBlock data={reports.value} canSeeMoney={canSeeMoney} />
          ) : (
            <p className="text-sm text-muted-foreground">Загрузка отчётов…</p>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function usePayrollEmployees() {
  const { entities } = useEntityConfig();
  return useMemo(() => {
    const users = getSystemUsersEntity(entities);
    if (!users) return [];
    return getEntityValueContext(entities)
      .getRecords(users.id)
      .map((record) => ({
        id: record.id,
        name: getSystemUserName(entities, record.id) ?? record.id,
      }))
      .sort((left, right) => left.name.localeCompare(right.name, "ru"));
  }, [entities]);
}

function TimesheetTable({
  rows,
  dayFilter,
}: {
  rows: Array<{
    employeeId: string;
    name: string;
    status: string;
    normHours: number;
    factHours: number;
    deviations: number;
    days: Array<{ date: string; code: string; factHours: number }>;
  }>;
  dayFilter: string;
}) {
  const days = (rows[0]?.days ?? []).filter((day) => !dayFilter || day.date === dayFilter);
  return (
    <div className="overflow-auto rounded-lg border border-border">
      <table className="min-w-full text-xs">
        <thead className="bg-muted/50">
          <tr>
            <th className="sticky left-0 bg-muted/50 px-2 py-2 text-left">Сотрудник</th>
            <th className="px-2 py-2">Статус</th>
            <th className="px-2 py-2">Норма</th>
            <th className="px-2 py-2">Факт</th>
            <th className="px-2 py-2">Откл.</th>
            {days.map((day) => (
              <th key={day.date} className="px-1 py-2">
                {day.date.slice(8)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.employeeId} className="border-t border-border">
              <td className="sticky left-0 bg-background px-2 py-1.5">{row.name}</td>
              <td className="px-2 py-1.5 text-center">{TIMESHEET_STATUSES[row.status] ?? row.status}</td>
              <td className="px-2 py-1.5 text-center tabular-nums">{row.normHours}</td>
              <td className="px-2 py-1.5 text-center tabular-nums">{row.factHours}</td>
              <td className="px-2 py-1.5 text-center tabular-nums">{row.deviations}</td>
              {row.days
                .filter((day) => !dayFilter || day.date === dayFilter)
                .map((day) => (
                  <td key={day.date} className="px-1 py-1.5 text-center" title={PAYROLL_DAY_LABELS[day.code] ?? day.code}>
                    {day.code}
                  </td>
                ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          Нажмите «Сформировать табель», чтобы посчитать норму и факт за месяц.
        </p>
      ) : null}
    </div>
  );
}

function RegisterTable({
  rows,
}: {
  rows: Array<{
    id: string;
    name: string;
    salary: number;
    premium: number;
    vacation: number;
    sickEmployer: number;
    ndfl: number;
    insurance: number;
    accident: number;
    accrued: number;
    payable: number;
    advance: number;
    salaryPayout: number;
    debt: number;
    fotGroup: string;
  }>;
}) {
  return (
    <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left">
          <tr>
            <th className="px-3 py-2">Сотрудник</th>
            <th className="px-3 py-2">Оклад</th>
            <th className="px-3 py-2">Премия</th>
            <th className="px-3 py-2">Отпускные</th>
            <th className="px-3 py-2">Больничный</th>
            <th className="px-3 py-2">Аванс</th>
            <th className="px-3 py-2">Зарплата</th>
            <th className="px-3 py-2">НДФЛ</th>
            <th className="px-3 py-2">Взносы</th>
            <th className="px-3 py-2">НС</th>
            <th className="px-3 py-2">Начислено</th>
            <th className="px-3 py-2">К выплате</th>
            <th className="px-3 py-2">Долг</th>
            <th className="px-3 py-2">Группа</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-border">
              <td className="px-3 py-2">{row.name}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.salary)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.premium)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.vacation)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.sickEmployer)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.advance)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.salaryPayout)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.ndfl)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.insurance)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.accident)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.accrued)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.payable)}</td>
              <td className="px-3 py-2 tabular-nums">{formatPayrollMoney(row.debt)}</td>
              <td className="px-3 py-2">{row.fotGroup === "fixed" ? "ФИКС" : "Прямые"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AbsenceForm({
  canEdit,
  employees,
  viewerId,
  onSaved,
}: {
  canEdit: boolean;
  employees: Array<{ id: string; name: string }>;
  viewerId: string | null;
  onSaved: () => void;
}) {
  const [employeeId, setEmployeeId] = useState(viewerId ?? "");
  const [kind, setKind] = useState(ABSENCE_KINDS[0]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [hours, setHours] = useState("");
  const [scheduleEmployee, setScheduleEmployee] = useState(viewerId ?? "");

  if (!canEdit) {
    return <p className="text-sm text-muted-foreground">Отсутствия и графики ведёт специалист КДП.</p>;
  }

  return (
    <div className="grid max-w-xl gap-6">
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void savePayrollAbsence({
            employeeId,
            kind,
            dateFrom,
            dateTo,
            hours,
            status: "approved",
          }).then(onSaved);
        }}
      >
        <div className="font-medium">Кадровое отсутствие</div>
        <EmployeeSelect employees={employees} value={employeeId} onChange={setEmployeeId} />
        <Select value={kind} onValueChange={(value) => setKind(value ?? ABSENCE_KINDS[0])}>
          <SelectTrigger>
            <SelectValue>{kind}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {ABSENCE_KINDS.map((item) => (
              <SelectItem key={item} value={item}>
                {item}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
        <Input placeholder="Часы частичного отсутствия" value={hours} onChange={(e) => setHours(e.target.value)} />
        <Button type="submit">Сохранить отсутствие</Button>
      </form>
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void savePayrollSchedule({
            employeeId: scheduleEmployee,
            effectiveFrom: dateFrom || new Date().toISOString().slice(0, 10),
            startTime: "09:00",
            endTime: "18:00",
            breakStart: "13:00",
            breakEnd: "14:00",
          }).then(() => {
            toast.success("График сохранён, норма дня 8 часов");
            onSaved();
          });
        }}
      >
        <div className="font-medium">График 09:00–18:00, перерыв 13:00–14:00</div>
        <EmployeeSelect employees={employees} value={scheduleEmployee} onChange={setScheduleEmployee} />
        <Button type="submit" variant="outline">
          Сохранить график
        </Button>
      </form>
    </div>
  );
}

function CorrectionForm({
  attendance,
  onSaved,
}: {
  attendance: Array<{ id: string; name: string; date: string }>;
  onSaved: () => void;
}) {
  const [attendanceId, setAttendanceId] = useState("");
  const [startedAt, setStartedAt] = useState("");
  const [endedAt, setEndedAt] = useState("");
  const [reason, setReason] = useState("");
  return (
    <form
      className="grid max-w-xl gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void requestPayrollCorrection({
          attendanceId,
          startedAt: startedAt ? new Date(startedAt).toISOString() : null,
          endedAt: endedAt ? new Date(endedAt).toISOString() : null,
          reason,
        }).then(() => {
          toast.success("Корректировка сохранена");
          onSaved();
        });
      }}
    >
      <div className="font-medium">Корректировка отметки</div>
      <Select value={attendanceId} onValueChange={(value) => setAttendanceId(value ?? "")}>
        <SelectTrigger>
          <SelectValue placeholder="Отметка">
            {attendance.find((row) => row.id === attendanceId)
              ? `${attendance.find((row) => row.id === attendanceId)?.name} · ${attendance.find((row) => row.id === attendanceId)?.date}`
              : "Отметка"}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {attendance.map((row) => (
            <SelectItem key={row.id} value={row.id}>
              {row.name} · {row.date}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input type="datetime-local" value={startedAt} onChange={(event) => setStartedAt(event.target.value)} />
      <Input type="datetime-local" value={endedAt} onChange={(event) => setEndedAt(event.target.value)} />
      <Input placeholder="Причина" value={reason} onChange={(event) => setReason(event.target.value)} />
      <Button type="submit" variant="outline">
        Сохранить корректировку
      </Button>
    </form>
  );
}

function HistoryImport({
  employees,
  onDone,
}: {
  employees: Array<{ id: string; name: string }>;
  onDone: () => void;
}) {
  const [text, setText] = useState("employeeId;month;accrued;salary;premium");
  const [protocol, setProtocol] = useState("");
  return (
    <div className="grid max-w-xl gap-2">
      <div className="font-medium">Импорт истории начислений</div>
      <p className="text-xs text-muted-foreground">CSV: employeeId;month;accrued;salary;premium</p>
      <textarea
        className="min-h-28 rounded-md border border-border bg-background p-2 text-sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          const rows = text
            .split("\n")
            .slice(1)
            .map((line) => line.split(";"))
            .filter((parts) => parts.length >= 3)
            .map((parts) => ({
              employeeId: parts[0],
              month: parts[1],
              accrued: parts[2],
              salary: parts[3],
              premium: parts[4],
            }));
          void importPayrollHistory(rows, "excel").then((result) => {
            toast.success(`Импортировано: ${result.imported}`);
            setProtocol(
              result.errors.length
                ? result.errors.map((item) => JSON.stringify(item)).join("\n")
                : "Ошибок нет",
            );
            onDone();
          });
        }}
      >
        Загрузить
      </Button>
      {protocol ? <pre className="whitespace-pre-wrap text-xs text-muted-foreground">{protocol}</pre> : null}
      <SfrForm employees={employees} onDone={onDone} />
    </div>
  );
}

function SfrForm({
  employees,
  onDone,
}: {
  employees: Array<{ id: string; name: string }>;
  onDone: () => void;
}) {
  const [employeeId, setEmployeeId] = useState("");
  const [year, setYear] = useState("2025");
  const [amount, setAmount] = useState("");
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void savePayrollSfr({
          employeeId,
          year,
          amount,
          source: "подтверждённые сведения",
          verified: true,
        }).then(() => {
          toast.success("Сведения СФР сохранены");
          onDone();
        });
      }}
    >
      <div className="font-medium">Сведения СФР</div>
      <EmployeeSelect employees={employees} value={employeeId} onChange={setEmployeeId} />
      <Input value={year} onChange={(e) => setYear(e.target.value)} />
      <Input placeholder="Сумма за год" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Button type="submit" variant="outline">
        Сохранить сведения
      </Button>
    </form>
  );
}

function ReportsBlock({
  data,
  canSeeMoney,
}: {
  data: Record<string, unknown>;
  canSeeMoney: boolean;
}) {
  const incomplete = Array.isArray(data.incomplete) ? data.incomplete : [];
  const deviations = Array.isArray(data.deviations) ? data.deviations : [];
  const absences = Array.isArray(data.absences) ? data.absences : [];
  const dynamics = Array.isArray(data.dynamics) ? data.dynamics : [];
  const register = isRecord(data.register) && Array.isArray(data.register.rows) ? data.register.rows : [];
  const payouts = isRecord(data.payouts) && Array.isArray(data.payouts.rows) ? data.payouts.rows : [];
  const debt = register.reduce((sum, row) => sum + Number(isRecord(row) ? row.debt ?? 0 : 0), 0);
  const fot = register.reduce((sum, row) => sum + Number(isRecord(row) ? row.accrued ?? 0 : 0), 0);
  return (
    <div className="grid gap-4 text-sm">
      <div className="grid gap-3 md:grid-cols-4">
        <Metric label="Отклонения" value={String(deviations.length)} />
        <Metric label="Неполные данные" value={String(incomplete.length)} />
        <Metric label="Отсутствия" value={String(absences.length)} />
        <Metric label="ФОТ" value={canSeeMoney ? formatPayrollMoney(fot) : "—"} />
      </div>
      <Metric label="Задолженность" value={canSeeMoney ? formatPayrollMoney(debt) : "—"} />
      {canSeeMoney ? (
        <SimpleTable
          headers={["Месяц", "Начислено"]}
          rows={dynamics.map((row) => [
            String(isRecord(row) ? row.month ?? "" : ""),
            formatPayrollMoney(Number(isRecord(row) ? row.accrued ?? 0 : 0)),
          ])}
          empty="Динамики начислений пока нет."
        />
      ) : null}
      <SimpleTable
        headers={["Сотрудник", "Причина"]}
        rows={incomplete.map((row) => [
          String(isRecord(row) ? row.name ?? "" : ""),
          String(isRecord(row) ? row.reason ?? "" : ""),
        ])}
        empty="Неполных данных нет."
      />
      <SimpleTable
        headers={["Сотрудник", "Вид", "С", "По"]}
        rows={absences.map((row) => [
          String(isRecord(row) ? row.name ?? row.employeeId ?? "" : ""),
          String(isRecord(row) ? row.kind ?? "" : ""),
          String(isRecord(row) ? row.from ?? "" : ""),
          String(isRecord(row) ? row.to ?? "" : ""),
        ])}
        empty="Отсутствий нет."
      />
      {canSeeMoney ? (
        <SimpleTable
          headers={["Выплаты", "Сумма", "Статус"]}
          rows={payouts.map((row) => [
            String(isRecord(row) ? row.name ?? "" : ""),
            formatPayrollMoney(Number(isRecord(row) ? row.amount ?? 0 : 0)),
            String(isRecord(row) ? row.status ?? "" : ""),
          ])}
          empty="Выплат нет."
        />
      ) : null}
    </div>
  );
}

function EmployeeSelect({
  employees,
  value,
  onChange,
}: {
  employees: Array<{ id: string; name: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "")}>
      <SelectTrigger>
        <SelectValue placeholder="Сотрудник">
          {employees.find((item) => item.id === value)?.name ?? "Сотрудник"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {employees.map((employee) => (
          <SelectItem key={employee.id} value={employee.id}>
            {employee.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function SimpleTable({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: string[][];
  empty: string;
}) {
  return (
    <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left">
          <tr>
            {headers.map((header) => (
              <th key={header} className="px-3 py-2">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t border-border">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-3 py-2">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{empty}</p> : null}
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

function formatStamp(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("ru-RU");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
