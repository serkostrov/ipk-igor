/**
 * DDS transfers and splits against the stand's «ДДС» shape: three «ручной
 * ввод» amount formulas (Без НДС, НДС, Всего с НДС) and a VAT rate field.
 * Run: npx --yes vite-node src/features/hardcode/dds-registry/model/linking.hop.test.ts
 */
import {
  getEntityValueContext,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import {
  blankDdsOperations,
  makeDdsRef,
  type DdsOperationsConfig,
} from "../../finance-dashboards/model/dds-settings";
import {
  ddsAmountField,
  ddsNameFieldId,
  ddsOperationFields,
  splitKopecksEvenly,
  toKopecks,
} from "./operation-values";
import {
  buildTransferLegs,
  transferDraftFromStored,
  transferDraftIssue,
  type DdsTransferDraft,
} from "./transfer";
import {
  buildSplitParts,
  initialSplitDraft,
  splitDraftIssue,
  splitDraftSum,
} from "./split";
import type {
  DdsOperationValues,
  DdsPickerWalletOption,
  DdsTransferRecord,
} from "./types";

const F = {
  name: "f-name",
  wallet: "f-wallet",
  legal: "f-legal",
  date: "f-date",
  article: "f-article",
  movement: "f-movement",
  rate: "f-rate",
  novat: "f-novat",
  vat: "f-vat",
  gross: "f-gross",
  verified: "f-verified",
  safe: "f-safe",
} as const;
const OPS = "entity-dds-ops";
const W_A = "record-wallet-a";
const W_B = "record-wallet-b";
const ART = "record-article-transfer";
const SAFE = "record-safe-b";
// Wallets nested under legal entities (Юрлица → Кошельки).
const LEGAL = "entity-legal";
const LEGAL_X = "record-legal-x";
const WALLETS_ENTITY = "entity-wallets";
const C = { legalName: "l-name", walletName: "w-name", parent: "w-legal" };
/** The wallets of the transfer pickers: both belong to the same legal entity. */
const WALLETS: DdsPickerWalletOption[] = [
  { id: W_A, name: "А", legalEntityId: LEGAL_X, keepsSafes: false },
  { id: W_B, name: "Б", legalEntityId: LEGAL_X, keepsSafes: false },
];
/** Wallet Б keeps safes: a leg on it must name the safe the money sits in. */
const keepsSafes = (walletId: string) => walletId === W_B;
const noSafes = () => false;

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> & Partial<EntityField>,
): EntityField {
  return {
    hint: "",
    group: "",
    tabId: "overview",
    required: false,
    locked: false,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: false,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 1,
    rowSpan: 1,
    ...partial,
  } as EntityField;
}

/** The manual formula fields of the stand's operations entity. */
const manualFormula = (id: string, expression: string) =>
  field({
    id,
    name: id,
    type: "formula",
    formula: { expression, decimals: 2 },
    allowManualInput: true,
  });

function operationsEntity(): Entity {
  return {
    id: OPS,
    name: "ДДС",
    namePlural: "ДДС",
    description: "",
    nameTemplate: "",
    parentEntityId: null,
    systemKey: null,
    locked: false,
    views: ["table"],
    defaultView: null,
    headerFieldId: null,
    kanbanFieldId: null,
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    kanbanSumFieldId: null,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    recordColumns: 2,
    recordsDisplay: "table",
    fieldGroups: [],
    tabs: [],
    records: [],
    timeTracking: null,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
    fields: [
      field({ id: F.name, name: "Название", type: "text", locked: true }),
      field({
        id: F.wallet,
        name: "Кошелек",
        type: "relation",
        relationEntityId: WALLETS_ENTITY,
      }),
      field({
        id: F.legal,
        name: "Юрлицо",
        type: "relation",
        relationEntityId: LEGAL,
      }),
      field({
        id: F.date,
        name: "Дата",
        type: "datetime",
        defaultValue: { kind: "today" },
      }),
      field({ id: F.article, name: "Статья", type: "relation" }),
      field({
        id: F.movement,
        name: "Тип движения",
        type: "list",
        listOptions: [
          { id: "in", name: "Поступление", color: "", parentOptionId: null },
          { id: "out", name: "Выбытие", color: "", parentOptionId: null },
        ],
      }),
      field({
        id: F.rate,
        name: "Ставка НДС",
        type: "number",
        defaultValue: { kind: "value", value: "22" },
      }),
      manualFormula(F.novat, `{{${F.gross}}} - {{${F.vat}}}`),
      manualFormula(F.vat, `{{${F.novat}}} / 100 * {{${F.rate}}}`),
      manualFormula(F.gross, `{{${F.novat}}} + {{${F.vat}}}`),
      field({ id: F.verified, name: "Проверено", type: "boolean" }),
      field({ id: F.safe, name: "Сейф", type: "relation" }),
    ],
  } as Entity;
}

