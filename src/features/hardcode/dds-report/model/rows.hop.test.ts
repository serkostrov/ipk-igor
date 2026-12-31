/**
 * Rows of the DDS report: the roll-up of the article tree, the totals
 * columns and the collapsed rows.
 * Run: npx --yes vite-node src/features/hardcode/dds-report/model/rows.hop.test.ts
 */
import {
  buildDdsReportColumns,
  type DdsReportColumn,
  type DdsReportPeriod,
} from "./periods";
import {
  buildDdsReportRows,
  ddsOperationSigns,
  visibleDdsReportRows,
  type DdsReportRow,
} from "./rows";
import type { DdsReportCatalogs, DdsReportData } from "./types";

function assert(
  condition: boolean,
  message = "assertion failed",
): asserts condition {
  if (!condition) throw new Error(message);
}

function approx(actual: number | null, expected: number, message: string) {
  assert(
    actual != null && Math.abs(actual - expected) < 0.005,
    `${message}: expected ${expected}, got ${String(actual)}`,
  );
}

const PERIODS: DdsReportPeriod[] = [
  {
    key: "m-2026-11",
    from: "2026-11-01",
    to: "2026-11-30",
    label: "Ноя 2026",
    groupLabel: null,
  },
  {
    key: "m-2026-12",
    from: "2026-12-01",
    to: "2026-12-31",
    label: "Дек 2026",
    groupLabel: "Итого 2026",
  },
  {
    key: "m-2027-01",
    from: "2027-01-01",
    to: "2027-01-31",
    label: "Янв 2027",
    groupLabel: null,
  },
];

/** The months as the server numbers them. */
const NOVEMBER = 0;
const DECEMBER = 1;
const JANUARY = 2;

const COLUMNS: DdsReportColumn[] = buildDdsReportColumns(PERIODS, false);

/** Column positions: two months, their total, then January. */
const NOV = 0;
const DEC = 1;
const TOTAL = 2;
const JAN = 3;

const ARTICLE = {
  root: "a-root",
  child: "a-child",
  leaf: "a-leaf",
  expense: "a-expense",
  transfer: "a-transfer",
};

const CATALOGS: DdsReportCatalogs = {
  wallets: [],
  legalEntities: [],
  activities: [
    { id: "act-op", name: "Операционная", isTechnical: false },
    { id: "act-tech", name: "Техническая операция", isTechnical: true },
  ],
  articles: [
    {
      id: ARTICLE.root,
      name: "Доходы",
      parentId: null,
      activityId: "act-op",
      movements: ["in"],
      sort: null,
      isTransfer: false,
    },
    {
      id: ARTICLE.child,
      name: "Клиенты",
      parentId: ARTICLE.root,
      activityId: "act-op",
      movements: ["in"],
      sort: null,
      isTransfer: false,
    },
    {
      id: ARTICLE.leaf,
      name: "Постоянные клиенты",
      parentId: ARTICLE.child,
      activityId: "act-op",
      movements: ["in"],
      sort: null,
      isTransfer: false,
    },
    {
      id: ARTICLE.expense,
      name: "Аренда",
      parentId: null,
      activityId: "act-op",
      movements: ["out"],
      sort: null,
      isTransfer: false,
    },
    {
      id: ARTICLE.transfer,
      name: "Перевод между счетами",
      parentId: null,
      activityId: "act-tech",
      movements: ["in", "out"],
      sort: null,
      isTransfer: true,
    },
  ],
};

