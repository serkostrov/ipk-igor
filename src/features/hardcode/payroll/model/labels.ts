export const PAYROLL_TIMESHEET_STATUSES: Record<string, string> = {
  forming: "Формируется",
  review: "На проверке",
  approved: "Согласован",
  closed: "Закрыт",
};

export const PAYROLL_ABSENCE_STATUSES: Record<string, string> = {
  draft: "Черновик",
  requested: "На согласовании",
  approved: "Согласовано",
  confirmed: "Подтверждено",
  rejected: "Отклонено",
};

export const PAYROLL_ATTENDANCE_STATUSES: Record<string, string> = {
  open: "Не закрыт",
  closed: "Закрыт",
};

export const PAYROLL_CORRECTION_STATUSES: Record<string, string> = {
  requested: "На согласовании",
  approved: "Согласована",
  rejected: "Отклонена",
};

export const PAYROLL_ACCRUAL_STATUSES: Record<string, string> = {
  formed: "Рассчитано",
  paid: "Выплачено",
  partial: "Частично",
};

export const PAYROLL_PAYOUT_STATUSES: Record<string, string> = {
  formed: "Сформирована",
  paid: "Выплачена",
  partial: "Частично",
};

export const PAYROLL_PAYOUT_PERIODS: Record<string, string> = {
  advance: "Аванс",
  salary: "Зарплата",
};

export const PAYROLL_FOT_GROUPS: Record<string, string> = {
  fixed: "Фикс",
  direct: "Прямые",
};

export function payrollStatusLabel(
  map: Record<string, string>,
  value: string | null | undefined,
): string {
  if (!value) return "—";
  return map[value] ?? value;
}

export function payrollStatusTone(
  value: string | null | undefined,
): "neutral" | "info" | "success" | "warning" | "danger" {
  switch (value) {
    case "approved":
    case "confirmed":
    case "closed":
    case "paid":
      return "success";
    case "review":
    case "requested":
    case "open":
    case "partial":
      return "warning";
    case "rejected":
      return "danger";
    case "forming":
    case "formed":
    case "draft":
      return "info";
    default:
      return "neutral";
  }
}