function operationsConfig(withRate: boolean): DdsOperationsConfig {
  return {
    ...blankDdsOperations(),
    entityId: OPS,
    date: makeDdsRef([F.date]),
    movement: makeDdsRef([F.movement]),
    movementIncomeOption: "in",
    movementExpenseOption: "out",
    article: makeDdsRef([F.article]),
    wallet: makeDdsRef([F.wallet]),
    legalEntity: makeDdsRef([F.legal]),
    amountWithVat: makeDdsRef([F.gross]),
    amountWithoutVat: makeDdsRef([F.novat]),
    safe: makeDdsRef([F.safe]),
    vatRate: withRate ? makeDdsRef([F.rate]) : null,
  };
}

function operation(
  id: string,
  values: Record<string, string>,
): DdsOperationValues {
  return { id, values };
}

/** A catalog entity (юрлица, кошельки); a nested one links to its parent. */
function catalogEntity(
  id: string,
  name: string,
  fields: EntityField[],
  parentEntityId: string | null,
): Entity {
  return {
    ...operationsEntity(),
    id,
    name,
    namePlural: name,
    parentEntityId,
    fields,
  } as Entity;
}

function catalogRecord(
  id: string,
  values: Record<string, string>,
): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function money(values: Record<string, string>, fieldId: string): number {
  return toKopecks(values[fieldId]);
}

