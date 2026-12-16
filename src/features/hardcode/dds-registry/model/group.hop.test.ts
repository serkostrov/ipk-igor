/**
 * Linked groups of the register: a transfer as one line of the table, which
 * lines open into details, and the tree the details are shown as.
 * Run: npx --yes vite-node src/features/hardcode/dds-registry/model/group.hop.test.ts
 */
import {
  buildDdsGroupTree,
  ddsChangeSummary,
  ddsLineExpandable,
  ddsRegistryLines,
  type DdsGroupLink,
} from "./group";
import type { DdsRegistryRow } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function row(id: string, patch: Partial<DdsRegistryRow> = {}): DdsRegistryRow {
  return {
    id,
    entryDate: "2026-12-02",
    amountWithVat: 10000,
    vat: null,
    amountWithoutVat: null,
    walletPart: "main",
    legalEntityId: null,
    legalEntityName: "ЦИПК",
    walletId: "record-wallet-a",
    walletName: "Альфа",
    safeId: null,
    safeName: null,
    counterpartyName: null,
    name: null,
    number: null,
    articleId: "record-article-x",
    articleName: "Прочее",
    articleParentId: null,
    articleParentName: null,
    projectId: null,
    projectName: null,
    rbpMonths: null,
    movement: "Поступление",
    activityType: null,
    statusId: null,
    statusName: null,
    isDone: true,
    isVerified: false,
    isInternalTransfer: false,
    isArchived: false,
    transferId: null,
    transferFromWalletId: null,
    transferFromWalletName: null,
    transferToWalletId: null,
    transferToWalletName: null,
    isReplaced: false,
    isSplitSource: false,
    splitParts: null,
    isCorrected: false,
    correctionId: null,
    splitSourceId: null,
    splitPosition: null,
    isCorrection: false,
    correctionOf: null,
    rootId: id,
    level: 1,
    replacementLevel: null,
    chainLevel: 1,
    hasStandingVersions: false,
    ...patch,
  };
}

function link(
  kind: DdsGroupLink["kind"],
  sourceId: string,
  targetId: string,
  position: number | null = null,
): DdsGroupLink {
  return { kind, sourceId, targetId, position };
}

// --- Lines -----------------------------------------------------------------

// A transfer is one line, shown by its withdrawal leg, whichever leg the
// server listed first.
{
  const out = row("out", {
    movement: "Выбытие",
    transferId: "link-1",
    isInternalTransfer: true,
  });
  const income = row("in", {
    walletName: "Бета",
    transferId: "link-1",
    isInternalTransfer: true,
  });
  const plain = row("plain");
  const lines = ddsRegistryLines([plain, income, out]);
  assert(lines.length === 2, "a transfer takes one line");
  assert(
    lines[0].key === "plain" && lines[0].legs === null,
    "a plain record is its own line",
  );
  assert(
    lines[1].key === "link-1",
    "the line of a transfer is keyed by the transfer",
  );
  assert(lines[1].row.id === "out", "the withdrawal leg shows the line");
  assert(
    lines[1].legs?.map((leg) => leg.id).join() === "out,in",
    "the legs are the withdrawal, then the receipt",
  );
}

// A filter may leave one leg of a transfer in the page: it is a line all the
// same, shown by the leg that is left.
{
  const income = row("in", { transferId: "link-1" });
  const [line] = ddsRegistryLines([income]);
  assert(
    line.key === "link-1" && line.row.id === "in",
    "the leg left shows the line",
  );
  assert(line.legs?.length === 1, "one leg is in the list");
}

// --- Which lines open ------------------------------------------------------

{
  const plain = ddsRegistryLines([row("a")])[0];
  assert(!ddsLineExpandable(plain), "a record on its own does not open");

  const transfer = ddsRegistryLines([row("out", { transferId: "l" })])[0];
  assert(
    ddsLineExpandable(transfer),
    "a transfer opens into its two operations",
  );

  const correction = row("c", {
    isCorrection: true,
    correctionOf: "a",
    level: 2,
  });
  assert(
    ddsLineExpandable({ key: "c", row: correction, legs: null }),
    "a version opens",
  );
  assert(
    ddsLineExpandable({
      key: "a",
      row: row("a", { isReplaced: true, isCorrected: true }),
      legs: null,
    }),
    "a record something stands on opens",
  );
  assert(
    ddsLineExpandable({
      key: "p",
      row: row("p", { splitSourceId: "a", splitPosition: 1 }),
      legs: null,
    }),
    "a part of a split opens",
  );
  // A record whose versions the viewer is not shown has nothing to open.
  assert(
    !ddsLineExpandable({ key: "a", row: row("a"), legs: null }),
    "nothing to show — no details",
  );
}

