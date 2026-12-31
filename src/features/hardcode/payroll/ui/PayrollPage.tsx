import { useMemo, useState, type ReactNode } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Lock,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { parseEntityRelationIds, useErRecordsByIds } from "@/entities/entity";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Loader } from "@/shared/ui/loader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { Textarea } from "@/shared/ui/textarea";
import { TimePicker } from "@/shared/ui/time-picker";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { todayIsoDate } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import {
  buildPayrollPayouts,
  calcPayrollMonth,
  createPayrollPaymentRequests,
  decidePayrollCorrection,
  fetchPayrollBootstrap,
  fetchPayrollControlMonths,
  fetchPayrollPayouts,
  fetchPayrollRegister,
  fetchPayrollReports,
  fetchPayrollTimesheet,
  importPayrollHistory,
  rebuildPayrollTimesheet,
  requestPayrollCorrection,
  savePayrollAbsence,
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
  formatPayrollMonth,
  payrollMonthOfDate,
  payrollMonthsForView,
  shiftPayrollMonth,
} from "../lib/month";
import {
  payrollProfileMap,
  usePayrollEmployeeProfiles,
} from "../lib/employee-profile";
import {
  EMPTY_PAYROLL_DAY_RANGE,
  enrichPayrollTimesheetRow,
  groupPayrollViewRows,
  matchesPayrollEmployeeFilters,
  matchesPayrollViewFilters,
  PAYROLL_FILTER_ALL,
  PAYROLL_FILTER_NONE,
  mergePayrollTimesheetMonths,
  normalizePayrollDayRange,
  payrollDateMatchesRange,
  payrollDayRangeActive,
  payrollIntervalOverlapsRange,
  uniqueFilterOptions,
  type PayrollDayRange,
  type PayrollGroupBy,
  type PayrollViewFilters,
} from "../lib/view";
import {
  PAYROLL_ABSENCE_STATUSES,
  PAYROLL_ATTENDANCE_STATUSES,
  PAYROLL_CORRECTION_STATUSES,
  PAYROLL_FOT_GROUPS,
  PAYROLL_PAYOUT_PERIODS,
  PAYROLL_PAYOUT_STATUSES,
  payrollStatusLabel,
} from "../model/labels";
import { PAYROLL_DAY_LABELS } from "../model/types";
import { PayrollFilters, PayrollGroupBySwitch } from "./PayrollFilters";
import { PayrollStatusBadge } from "./PayrollStatusBadge";
import { PAYROLL_DAY_CODE_CLASS } from "../model/day-codes";
import { TimesheetTable } from "./TimesheetTable";

const EMPTY_FILTERS: PayrollViewFilters = {
  search: "",
  legalId: PAYROLL_FILTER_ALL,
  departmentId: PAYROLL_FILTER_ALL,
  roleId: PAYROLL_FILTER_ALL,
  staffKind: PAYROLL_FILTER_ALL,
  status: PAYROLL_FILTER_ALL,
  deviationsOnly: false,
};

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

