/**
 * Linked groups of the register: the lines the table lists (a transfer is
 * one line), which of them open into details, and the tree the details are
 * shown as. Pure functions over register rows and the links between them.
 */

import type { DdsCorrectionChange } from "./correction";
import type { DdsRegistryRow } from "./types";

/** A link between two operations of a group, as the server lists it. */
export type DdsGroupLink = {
  kind: "transfer" | "split" | "correction";
  sourceId: string;
  targetId: string;
  /** 1-based position of a part in its split. */
  position: number | null;
};

/** A linked group as the server shows it to the viewer (`dds_registry_group`). */
export type DdsRegistryGroup = {
  rows: DdsRegistryRow[];
  links: DdsGroupLink[];
};

/**
 * One line of the table. A transfer is listed as a whole: `legs` are its
 * operations, the withdrawal first, and `row` is the one it is shown by.
 * A plain operation has no legs.
 */
export type DdsRegistryLine = {
  /** The transfer's id, else the record's. */
  key: string;
  /** The record the line is shown by. */
  row: DdsRegistryRow;
  /** The operations of a transfer — both, or the one a filter left in the list. */
  legs: readonly DdsRegistryRow[] | null;
};

/**
 * The lines of a page: one per operation, the two operations of a transfer
 * being one, in the order the server listed them. A filter (by wallet,
 * movement or legal entity) may leave a single leg of a transfer in the
 * page — the line is shown by that leg then.
 */
export function ddsRegistryLines(
  rows: readonly DdsRegistryRow[],
): DdsRegistryLine[] {
  const lines: DdsRegistryLine[] = [];
  const transferLine = new Map<string, number>();
  for (const row of rows) {
    if (!row.transferId) {
      lines.push({ key: row.id, row, legs: null });
      continue;
    }
    const at = transferLine.get(row.transferId);
    if (at === undefined) {
      transferLine.set(row.transferId, lines.length);
      lines.push({ key: row.transferId, row, legs: [row] });
      continue;
    }
    const withdrawal = (a: DdsRegistryRow, b: DdsRegistryRow) =>
      Number(b.movement === "Выбытие") - Number(a.movement === "Выбытие");
    const legs = [lines[at].row, row].sort(withdrawal);
    lines[at] = { key: row.transferId, row: legs[0], legs };
  }
  return lines;
}

/**
 * True when a line opens into details: a transfer (its two operations), or a
 * record tied to others by a split or a correction — its own, the one it
 * stands in for, the split it came from. A version the viewer is not shown
 * never opens a line.
 */
export function ddsLineExpandable(line: DdsRegistryLine): boolean {
  const { row } = line;
  return (
    line.legs !== null ||
    row.isReplaced ||
    row.isCorrection ||
    row.splitSourceId !== null
  );
}

/** One record of the opened details, in the order they are shown. */
export type DdsGroupNode = {
  row: DdsRegistryRow;
  /** 0 for the first record of a chain, 1 for what stands on it, and so on. */
  depth: number;
  /** The link that leads to the record; null for the first one of a chain. */
  link: DdsGroupLink | null;
};

/**
 * The records of a group as a tree, top to bottom: the first record of a
 * chain, under it the versions standing on it (the lower level first) and
 * the parts of its split, each with what stands on it in its turn. The two
 * operations of a transfer are side by side — neither stands on the other.
 */
export function buildDdsGroupTree(group: DdsRegistryGroup): DdsGroupNode[] {
  const rows = new Map(group.rows.map((row) => [row.id, row]));
  // The link that leads to a record, and the links that lead out of one.
  const lead = new Map<string, DdsGroupLink>();
  const children = new Map<string, DdsGroupLink[]>();
  for (const link of group.links) {
    if (link.kind === "transfer") continue;
    lead.set(link.targetId, link);
    children.set(link.sourceId, [...(children.get(link.sourceId) ?? []), link]);
  }
  // A record's versions come before the parts of its split; versions by
  // level, parts by position.
  const order = (a: DdsGroupLink, b: DdsGroupLink) => {
    if (a.kind !== b.kind) return a.kind === "correction" ? -1 : 1;
    const key = (link: DdsGroupLink) =>
      link.position ?? rows.get(link.targetId)?.level ?? 0;
    return key(a) - key(b) || a.targetId.localeCompare(b.targetId);
  };
  for (const links of children.values()) links.sort(order);

  const nodes: DdsGroupNode[] = [];
  const seen = new Set<string>();
  function visit(
    row: DdsRegistryRow,
    depth: number,
    link: DdsGroupLink | null,
  ) {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    nodes.push({ row, depth, link });
    for (const child of children.get(row.id) ?? []) {
      const target = rows.get(child.targetId);
      if (target) visit(target, depth + 1, child);
    }
  }
  // The first records of the group in the order the server listed them.
  for (const row of group.rows) {
    if (!lead.has(row.id)) visit(row, 0, null);
  }
  return nodes;
}

/**
 * «Сумма с НДС: 10 000 → 11 000 · Статья: …» — the changed lines of a
 * comparison; empty when nothing differs.
 */
export function ddsChangeSummary(
  changes: readonly DdsCorrectionChange[],
): string {
  return changes
    .filter((line) => line.changed)
    .map(
      (line) => `${line.label}: ${line.before ?? "—"} → ${line.after ?? "—"}`,
    )
    .join(" · ");
}
