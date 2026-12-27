export type PayrollScope = "all" | "department" | "own";

export type PayrollClockStatus = {
  employeeId: string | null;
  date: string;
  startedAt: string | null;
  endedAt: string | null;
  status: string;
  canStart: boolean;
  canStop: boolean;
};

export type PayrollBootstrap = {
  settings: Record<string, unknown>;
  scope: PayrollScope;
  canSeeMoney: boolean;
  canEditHr: boolean;
  viewerId: string | null;
  clock: PayrollClockStatus;
};

export type PayrollTimesheetDay = {
  date: string;
  code: string;
  working: boolean;
  normHours: number;
  factHours: number;
  absence: string | null;
};

export type PayrollTimesheetRow = {
  employeeId: string;
  name: string;
  legalEntityId: string | null;
  departmentId: string | null;
  status: string;
  normDays: number;
  normHours: number;
  factDays: number;
  factHours: number;
  vacationDays: number;
  unpaidDays: number;
  sickDays: number;
  deviations: number;
  days: PayrollTimesheetDay[];
};

export type PayrollTimesheetMonth = {
  month: string;
  scope: PayrollScope;
  rows: PayrollTimesheetRow[];
};

export type PayrollRegisterRow = {
  id: string;
  employeeId: string;
  name: string;
  legalEntityId: string | null;
  departmentId: string | null;
  salary: number;
  premium: number;
  vacation: number;
  sickEmployer: number;
  sickSfr: number;
  ndfl: number;
  insurance: number;
  accident: number;
  accrued: number;
  withheld: number;
  payable: number;
  advance: number;
  salaryPayout: number;
  paid: number;
  debt: number;
  fotGroup: string;
  status: string;
};

export type PayrollPayoutRow = {
  id: string;
  employeeId: string;
  name: string;
  period: string;
  amount: number;
  status: string;
  paymentRequestId: string | null;
  paidAt: string | null;
};

export type PayrollEmployeeCard = {
  employeeId: string;
  month: string;
  timesheet: PayrollTimesheetRow | null;
  accrual: PayrollRegisterRow | null;
  payouts: PayrollPayoutRow[];
  children: Array<{ id: string; birthDate: string; note: string }>;
  tariff: { salary?: number; premium?: number; bonus?: number; kpi?: number };
  canSeeMoney: boolean;
};

export const PAYROLL_DAY_LABELS: Record<string, string> = {
  Я: "Работа",
  ОТ: "Отпуск",
  ДО: "Неоплачиваемое отсутствие",
  Б: "Больничный",
  В: "Выходной",
  НТ: "Нет отметки",
  НК: "Не закрыт",
  ПРВ: "Проверка",
  Р: "Беременность и роды",
  ОЖ: "Уход за ребёнком",
  НН: "Неявка",
  ТКП: "Расчёт ТКП",
  ПР: "Простой",
};