export function PayrollPage() {
  const [month, setMonth] = useState(currentPayrollMonth);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState<PayrollViewFilters>(EMPTY_FILTERS);
  const [groupBy, setGroupBy] = useState<PayrollGroupBy>("none");
  const [dayRange, setDayRange] = useState<PayrollDayRange>(
    EMPTY_PAYROLL_DAY_RANGE,
  );
  const [tab, setTab] = useState("timesheet");
  const [absenceDialogOpen, setAbsenceDialogOpen] = useState(false);
  const showDayFilter =
    tab === "timesheet" || tab === "absences" || tab === "control";
  const boot = useAsyncValue(async () => {
    void tick;
    return fetchPayrollBootstrap();
  }, [tick]);
  const viewMonths = payrollMonthsForView(month, dayRange);
  const viewMonthsKey = viewMonths.join(",");
  const timesheet = useAsyncValue(async () => {
    void tick;
    const months = viewMonthsKey.split(",").filter(Boolean);
    const parts = await Promise.all(
      months.map((item) => fetchPayrollTimesheet(item)),
    );
    return mergePayrollTimesheetMonths(parts);
  }, [tick, viewMonthsKey]);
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
    return fetchPayrollControlMonths(viewMonthsKey.split(",").filter(Boolean));
  }, [tick, viewMonthsKey]);
  const canEdit = boot.status === "ready" && boot.value.canEditHr;
  const canSeeMoney = boot.status === "ready" && boot.value.canSeeMoney;
  const employees = usePayrollEmployeeProfiles();
  const profiles = useMemo(() => payrollProfileMap(employees), [employees]);

  const rows = timesheet.status === "ready" ? timesheet.value.rows : [];
  const catalogIds = [
    ...new Set(
      [
        ...rows.flatMap((row) => [
          ...parseEntityRelationIds(row.legalEntityId ?? ""),
          ...parseEntityRelationIds(row.departmentId ?? ""),
        ]),
        ...employees.flatMap((employee) => [
          employee.legalId ?? "",
          employee.departmentId ?? "",
        ]),
      ].filter(Boolean),
    ),
  ];
  const catalog = useErRecordsByIds(catalogIds);
  const catalogLabel = (id: string | null, fallback: string) => {
    if (!id) return fallback;
    const label = catalog.data?.labels[id]?.label?.trim();
    if (label) return label;
    if (catalog.isLoading || catalog.isFetching) return "…";
    return fallback;
  };
  const labels = {
    legalName: (id: string | null) =>
      id ? catalogLabel(id, "Юрлицо не найдено") : "Без юрлица",
    departmentName: (id: string | null) =>
      id ? catalogLabel(id, "Отдел не найден") : "Без отдела",
  };
  const viewRows = rows.map((row) =>
    enrichPayrollTimesheetRow(row, profiles.get(row.employeeId), labels),
  );
  const scopedRows = viewRows.filter((row) =>
    matchesPayrollViewFilters(row, { ...filters, deviationsOnly: false }),
  );
  const visibleRows = scopedRows.filter(
    (row) => !filters.deviationsOnly || row.deviations > 0,
  );
  const groupedRows = groupPayrollViewRows(visibleRows, groupBy);
  const matchesVisibleEmployee = (employeeId: string) =>
    matchesPayrollEmployeeFilters(
      employeeId,
      profiles.get(employeeId),
      filters,
      labels,
    );
  const legalOptions = uniqueFilterOptions(
    viewRows.map((row) => ({
      id: row.legalId ?? PAYROLL_FILTER_NONE,
      name: row.legalName,
    })),
  );
  const departmentOptions = uniqueFilterOptions(
    viewRows
      .filter(
        (row) =>
          filters.legalId === PAYROLL_FILTER_ALL ||
          (row.legalId ?? PAYROLL_FILTER_NONE) === filters.legalId,
      )
      .map((row) => ({
        id: row.departmentKey ?? PAYROLL_FILTER_NONE,
        name: row.departmentName,
      })),
  );
  const roleOptions = uniqueFilterOptions(
    employees.map((employee) => ({
      id: employee.roleId || PAYROLL_FILTER_NONE,
      name: employee.roleName,
    })),
  );
  const staffOptions = uniqueFilterOptions(
    employees.map((employee) => ({
      id: employee.staffKind,
      name: employee.staffKind,
    })),
  );
  const accrualRows = (
    register.status === "ready" ? register.value.rows : []
  ).filter((row) => matchesVisibleEmployee(row.employeeId));
  const payoutRows = (
    payouts.status === "ready" ? payouts.value.rows : []
  ).filter((row) => matchesVisibleEmployee(row.employeeId));
  const timesheetStats = {
    employees: visibleRows.length,
    normHours: visibleRows.reduce((sum, row) => sum + row.normHours, 0),
    factHours: visibleRows.reduce((sum, row) => sum + row.factHours, 0),
    deviations: visibleRows.reduce((sum, row) => sum + row.deviations, 0),
  };
  const payrollStats = {
    employees: accrualRows.length,
    accrued: accrualRows.reduce((sum, row) => sum + row.accrued, 0),
    payable: accrualRows.reduce((sum, row) => sum + row.payable, 0),
    debt: accrualRows.reduce((sum, row) => sum + row.debt, 0),
  };
  const payoutStats = {
    rows: payoutRows.length,
    amount: payoutRows.reduce((sum, row) => sum + row.amount, 0),
    paid: payoutRows.filter((row) => row.status === "paid").length,
  };

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      setTick((value) => value + 1);
      toast.success(label);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Операция не выполнена",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-6">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Табель учёта рабочего времени
          </h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Кадровый табель, начисления и выплаты. Проектный табель остаётся
            отдельным разделом.
          </p>
        </div>
        <div className="flex items-center">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="h-9 w-9 rounded-r-none"
            aria-label="Предыдущий месяц"
            onClick={() => {
              setMonth(shiftPayrollMonth(month, -1));
              setDayRange(EMPTY_PAYROLL_DAY_RANGE);
            }}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="flex h-9 min-w-40 items-center justify-center border-y border-input bg-background px-3 text-sm font-medium">
            {viewMonths.length > 1
              ? `${formatDateDisplay(dayRange.from)} — ${formatDateDisplay(dayRange.to)}`
              : formatPayrollMonth(month)}
          </div>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="h-9 w-9 rounded-l-none"
            aria-label="Следующий месяц"
            onClick={() => {
              setMonth(shiftPayrollMonth(month, 1));
              setDayRange(EMPTY_PAYROLL_DAY_RANGE);
            }}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {boot.status === "error" ? (
        <Alert title="Не удалось загрузить табель">
          {boot.error instanceof Error
            ? boot.error.message
            : "Обновите страницу и попробуйте ещё раз."}
        </Alert>
      ) : null}

      <PayrollFilters
        filters={filters}
        showDayFilter={showDayFilter}
        showDeviationPills={tab === "timesheet"}
        showStatusFilter={tab === "timesheet"}
        dayRange={dayRange}
        legalOptions={legalOptions}
        departmentOptions={departmentOptions}
        roleOptions={roleOptions}
        staffOptions={staffOptions}
        deviationCount={scopedRows.filter((row) => row.deviations > 0).length}
        totalCount={scopedRows.length}
        onFiltersChange={setFilters}
        onDayRangeChange={(next) => {
          const range = normalizePayrollDayRange(next);
          setDayRange(range);
          const anchor = range.from || range.to;
          if (anchor) setMonth(payrollMonthOfDate(anchor));
        }}
      />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (typeof value !== "string") return;
          setTab(value);
          if (
            value !== "timesheet" &&
            value !== "absences" &&
            value !== "control"
          ) {
            setDayRange(EMPTY_PAYROLL_DAY_RANGE);
          }
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList className="h-auto max-w-full flex-wrap">
            <TabsTrigger value="timesheet">Табель</TabsTrigger>
            <TabsTrigger value="absences">Отсутствия</TabsTrigger>
            <TabsTrigger value="control">Контроль</TabsTrigger>
            <TabsTrigger value="payroll">Зарплата</TabsTrigger>
            <TabsTrigger value="payouts">Выплаты</TabsTrigger>
            <TabsTrigger value="reports">Отчёты</TabsTrigger>
          </TabsList>
          {tab === "timesheet" ? (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {canEdit ? (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run("Табель сформирован", async () => {
                      for (const item of viewMonths) {
                        await rebuildPayrollTimesheet(item);
                      }
                    })
                  }
                >
                  <RefreshCw className="size-4" />
                  Сформировать
                </Button>
              ) : null}
              {canEdit
                ? (
                    [
                      ["review", "На проверку", ClipboardCheck],
                      ["approved", "Согласовать", Check],
                      ["closed", "Закрыть", Lock],
                    ] as const
                  ).map(([status, label, Icon]) => (
                    <TimesheetActionButton
                      key={status}
                      label={label}
                      icon={Icon}
                      disabled={busy || visibleRows.length === 0}
                      onClick={() =>
                        void run(label, async () => {
                          for (const item of viewMonths) {
                            for (const row of visibleRows) {
                              await setPayrollTimesheetStatus(
                                item,
                                row.employeeId,
                                status,
                              );
                            }
                          }
                        })
                      }
                    />
                  ))
                : null}
              <TimesheetActionButton
                label="Excel"
                icon={FileSpreadsheet}
                disabled={visibleRows.length === 0}
                onClick={() =>
                  exportPayrollTimesheet(
                    payrollDayRangeActive(dayRange)
                      ? `${dayRange.from}_${dayRange.to}`
                      : month,
                    visibleRows.map((row) => ({
                      ...row,
                      days: row.days.filter((day) =>
                        payrollDateMatchesRange(day.date, dayRange),
                      ),
                    })),
                  )
                }
              />
              <TimesheetActionButton
                label="Печать"
                icon={Printer}
                disabled={visibleRows.length === 0}
                onClick={() =>
                  printPayrollTimesheet(
                    viewMonths.length > 1
                      ? `${dayRange.from}_${dayRange.to}`
                      : month,
                    visibleRows,
                  )
                }
              />
            </div>
          ) : null}
          {tab === "payroll" && canEdit ? (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run("Расчёт выполнен", () => calcPayrollMonth(month))
                }
              >
                Рассчитать месяц
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={accrualRows.length === 0}
                onClick={() => exportPayrollRegister(month, accrualRows)}
              >
                <Download className="size-4" />
                Excel
              </Button>
            </div>
          ) : null}
          {tab === "absences" && canEdit ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => setAbsenceDialogOpen(true)}
            >
              <Plus className="size-4" />
              Добавить отсутствие
            </Button>
          ) : null}
          {tab === "payouts" && canEdit ? (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run("Реестр выплат сформирован", () =>
                    buildPayrollPayouts(month),
                  )
                }
              >
                Сформировать реестр
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run("Заявки созданы", () =>
                    createPayrollPaymentRequests(month, null),
                  )
                }
              >
                Создать заявки на оплату
              </Button>
            </div>
          ) : null}
        </div>

        <TabsContent value="timesheet" className="mt-4">
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PayrollGroupBySwitch
                groupBy={groupBy}
                onGroupByChange={setGroupBy}
              />
              {timesheet.status === "ready" && visibleRows.length > 0 ? (
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <Metric
                    label="Сотрудники"
                    value={String(timesheetStats.employees)}
                  />
                  <Metric
                    label="Норма, ч"
                    value={formatHours(timesheetStats.normHours)}
                  />
                  <Metric
                    label="Факт, ч"
                    value={formatHours(timesheetStats.factHours)}
                  />
                  <Metric
                    label="Отклонения"
                    value={String(timesheetStats.deviations)}
                  />
                </div>
              ) : null}
            </div>
            {timesheet.status === "loading" ? (
              <Loader block label="Загрузка табеля…" />
            ) : timesheet.status === "error" ? (
              <Alert title="Не удалось загрузить табель за месяц" />
            ) : (
              <TimesheetTable
                groups={groupedRows}
                dayRange={dayRange}
                expandAll={
                  Boolean(filters.search.trim()) ||
                  filters.legalId !== PAYROLL_FILTER_ALL ||
                  filters.departmentId !== PAYROLL_FILTER_ALL ||
                  filters.roleId !== PAYROLL_FILTER_ALL ||
                  filters.staffKind !== PAYROLL_FILTER_ALL ||
                  filters.status !== PAYROLL_FILTER_ALL ||
                  filters.deviationsOnly
                }
                emptyLabel={
                  viewRows.length === 0
                    ? "Нажмите «Сформировать», чтобы посчитать норму и факт за месяц."
                    : "По выбранным фильтрам сотрудников нет."
                }
              />
            )}
            <DayLegend />
          </div>
        </TabsContent>

        <TabsContent value="absences" className="mt-4">
          {control.status === "loading" ? (
            <Loader block label="Загрузка отсутствий…" />
          ) : control.status === "ready" ? (
            <AbsenceTable
              rows={sortAbsencesNewestFirst(
                control.value.absences.filter(
                  (row) =>
                    matchesVisibleEmployee(row.employeeId) &&
                    payrollIntervalOverlapsRange(row.from, row.to, dayRange),
                ),
              )}
              canEdit={canEdit}
              busy={busy}
              employees={employees}
              onSaved={() => setTick((value) => value + 1)}
            />
          ) : (
            <Alert title="Не удалось загрузить отсутствия" />
          )}
          <AbsenceDialog
            open={absenceDialogOpen}
            employees={employees}
            viewerId={boot.status === "ready" ? boot.value.viewerId : null}
            busy={busy}
            onOpenChange={setAbsenceDialogOpen}
            onSaved={() => setTick((value) => value + 1)}
          />
        </TabsContent>

        <TabsContent value="control" className="mt-4">
          <div className="grid gap-4">
            {control.status === "loading" ? (
              <Loader block label="Загрузка отметок…" />
            ) : control.status === "ready" ? (
              <>
                <AttendanceControlTable
                  rows={sortAttendanceNewestFirst(
                    control.value.attendance.filter(
                      (row) =>
                        matchesVisibleEmployee(row.employeeId) &&
                        payrollDateMatchesRange(row.date, dayRange),
                    ),
                  )}
                  canApply={canEdit}
                  busy={busy}
                  onSaved={() => setTick((value) => value + 1)}
                />
                <section className="overflow-hidden rounded-xl border border-border bg-card">
                  <div className="border-b border-border px-4 py-3">
                    <div className="text-sm font-medium">
                      Запросы корректировки
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Согласование меняет время отметки рабочего дня.
                    </p>
                  </div>
                  {control.value.corrections.filter(
                    (row) =>
                      matchesVisibleEmployee(row.employeeId) &&
                      payrollDateMatchesRange(row.date, dayRange),
                  ).length === 0 ? (
                    <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                      Запросов нет.
                    </p>
                  ) : (
                    <div className="divide-y divide-border">
                      {sortAttendanceNewestFirst(
                        control.value.corrections.filter(
                          (row) =>
                            matchesVisibleEmployee(row.employeeId) &&
                            payrollDateMatchesRange(row.date, dayRange),
                        ),
                      ).map((row) => (
                        <div
                          key={row.id}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium">
                              {row.name}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {formatDateDisplay(row.date)} · {row.reason}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <PayrollStatusBadge
                              status={row.status}
                              labels={PAYROLL_CORRECTION_STATUSES}
                            />
                            {canEdit && row.status === "requested" ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() =>
                                    void run("Корректировка согласована", () =>
                                      decidePayrollCorrection(row.id, true),
                                    )
                                  }
                                >
                                  Согласовать
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    void run("Корректировка отклонена", () =>
                                      decidePayrollCorrection(row.id, false),
                                    )
                                  }
                                >
                                  Отклонить
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            ) : (
              <Alert title="Не удалось загрузить контроль" />
            )}
          </div>
        </TabsContent>

        <TabsContent value="payroll" className="mt-4">
          <div className="grid gap-4">
            {canSeeMoney ? (
              register.status === "loading" ? (
                <Loader block label="Загрузка начислений…" />
              ) : register.status === "error" ? (
                <Alert title="Не удалось загрузить начисления" />
              ) : (
                <>
                  {accrualRows.length > 0 ? (
                    <MetricStrip>
                      <Metric
                        wide
                        label="Сотрудники"
                        value={String(payrollStats.employees)}
                      />
                      <Metric
                        wide
                        label="Начислено"
                        value={formatPayrollMoney(payrollStats.accrued)}
                      />
                      <Metric
                        wide
                        label="К выплате"
                        value={formatPayrollMoney(payrollStats.payable)}
                      />
                      <Metric
                        wide
                        label="Долг"
                        value={formatPayrollMoney(payrollStats.debt)}
                      />
                    </MetricStrip>
                  ) : null}
                  <RegisterTable rows={accrualRows} />
                </>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                Недостаточно прав для сумм зарплаты.
              </p>
            )}
            {canEdit ? (
              <HistoryImport
                employees={employees}
                onDone={() => setTick((value) => value + 1)}
              />
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="payouts" className="mt-4">
          <div className="grid gap-4">
            {payouts.status === "loading" ? (
              <Loader block label="Загрузка выплат…" />
            ) : payouts.status === "error" ? (
              <Alert title="Не удалось загрузить выплаты" />
            ) : (
              <>
                {payoutRows.length > 0 ? (
                  <MetricStrip>
                    <Metric
                      wide
                      label="Строк"
                      value={String(payoutStats.rows)}
                    />
                    <Metric
                      wide
                      label="Сумма"
                      value={formatPayrollMoney(payoutStats.amount)}
                    />
                    <Metric
                      wide
                      label="Выплачено"
                      value={String(payoutStats.paid)}
                    />
                  </MetricStrip>
                ) : null}
                <DataTable
                  headers={["Сотрудник", "Период", "Сумма", "Статус"]}
                  empty="Реестр выплат ещё не сформирован."
                  alignRight={[2]}
                  rows={payoutRows.map((row) => [
                    row.name,
                    payrollStatusLabel(PAYROLL_PAYOUT_PERIODS, row.period),
                    formatPayrollMoney(row.amount),
                    <PayrollStatusBadge
                      key={`${row.id}-status`}
                      status={row.status}
                      labels={PAYROLL_PAYOUT_STATUSES}
                    />,
                  ])}
                />
              </>
            )}
          </div>
        </TabsContent>

        <TabsContent value="reports" className="mt-4">
          {reports.status === "loading" ? (
            <Loader block label="Загрузка отчётов…" />
          ) : reports.status === "ready" ? (
            <ReportsBlock
              data={reports.value}
              canSeeMoney={canSeeMoney}
              matchesEmployee={matchesVisibleEmployee}
              dayRange={dayRange}
            />
          ) : (
            <Alert title="Не удалось загрузить отчёты" />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

function DayLegend() {
  return (
    <div className="flex flex-wrap gap-1.5">
      {Object.entries(PAYROLL_DAY_LABELS).map(([code, label]) => (
        <span
          key={code}
          className={cn(
            "inline-flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-[11px]",
            PAYROLL_DAY_CODE_CLASS[code],
          )}
        >
          <span className="font-semibold">{code}</span>
          <span>{label}</span>
        </span>
      ))}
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
  const money = [
    ["Оклад", (row: (typeof rows)[number]) => row.salary],
    ["Премия", (row: (typeof rows)[number]) => row.premium],
    ["Отпускные", (row: (typeof rows)[number]) => row.vacation],
    ["Больничный", (row: (typeof rows)[number]) => row.sickEmployer],
    ["Аванс", (row: (typeof rows)[number]) => row.advance],
    ["Зарплата", (row: (typeof rows)[number]) => row.salaryPayout],
    ["НДФЛ", (row: (typeof rows)[number]) => row.ndfl],
    ["Взносы", (row: (typeof rows)[number]) => row.insurance],
    ["НС", (row: (typeof rows)[number]) => row.accident],
    ["Начислено", (row: (typeof rows)[number]) => row.accrued],
    ["К выплате", (row: (typeof rows)[number]) => row.payable],
    ["Долг", (row: (typeof rows)[number]) => row.debt],
  ] as const;

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
        Нажмите «Рассчитать месяц», чтобы получить начисления.
      </div>
    );
  }

  return (
    <div className="overflow-auto rounded-xl border border-border bg-card">
      <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
        <thead className="sticky top-0 z-20 bg-muted">
          <tr>
            <th className="sticky top-0 left-0 z-30 min-w-56 border-b border-r border-border bg-muted px-3 py-2 text-left font-medium">
              Сотрудник
            </th>
            {money.map(([label]) => (
              <th
                key={label}
                className="sticky top-0 z-20 border-b border-r border-border bg-muted px-3 py-2 text-right font-medium whitespace-nowrap"
              >
                {label}
              </th>
            ))}
            <th className="sticky top-0 z-20 border-b border-border bg-muted px-3 py-2 text-left font-medium">
              Группа
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="hover:bg-muted/20">
              <td className="sticky left-0 z-10 border-b border-r border-border bg-card px-3 py-2">
                {row.name}
              </td>
              {money.map(([label, value]) => (
                <td
                  key={label}
                  className={cn(
                    "border-b border-r border-border px-3 py-2 text-right tabular-nums",
                    label === "К выплате" && "font-medium",
                  )}
                >
                  {formatPayrollMoney(value(row))}
                </td>
              ))}
              <td className="border-b border-border px-3 py-2">
                {payrollStatusLabel(PAYROLL_FOT_GROUPS, row.fotGroup)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type AbsenceRow = {
  id: string;
  employeeId: string;
  name: string;
  kind: string;
  from: string;
  to: string;
  hours: number | null;
  status: string;
};

function AbsenceDialog({
  open,
  employees,
  viewerId,
  busy,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  employees: Array<{ id: string; name: string }>;
  viewerId: string | null;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const today = todayIsoDate();
  const [employeeId, setEmployeeId] = useState(viewerId ?? "");
  const [kind, setKind] = useState(ABSENCE_KINDS[0]);
  const [dateFrom, setDateFrom] = useState(today);
  const [dateTo, setDateTo] = useState(today);
  const [hours, setHours] = useState("");
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setEmployeeId(viewerId ?? employees[0]?.id ?? "");
    setKind(ABSENCE_KINDS[0]);
    setDateFrom(todayIsoDate());
    setDateTo(todayIsoDate());
    setHours("");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="w-full sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Новое отсутствие</DialogTitle>
          <DialogDescription>
            Отпуск, больничный и другие отсутствия попадут в табель месяца.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!employeeId || !dateFrom || !dateTo) {
              toast.error("Укажите сотрудника и период отсутствия");
              return;
            }
            if (dateTo < dateFrom) {
              toast.error("Дата окончания раньше даты начала");
              return;
            }
            if (hours.trim() && Number.isNaN(Number(hours.replace(",", ".")))) {
              toast.error("Часы отсутствия должны быть числом");
              return;
            }
            setSaving(true);
            void savePayrollAbsence({
              employeeId,
              kind,
              dateFrom,
              dateTo,
              hours: hours.trim().replace(",", "."),
              status: "approved",
            })
              .then(() => {
                toast.success("Отсутствие сохранено");
                onOpenChange(false);
                onSaved();
              })
              .catch((error: unknown) => {
                toast.error(
                  error instanceof Error
                    ? error.message
                    : "Не удалось сохранить отсутствие",
                );
              })
              .finally(() => setSaving(false));
          }}
        >
          <Field label="Сотрудник">
            <EmployeeSelect
              employees={employees}
              value={employeeId}
              onChange={setEmployeeId}
            />
          </Field>
          <Field label="Вид отсутствия">
            <AbsenceKindSelect value={kind} onChange={setKind} />
          </Field>
          <Field label="Период">
            <DateRangePicker
              value={{ start: dateFrom, end: dateTo }}
              aria-label="Период отсутствия"
              onChange={(value) => {
                setDateFrom(value?.start ?? "");
                setDateTo(value?.end ?? "");
              }}
            />
          </Field>
          <Field label="Часы частичного отсутствия">
            <Input
              value={hours}
              placeholder="Необязательно"
              onChange={(event) => setHours(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              Отмена
            </Button>
            <Button type="submit" disabled={busy || saving}>
              Сохранить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AbsenceTable({
  rows,
  canEdit,
  busy,
  employees,
  onSaved,
}: {
  rows: AbsenceRow[];
  canEdit: boolean;
  busy: boolean;
  employees: Array<{ id: string; name: string }>;
  onSaved: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [employeeId, setEmployeeId] = useState("");
  const [kind, setKind] = useState(ABSENCE_KINDS[0]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [hours, setHours] = useState("");
  const [saving, setSaving] = useState(false);

  const startEdit = (row: AbsenceRow) => {
    setEditingId(row.id);
    setEmployeeId(row.employeeId);
    setKind(row.kind);
    setDateFrom(row.from);
    setDateTo(row.to);
    setHours(row.hours == null ? "" : String(row.hours));
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const saveEdit = (row: AbsenceRow) => {
    if (!employeeId || !dateFrom || !dateTo) {
      toast.error("Укажите сотрудника и период отсутствия");
      return;
    }
    if (dateTo < dateFrom) {
      toast.error("Дата окончания раньше даты начала");
      return;
    }
    if (hours.trim() && Number.isNaN(Number(hours.replace(",", ".")))) {
      toast.error("Часы отсутствия должны быть числом");
      return;
    }
    setSaving(true);
    void savePayrollAbsence({
      id: row.id,
      employeeId,
      kind,
      dateFrom,
      dateTo,
      hours: hours.trim().replace(",", "."),
      status: row.status,
    })
      .then(() => {
        toast.success("Отсутствие сохранено");
        cancelEdit();
        onSaved();
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Не удалось сохранить отсутствие",
        );
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="overflow-auto rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="bg-muted/60 text-left">
          <tr>
            <th className="px-3 py-2 font-medium whitespace-nowrap">
              Сотрудник
            </th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Вид</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Период</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Часы</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Статус</th>
            {canEdit ? (
              <th className="px-3 py-2 font-medium whitespace-nowrap"> </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const editing = editingId === row.id;
            return (
              <tr
                key={row.id}
                className="border-t border-border align-middle hover:bg-muted/20"
              >
                <td className="px-3 py-2">
                  {editing ? (
                    <EmployeeSelect
                      employees={employees}
                      value={employeeId}
                      compact
                      onChange={setEmployeeId}
                    />
                  ) : (
                    <span className="whitespace-nowrap">{row.name}</span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {editing ? (
                    <AbsenceKindSelect value={kind} onChange={setKind} />
                  ) : (
                    row.kind
                  )}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {editing ? (
                    <DateRangePicker
                      value={{ start: dateFrom, end: dateTo }}
                      aria-label="Период отсутствия"
                      className="h-8"
                      onChange={(value) => {
                        setDateFrom(value?.start ?? "");
                        setDateTo(value?.end ?? "");
                      }}
                    />
                  ) : row.from === row.to ? (
                    formatDateDisplay(row.from)
                  ) : (
                    `${formatDateDisplay(row.from)} — ${formatDateDisplay(row.to)}`
                  )}
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {editing ? (
                    <Input
                      value={hours}
                      placeholder="—"
                      aria-label="Часы отсутствия"
                      className="h-8 w-20"
                      onChange={(event) => setHours(event.target.value)}
                    />
                  ) : row.hours == null ? (
                    "—"
                  ) : (
                    formatHours(Number(row.hours))
                  )}
                </td>
                <td className="px-3 py-2">
                  <PayrollStatusBadge
                    status={row.status}
                    labels={PAYROLL_ABSENCE_STATUSES}
                  />
                </td>
                {canEdit ? (
                  <td className="px-3 py-2">
                    {editing ? (
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          aria-label="Сохранить отсутствие"
                          disabled={busy || saving}
                          onClick={() => saveEdit(row)}
                        >
                          <Check className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="outline"
                          aria-label="Отменить правку отсутствия"
                          disabled={saving}
                          onClick={cancelEdit}
                        >
                          <X className="size-4" />
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Изменить отсутствие ${row.name}`}
                        disabled={busy || editingId !== null}
                        onClick={() => startEdit(row)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          Отсутствий за выбранный период нет.
        </p>
      ) : null}
    </div>
  );
}

function AbsenceKindSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => onChange(next ?? ABSENCE_KINDS[0])}
    >
      <SelectTrigger size="sm" className="w-full min-w-52">
        <SelectValue>{value}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {ABSENCE_KINDS.map((item) => (
          <SelectItem key={item} value={item}>
            {item}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type AttendanceControlRow = {
  id: string;
  name: string;
  date: string;
  startedAt: string | null;
  endedAt: string | null;
  status: string;
};

function AttendanceControlTable({
  rows,
  canApply,
  busy,
  onSaved,
}: {
  rows: AttendanceControlRow[];
  canApply: boolean;
  busy: boolean;
  onSaved: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("09:00");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const startEdit = (row: AttendanceControlRow) => {
    const start = stampParts(row.startedAt, row.date, "09:00");
    const end = stampParts(row.endedAt, row.date, "");
    setEditingId(row.id);
    setStartDate(start.date);
    setStartTime(start.time);
    setEndDate(row.endedAt ? end.date : "");
    setEndTime(row.endedAt ? end.time : "");
    setReason("");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setReason("");
  };

  const saveEdit = (row: AttendanceControlRow) => {
    if (!startDate || !startTime) {
      toast.error("Укажите начало рабочего дня");
      return;
    }
    if ((endDate && !endTime) || (!endDate && endTime)) {
      toast.error("Укажите дату и время окончания");
      return;
    }
    if (!reason.trim()) {
      toast.error("Укажите причину корректировки");
      return;
    }
    setSaving(true);
    void requestPayrollCorrection({
      attendanceId: row.id,
      startedAt: toIsoStamp(startDate, startTime),
      endedAt: endDate && endTime ? toIsoStamp(endDate, endTime) : null,
      reason: reason.trim(),
    })
      .then(() => {
        toast.success(
          canApply
            ? "Корректировка сохранена"
            : "Запрос отправлен на согласование",
        );
        cancelEdit();
        onSaved();
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : "Не удалось сохранить корректировку",
        );
      })
      .finally(() => setSaving(false));
  };

  return (
    <div className="overflow-auto rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="bg-muted/60 text-left">
          <tr>
            <th className="px-3 py-2 font-medium whitespace-nowrap">
              Сотрудник
            </th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Дата</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Начало</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">
              Окончание
            </th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">Статус</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap"> </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const editing = editingId === row.id;
            return (
              <tr
                key={row.id}
                className="border-t border-border align-top hover:bg-muted/20"
              >
                <td className="px-3 py-2 whitespace-nowrap">{row.name}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {formatDateDisplay(row.date)}
                </td>
                <td className="px-3 py-2">
                  {editing ? (
                    <StampFields
                      date={startDate}
                      time={startTime}
                      dateLabel="Дата начала"
                      timeLabel="Время начала"
                      onDateChange={setStartDate}
                      onTimeChange={setStartTime}
                    />
                  ) : (
                    formatStamp(row.startedAt)
                  )}
                </td>
                <td className="px-3 py-2">
                  {editing ? (
                    <StampFields
                      date={endDate}
                      time={endTime}
                      dateLabel="Дата окончания"
                      timeLabel="Время окончания"
                      onDateChange={setEndDate}
                      onTimeChange={setEndTime}
                    />
                  ) : (
                    formatStamp(row.endedAt)
                  )}
                </td>
                <td className="px-3 py-2">
                  {editing ? (
                    <Input
                      value={reason}
                      placeholder="Причина корректировки"
                      aria-label="Причина корректировки"
                      className="h-8 min-w-52"
                      onChange={(event) => setReason(event.target.value)}
                    />
                  ) : (
                    <PayrollStatusBadge
                      status={row.status}
                      labels={PAYROLL_ATTENDANCE_STATUSES}
                    />
                  )}
                </td>
                <td className="px-3 py-2">
                  {editing ? (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon-sm"
                        aria-label="Сохранить корректировку"
                        disabled={busy || saving}
                        onClick={() => saveEdit(row)}
                      >
                        <Check className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        aria-label="Отменить корректировку"
                        disabled={saving}
                        onClick={cancelEdit}
                      >
                        <X className="size-4" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Изменить отметку ${row.name} ${formatDateDisplay(row.date)}`}
                      disabled={busy || editingId !== null}
                      onClick={() => startEdit(row)}
                    >
                      <Pencil className="size-4" />
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          Отметок за выбранный период нет.
        </p>
      ) : null}
    </div>
  );
}

function StampFields({
  date,
  time,
  dateLabel,
  timeLabel,
  onDateChange,
  onTimeChange,
}: {
  date: string;
  time: string;
  dateLabel: string;
  timeLabel: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
}) {
  return (
    <div className="flex min-w-56 items-center gap-1.5">
      <DatePicker
        value={date}
        aria-label={dateLabel}
        className="h-8 min-w-32"
        onChange={onDateChange}
      />
      <TimePicker
        value={time}
        aria-label={timeLabel}
        className="h-8 w-24"
        onChange={onTimeChange}
      />
    </div>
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
    <div className="grid gap-4 xl:grid-cols-2">
      <section className="grid gap-3 rounded-xl border border-border bg-card p-4">
        <div>
          <div className="text-sm font-medium">Импорт истории начислений</div>
          <p className="text-xs text-muted-foreground">
            CSV: employeeId;month;accrued;salary;premium
          </p>
        </div>
        <Textarea
          className="min-h-28"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <div>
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
              void importPayrollHistory(rows, "excel")
                .then((result) => {
                  toast.success(`Импортировано: ${result.imported}`);
                  setProtocol(
                    result.errors.length
                      ? result.errors
                          .map((item) => JSON.stringify(item))
                          .join("\n")
                      : "Ошибок нет",
                  );
                  onDone();
                })
                .catch((error: unknown) => {
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Не удалось загрузить историю",
                  );
                });
            }}
          >
            Загрузить
          </Button>
        </div>
        {protocol ? (
          <pre className="whitespace-pre-wrap text-xs text-muted-foreground">
            {protocol}
          </pre>
        ) : null}
      </section>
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
      className="grid content-start gap-3 rounded-xl border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!employeeId || !amount) {
          toast.error("Укажите сотрудника и сумму");
          return;
        }
        void savePayrollSfr({
          employeeId,
          year,
          amount,
          source: "подтверждённые сведения",
          verified: true,
        })
          .then(() => {
            toast.success("Сведения СФР сохранены");
            onDone();
          })
          .catch((error: unknown) => {
            toast.error(
              error instanceof Error
                ? error.message
                : "Не удалось сохранить сведения СФР",
            );
          });
      }}
    >
      <div>
        <div className="text-sm font-medium">Сведения СФР</div>
        <p className="text-xs text-muted-foreground">
          Подтверждённый заработок за год для расчёта больничного.
        </p>
      </div>
      <Field label="Сотрудник">
        <EmployeeSelect
          employees={employees}
          value={employeeId}
          onChange={setEmployeeId}
        />
      </Field>
      <Field label="Год">
        <Input value={year} onChange={(event) => setYear(event.target.value)} />
      </Field>
      <Field label="Сумма за год">
        <Input
          value={amount}
          placeholder="0,00"
          onChange={(event) => setAmount(event.target.value)}
        />
      </Field>
      <div>
        <Button type="submit" variant="outline">
          Сохранить сведения
        </Button>
      </div>
    </form>
  );
}

function ReportsBlock({
  data,
  canSeeMoney,
  matchesEmployee,
  dayRange,
}: {
  data: Record<string, unknown>;
  canSeeMoney: boolean;
  matchesEmployee: (employeeId: string) => boolean;
  dayRange: PayrollDayRange;
}) {
  const incomplete = filterReportRows(
    Array.isArray(data.incomplete) ? data.incomplete : [],
    matchesEmployee,
  );
  const deviations = filterReportRows(
    Array.isArray(data.deviations) ? data.deviations : [],
    matchesEmployee,
  );
  const absences = filterReportRows(
    Array.isArray(data.absences) ? data.absences : [],
    matchesEmployee,
  ).filter((row) => {
    if (!isRecord(row)) return true;
    const from = String(row.from ?? "");
    const to = String(row.to ?? "");
    return payrollIntervalOverlapsRange(from, to, dayRange);
  });
  const dynamics = Array.isArray(data.dynamics) ? data.dynamics : [];
  const register = filterReportRows(
    isRecord(data.register) && Array.isArray(data.register.rows)
      ? data.register.rows
      : [],
    matchesEmployee,
  );
  const payouts = filterReportRows(
    isRecord(data.payouts) && Array.isArray(data.payouts.rows)
      ? data.payouts.rows
      : [],
    matchesEmployee,
  );
  const debt = register.reduce<number>(
    (sum, row) => sum + Number(isRecord(row) ? (row.debt ?? 0) : 0),
    0,
  );
  const fot = register.reduce<number>(
    (sum, row) => sum + Number(isRecord(row) ? (row.accrued ?? 0) : 0),
    0,
  );
  return (
    <div className="grid gap-4 text-sm">
      <MetricStrip>
        <Metric wide label="Отклонения" value={String(deviations.length)} />
        <Metric
          wide
          label="Неполные данные"
          value={String(incomplete.length)}
        />
        <Metric wide label="Отсутствия" value={String(absences.length)} />
        <Metric
          wide
          label="ФОТ"
          value={canSeeMoney ? formatPayrollMoney(fot) : "—"}
        />
        <Metric
          wide
          label="Задолженность"
          value={canSeeMoney ? formatPayrollMoney(debt) : "—"}
        />
      </MetricStrip>
      {canSeeMoney ? (
        <ReportSection title="Динамика начислений">
          <DataTable
            headers={["Месяц", "Начислено"]}
            empty="Динамики начислений пока нет."
            alignRight={[1]}
            rows={dynamics.map((row) => [
              String(isRecord(row) ? (row.month ?? "") : ""),
              formatPayrollMoney(
                Number(isRecord(row) ? (row.accrued ?? 0) : 0),
              ),
            ])}
          />
        </ReportSection>
      ) : null}
      <ReportSection title="Неполные данные">
        <DataTable
          headers={["Сотрудник", "Причина"]}
          empty="Неполных данных нет."
          rows={incomplete.map((row) => [
            String(isRecord(row) ? (row.name ?? "") : ""),
            String(isRecord(row) ? (row.reason ?? "") : ""),
          ])}
        />
      </ReportSection>
      <ReportSection title="Отсутствия">
        <DataTable
          headers={["Сотрудник", "Вид", "С", "По"]}
          empty="Отсутствий нет."
          rows={absences.map((row) => [
            String(isRecord(row) ? (row.name ?? row.employeeId ?? "") : ""),
            String(isRecord(row) ? (row.kind ?? "") : ""),
            formatDateDisplay(String(isRecord(row) ? (row.from ?? "") : "")),
            formatDateDisplay(String(isRecord(row) ? (row.to ?? "") : "")),
          ])}
        />
      </ReportSection>
      {canSeeMoney ? (
        <ReportSection title="Выплаты">
          <DataTable
            headers={["Сотрудник", "Сумма", "Статус"]}
            empty="Выплат нет."
            alignRight={[1]}
            rows={payouts.map((row, index) => [
              String(isRecord(row) ? (row.name ?? "") : ""),
              formatPayrollMoney(Number(isRecord(row) ? (row.amount ?? 0) : 0)),
              <PayrollStatusBadge
                key={`payout-${index}`}
                status={String(isRecord(row) ? (row.status ?? "") : "")}
                labels={PAYROLL_PAYOUT_STATUSES}
              />,
            ])}
          />
        </ReportSection>
      ) : null}
    </div>
  );
}

function EmployeeSelect({
  employees,
  value,
  onChange,
  compact = false,
}: {
  employees: Array<{ id: string; name: string }>;
  value: string;
  onChange: (value: string) => void;
  compact?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next ?? "")}>
      <SelectTrigger
        size={compact ? "sm" : "default"}
        className="w-full min-w-44"
      >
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

function DataTable({
  headers,
  rows,
  empty,
  alignRight = [],
}: {
  headers: string[];
  rows: Array<Array<ReactNode>>;
  empty: string;
  alignRight?: number[];
}) {
  return (
    <div className="overflow-auto rounded-xl border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="bg-muted/60 text-left">
          <tr>
            {headers.map((header, index) => (
              <th
                key={header}
                className={cn(
                  "px-3 py-2 font-medium whitespace-nowrap",
                  alignRight.includes(index) && "text-right",
                )}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr
              key={index}
              className="border-t border-border hover:bg-muted/20"
            >
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className={cn(
                    "px-3 py-2",
                    alignRight.includes(cellIndex) && "text-right tabular-nums",
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground">
          {empty}
        </p>
      ) : null}
    </div>
  );
}

function ReportSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <h2 className="text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function TimesheetActionButton({
  label,
  icon: Icon,
  disabled,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-4" />
    </Button>
  );
}

function MetricStrip({ children }: { children: ReactNode }) {
  return <div className="flex w-full flex-wrap gap-1.5">{children}</div>;
}

function Metric({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: string;
  wide?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-md border border-border bg-card",
        wide
          ? "flex min-w-36 flex-1 items-baseline justify-between gap-2 px-3 py-1.5"
          : "inline-flex items-baseline gap-1.5 px-2 py-1",
      )}
    >
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span className="text-sm font-semibold tabular-nums">{value}</span>
    </div>
  );
}

function filterReportRows(
  rows: unknown[],
  matchesEmployee: (employeeId: string) => boolean,
) {
  return rows.filter((row) => {
    if (!isRecord(row)) return true;
    const employeeId = String(row.employeeId ?? "");
    return !employeeId || matchesEmployee(employeeId);
  });
}

function formatHours(value: number) {
  return new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 1,
  }).format(value);
}

function sortAttendanceNewestFirst<
  T extends { date: string; startedAt?: string | null },
>(rows: T[]): T[] {
  return [...rows].sort((left, right) => {
    if (left.date !== right.date) return right.date.localeCompare(left.date);
    return (right.startedAt ?? "").localeCompare(left.startedAt ?? "");
  });
}

function sortAbsencesNewestFirst<T extends { from: string; to: string }>(
  rows: T[],
): T[] {
  return [...rows].sort((left, right) => {
    if (left.from !== right.from) return right.from.localeCompare(left.from);
    return right.to.localeCompare(left.to);
  });
}

function stampParts(
  value: string | null,
  fallbackDate: string,
  fallbackTime: string,
) {
  if (!value) return { date: fallbackDate, time: fallbackTime };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return { date: fallbackDate, time: fallbackTime };
  }
  const pad = (part: number) => String(part).padStart(2, "0");
  return {
    date: `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    time: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`,
  };
}

function formatStamp(value: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toIsoStamp(date: string, time: string): string | null {
  if (!date || !time) return null;
  const parsed = new Date(`${date}T${time}:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
