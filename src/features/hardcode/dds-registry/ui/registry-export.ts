import * as XLSX from "xlsx";
import { WALLET_PART_LABELS } from "../../dds/wallet-parts";
import { ddsReplacedLabel } from "../model/correction";
import type { DdsRegistryColumns, DdsRegistryRow } from "../model/types";

/** One exported column: sheet header + the cell of a row. */
type ExportColumn = {
  header: string;
  width: number;
  /** Optional columns are exported only when their settings slot is mapped. */
  when?: keyof DdsRegistryColumns;
  cell: (row: DdsRegistryRow) => string | number | null;
};

/** Excel reads a leading `=`/`+`/`-`/`@` as a formula — neutralize text cells. */
function safeText(value: string | null): string | null {
  if (value == null) return null;
  const text = value.trim();
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

/** The date cell carries the same marks as the register's date cell. */
function entryDateCell(row: DdsRegistryRow): string {
  const marks = [
    row.isArchived && "архив",
    row.isReplaced && ddsReplacedLabel(row),
    row.isCorrection && "испр.",
  ].filter(Boolean);
  return [row.entryDate ?? "", ...marks].join(" · ");
}

/** The register's visible columns, in the order of the ipk-new ДДС journal. */
const COLUMNS: ExportColumn[] = [
  { header: "Дата", width: 12, cell: entryDateCell },
  { header: "Сумма с НДС", width: 14, cell: (row) => row.amountWithVat },
  { header: "НДС", width: 12, cell: (row) => row.vat },
  { header: "Без НДС", width: 12, cell: (row) => row.amountWithoutVat },
  { header: "Юрлицо", width: 18, cell: (row) => safeText(row.legalEntityName) },
  {
    header: "Кошелёк",
    width: 18,
    cell: (row) =>
      row.walletPart === "main"
        ? safeText(row.walletName)
        : safeText(
            [row.walletName, WALLET_PART_LABELS[row.walletPart]]
              .filter(Boolean)
              .join(" · "),
          ),
  },
  {
    // A transfer between two wallets: where the money goes.
    header: "Перевод",
    width: 24,
    cell: (row) =>
      row.transferId && row.transferFromWalletName && row.transferToWalletName
        ? safeText(
            `${row.transferFromWalletName} → ${row.transferToWalletName}`,
          )
        : null,
  },
  {
    header: "Сейф",
    when: "safe",
    width: 18,
    cell: (row) => safeText(row.safeName),
  },
  {
    header: "Контрагент",
    when: "counterparty",
    width: 22,
    cell: (row) => safeText(row.counterpartyName),
  },
  {
    header: "Назначение",
    when: "purpose",
    width: 40,
    cell: (row) => safeText(row.purpose),
  },
  { header: "Статья", width: 22, cell: (row) => safeText(row.articleName) },
  {
    header: "Подстатья",
    when: "parentArticle",
    width: 22,
    cell: (row) => safeText(row.articleParentName),
  },
  {
    header: "Проект",
    when: "project",
    width: 22,
    cell: (row) => safeText(row.projectName),
  },
  {
    header: "РБП (мес.)",
    when: "rbpMonths",
    width: 12,
    cell: (row) => row.rbpMonths,
  },
  { header: "Тип", width: 12, cell: (row) => safeText(row.movement) },
  {
    header: "Вид д-ти",
    when: "activity",
    width: 16,
    cell: (row) => safeText(row.activityType),
  },
  {
    header: "Проверено",
    when: "verified",
    width: 12,
    cell: (row) => (row.isVerified ? "Да" : "Нет"),
  },
  {
    header: "Статус",
    when: "status",
    width: 16,
    cell: (row) => safeText(row.statusName),
  },
];

function visibleColumns(columns: DdsRegistryColumns): ExportColumn[] {
  return COLUMNS.filter((column) => !column.when || columns[column.when]);
}

export function buildDdsRegistryWorkbook(
  rows: readonly DdsRegistryRow[],
  columns: DdsRegistryColumns,
): XLSX.WorkBook {
  const visible = visibleColumns(columns);
  const sheet = XLSX.utils.aoa_to_sheet([
    visible.map((column) => column.header),
    ...rows.map((row) => visible.map((column) => column.cell(row))),
  ]);
  sheet["!cols"] = visible.map((column) => ({ wch: column.width }));
  sheet["!autofilter"] = {
    ref: `A1:${XLSX.utils.encode_col(visible.length - 1)}${rows.length + 1}`,
  };
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Журнал ДДС");
  return workbook;
}

export function downloadDdsRegistryWorkbook(
  rows: readonly DdsRegistryRow[],
  columns: DdsRegistryColumns,
  fileName = "dds-journal.xlsx",
): void {
  XLSX.writeFile(buildDdsRegistryWorkbook(rows, columns), fileName);
}
