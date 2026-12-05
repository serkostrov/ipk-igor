/**
 * The columns of the register table: how many the current mapping shows.
 * Pure functions over the column meta the page brings.
 */

import type { DdsRegistryColumns } from "./types";

/** Date, three amounts, legal entity, wallet, article, movement. */
const BASE_COLUMN_COUNT = 8;

/** Number of table columns the current mapping shows (for a spanning cell). */
export function ddsVisibleColumnCount(columns: DdsRegistryColumns): number {
  const optional = [
    columns.counterparty,
    columns.purpose,
    columns.parentArticle,
    columns.project,
    columns.rbpMonths,
    columns.activity,
    columns.verified,
    columns.status,
    columns.safe,
  ];
  return BASE_COLUMN_COUNT + optional.filter(Boolean).length;
}