/** Three months of one wallet; December only moves money between own accounts. */
const REPORT: DdsReportData = {
  periodCount: 3,
  wallets: [
    {
      id: "w-1",
      name: "ВТБ",
      legalEntityId: null,
      legalEntityName: null,
      parts: {
        main: {
          opening: [100, 130, 130],
          income: [50, 0, 10],
          expense: [20, 0, 0],
          closing: [130, 130, 140],
          ids: [["o1", "o2", "o3"], [], ["o5"]],
        },
        deposit: {
          opening: [70, 90, 90],
          income: [0, 20, 0],
          expense: [0, 0, 0],
          closing: [70, 90, 90],
          ids: [[], ["o8"], []],
        },
        overdraft: {
          opening: [10, 15, 15],
          income: [5, 0, 0],
          expense: [0, 0, 0],
          closing: [15, 15, 15],
          ids: [["o9"], [], []],
        },
        factoring: {
          opening: [20, 20, 20],
          income: [0, 0, 0],
          expense: [5, 0, 0],
          closing: [15, 20, 20],
          ids: [[], [], ["o10"]],
        },
      },
      // Two safes of the wallet; the rest of р/с lies in neither.
      safes: [
        {
          id: "safe-a",
          name: "Сейф А",
          opening: [60, 80, 80],
          closing: [80, 80, 80],
          ids: [["o1"], [], []],
        },
        {
          id: "safe-b",
          name: "Сейф Б",
          opening: [30, 50, 50],
          closing: [40, 50, 50],
          ids: [[], ["o6"], []],
        },
      ],
      looseSafeIds: [[], ["o7"], []],
      ids: [["o1", "o2", "o3"], [], ["o5"]],
    },
  ],
  articles: [
    {
      articleId: ARTICLE.root,
      movement: "Поступление",
      idx: NOVEMBER,
      amount: 100,
      ids: ["o1"],
    },
    {
      articleId: ARTICLE.leaf,
      movement: "Поступление",
      idx: NOVEMBER,
      amount: 30,
      ids: ["o2"],
    },
    {
      articleId: ARTICLE.leaf,
      movement: "Поступление",
      idx: JANUARY,
      amount: 10,
      ids: ["o5"],
    },
    {
      articleId: ARTICLE.expense,
      movement: "Выбытие",
      idx: NOVEMBER,
      amount: 20,
      ids: ["o3"],
    },
    {
      articleId: ARTICLE.transfer,
      movement: "Поступление",
      idx: DECEMBER,
      amount: 500,
      ids: ["o4-in"],
    },
    {
      articleId: ARTICLE.transfer,
      movement: "Выбытие",
      idx: DECEMBER,
      amount: 500,
      ids: ["o4-out"],
    },
  ],
  transfers: [{ idx: DECEMBER, amount: 0, ids: ["o4-in", "o4-out"] }],
  metrics: {
    income: [150, 500, 10],
    expense: [520, 500, 0],
    incomeIds: [["o1", "o2"], ["o4-in"], ["o5"]],
    expenseIds: [["o3"], ["o4-out"], []],
  },
  vat: { receiptArticleId: "vat:receipt", outflowArticleId: "vat:outflow" },
  refundIds: [],
};

const ALL_ROWS = buildDdsReportRows({
  report: REPORT,
  catalogs: CATALOGS,
  columns: COLUMNS,
  scale: "month",
  movementOptions: { income: "in", expense: "out" },
});

function row(key: string): DdsReportRow {
  const found = ALL_ROWS.find((item) => item.key === key);
  assert(found != null, `no row "${key}"`);
  return found;
}

// --- the tree rolls up; operations posted on a parent get a line of their own
const root = row(`art:${ARTICLE.root}:Поступление`);
approx(root.values[NOV], 130, "the root = its own operations + its children");
approx(root.values[TOTAL], 130, "the totals column sums the months");
approx(root.values[JAN], 10, "the child's operation of January");
approx(
  row(`art:${ARTICLE.root}:Поступление:own`).values[NOV],
  100,
  "operations posted on the parent itself",
);
approx(
  row(`art:${ARTICLE.child}:Поступление`).values[JAN],
  10,
  "the middle level",
);
approx(row(`art:${ARTICLE.leaf}:Поступление`).values[NOV], 30, "the leaf");
assert(
  row(`art:${ARTICLE.child}:Поступление`).recordIds[NOV]?.length === 1,
  "a parent keeps the ids of the operations of its children",
);

// --- expenses stand negative, as they leave the wallet
const expense = row(`art:${ARTICLE.expense}:Выбытие`);
approx(expense.values[NOV], -20, "an expense is negative");
approx(expense.values[TOTAL], -20, "…in the totals column too");
assert(expense.values[DEC] === null, "a month without operations stays empty");
assert(expense.recordIds[DEC] === null, "…with nothing to open behind it");

// --- balances: a totals column is the balance at the ends of its group
const opening = row("bal:opening:w-1:main");
assert(
  opening.values.length === 4 &&
    opening.values.every(
      (value, index) => value === [100, 130, 100, 130][index],
    ),
  `the openings [period, period, total, period]: ${JSON.stringify(opening.values)}`,
);
const closing = row("bal:closing:w-1:main");
assert(
  closing.values.every((value, index) => value === [130, 130, 130, 140][index]),
  `the closings: ${JSON.stringify(closing.values)}`,
);
// The wallet row is the statement: р/с + used credit; the deposit stands
// beside it as its own line and stays out of the row.
assert(
  row("bal:opening:w-1").values.every(
    (value, index) => value === [130, 165, 130, 165][index],
  ),
  `the wallet row: ${JSON.stringify(row("bal:opening:w-1").values)}`,
);
assert(
  row("bal:closing:w-1").values.every(
    (value, index) => value === [160, 165, 165, 175][index],
  ),
  `the wallet row on end: ${JSON.stringify(row("bal:closing:w-1").values)}`,
);
assert(
  row("bal:opening:w-1:deposit").values[NOV] === 70,
  "the deposit keeps its own line",
);
assert(
  row("bal:opening").values[NOV] === 130,
  "the caption sums wallets over р/с + credit, no deposit",
);

