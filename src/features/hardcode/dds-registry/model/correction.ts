/**
 * Levels and corrections of the register: what a viewer may do with a row,
 * and what a correction changed. Pure functions over a register row and the
 * viewer's DDS level.
 */

import type { DdsLevel } from "@/entities/access";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { pluralRu } from "@/shared/lib/plural";
import { WALLET_PART_LABELS } from "../../dds/wallet-parts";
import { formatMoney } from "../../finance-dashboards/lib/format";
import type { DdsRegistryColumns, DdsRegistryRow } from "./types";

/** How the viewer changes the fields of a record. */
export type DdsRowEdit = "edit" | "correct" | "none";

/**
 * A role without a level edits anything in place. A record of the viewer's
 * own level is edited in place; one below it is corrected — a new record
 * stands in for it and the record itself stays as its level entered it; one
 * above it is not the viewer's to change.
 */
export function ddsRowEdit(
  viewerLevel: DdsLevel | null,
  row: DdsRegistryRow,
): DdsRowEdit {
  if (viewerLevel == null) return "edit";
  if (row.level > viewerLevel) return "none";
  return row.level < viewerLevel ? "correct" : "edit";
}

/** A split or a correction is made from a level above the record's own. */
export function ddsCanReplace(
  viewerLevel: DdsLevel | null,
  row: DdsRegistryRow,
): boolean {
  return viewerLevel == null || viewerLevel > row.level;
}

/** True when the viewer's level is not below `level`; a role without one covers all. */
function levelCovers(viewerLevel: DdsLevel | null, level: DdsLevel): boolean {
  return viewerLevel == null || viewerLevel >= level;
}

/** A replacement is cancelled by the level that made it or a higher one. */
export function ddsCanCancel(
  viewerLevel: DdsLevel | null,
  madeAt: DdsLevel,
): boolean {
  return levelCovers(viewerLevel, madeAt);
}

/**
 * A linked group (`chainLevel`: the record with every version, the parts of
 * its split, both legs of its transfer) is archived, restored and deleted
 * for good only by a level not below its highest one.
 */
export function ddsCanArchive(
  viewerLevel: DdsLevel | null,
  chainLevel: DdsLevel,
): boolean {
  return levelCovers(viewerLevel, chainLevel);
}

/**
 * What the editor is told once their in-place save is done: the versions that
 * stood on the record went to the archive, and their levels now see the
 * record anew. Null — nothing stood on it.
 */
export function ddsInPlaceEditNotice(
  row: Pick<DdsRegistryRow, "hasStandingVersions">,
): string | null {
  return row.hasStandingVersions
    ? "Запись обновлена. Стоявшие на ней версии ушли в архив — уровни выше увидят её заново."
    : null;
}

/**
 * A saved split is changed again only by the level that made it — a higher
 * one works with its parts (splits or corrects them) instead of erasing
 * that level's version.
 */
export function ddsCanResaveSplit(
  viewerLevel: DdsLevel | null,
  madeAt: DdsLevel | null,
): boolean {
  return viewerLevel == null || viewerLevel === madeAt;
}

/** What the viewer is shown instead of a replaced row, for its badge. */
export function ddsReplacedLabel(row: DdsRegistryRow): string {
  if (row.isSplitSource) {
    const count = row.splitParts ?? 0;
    return `разбита · ${count} ${pluralRu(count, "часть", "части", "частей")}`;
  }
  // A correction of a level above the viewer's own put this version in the
  // shade: for the viewer it is simply replaced.
  return row.isCorrected ? "исправлена" : "заменена";
}

/** One line of the «как было / как стало» comparison. */
export type DdsCorrectionChange = {
  label: string;
  before: string | null;
  after: string | null;
  changed: boolean;
};

function money(value: number | null): string | null {
  return value == null ? null : formatMoney(value);
}

function text(value: string | null): string | null {
  return value?.trim() || null;
}

/**
 * The register columns in which a correction differs from the record it
 * stands in for. Columns the mapping does not show are left out, as in the
 * table; every line is returned, `changed` marks the ones that differ.
 */
export function ddsCorrectionChanges(
  source: DdsRegistryRow,
  correction: DdsRegistryRow,
  columns: DdsRegistryColumns,
): DdsCorrectionChange[] {
  const article = (row: DdsRegistryRow) =>
    row.articleParentName
      ? `${text(row.articleName) ?? "—"} / ${row.articleParentName}`
      : text(row.articleName);
  const wallet = (row: DdsRegistryRow) =>
    row.walletPart === "main"
      ? text(row.walletName)
      : [text(row.walletName), WALLET_PART_LABELS[row.walletPart]].join(" · ");
  const lines: Array<[string, (row: DdsRegistryRow) => string | null]> = [
    [
      "Дата",
      (row) => (row.entryDate ? formatDateDisplay(row.entryDate) : null),
    ],
    ["Сумма с НДС", (row) => money(row.amountWithVat)],
    ["НДС", (row) => money(row.vat)],
    ["Без НДС", (row) => money(row.amountWithoutVat)],
    ["Юрлицо", (row) => text(row.legalEntityName)],
    ["Кошелёк", wallet],
  ];
  if (columns.safe) lines.push(["Сейф", (row) => text(row.safeName)]);
  if (columns.counterparty) {
    lines.push(["Контрагент", (row) => text(row.counterpartyName)]);
  }
  if (columns.purpose) lines.push(["Назначение", (row) => text(row.purpose)]);
  lines.push(["Статья", article]);
  if (columns.project) lines.push(["Проект", (row) => text(row.projectName)]);
  if (columns.rbpMonths) {
    lines.push(["РБП (мес.)", (row) => text(String(row.rbpMonths ?? ""))]);
  }
  lines.push(["Направление", (row) => text(row.movement)]);

  return lines.map(([label, value]) => {
    const before = value(source);
    const after = value(correction);
    return { label, before, after, changed: before !== after };
  });
}
