/**
 * Levels and corrections of the register: what a viewer may do with a row by
 * their DDS level, and how a correction reads against the record it stands
 * in for.
 * Run: npx --yes vite-node src/features/hardcode/dds-registry/model/correction.hop.test.ts
 */
import {
  ddsCanArchive,
  ddsCanCancel,
  ddsCanReplace,
  ddsCanResaveSplit,
  ddsCorrectionChanges,
  ddsInPlaceEditNotice,
  ddsReplacedLabel,
  ddsRowEdit,
} from "./correction";
import { NO_DDS_REGISTRY_COLUMNS, type DdsRegistryRow } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const BASE: DdsRegistryRow = {
  id: "record-a",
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
  rootId: "record-a",
  level: 1,
  replacementLevel: null,
  chainLevel: 1,
  hasStandingVersions: false,
};

function row(partial: Partial<DdsRegistryRow>): DdsRegistryRow {
  return { ...BASE, ...partial };
}

async function main() {
  // --- how the viewer changes the fields of a record
  assert(ddsRowEdit(null, row({ level: 3 })) === "edit", "no level: in place");
  assert(ddsRowEdit(1, BASE) === "edit", "own level: in place");
  assert(ddsRowEdit(2, BASE) === "correct", "a lower level: a correction");
  assert(ddsRowEdit(1, row({ level: 2 })) === "none", "an upper level: no");

  // --- the editor is told when the save sends the standing versions to the archive
  assert(
    ddsInPlaceEditNotice(row({ hasStandingVersions: true }))?.includes(
      "ушли в архив",
    ),
    "versions stand on the record: the save archives them",
  );
  assert(
    ddsInPlaceEditNotice(BASE) === null,
    "nothing stands on the record: nothing to tell",
  );

  // --- splits and corrections are made from a level above the record's own
  assert(
    !ddsCanReplace(1, BASE),
    "level 1 does not split an accountant's record",
  );
  assert(ddsCanReplace(2, BASE), "level 2 does");
  assert(!ddsCanReplace(2, row({ level: 2 })), "not a record of the own level");
  assert(ddsCanReplace(null, row({ level: 3 })), "no level: any record");

  // --- a replacement is undone by its level or a higher one
  assert(
    ddsCanCancel(2, 2) && ddsCanCancel(3, 2) && ddsCanCancel(null, 3),
    "the level that made it or a higher one, or no level at all",
  );
  assert(
    !ddsCanCancel(1, 2),
    "the accountant cannot cancel a split of level 2",
  );

  // --- a linked group is archived by a level not below its highest one
  assert(
    ddsCanArchive(3, row({ level: 1, chainLevel: 3 }).chainLevel),
    "level 3 archives a record with versions of levels 1–3",
  );
  assert(
    !ddsCanArchive(2, row({ level: 2, chainLevel: 3 }).chainLevel),
    "level 2 does not: the level-3 version is in the chain",
  );
  assert(
    ddsCanArchive(1, row({ level: 1, chainLevel: 1 }).chainLevel),
    "the accountant archives a plain record of their level",
  );
  assert(ddsCanArchive(null, 3), "no level: any record");

  // --- a saved split is changed again only by the level that made it
  assert(ddsCanResaveSplit(2, 2), "the author re-saves the split");
  assert(ddsCanResaveSplit(null, 2), "no level: any");
  assert(
    !ddsCanResaveSplit(3, 2),
    "a higher level works with the parts instead",
  );
  assert(!ddsCanResaveSplit(2, null), "nothing to re-save");

  // --- the mark of a replaced row
  assert(
    ddsReplacedLabel(row({ isSplitSource: true, splitParts: 2 })) ===
      "разбита · 2 части",
    "a split source with its count",
  );
  assert(
    ddsReplacedLabel(row({ isSplitSource: true, splitParts: 5 })) ===
      "разбита · 5 частей",
    "the Russian plural follows the count",
  );
  assert(
    ddsReplacedLabel(row({ isSplitSource: true, splitParts: 21 })) ===
      "разбита · 21 часть",
    "…also past twenty",
  );
  assert(
    ddsReplacedLabel(row({ isCorrected: true })) === "исправлена",
    "a corrected record",
  );
  // A version a higher level put in the shade.
  assert(
    ddsReplacedLabel(row({ level: 2 })) === "заменена",
    "a version in the shade",
  );

  // --- «как было / как стало»
  const columns = NO_DDS_REGISTRY_COLUMNS;
  const source = row({ name: "  " });
  const correction = row({
    id: "record-b",
    entryDate: "2026-12-03",
    amountWithVat: 12000,
    walletName: "Сбербанк",
    name: "Авансовый отчёт",
    isCorrection: true,
    correctionOf: "record-a",
    level: 2,
  });
  const lines = ddsCorrectionChanges(source, correction, columns);
  const changed = lines
    .filter((line) => line.changed)
    .map((line) => line.label);
  assert(
    changed.join(", ") === "Дата, Сумма с НДС, Кошелёк, Название",
    `changed: ${changed.join(", ")}`,
  );
  const article = lines.find((line) => line.label === "Статья");
  assert(
    article?.before === "Прочее",
    "an article without a parent is its name",
  );
  assert(
    ddsCorrectionChanges(
      row({ articleParentName: "Прочие доходы" }),
      row({ articleParentName: "Прочие доходы" }),
      columns,
    ).find((line) => line.label === "Статья")?.after ===
      "Прочее / Прочие доходы",
    "with the parent: «статья / подстатья»",
  );
  const amount = lines.find((line) => line.label === "Сумма с НДС");
  assert(amount?.before != null && amount.after != null, "money is formatted");
  assert(amount.before !== amount.after, "10 000 against 12 000");
  const name = lines.find((line) => line.label === "Название");
  assert(name?.before === null, "a blank text reads as empty");
  // The title is listed whatever the mapping: no slot stands behind it.
  assert(name?.after === "Авансовый отчёт", "the title of the record");
  // The unmapped slots are not listed at all.
  assert(
    !lines.some((line) => line.label === "Контрагент"),
    "no counterparty line without the mapping",
  );

  console.log("correction.hop: ok");
}

void main();