// --- the safes break the settlement account down, «Без сейфа» closes the gap
const SAFE_A_OPENING = [60, 80, 60, 80];
const SAFE_A_CLOSING = [80, 80, 80, 80];
const LOOSE = [10, 0, 0, 10];
assert(
  row("bal:opening:w-1:safe:safe-a").values.every(
    (value, index) => value === SAFE_A_OPENING[index],
  ),
  `the first safe: ${JSON.stringify(row("bal:opening:w-1:safe:safe-a").values)}`,
);
assert(
  row("bal:closing:w-1:safe:safe-a").values.every(
    (value, index) => value === SAFE_A_CLOSING[index],
  ),
  "the first safe on end",
);
const loose = row("bal:closing:w-1:safe:loose");
assert(
  loose.values.every((value, index) => value === LOOSE[index]),
  `the money outside the safes: ${JSON.stringify(loose.values)}`,
);
assert(loose.recordIds[DEC]?.length === 1, "…with its own operations behind");
for (const metric of ["opening", "closing"] as const) {
  const sum = [0, 1, 2, 3].map(
    (index) =>
      row(`bal:${metric}:w-1:safe:safe-a`).values[index]! +
      row(`bal:${metric}:w-1:safe:safe-b`).values[index]! +
      row(`bal:${metric}:w-1:safe:loose`).values[index]!,
  );
  assert(
    sum.every(
      (value, index) => value === row(`bal:${metric}:w-1:main`).values[index],
    ),
    `the safes add up to р/с (${metric})`,
  );
}
assert(
  ALL_ROWS.filter((item) => item.key.startsWith("bal:opening:w-1:safe:"))
    .length === 3,
  "two safes and the money outside them",
);

// --- the technical activity has no block; its months show no total
assert(
  !ALL_ROWS.some((item) => item.label === "Техническая операция деятельность"),
  "no block for the technical activity",
);
const grand = row("grand");
approx(grand.values[NOV], 110, "Итого за период = receipts − expenses");
assert(grand.values[DEC] === null, "a month of technical operations only");
approx(grand.values[TOTAL], 110, "the totals column skips the empty month");

// --- the money metrics count the technical operations too
approx(row("metric:income").values[TOTAL], 650, "Доходы");
approx(row("metric:expense").values[TOTAL], -1020, "Расходы, negative");
const net = row("metric:net");
approx(net.values[NOV], -370, "Чистый поток");
assert(net.values[DEC] === 0, "a zero flow of a month that had operations");
assert(
  row("metric:expense").recordIds[JAN]?.length === 0,
  "nothing spent — nothing to open",
);

// --- the reconciliation shows its zero where transfers took place
const reconciliation = row("metric:transfers");
assert(reconciliation.values[NOV] === null, "no transfers — no figure");
assert(reconciliation.values[DEC] === 0, "both sides seen — a zero to check");
assert(reconciliation.recordIds[DEC]?.length === 2, "…that opens both legs");

// --- without VAT operations there is nothing to refer to
assert(
  !ALL_ROWS.some((item) => item.key === "art:vat:receipt:Поступление"),
  "no VAT row in the blocks",
);
assert(
  row("ref:payable").values.every((value) => value === null),
  "no VAT — no payable",
);

// --- collapsed rows take their nested rows away
const defaultRows = visibleDdsReportRows(ALL_ROWS, (item) => item.collapsed);
assert(
  defaultRows.some((item) => item.key === "bal:opening:w-1"),
  "the wallet stays",
);
assert(
  !defaultRows.some((item) => item.key === "bal:opening:w-1:main"),
  "…and hides its parts",
);
assert(
  !defaultRows.some((item) => item.key.includes(":safe:")),
  "…and its safes",
);
assert(
  defaultRows.some((item) => item.key === `art:${ARTICLE.root}:Поступление`),
  "the root article stays",
);
assert(
  !defaultRows.some((item) => item.key === `art:${ARTICLE.child}:Поступление`),
  "…and hides the levels under it",
);
const openedWallet = visibleDdsReportRows(
  ALL_ROWS,
  (item) => item.collapsed && item.key !== "bal:opening:w-1",
);
assert(
  openedWallet.some((item) => item.key === "bal:opening:w-1:main"),
  "an opened wallet shows its parts",
);
assert(
  !openedWallet.some((item) => item.key === `art:${ARTICLE.leaf}:Поступление`),
  "the articles stay collapsed",
);
const allOpen = visibleDdsReportRows(ALL_ROWS, () => false);
assert(allOpen.length === ALL_ROWS.length, "nothing collapsed — every row");

