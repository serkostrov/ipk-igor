import * as XLSX from "xlsx";
import type { DdsReportColumn } from "../model/periods";
import type { DdsReportRow } from "../model/rows";
import type { DdsReportScale } from "../model/types";

/** Excel reads a leading `=`/`+`/`-`/`@` as a formula — neutralize text cells. */
function safeText(value: string): string {
  return /^[=+\-@]/.test(value.trimStart()) ? `'${value}` : value;
}

function columnHeader(column: DdsReportColumn): string {
  return column.kind === "total" ? column.label : column.period.label;
}

function cellValue(row: DdsReportRow, index: number): number | null {
  const value = row.values[index];
  if (value == null) return null;
  const hasRecords = (row.recordIds[index]?.length ?? 0) > 0;
  if (value === 0 && !row.showZero && !hasRecords) return null;
  return Math.round(value * 100) / 100;
}

export function ddsReportExportFileName(input: {
  scale: DdsReportScale;
  dateFrom: string | null;
  dateTo: string | null;
}): string {
  if (input.dateFrom && input.dateTo) {
    return `dds-report-${input.dateFrom}_${input.dateTo}.xlsx`;
  }
  return `dds-report-${input.scale}.xlsx`;
}

export function buildDdsReportWorkbook(input: {
  rows: readonly DdsReportRow[];
  columns: readonly DdsReportColumn[];
  rowColumnHeader: string;
}): XLSX.WorkBook {
  const { rows, columns, rowColumnHeader } = input;
  const header = [
    safeText(rowColumnHeader),
    ...columns.map((column) => safeText(columnHeader(column))),
  ];
  let maxLabelWidth = rowColumnHeader.length;
  const body = rows.map((row) => {
    const indented = `${"  ".repeat(row.depth)}${row.label}`;
    if (indented.length > maxLabelWidth) maxLabelWidth = indented.length;
    return [
      safeText(indented),
      ...columns.map((_, index) => cellValue(row, index)),
    ];
  });

  const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
  sheet["!cols"] = [
    { wch: Math.min(54, Math.max(32, maxLabelWidth + 2)) },
    ...columns.map((column) => ({
      wch: Math.max(14, columnHeader(column).length + 3),
    })),
  ];
  sheet["!rows"] = [
    {},
    ...rows.map((row) => (row.depth > 0 ? { level: row.depth } : {})),
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Отчёт ДДС");
  return workbook;
}

export function downloadDdsReportWorkbook(input: {
  rows: readonly DdsReportRow[];
  columns: readonly DdsReportColumn[];
  rowColumnHeader: string;
  fileName?: string;
}): void {
  XLSX.writeFile(
    buildDdsReportWorkbook(input),
    input.fileName ?? "dds-report.xlsx",
  );
}