async function main() {
  const entity = operationsEntity();
  const ctx = getEntityValueContext([entity], "record-user");
  const draft: DdsTransferDraft = {
    date: "2026-12-04",
    amount: "5000",
    fromWalletId: W_A,
    toWalletId: W_B,
    fromSafeId: "",
    toSafeId: "",
    articleId: ART,
    name: "Перевод: А → Б",
  };

  // --- a new transfer with the VAT rate slot mapped: no VAT on either leg
  const withRate = ddsOperationFields(operationsConfig(true));
  const legs = buildTransferLegs({
    entity,
    ctx,
    fields: withRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(true),
    draft,
    stored: null,
    currentUserRecordId: "record-user",
  });
  assert(legs.expense[F.wallet] === W_A, "expense leg withdraws from wallet A");
  assert(legs.income[F.wallet] === W_B, "income leg arrives at wallet B");
  assert(
    legs.expense[F.legal] === LEGAL_X && legs.income[F.legal] === LEGAL_X,
    "a leg carries its wallet's legal entity",
  );
  assert(legs.expense[F.movement] === "out", "expense leg is an outflow");
  assert(legs.income[F.movement] === "in", "income leg is an inflow");
  assert(legs.expense[F.date] === "2026-12-04", "expense leg carries the date");
  assert(legs.income[F.date] === "2026-12-04", "income leg carries the date");
  assert(
    legs.expense[F.article] === ART,
    "expense leg has the transfer article",
  );
  assert(legs.expense[F.rate] === "0", "a transfer is made out with rate 0");
  for (const [leg, values] of [
    ["expense", legs.expense],
    ["income", legs.income],
  ] as const) {
    assert(money(values, F.gross) === 500000, `${leg}: gross is 5 000,00`);
    assert(money(values, F.novat) === 500000, `${leg}: net is 5 000,00`);
    assert(money(values, F.vat) === 0, `${leg}: VAT is 0`);
    assert(values[F.name] === draft.name, `${leg}: title`);
  }
  assert(
    legs.expense[F.safe] === undefined && legs.income[F.safe] === undefined,
    "a wallet that keeps no safes takes none",
  );

  // --- a wallet that keeps safes asks its leg for the safe the money sits in
  const withSafe = buildTransferLegs({
    entity,
    ctx,
    fields: withRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(true),
    draft: { ...draft, toSafeId: SAFE },
    stored: null,
    currentUserRecordId: "record-user",
  });
  assert(
    withSafe.income[F.safe] === SAFE && withSafe.expense[F.safe] === undefined,
    "the named safe lands on its own leg alone",
  );
  assert(
    buildTransferLegs({
      entity,
      ctx,
      fields: { ...withRate, safe: null },
      wallets: WALLETS,
      movementOptions: operationsConfig(true),
      draft: { ...draft, toSafeId: SAFE },
      stored: null,
      currentUserRecordId: "record-user",
    }).income[F.safe] === undefined,
    "without the safe slot no safe is written",
  );

  // --- wallets nested under legal entities: the form keeps a wallet only
  // next to its legal entity, so the next field edited must not drop it
  const legal = catalogEntity(
    LEGAL,
    "Юрлица",
    [field({ id: C.legalName, name: "Название", type: "text", locked: true })],
    null,
  );
  const walletsEntity = catalogEntity(
    WALLETS_ENTITY,
    "Кошельки",
    [
      field({ id: C.walletName, name: "Название", type: "text", locked: true }),
      field({
        id: C.parent,
        name: "Юрлицо",
        type: "relation",
        relationEntityId: LEGAL,
      }),
    ],
    LEGAL,
  );
  legal.records.push(catalogRecord(LEGAL_X, { [C.legalName]: "ЦИПК" }));
  for (const wallet of WALLETS) {
    walletsEntity.records.push(
      catalogRecord(wallet.id, {
        [C.walletName]: wallet.name,
        [C.parent]: LEGAL_X,
      }),
    );
  }
  const nested = buildTransferLegs({
    entity,
    ctx: getEntityValueContext([entity, legal, walletsEntity], "record-user"),
    fields: withRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(true),
    draft,
    stored: null,
    currentUserRecordId: "record-user",
  });
  assert(
    nested.expense[F.wallet] === W_A && nested.income[F.wallet] === W_B,
    "a nested wallet stays on both legs",
  );
  assert(
    nested.expense[F.legal] === LEGAL_X && nested.income[F.legal] === LEGAL_X,
    "a nested wallet brings its legal entity",
  );

  // --- without the rate slot the entity's own formulas apply (rate default 22)
  const noRate = ddsOperationFields(operationsConfig(false));
  const rated = buildTransferLegs({
    entity,
    ctx,
    fields: noRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(false),
    draft,
    stored: null,
    currentUserRecordId: "record-user",
  }).expense;
  assert(money(rated, F.rate) === 2200, "the rate default (22) stays");
  assert(money(rated, F.gross) === 500000, "gross stays the typed amount");
  assert(
    money(rated, F.novat) + money(rated, F.vat) === 500000,
    "net + VAT add up to the gross (4098,36 + 901,64)",
  );

  // --- changing a stored transfer keeps every field the dialog does not show
  const stored: DdsTransferRecord = {
    linkId: "link-1",
    expense: operation("record-exp", {
      [F.name]: "Прежнее название",
      [F.wallet]: W_A,
      [F.date]: "2026-12-01T00:00",
      [F.article]: ART,
      [F.movement]: "out",
      [F.rate]: "0",
      [F.gross]: "5000",
      [F.novat]: "5000",
      [F.vat]: "0",
      [F.verified]: "true",
    }),
    income: operation("record-inc", {
      [F.name]: "Прежнее название",
      [F.wallet]: W_B,
      [F.safe]: SAFE,
      [F.date]: "2026-12-01T00:00",
      [F.article]: ART,
      [F.movement]: "in",
      [F.rate]: "0",
      [F.gross]: "5000",
      [F.novat]: "5000",
      [F.vat]: "0",
    }),
  };
  const fromStored = transferDraftFromStored({
    record: stored,
    fields: withRate,
    nameFieldId: F.name,
  });
  assert(fromStored.date === "2026-12-01", "the draft reads the stored date");
  assert(fromStored.amount === "5000", "the draft reads the stored amount");
  assert(
    fromStored.fromWalletId === W_A && fromStored.toWalletId === W_B,
    "the draft reads the wallets",
  );
  assert(
    fromStored.fromSafeId === "" && fromStored.toSafeId === SAFE,
    "the draft reads the safes of both legs",
  );
  const edited = buildTransferLegs({
    entity,
    ctx,
    fields: withRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(true),
    draft: { ...fromStored, amount: "7000", name: "Новое название" },
    stored,
    currentUserRecordId: "record-user",
  });
  assert(
    edited.expense[F.verified] === "true",
    "a field outside the dialog survives the edit",
  );
  assert(
    edited.expense[F.name] === "Новое название",
    "the new title is stored",
  );
  assert(
    edited.expense[F.date] === "2026-12-01T00:00",
    "an untouched date keeps its stored form",
  );
  assert(
    edited.expense[F.wallet] === W_A && edited.income[F.wallet] === W_B,
    "an edited transfer keeps its wallets",
  );
  assert(money(edited.expense, F.gross) === 700000, "the new gross is stored");
  assert(money(edited.expense, F.novat) === 700000, "net follows the gross");
  assert(money(edited.income, F.gross) === 700000, "both legs change together");
  assert(edited.income[F.safe] === SAFE, "an untouched safe stays stored");
  const withoutSafe = buildTransferLegs({
    entity,
    ctx,
    fields: withRate,
    wallets: WALLETS,
    movementOptions: operationsConfig(true),
    draft: { ...fromStored, amount: "7000", toSafeId: "" },
    stored,
    currentUserRecordId: "record-user",
  });
  assert(
    !withoutSafe.income[F.safe],
    "a leg that no longer names a safe loses the stored one",
  );

  // --- draft checks
  assert(
    transferDraftIssue({ ...draft, toWalletId: W_A }, noSafes) === "wallets",
    "same wallet is rejected",
  );
  assert(
    transferDraftIssue(draft, keepsSafes) === "safe",
    "a wallet that keeps safes asks for the safe",
  );
  assert(
    transferDraftIssue({ ...draft, toSafeId: SAFE }, keepsSafes) === null,
    "the named safe passes",
  );
  assert(
    transferDraftIssue({ ...draft, amount: "0" }, keepsSafes) === "safe",
    "the safe is asked before the amount, as the form shows it",
  );
  assert(
    transferDraftIssue({ ...draft, amount: "0" }, noSafes) === "amount",
    "a zero amount is rejected",
  );
  assert(
    transferDraftIssue({ ...draft, amount: "0,01" }, noSafes) === null,
    "a kopeck is a fine amount",
  );
  assert(
    transferDraftIssue(draft, noSafes) === null,
    "a complete draft passes",
  );

  // --- split: the source amount cut in two, then re-cut by hand
  const source = operation("record-src", {
    [F.name]: "Исходная",
    [F.wallet]: W_A,
    [F.date]: "2026-11-21",
    [F.article]: "record-article-a",
    [F.movement]: "in",
    [F.rate]: "22",
    [F.gross]: "12200",
    [F.novat]: "10000",
    [F.vat]: "2200",
    [F.verified]: "true",
  });
  const nameFieldId = ddsNameFieldId(entity);
  assert(nameFieldId === F.name, "the title field is the record's own");
  const parts = initialSplitDraft({
    source,
    parts: [],
    fields: withRate,
    nameFieldId,
  });
  assert(parts.length === 2, "a split starts with two parts");
  assert(
    parts[0].amount === "6100,00" && parts[1].amount === "6100,00",
    "the halves are equal",
  );
  assert(
    parts[0].articleId === "record-article-a",
    "parts start from the source's article",
  );
  assert(
    splitDraftIssue(parts, "12200") === null,
    "the equal halves already add up",
  );

  parts[0].amount = "4880";
  assert(
    splitDraftIssue(parts, "12200") === "remainder",
    "a wrong total is reported",
  );
  parts[1].amount = "7320";
  parts[1].articleId = "record-article-b";
  parts[1].movement = "out";
  parts[1].name = "Вторая часть";
  assert(splitDraftIssue(parts, "12200") === null, "the re-cut parts add up");
  assert(splitDraftSum(parts) === 1220000, "the sum is in kopecks");

  const partValues = buildSplitParts({
    entity,
    ctx,
    fields: withRate,
    source: source.values,
    drafts: parts,
    nameFieldId,
  });
  assert(partValues.length === 2, "one value set per part");
  assert(
    money(partValues[0], F.gross) === 488000,
    "part 1 keeps its typed amount",
  );
  assert(
    money(partValues[0], F.novat) + money(partValues[0], F.vat) === 488000,
    "part 1: net + VAT follow the source's rate",
  );
  assert(
    money(partValues[0], F.rate) === 2200,
    "part 1 keeps the source's rate",
  );
  assert(
    partValues[1][F.article] === "record-article-b",
    "part 2 takes its own article",
  );
  assert(partValues[1][F.movement] === "out", "part 2 may be an outflow");
  assert(partValues[1][F.wallet] === W_A, "parts stay on the source's wallet");
  assert(
    partValues[1][F.date] === "2026-11-21",
    "parts keep the source's date",
  );
  assert(
    partValues[0][F.name] === "Исходная",
    "a part without a title of its own keeps the source's",
  );
  assert(
    partValues[1][F.name] === "Вторая часть",
    "a part takes the title it is given",
  );
  assert(
    partValues[1][F.verified] === "true",
    "parts inherit the rest of the source",
  );

  // --- an already split operation reopens with its parts
  const reopened = initialSplitDraft({
    source,
    parts: [
      operation("record-p1", partValues[0]),
      operation("record-p2", partValues[1]),
    ],
    fields: withRate,
    nameFieldId,
  });
  assert(
    reopened.length === 2 && reopened[0].amount === "4880",
    "stored parts reopen as they are",
  );
  assert(reopened[1].name === "Вторая часть", "…with their titles");

  // --- split checks
  assert(
    splitDraftIssue(parts.slice(0, 1), "12200") === "count",
    "one part is not a split",
  );
  assert(
    splitDraftIssue([{ ...parts[0], amount: "" }, parts[1]], "12200") ===
      "empty",
    "an empty amount is reported",
  );
  assert(
    splitDraftIssue([{ ...parts[0], articleId: "" }, parts[1]], "12200") ===
      "article",
    "a missing article is reported",
  );
  assert(
    ddsAmountField(withRate) === F.gross,
    "the dialogs edit the gross amount",
  );

  // --- even split in kopecks
  assert(
    splitKopecksEvenly(1000000, 3).join(",") === "333333,333333,333334",
    "the odd kopecks go to the last part",
  );
  assert(
    toKopecks("1 000,50") === 100050,
    "typed amounts parse with spaces and a comma",
  );
  assert(toKopecks("") === 0, "an empty amount is zero");

  console.log("linking.hop: ok");
}

void main();