// --- the article rows follow «Сортировка»: smaller first, by name inside,
// --- the articles without a value last
{
  const sortCatalogs: DdsReportCatalogs = {
    ...CATALOGS,
    activities: [{ id: "act-op", name: "Операционная", isTechnical: false }],
    articles: [
      {
        id: "s-beta",
        name: "Бета",
        parentId: null,
        activityId: "act-op",
        movements: ["in"],
        sort: 2,
        isTransfer: false,
      },
      {
        id: "s-alpha",
        name: "Альфа",
        parentId: null,
        activityId: "act-op",
        movements: ["in"],
        sort: 1,
        isTransfer: false,
      },
      {
        id: "s-mu",
        name: "Мю",
        parentId: null,
        activityId: "act-op",
        movements: ["in"],
        sort: 1,
        isTransfer: false,
      },
      {
        id: "s-zeta",
        name: "Зета",
        parentId: null,
        activityId: "act-op",
        movements: ["in"],
        sort: null,
        isTransfer: false,
      },
    ],
  };
  const sortRows = buildDdsReportRows({
    report: { ...REPORT, articles: [] },
    catalogs: sortCatalogs,
    columns: COLUMNS,
    scale: "month",
    movementOptions: { income: "in", expense: "out" },
  });
  const order = ["s-alpha", "s-mu", "s-beta", "s-zeta"].map((id) =>
    sortRows.findIndex((item) => item.key === `art:${id}:Поступление`),
  );
  assert(
    order.every((index) => index >= 0),
    `every sorted article row exists: ${JSON.stringify(order)}`,
  );
  assert(
    order.every(
      (index, position) => position === 0 || index > order[position - 1]!,
    ),
    `articles go by «Сортировка», name inside, no value last: ${JSON.stringify(order)}`,
  );
}

// --- SCRUM-124: synthetic VAT rows belong to Operating activity, never «Прочая деятельность»
{
  const vatRows = buildDdsReportRows({
    report: {
      ...REPORT,
      articles: [
        ...REPORT.articles,
        {
          articleId: "vat:receipt",
          movement: "Поступление",
          idx: NOV,
          amount: 22,
          ids: ["o-vat-in"],
        },
        {
          articleId: "vat:outflow",
          movement: "Выбытие",
          idx: NOV,
          amount: 11,
          ids: ["o-vat-out"],
        },
      ],
    },
    catalogs: CATALOGS,
    columns: COLUMNS,
    scale: "month",
    movementOptions: { income: "in", expense: "out" },
  });
  assert(
    !vatRows.some((item) => item.label === "Прочая деятельность"),
    "«Прочая деятельность» block must never appear",
  );
  const opIdx = vatRows.findIndex(
    (item) => item.key === "act:Операционная деятельность",
  );
  const invIdx = vatRows.findIndex(
    (item) => item.key === "act:Инвестиционная деятельность",
  );
  const vatInIdx = vatRows.findIndex(
    (item) => item.key === "art:vat:receipt:Поступление",
  );
  const vatOutIdx = vatRows.findIndex(
    (item) => item.key === "art:vat:outflow:Выбытие",
  );
  assert(
    opIdx >= 0 && vatInIdx > opIdx && vatOutIdx > opIdx,
    "VAT rows are placed inside Operating activity",
  );
  assert(
    invIdx < 0 || (vatInIdx < invIdx && vatOutIdx < invIdx),
    "VAT rows stay before next activity block",
  );
}

const signs = ddsOperationSigns(
  {
    metrics: {
      income: [500],
      expense: [10000, 2000],
      incomeIds: [["income"]],
      expenseIds: [["software"], ["refund", "expense"]],
    },
    refundIds: ["refund"],
  },
  ["income", "expense", "software", "refund", "unknown"],
);
assert(signs.get("income") === 1, "ordinary income stays positive");
assert(signs.get("expense") === -1, "ordinary expense stays negative");
assert(signs.get("software") === -1, "software expense is negative");
assert(signs.get("refund") === 1, "income reducing expenses stays positive");
assert(!signs.has("unknown"), "leave unclassified labels unchanged");
approx(
  10000 * signs.get("software")! + 1000 * signs.get("refund")!,
  -9000,
  "software expense and refund match the annual total",
);

console.log("rows.hop.test.ts: ok");
