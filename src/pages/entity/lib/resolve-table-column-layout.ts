/**
 * Excel-like column layout: each column has an independent width.
 * Resizing one column never changes the others. Table scrolls when the
 * sum of widths exceeds the container; a spacer fills leftover space when
 * the sum is under 100% (so the browser cannot stretch data columns).
 */

import type { CSSProperties } from "react";

import { ENTITY_TABLE_RESIZE_MIN_WIDTH_PX } from "./entity-table-column-resize";

export type EntityTableColumnWidthInput = {
  /** From the leading field of a display column (`fields[0]`). */
  tableWidthPercent: number | null;
  /** Content floor for legacy auto layout only. */
  minWidthPx: number;
};

export type EntityTableColumnLayout = {
  /** Resolved share of the container data area for each column. */
  percents: number[];
  /** max(100, sum of percents) — informational / scroll threshold. */
  layoutSumPercent: number;
  /** Leftover share when sum < 100 — empty spacer col. */
  spacerPercent: number;
  /** True when at least one column has an explicit percent. */
  usesPercentLayout: boolean;
  tableWidthStyle: CSSProperties;
  colStyles: CSSProperties[];
  spacerColStyle: CSSProperties | null;
};

function lockedColStyle(widthPx: number): CSSProperties {
  const width = Math.max(ENTITY_TABLE_RESIZE_MIN_WIDTH_PX, Math.round(widthPx));
  // width = min = max locks the column so table-layout cannot redistribute.
  return {
    width,
    minWidth: width,
    maxWidth: width,
  };
}

/**
 * Build column widths for the data area (excluding select / actions).
 *
 * - All auto → legacy min-width weight layout (`usesPercentLayout: false`).
 * - Any explicit % → independent pixel widths from `dataAreaWidthPx`
 *   (percent × container data area). Pass a positive `dataAreaWidthPx`.
 */
export function resolveEntityTableColumnLayout(
  columns: readonly EntityTableColumnWidthInput[],
  fixedColsWidthPx: number,
  dataAreaWidthPx = 0,
): EntityTableColumnLayout {
  const count = columns.length;
  if (count === 0) {
    return {
      percents: [],
      layoutSumPercent: 100,
      spacerPercent: 0,
      usesPercentLayout: false,
      tableWidthStyle: {
        width: "100%",
        minWidth: fixedColsWidthPx,
      },
      colStyles: [],
      spacerColStyle: null,
    };
  }

  const explicit = columns.map((column) => {
    const value = column.tableWidthPercent;
    if (value == null) return null;
    const rounded = Math.round(value);
    if (!Number.isFinite(rounded) || rounded < 1 || rounded > 100) return null;
    return rounded;
  });
  const usesPercentLayout = explicit.some((value) => value != null);
  if (!usesPercentLayout) {
    const minSum =
      columns.reduce((sum, column) => sum + column.minWidthPx, 0) +
      fixedColsWidthPx;
    return {
      percents: columns.map(() => 0),
      layoutSumPercent: 100,
      spacerPercent: 0,
      usesPercentLayout: false,
      tableWidthStyle: {
        width: `max(100%, ${minSum}px)`,
        minWidth: minSum,
      },
      colStyles: columns.map((column) => ({
        minWidth: column.minWidthPx,
      })),
      spacerColStyle: null,
    };
  }

  const sumExplicit = explicit.reduce<number>(
    (sum, value) => sum + (value ?? 0),
    0,
  );
  const autoIndexes = explicit
    .map((value, index) => (value == null ? index : -1))
    .filter((index) => index >= 0);
  // Autos only fill remainder before any column has been materialized by resize.
  const remainder = Math.max(0, 100 - sumExplicit);
  const autoShare = autoIndexes.length > 0 ? remainder / autoIndexes.length : 0;

  const percents = explicit.map((value) => (value != null ? value : autoShare));
  const sumShares = percents.reduce((sum, value) => sum + value, 0);
  const layoutSumPercent = Math.max(100, sumShares);
  const spacerPercent = Math.max(0, 100 - sumShares);

  // Until the scrollport is measured, fall back to %-of-table.
  // Keep content min widths so headers do not overlap before measurement.
  if (dataAreaWidthPx <= 0) {
    const denom = Math.max(sumShares, 100);
    const contentMins = columns.map((column) =>
      Math.max(ENTITY_TABLE_RESIZE_MIN_WIDTH_PX, column.minWidthPx),
    );
    const minSum =
      contentMins.reduce((sum, width) => sum + width, 0) + fixedColsWidthPx;
    return {
      percents,
      layoutSumPercent,
      spacerPercent,
      usesPercentLayout: true,
      tableWidthStyle: {
        width: `max(${layoutSumPercent}%, ${minSum}px)`,
        minWidth: minSum,
      },
      colStyles: percents.map((percent, index) => ({
        width: `calc((100% - ${fixedColsWidthPx}px) * ${percent / denom})`,
        minWidth: contentMins[index],
      })),
      spacerColStyle:
        spacerPercent > 0
          ? {
              width: `calc((100% - ${fixedColsWidthPx}px) * ${spacerPercent / denom})`,
              minWidth: 0,
            }
          : null,
    };
  }

  // Independent pixel widths: resizing one column cannot affect the others.
  const colStyles = percents.map((percent) =>
    lockedColStyle((percent / 100) * dataAreaWidthPx),
  );
  const sumColPx = colStyles.reduce(
    (sum, style) => sum + Number(style.width ?? 0),
    0,
  );
  const spacerPx = Math.max(0, dataAreaWidthPx - sumColPx);
  const spacerColStyle =
    spacerPx > 0
      ? ({
          width: spacerPx,
          minWidth: spacerPx,
          maxWidth: spacerPx,
        } satisfies CSSProperties)
      : null;

  const tableWidthPx = fixedColsWidthPx + sumColPx + spacerPx;

  return {
    percents,
    layoutSumPercent,
    spacerPercent,
    usesPercentLayout: true,
    tableWidthStyle: {
      width: tableWidthPx,
      minWidth: tableWidthPx,
    },
    colStyles,
    spacerColStyle,
  };
}