// --- The tree of a chain ---------------------------------------------------

// A chain: the first record, then each version by level.
{
  const nodes = buildDdsGroupTree({
    rows: [
      row("v2", { isCorrection: true, correctionOf: "src", level: 2 }),
      row("v3", { isCorrection: true, correctionOf: "v2", level: 3 }),
      row("src", { isReplaced: true, isCorrected: true }),
    ],
    links: [link("correction", "src", "v2"), link("correction", "v2", "v3")],
  });
  assert(
    nodes.map((node) => `${node.depth}:${node.row.id}`).join(" ") ===
      "0:src 1:v2 2:v3",
    "the chain reads from the first record down",
  );
  assert(
    nodes[2].link?.sourceId === "v2",
    "each version knows the record it stands on",
  );
}

// Side by side: two versions of one record, the lower level first.
{
  const nodes = buildDdsGroupTree({
    rows: [
      row("src", { isReplaced: true, isCorrected: true }),
      row("v3", { isCorrection: true, correctionOf: "src", level: 3 }),
      row("v2", { isCorrection: true, correctionOf: "src", level: 2 }),
    ],
    links: [link("correction", "src", "v3"), link("correction", "src", "v2")],
  });
  assert(
    nodes.map((node) => node.row.id).join() === "src,v2,v3",
    "side-by-side versions are ordered by level",
  );
  assert(
    nodes[0].depth === 0 && nodes[1].depth === 1 && nodes[2].depth === 1,
    "they stand on one record",
  );
}

// A split with a part corrected in its turn; a part is both a part and a record.
{
  const nodes = buildDdsGroupTree({
    rows: [
      row("p2", { splitSourceId: "src", splitPosition: 2 }),
      row("p1", {
        splitSourceId: "src",
        splitPosition: 1,
        isReplaced: true,
        isCorrected: true,
      }),
      row("p1c", { isCorrection: true, correctionOf: "p1", level: 2 }),
      row("src", { isReplaced: true, isSplitSource: true, splitParts: 2 }),
    ],
    links: [
      link("split", "src", "p2", 2),
      link("split", "src", "p1", 1),
      link("correction", "p1", "p1c"),
    ],
  });
  assert(
    nodes.map((node) => `${node.depth}:${node.row.id}`).join(" ") ===
      "0:src 1:p1 2:p1c 1:p2",
    "the parts follow by position, each with what stands on it",
  );
  assert(
    nodes[1].link?.kind === "split" && nodes[1].link.position === 1,
    "a part knows its place",
  );
}

// The two operations of a transfer are side by side.
{
  const nodes = buildDdsGroupTree({
    rows: [row("out", { transferId: "l" }), row("in", { transferId: "l" })],
    links: [link("transfer", "out", "in")],
  });
  assert(
    nodes.map((node) => node.depth).join() === "0,0" &&
      nodes.every((node) => node.link === null),
    "neither leg of a transfer stands on the other",
  );
}

// A link the viewer sees one end of only (the other version is not theirs to
// see) is not a line of the tree.
{
  const nodes = buildDdsGroupTree({
    rows: [row("src", { isReplaced: true })],
    links: [link("correction", "src", "hidden")],
  });
  assert(
    nodes.length === 1 && nodes[0].row.id === "src",
    "the record is shown alone",
  );
}

// --- What changed ----------------------------------------------------------

assert(ddsChangeSummary([]) === "", "no lines — no summary");
assert(
  ddsChangeSummary([
    {
      label: "Дата",
      before: "02.12.2026",
      after: "02.12.2026",
      changed: false,
    },
    { label: "Сумма с НДС", before: "10 000", after: "11 000", changed: true },
    {
      label: "Контрагент",
      before: null,
      after: "ООО «Ромашка»",
      changed: true,
    },
  ]) === "Сумма с НДС: 10 000 → 11 000 · Контрагент: — → ООО «Ромашка»",
  "only the changed lines, as «было → стало»",
);

console.log("group.hop.test.ts: ok");
