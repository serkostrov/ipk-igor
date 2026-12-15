/**
 * The columns of the register table: which ones the current mapping shows
 * and how wide each one is. Pure data and functions over the column meta
 * the page brings.
 */

import { canField, type Role } from "@/entities/access";
import { isEntityNameField, type Entity } from "@/entities/entity";
import type { DdsOperationsConfig } from "../../finance-dashboards/model/dds-settings";
import { ownFieldId } from "./operation-values";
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
};

/** In the order the table shows them; the cells follow the same order. */
const REGISTER_COLUMNS = [
  { key: "date", header: "Дата", min: DATE_COLUMN_WIDTH, size: "fixed" },
  { key: "number", header: "Номер", when: "number", min: 84, size: "fixed" },
  { key: "amountWithVat", header: "Сумма с НДС", min: 104, size: "fixed" },
  { key: "vat", header: "НДС", min: 88, size: "fixed" },
  { key: "amountWithoutVat", header: "Без НДС", min: 92, size: "fixed" },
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
] as const satisfies readonly DdsRegisterColumn[];

export type DdsRegisterColumnKey = (typeof REGISTER_COLUMNS)[number]["key"];

type DdsRegisterDataColumnKey = Exclude<DdsRegisterColumnKey, "actions">;

export type DdsRegisterColumnOption = {
  key: DdsRegisterDataColumnKey;
  id: string;
  label: string;
  required: boolean;
  schemaDefault: boolean;
};

const COLUMN_DEFINITIONS: readonly (DdsRegisterColumn & {
  key: DdsRegisterColumnKey;
})[] = REGISTER_COLUMNS;

function availableColumns(columns: DdsRegistryColumns) {
  return COLUMN_DEFINITIONS.filter(
    (column) => !column.when || columns[column.when],
  );
}

/** Match journal columns to saved field preferences by binding, never by label. */
export function ddsRegisterColumnOptions(
  entity: Pick<Entity, "id" | "fields">,
  role: Role | null,
  operations: DdsOperationsConfig | null,
  columns: DdsRegistryColumns,
): DdsRegisterColumnOption[] {
  const fieldIds: Partial<Record<DdsRegisterDataColumnKey, string | null>> = {
    name: entity.fields.find(isEntityNameField)?.id ?? null,
    number: columns.numberFieldId,
    date: ownFieldId(operations?.date),
    amountWithVat: ownFieldId(operations?.amountWithVat),
    amountWithoutVat: ownFieldId(operations?.amountWithoutVat),
    legalEntity: ownFieldId(operations?.legalEntity),
    wallet: ownFieldId(operations?.wallet),
    safe: ownFieldId(operations?.safe),
    counterparty: ownFieldId(operations?.counterparty),
    article: ownFieldId(operations?.article),
    project: ownFieldId(operations?.project),
    rbpMonths: ownFieldId(operations?.rbpMonths),
    movement: ownFieldId(operations?.movement),
    verified: ownFieldId(operations?.verified),
    status: ownFieldId(operations?.status),
  };
  const fields = new Map(entity.fields.map((field) => [field.id, field]));
  const options: DdsRegisterColumnOption[] = [];
  for (const { key, header } of availableColumns(columns)) {
    if (key === "actions") continue;
    // The date contains the detail expander, and the name identifies the row.
    const required = key === "date" || key === "name";
    const field = fields.get(fieldIds[key] ?? "");
    if (field && !required && !canField(role, entity.id, field.id, "view")) {
      continue;
    }
    options.push({
      key,
      id: field?.id ?? `dds-register:${key}`,
      label: header,
      required,
      schemaDefault: required || field?.showInTable !== false,
    });
  }
  return options;
}

export function visibleDdsRegisterColumnKeys(
  options: readonly DdsRegisterColumnOption[],
  hiddenColumnIds: ReadonlySet<string>,
): ReadonlySet<DdsRegisterColumnKey> {
  return new Set<DdsRegisterColumnKey>([
    ...options
      .filter((column) => column.required || !hiddenColumnIds.has(column.id))
      .map((column) => column.key),
    "actions",
  ]);
}

/** A column as the table lays it out. */
export type DdsRegisterColumnLayout = {
  key: DdsRegisterColumnKey;
  header: string;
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
  visibleKeys?: ReadonlySet<DdsRegisterColumnKey>,
): DdsRegisterLayout {
  const shown = availableColumns(columns).filter(
    ({ key }) => !visibleKeys || visibleKeys.has(key),
  );
  const minWidth = shown.reduce((sum, column) => sum + column.min, 0);
  return {
    minWidth,
    columns: shown.map((column) => ({
      key: column.key,
      header: column.header,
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
