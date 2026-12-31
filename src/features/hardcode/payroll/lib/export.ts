import * as XLSX from "xlsx";
import {
  PAYROLL_FOT_GROUPS,
  PAYROLL_TIMESHEET_STATUSES,
  payrollStatusLabel,
} from "../model/labels";
import type { PayrollRegisterRow, PayrollTimesheetRow } from "../model/types";

export function exportPayrollTimesheet(
  month: string,
  rows: PayrollTimesheetRow[],
) {
  const showMonth = rows.some((row) =>
    row.days.some(
      (day) => day.date.slice(0, 7) !== row.days[0]?.date.slice(0, 7),
    ),
  );
  const sheetRows = rows.map((row) => ({
    Сотрудник: row.name,
    Статус: payrollStatusLabel(PAYROLL_TIMESHEET_STATUSES, row.status),
    "Норма дней": row.normDays,
    "Норма часов": row.normHours,
    "Факт дней": row.factDays,
    "Факт часов": row.factHours,
    Отпуск: row.vacationDays,
    "Без оплаты": row.unpaidDays,
    Больничный: row.sickDays,
    Отклонения: row.deviations,
    ...Object.fromEntries(
      row.days.map((day) => [
        showMonth ? day.date : day.date.slice(8),
        `${day.code} ${day.factHours || ""}`.trim(),
      ]),
    ),
  }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.json_to_sheet(sheetRows),
    "Табель",
  );
  XLSX.writeFile(book, `Кадровый_табель_${month}.xlsx`);
}

export function exportPayrollRegister(
  month: string,
  rows: PayrollRegisterRow[],
) {
  const sheetRows = rows.map((row) => ({
    Сотрудник: row.name,
    Оклад: row.salary,
    Премия: row.premium,
    Отпускные: row.vacation,
    "Больничный работодатель": row.sickEmployer,
    НДФЛ: row.ndfl,
    "Страховые взносы": row.insurance,
    "Взносы НС": row.accident,
    Начислено: row.accrued,
    "К выплате": row.payable,
    Выплачено: row.paid,
    Долг: row.debt,
    Группа: payrollStatusLabel(PAYROLL_FOT_GROUPS, row.fotGroup),
  }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.json_to_sheet(sheetRows),
    "Начисления",
  );
  XLSX.writeFile(book, `Регистр_начислений_${month}.xlsx`);
}

export function printPayrollTimesheet(
  month: string,
  rows: PayrollTimesheetRow[],
) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Табель ${month}</title>
    <style>body{font-family:sans-serif;padding:24px} table{border-collapse:collapse;width:100%}
    td,th{border:1px solid #ccc;padding:4px 6px;font-size:12px}</style></head><body>
    <h1>Табель учёта рабочего времени ${month}</h1>
    <table><thead><tr><th>Сотрудник</th><th>Норма</th><th>Факт</th><th>Отклонения</th></tr></thead>
    <tbody>${rows
      .map(
        (row) =>
          `<tr><td>${row.name}</td><td>${row.normHours}</td><td>${row.factHours}</td><td>${row.deviations}</td></tr>`,
      )
      .join("")}</tbody></table></body></html>`;
  const popup = window.open("", "_blank");
  if (!popup) return;
  popup.document.write(html);
  popup.document.close();
  popup.focus();
  popup.print();
}
