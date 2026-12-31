import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type {
  PayrollBootstrap,
  PayrollClockStatus,
  PayrollEmployeeCard,
  PayrollPayoutRow,
  PayrollRegisterRow,
  PayrollTimesheetMonth,
} from "../model/types";

async function rpc<T>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message || "Операция не выполнена");
  return data as T;
}

export function fetchPayrollBootstrap() {
  return rpc<PayrollBootstrap>("payroll_bootstrap_payload");
}

export function fetchPayrollClock() {
  return rpc<PayrollClockStatus>("payroll_clock_status", {
    p_employee_id: null,
  });
}

export function payrollClock(action: "start" | "stop") {
  return rpc<PayrollClockStatus>("payroll_clock", { p_action: action });
}

export function fetchPayrollTimesheet(
  month: string,
  employeeId?: string | null,
) {
  return rpc<PayrollTimesheetMonth>("payroll_timesheet_month", {
    p_month: month,
    p_legal_entity_id: null,
    p_department_id: null,
    p_employee_id: employeeId ?? null,
  });
}

export function rebuildPayrollTimesheet(
  month: string,
  employeeId?: string | null,
) {
  return rpc<PayrollTimesheetMonth>("payroll_rebuild_timesheet", {
    p_month: month,
    p_employee_id: employeeId ?? null,
  });
}

export function setPayrollTimesheetStatus(
  month: string,
  employeeId: string,
  status: string,
) {
  return rpc<{ ok: boolean }>("payroll_set_timesheet_status", {
    p_month: month,
    p_employee_id: employeeId,
    p_status: status,
  });
}

export function calcPayrollMonth(month: string, employeeId?: string | null) {
  return rpc<{ month: string; rows: PayrollRegisterRow[] }>(
    "payroll_calc_month",
    {
      p_month: month,
      p_employee_id: employeeId ?? null,
    },
  );
}

export function fetchPayrollRegister(
  month: string,
  employeeId?: string | null,
) {
  return rpc<{ month: string; rows: PayrollRegisterRow[] }>(
    "payroll_register",
    {
      p_month: month,
      p_legal_entity_id: null,
      p_department_id: null,
      p_employee_id: employeeId ?? null,
    },
  );
}

export function fetchPayrollPayouts(month: string) {
  return rpc<{ month: string; rows: PayrollPayoutRow[] }>(
    "payroll_payout_register",
    { p_month: month },
  );
}

export function buildPayrollPayouts(month: string) {
  return rpc<{ month: string; rows: PayrollPayoutRow[] }>(
    "payroll_build_payouts",
    { p_month: month },
  );
}

export function createPayrollPaymentRequests(
  month: string,
  period: string | null,
) {
  return rpc<{ created: number }>("payroll_create_payment_requests", {
    p_month: month,
    p_period: period,
  });
}

export function fillPayrollPaymentRequest(
  requestId: string,
  month: string,
  departmentId?: string | null,
  period?: string | null,
) {
  return rpc<{ amount: number; articleId: string | null }>(
    "payroll_fill_payment_request",
    {
      p_request_id: requestId,
      p_month: month,
      p_department_id: departmentId ?? null,
      p_period: period ?? null,
    },
  );
}

export function markPayrollPaidFromRequest(requestId: string) {
  return rpc<{ ok: boolean; reason?: string }>(
    "payroll_mark_paid_from_request",
    {
      p_request_id: requestId,
    },
  );
}

export function fetchPayrollEmployeeCard(employeeId: string, month: string) {
  return rpc<PayrollEmployeeCard>("payroll_employee_card", {
    p_employee_id: employeeId,
    p_month: month,
  });
}

export function fetchPayrollReports(month: string) {
  return rpc<Record<string, unknown>>("payroll_reports", { p_month: month });
}

export function savePayrollSchedule(payload: Record<string, unknown>) {
  return rpc<{ id: string; hoursNorm: number }>("payroll_save_schedule", {
    p_payload: payload,
  });
}

export function savePayrollAbsence(payload: Record<string, unknown>) {
  return rpc<{ id: string }>("payroll_save_absence", { p_payload: payload });
}

export function savePayrollChild(payload: Record<string, unknown>) {
  return rpc<{ id: string }>("payroll_save_child", { p_payload: payload });
}

export function importPayrollHistory(
  rows: Array<Record<string, unknown>>,
  source: string,
) {
  return rpc<{ imported: number; errors: unknown[] }>(
    "payroll_import_history",
    {
      p_rows: rows,
      p_source: source,
    },
  );
}

export function savePayrollSfr(payload: Record<string, unknown>) {
  return rpc<{ id: string }>("payroll_save_sfr", { p_payload: payload });
}

export function savePayrollSettings(patch: Record<string, unknown>) {
  return rpc<Record<string, unknown>>("payroll_save_settings", {
    p_patch: patch,
  });
}

export function requestPayrollCorrection(payload: {
  attendanceId: string;
  startedAt: string | null;
  endedAt: string | null;
  reason: string;
}) {
  return rpc<{ id: string }>("payroll_request_correction", {
    p_attendance_id: payload.attendanceId,
    p_started_at: payload.startedAt,
    p_ended_at: payload.endedAt,
    p_reason: payload.reason,
  });
}

export function decidePayrollCorrection(id: string, approve: boolean) {
  return rpc<{ id: string; approved: boolean }>("payroll_decide_correction", {
    p_id: id,
    p_approve: approve,
  });
}

export type PayrollControlPayload = {
  attendance: Array<{
    id: string;
    employeeId: string;
    name: string;
    date: string;
    startedAt: string | null;
    endedAt: string | null;
    status: string;
    source: string;
  }>;
  corrections: Array<{
    id: string;
    attendanceId: string;
    employeeId: string;
    name: string;
    date: string;
    reason: string;
    status: string;
  }>;
  absences: Array<{
    id: string;
    employeeId: string;
    name: string;
    kind: string;
    from: string;
    to: string;
    hours: number | null;
    status: string;
  }>;
};

export function fetchPayrollControl(month: string) {
  return rpc<PayrollControlPayload>("payroll_control_payload", {
    p_month: month,
  });
}

function uniqueById<T extends { id: string }>(rows: T[]): T[] {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (!map.has(row.id)) map.set(row.id, row);
  }
  return [...map.values()];
}

export async function fetchPayrollControlMonths(
  months: string[],
): Promise<PayrollControlPayload> {
  const parts = await Promise.all(
    months.map((month) => fetchPayrollControl(month)),
  );
  return {
    attendance: uniqueById(parts.flatMap((part) => part.attendance)),
    corrections: uniqueById(parts.flatMap((part) => part.corrections)),
    absences: uniqueById(parts.flatMap((part) => part.absences)),
  };
}
