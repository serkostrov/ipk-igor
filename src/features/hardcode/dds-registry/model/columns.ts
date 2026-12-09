/**
 * The columns of the register table: which ones the current mapping shows
 * and how wide each one is. Pure data and functions over the column meta
 * the page brings.
 */

import type { DdsRegistryColumns } from "./types";

/**
 * What stands before a date in the date column: the expander of a line (or
 * its place when the line opens into nothing), the indent step of a record
 * in the opened details and the gap after them.
 */
export const DATE_LEAD = { expander: 20, indentStep: 12, gap: 4 } as const;

const CELL_PAD = 8;
/** `25.12.2026` in the table's text size, with a small reserve. */
const DATE_TEXT = 68;
/** The levels of details a date stays on one line in: a version of a split part. */
const DETAIL_LEVELS = 2;

/** The date column: a date, its expander and the indent of the details. */
export const DATE_COLUMN_WIDTH =
  2 * CELL_PAD +
  DATE_LEAD.expander +
  DATE_LEAD.gap +
  DATE_TEXT +
  DETAIL_LEVELS * DATE_LEAD.indentStep;

/** One column of the register table. */
type DdsRegisterColumn = {
  key: string;
  header: string;
  /** The optional column that has to be mapped for this one to show. */
  when?: keyof DdsRegistryColumns;
  /** Width at the table's minimum. */
  min: number;
  /**
   * How the column grows with the table: a fixed one never does, a fluid
   * one keeps its share, the rest is what the others leave.
   */
  size: "fixed" | "fluid" | "rest";
  align?: "right";
};

/** In the order the table shows them; the cells follow the same order. */
const REGISTER_COLUMNS: readonly DdsRegisterColumn[] = [
  { key: "date", header: "Дата", min: DATE_COLUMN_WIDTH, size: "fixed" },
  {
    key: "amountWithVat",
    header: "Сумма с НДС",
    min: 104,
    size: "fixed",
    align: "right",
  },
  { key: "vat", header: "НДС", min: 88, size: "fixed", align: "right" },
  {
    key: "amountWithoutVat",
    header: "Без НДС",
    min: 92,
    size: "fixed",
    align: "right",
  },
  { key: "legalEntity", header: "Юрлицо", min: 124, size: "fluid" },
  { key: "wallet", header: "Кошелёк", min: 128, size: "fluid" },
  { key: "safe", header: "Сейф", when: "safe", min: 116, size: "fluid" },
  {
    key: "counterparty",
    header: "Контрагент",
    when: "counterparty",
    min: 128,
    size: "fluid",
  },
  { key: "name", header: "Название", min: 140, size: "rest" },
  { key: "article", header: "Статья", min: 188, size: "fluid" },
  {
    key: "project",
    header: "Проект",
    when: "project",
    min: 108,
    size: "fluid",
  },
  {
    key: "rbpMonths",
    header: "РБП (мес.)",
    when: "rbpMonths",
    min: 84,
    size: "fixed",
    align: "right",
  },
  { key: "movement", header: "Тип", min: 96, size: "fixed" },
  {
    key: "activity",
    header: "Вид д-ти",
    when: "activity",
    min: 140,
    size: "fluid",
  },
  {
    key: "verified",
    header: "Проверено",
    when: "verified",
    min: 84,
    size: "fixed",
  },
  { key: "status", header: "Статус", when: "status", min: 110, size: "fluid" },
  { key: "actions", header: "Действия", min: 44, size: "fixed" },
];

/** A column as the table lays it out. */
export type DdsRegisterColumnLayout = {
  key: string;
  header: string;
  align: "left" | "right";
  /** A CSS width; null — the column takes what the others leave. */
  width: string | null;
};

export type DdsRegisterLayout = {
  columns: DdsRegisterColumnLayout[];
  /** The width at which every column is as wide as it was laid out; below it the table scrolls. */
  minWidth: number;
};

/**
 * The columns of the current mapping with their widths. The table is laid
 * out fixed, so these do not depend on the rows: what a filter or an opened
 * detail changes never moves a column.
 */
export function ddsRegisterLayout(
  columns: DdsRegistryColumns,
): DdsRegisterLayout {
  const shown = REGISTER_COLUMNS.filter(
    (column) => !column.when || columns[column.when],
  );
  const minWidth = shown.reduce((sum, column) => sum + column.min, 0);
  return {
    minWidth,
    columns: shown.map((column) => ({
      key: column.key,
      header: column.header,
      align: column.align ?? "left",
      // A fluid column keeps its share of the table: `min` wide at the
      // minimum, wider above it.
      width:
        column.size === "fixed"
          ? `${column.min}px`
          : column.size === "fluid"
            ? `${((column.min / minWidth) * 100).toFixed(2)}%`
            : null,
    })),
  };
}
