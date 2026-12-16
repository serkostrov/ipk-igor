import * as XLSX from "xlsx";
import { WALLET_PART_LABELS } from "../../dds/wallet-parts";
import type { DdsRegisterColumnKey } from "../model/columns";
import { ddsReplacedLabel } from "../model/correction";
import type { DdsRegistryRow } from "../model/types";

/** One exported column: sheet header + the cell of a row. */
type ExportColumn = {
  key: DdsRegisterColumnKey;
  header: string;
  width: number;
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
  { key: "date", header: "Дата", width: 12, cell: entryDateCell },
  {
    key: "number",
    header: "Номер",
    width: 12,
    cell: (row) => safeText(row.number),
  },
  {
    key: "amountWithVat",
    header: "Сумма с НДС",
    width: 14,
    cell: (row) => row.amountWithVat,
  },
  { key: "vat", header: "НДС", width: 12, cell: (row) => row.vat },
  {
    key: "amountWithoutVat",
    header: "Без НДС",
    width: 12,
    cell: (row) => row.amountWithoutVat,
  },
  {
    key: "legalEntity",
    header: "Юрлицо",
    width: 18,
    cell: (row) => safeText(row.legalEntityName),
  },
  {
    key: "wallet",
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
    key: "wallet",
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
    key: "safe",
    header: "Сейф",
    width: 18,
    cell: (row) => safeText(row.safeName),
  },
  {
    key: "counterparty",
    header: "Контрагент",
    width: 22,
    cell: (row) => safeText(row.counterpartyName),
  },
  {
    key: "name",
    header: "Название",
    width: 40,
    cell: (row) => safeText(row.name),
  },
  {
    key: "article",
    header: "Статья",
    width: 22,
    cell: (row) => safeText(row.articleName),
  },
  {
    key: "project",
    header: "Проект",
    width: 22,
    cell: (row) => safeText(row.projectName),
  },
  {
    key: "rbpMonths",
    header: "РБП (мес.)",
    width: 12,
    cell: (row) => row.rbpMonths,
  },
  {
    key: "movement",
    header: "Тип",
    width: 12,
    cell: (row) => safeText(row.movement),
  },
  {
    key: "activity",
    header: "Вид д-ти",
    width: 16,
    cell: (row) => safeText(row.activityType),
  },
  {
    key: "verified",
    header: "Проверено",
    width: 12,
    cell: (row) => (row.isVerified ? "Да" : "Нет"),
  },
  {
    key: "status",
    header: "Статус",
    width: 16,
    cell: (row) => safeText(row.statusName),
  },
];

export function buildDdsRegistryWorkbook(
  rows: readonly DdsRegistryRow[],
  visibleColumnKeys: ReadonlySet<DdsRegisterColumnKey>,
): XLSX.WorkBook {
  const visible = COLUMNS.filter(({ key }) => visibleColumnKeys.has(key));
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
  visibleColumnKeys: ReadonlySet<DdsRegisterColumnKey>,
  fileName = "dds-journal.xlsx",
): void {
  XLSX.writeFile(buildDdsRegistryWorkbook(rows, visibleColumnKeys), fileName);
}
