/**
 * Excel-like column resize helpers for entity data tables.
 * One column changes; others keep their pixel width; table scrolls when
 * the sum exceeds the container.
 */

/** Soft floor while dragging — not content-sized; header may truncate. */
export const ENTITY_TABLE_RESIZE_MIN_WIDTH_PX = 48;

export function clampEntityTableColumnPercent(
  value: number,
  minPercent = 1,
): number {
  if (!Number.isFinite(value)) return minPercent;
  return Math.min(100, Math.max(minPercent, Math.round(value)));
}

/** Convert measured column pixel widths into % of the container data area. */
export function measureEntityTableColumnPercents(
  columnWidthsPx: readonly number[],
  dataAreaWidthPx: number,
): number[] {
  const area = Math.max(1, dataAreaWidthPx);
  return columnWidthsPx.map((width) =>
    clampEntityTableColumnPercent((Math.max(0, width) / area) * 100),
  );
}

export function minEntityTableColumnPercent(
  minWidthPx: number,
  dataAreaWidthPx: number,
): number {
  const area = Math.max(1, dataAreaWidthPx);
  return clampEntityTableColumnPercent((Math.max(1, minWidthPx) / area) * 100);
}

/**
 * Width of the table's scrollport (not the possibly-wider table itself).
 * Percents are shares of this area so each column stays independent.
 */
export function getEntityTableDataAreaWidthPx(
  table: HTMLTableElement,
  fixedColsWidthPx: number,
): number {
  const container =
    table.closest<HTMLElement>("[data-slot='table-container']")
      ?.parentElement ?? table.parentElement;
  const containerWidth = container?.clientWidth ?? table.clientWidth;
  return Math.max(1, containerWidth - fixedColsWidthPx);
}
