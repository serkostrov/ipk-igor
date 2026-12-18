/**
 * DDS report XLSX export: headers, indented hierarchy, zero/empty rules,
 * formula neutralization, and file naming.
 * Run: npx --yes vite-node src/features/hardcode/dds-report/ui/report-export.hop.test.ts
 */
import * as XLSX from "xlsx";
import type { DdsReportColumn } from "../model/periods";
import type { DdsReportRow } from "../model/rows";
import {
  buildDdsReportWorkbook,
  ddsReportExportFileName,
} from "./report-export";

function assertSame(actual: unknown, expected: unknown, message: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(`${message}: ${left} !== ${right}`);
  }
}

const columns: DdsReportColumn[] = [
  {
    kind: "period",
    index: 0,
    period: {
      key: "2026-11",
      from: "2026-11-01",
      to: "2026-11-30",
      label: "Ноя 2026",
      groupLabel: null,
    },
  },
  {
    kind: "total",
    indexes: [0],
    label: "Итого за 2026",
    trailing: false,
  },
];

const rows: DdsReportRow[] = [
  {
    key: "bal:opening",
    label: "Баланс на начало месяца",
    depth: 0,
    tone: "opening",
    strong: true,
    expandable: true,
    collapsed: false,
    values: [0, 0],
    recordIds: [null, null],
    showZero: true,
    balance: "opening",
  },
  {
    key: "art:1:Поступление",
    label: "=Выручка",
    depth: 1,
    tone: "article",
    strong: false,
    expandable: false,
    collapsed: false,
    values: [15000.456, 15000.456],
    recordIds: [["r1"], ["r1"]],
    showZero: false,
    balance: null,
  },
  {
    key: "art:2:Выбытие",
    label: "Пустая статья",
    depth: 2,
    tone: "article",
    strong: false,
    expandable: false,
    collapsed: false,
    values: [0, null],
    recordIds: [null, null],
    showZero: false,
    balance: null,
  },
];

const wb = buildDdsReportWorkbook({
  rows,
  columns,
  rowColumnHeader: "Статьи",
});
assertSame(wb.SheetNames, ["Отчёт ДДС"], "sheet name");

const sheet = wb.Sheets["Отчёт ДДС"];
const aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
assertSame(
  aoa,
  [
    ["Статьи", "Ноя 2026", "Итого за 2026"],
    ["Баланс на начало месяца", 0, 0],
    ["'  =Выручка", 15000.46, 15000.46],
    ["    Пустая статья", null, null],
  ],
  "exported rows preserve numbers, zero rule, indentation, and formula neutralization",
);
assertSame(
  sheet["!rows"],
  [{}, {}, { level: 1 }, { level: 2 }],
  "outline levels match row depth",
);

// Round-trip through XLSX binary to verify Excel built-in numeric format (#,##0.00).
const binary = XLSX.write(wb, {
  type: "array",
  bookType: "xlsx",
}) as Uint8Array;
const parsed = XLSX.read(binary, { type: "array", cellNF: true });
const parsedSheet = parsed.Sheets["Отчёт ДДС"];
for (const addr of ["B2", "C2", "B3", "C3"]) {
  const cell = parsedSheet[addr] as XLSX.CellObject | undefined;
  assertSame(cell?.t, "n", `${addr} is stored as Excel numeric type`);
  assertSame(cell?.z, "#,##0.00", `${addr} uses Excel numeric format #,##0.00`);
}
assertSame(parsedSheet["B4"], undefined, "empty cell stays blank");

assertSame(
  ddsReportExportFileName({
    scale: "month",
    dateFrom: "2026-01-01",
    dateTo: "2026-12-31",
  }),
  "dds-report-2026-01-01_2026-12-31.xlsx",
  "filename with explicit range",
);
assertSame(
  ddsReportExportFileName({ scale: "month", dateFrom: null, dateTo: null }),
  "dds-report-month.xlsx",
  "filename with scale fallback",
);

console.log("dds-report export: ok");
