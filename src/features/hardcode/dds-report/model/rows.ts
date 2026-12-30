import { WALLET_PARTS } from "../../dds/wallet-parts";
import {
  partDisplayLabel,
  WALLET_ROW_PARTS,
} from "../../dds/wallet-summary/balance-engine";
import { ddsReportScaleNoun, type DdsReportColumn } from "./periods";
import type {
  DdsReportArticle,
  DdsReportCatalogs,
  DdsReportData,
  DdsReportMovement,
  DdsReportScale,
  DdsReportWallet,
} from "./types";

/** Operations posted without an article. */
const NO_ARTICLE = "no-article";
/**
 * The built-in rows the server posts the separated VAT to when no article of
 * kind «НДС» is mapped.
 */
const VAT_RECEIPT = "vat:receipt";
const VAT_OUTFLOW = "vat:outflow";

const MOVEMENTS: readonly DdsReportMovement[] = ["Поступление", "Выбытие"];

/** The share of р/с that lies in no safe of the wallet. */
const LOOSE_SAFE_LABEL = "Без сейфа";
/** Less than a kopeck is rounding, not money. */
const EPSILON = 0.005;

const SECTION_LABELS: Record<DdsReportMovement, string> = {
  Поступление: "Приходы",
  Выбытие: "Расходы",
};

export type DdsReportRowTone =
  | "opening"
  | "closing"
  | "activity"
  | "income"
  | "expense"
  | "total"
  | "metric"
  | "reference"
  | "article";

export type DdsReportRow = {
  key: string;
  label: string;
  depth: number;
  tone: DdsReportRowTone;
  strong: boolean;
  /** Has nested rows; `collapsed` is the initial state. */
  expandable: boolean;
  collapsed: boolean;
  /** Amount per column; `null` — nothing behind the figure. */
  values: (number | null)[];
  /** The operations behind every cell. */
  recordIds: (string[] | null)[];
  /**
   * Balances show their zero; turnover rows stay empty where nothing
   * happened, but show the zero of a period that has operations.
   */
  showZero: boolean;
  /** Whether the row is a balance, and of which end of a period. */
  balance: "opening" | "closing" | null;
};

/** Turnover of one article in one direction, per period. */
type Direction = {
  amounts: (number | null)[];
  ids: (string[] | null)[];
};

type Turnover = Record<DdsReportMovement, Direction>;

type ArticleNode = {
  id: string;
  name: string;
  activityId: string | null;
  /** Options of the article «Тип движения». */
  movements: string[];
  /** The article's «Сортировка» value; null — the article names none. */
  sort: number | null;
  children: ArticleNode[];
};

export type DdsReportMovementOptions = {
  income: string | null;
  expense: string | null;
};

type RowOptions = {
  strong?: boolean;
  sign?: 1 | -1;
  expandable?: boolean;
  collapsed?: boolean;
  showZero?: boolean;
  balance?: "opening" | "closing";
};

function emptyDirection(count: number): Direction {
  return {
    amounts: Array.from({ length: count }, () => null),
    ids: Array.from({ length: count }, () => null),
  };
}

function emptyTurnover(count: number): Turnover {
  return {
    Поступление: emptyDirection(count),
    Выбытие: emptyDirection(count),
  };
}

/** Adds `source` into `target` (both per period). */
function addInto(target: Turnover, source: Turnover | undefined): void {
  if (!source) return;
  for (const movement of MOVEMENTS) {
    const into = target[movement];
    const from = source[movement];
    for (let index = 0; index < into.amounts.length; index += 1) {
      const amount = from.amounts[index];
      const ids = from.ids[index];
      if (amount == null || ids == null) continue;
      into.amounts[index] = (into.amounts[index] ?? 0) + amount;
      const merged = new Set(into.ids[index] ?? []);
      for (const id of ids) merged.add(id);
      into.ids[index] = [...merged];
    }
  }
}

function sumOf(turnovers: readonly Turnover[]): Turnover {
  const total = emptyTurnover(turnovers[0]?.Поступление.amounts.length ?? 0);
  for (const turnover of turnovers) addInto(total, turnover);
  return total;
}

/** Sums directions of one movement; a cell is empty when all of them are. */
function sumDirections(directions: readonly Direction[]): Direction {
  const total = emptyDirection(directions[0]?.amounts.length ?? 0);
  for (const direction of directions) {
    for (let index = 0; index < total.amounts.length; index += 1) {
      const amount = direction.amounts[index];
      const ids = direction.ids[index];
      if (amount == null || ids == null) continue;
      total.amounts[index] = (total.amounts[index] ?? 0) + amount;
      const merged = new Set(total.ids[index] ?? []);
      for (const id of ids) merged.add(id);
      total.ids[index] = [...merged];
    }
  }
  return total;
}

/** Receipts minus expenses of each period, the operations of both behind. */
function netOf(receipts: Direction, expenses: Direction): Direction {
  const net = emptyDirection(receipts.amounts.length);
  for (let index = 0; index < net.amounts.length; index += 1) {
    const income = receipts.amounts[index];
    const expense = expenses.amounts[index];
    if (income == null && expense == null) continue;
    net.amounts[index] = (income ?? 0) - (expense ?? 0);
    net.ids[index] = [
      ...new Set([
        ...(receipts.ids[index] ?? []),
        ...(expenses.ids[index] ?? []),
      ]),
    ];
  }
  return net;
}

function directionOf(
  amounts: readonly (number | null)[] | null | undefined,
  ids: readonly (string[] | null)[] | null | undefined,
  count: number,
): Direction {
  return {
    amounts: amounts ? [...amounts] : emptyDirection(count).amounts,
    ids: ids ? [...ids] : emptyDirection(count).ids,
  };
}

function hasAmounts(direction: Direction): boolean {
  return direction.amounts.some((amount) => amount != null);
}

/**
 * What one cell of a row shows for a direction. A totals column sums its
 * periods; for a balance it is the balance of the end of the group the
 * column closes — a sum of balances would mean nothing.
 */
function cellOf(
  direction: Direction,
  column: DdsReportColumn,
  sign: 1 | -1,
  balance: "opening" | "closing" | null,
): { value: number | null; ids: string[] | null } {
  const indexes = column.kind === "period" ? [column.index] : column.indexes;
  const counted = balance
    ? [balance === "opening" ? indexes[0] : indexes[indexes.length - 1]]
    : indexes;
  let value: number | null = null;
  let ids: string[] | null = null;
  for (const index of indexes) {
    const cellIds = direction.ids[index];
    if (cellIds) {
      ids = ids ? [...new Set([...ids, ...cellIds])] : [...cellIds];
    }
  }
  for (const index of counted) {
    const amount = direction.amounts[index];
    if (amount == null) continue;
    value = (value ?? 0) + amount;
  }
  return { value: value == null ? null : sign * value, ids };
}

const ACTIVITY_CHILD_TONES: ReadonlySet<DdsReportRowTone> = new Set([
  "income",
  "expense",
  "article",
]);

/** The rows that are not under a collapsed one. */
export function visibleDdsReportRows(
  rows: readonly DdsReportRow[],
  isCollapsed: (row: DdsReportRow) => boolean,
): DdsReportRow[] {
  const visible: DdsReportRow[] = [];
  // Depth from which the rows are hidden; null when nothing is collapsed.
  let hiddenFrom: number | null = null;
  // Activity headers share depth 0 with their «Поступления» / «Расходы» sections,
  // so collapsing an activity hides its child sections and articles explicitly.
  let activityCollapsed = false;
  for (const row of rows) {
    if (activityCollapsed) {
      if (ACTIVITY_CHILD_TONES.has(row.tone)) continue;
      activityCollapsed = false;
    }
    if (hiddenFrom != null && row.depth >= hiddenFrom) continue;
    visible.push(row);
    if (row.tone === "activity" && row.expandable && isCollapsed(row)) {
      activityCollapsed = true;
      hiddenFrom = null;
    } else {
      hiddenFrom = row.expandable && isCollapsed(row) ? row.depth + 1 : null;
    }
  }
  return visible;
}

function byName(left: { name: string }, right: { name: string }): number {
  return left.name.localeCompare(right.name, "ru");
}

/**
 * Siblings by the article's «Сортировка» value — smaller first; the articles
 * without a value follow the sorted ones, by name inside both groups.
 */
function bySort(
  left: { name: string; sort: number | null },
  right: { name: string; sort: number | null },
): number {
  if (left.sort != null && right.sort != null) {
    return left.sort !== right.sort
      ? left.sort - right.sort
      : byName(left, right);
  }
  if (left.sort != null) return -1;
  if (right.sort != null) return 1;
  return byName(left, right);
}

/** The article catalog as a tree, siblings by «Сортировка» then by name. */
function buildArticleTree(
  articles: readonly DdsReportArticle[],
): ArticleNode[] {
  const nodes = new Map<string, ArticleNode>();
  const parentOf = new Map<string, string | null>();
  for (const article of articles) {
    nodes.set(article.id, {
      id: article.id,
      name: article.name,
      activityId: article.activityId,
      movements: article.movements,
      sort: article.sort,
      children: [],
    });
    parentOf.set(article.id, article.parentId);
  }
  const roots: ArticleNode[] = [];
  for (const node of nodes.values()) {
    const parent = parentOf.get(node.id);
    const parentNode = parent ? nodes.get(parent) : undefined;
    if (parentNode) parentNode.children.push(node);
    else roots.push(node);
  }
  roots.sort(bySort);
  for (const node of nodes.values()) node.children.sort(bySort);
  return roots;
}

/**
 * Rows of the DDS report, top to bottom: balances on start, the activities
 * with their receipts and expenses, the total, balances on end, the money
 * metrics and the VAT reference. Every figure keeps the operations behind it.
 */
export function buildDdsReportRows(input: {
  report: DdsReportData;
  catalogs: DdsReportCatalogs;
  columns: DdsReportColumn[];
  scale: DdsReportScale;
  /** Option ids of the operation «Тип движения»: place articles without data. */
  movementOptions: DdsReportMovementOptions;
}): DdsReportRow[] {
  const { report, catalogs, columns, scale, movementOptions } = input;
  const count = report.periodCount;

  // Turnover of every article on its own.
  const own = new Map<string, Turnover>();
  for (const posting of report.articles) {
    let turnover = own.get(posting.articleId);
    if (!turnover) {
      turnover = emptyTurnover(count);
      own.set(posting.articleId, turnover);
    }
    const direction = turnover[posting.movement];
    direction.amounts[posting.idx] = posting.amount;
    direction.ids[posting.idx] = posting.ids;
  }

  // Built-in VAT rows («Поступление НДС» / «Выбытие НДС») and any unmapped
  // roots belong in Operating activity — never in a separate «Прочая деятельность» block.
  const nonTechnicalActivities = catalogs.activities.filter(
    (activity) => !activity.isTechnical,
  );
  const operatingActivity =
    nonTechnicalActivities.find((activity) =>
      activity.name.trim().toLowerCase().includes("операцион"),
    ) ??
    nonTechnicalActivities[0] ??
    null;
  const operatingActivityId = operatingActivity?.id ?? null;

  // The rows the server sums up without an article of the catalog behind.
  const roots = buildArticleTree(catalogs.articles);
  const extra = (id: string, name: string): ArticleNode => ({
    id,
    name,
    activityId: operatingActivityId,
    movements: [],
    sort: null,
    children: [],
  });
  if (report.vat.receiptArticleId === VAT_RECEIPT && own.has(VAT_RECEIPT)) {
    roots.push(extra(VAT_RECEIPT, "Поступление НДС"));
  }
  if (report.vat.outflowArticleId === VAT_OUTFLOW && own.has(VAT_OUTFLOW)) {
    roots.push(extra(VAT_OUTFLOW, "Выбытие НДС"));
  }
  if (own.has(NO_ARTICLE)) {
    roots.push(extra(NO_ARTICLE, "Без статьи"));
  }

  // Turnover of an article together with all its children.
  const subtrees = new Map<string, Turnover>();
  function turnoverOf(node: ArticleNode): Turnover {
    const cached = subtrees.get(node.id);
    if (cached) return cached;
    const total = emptyTurnover(count);
    addInto(total, own.get(node.id));
    for (const child of node.children) addInto(total, turnoverOf(child));
    subtrees.set(node.id, total);
    return total;
  }

  function row(
    key: string,
    label: string,
    depth: number,
    direction: Direction,
    tone: DdsReportRowTone,
    options: RowOptions = {},
  ): DdsReportRow {
    const sign = options.sign ?? 1;
    const cells = columns.map((column) =>
      cellOf(direction, column, sign, options.balance ?? null),
    );
    return {
      key,
      label,
      depth,
      tone,
      strong: options.strong ?? false,
      expandable: options.expandable ?? false,
      collapsed: options.collapsed ?? false,
      values: cells.map((cell) => cell.value),
      recordIds: cells.map((cell) => cell.ids),
      showZero: options.showZero ?? false,
      balance: options.balance ?? null,
    };
  }

  // ------------------------------------------------------------------ articles
  const activityName = new Map(
    catalogs.activities.map((activity) => [activity.id, activity.name]),
  );
  /** Whether an article takes part in a section: by data, else by catalog. */
  const placed = (node: ArticleNode, movement: DdsReportMovement) => {
    const option =
      movement === "Поступление"
        ? movementOptions.income
        : movementOptions.expense;
    return (
      hasAmounts(turnoverOf(node)[movement]) ||
      (option != null && node.movements.includes(option))
    );
  };

  /** Article rows of one direction under `node`, the node itself first. */
  function articleRows(
    node: ArticleNode,
    movement: DdsReportMovement,
    depth: number,
    out: DdsReportRow[],
  ): void {
    // Expenses stand negative, as they leave the wallet.
    const sign: 1 | -1 = movement === "Выбытие" ? -1 : 1;
    const ownDirection = own.get(node.id)?.[movement];
    const residual =
      node.children.length > 0 &&
      ownDirection != null &&
      hasAmounts(ownDirection);
    out.push(
      row(
        `art:${node.id}:${movement}`,
        node.name,
        depth,
        turnoverOf(node)[movement],
        "article",
        {
          sign,
          expandable: node.children.length > 0 || residual,
          collapsed: true,
        },
      ),
    );
    // Operations posted on a parent that has children of its own.
    if (ownDirection && residual) {
      out.push(
        row(
          `art:${node.id}:${movement}:own`,
          "— без детализации",
          depth + 1,
          ownDirection,
          "article",
          {
            sign,
          },
        ),
      );
    }
    for (const child of node.children) {
      if (!placed(child, movement)) continue;
      articleRows(child, movement, depth + 1, out);
    }
  }

  // A technical activity gets no block of its own.
  // Any roots without a known activity fold into Operating activity so
  // «Прочая деятельность» never appears as a separate section.
  const unmappedRoots = roots.filter(
    (node) => node.activityId == null || !activityName.has(node.activityId),
  );
  const blocks: { label: string; roots: ArticleNode[] }[] = [];
  for (const activity of catalogs.activities) {
    if (activity.isTechnical) continue;
    const blockRoots = roots.filter((node) => node.activityId === activity.id);
    if (activity.id === operatingActivityId && unmappedRoots.length > 0) {
      blockRoots.push(...unmappedRoots);
    }
    if (blockRoots.length > 0) {
      const name = activity.name.trim();
      blocks.push({
        label: name.endsWith("деятельность") ? name : `${name} деятельность`,
        roots: blockRoots,
      });
    }
  }
  if (blocks.length === 0 && unmappedRoots.length > 0) {
    blocks.push({ label: "Операционная деятельность", roots: unmappedRoots });
  }

  const rows: DdsReportRow[] = [];
  const grand = emptyTurnover(count);

  rows.push(...balanceBlock("opening"));

  for (const block of blocks) {
    const blockTurnover = sumOf(block.roots.map(turnoverOf));
    addInto(grand, blockTurnover);
    rows.push(
      row(
        `act:${block.label}`,
        block.label,
        0,
        netOf(blockTurnover.Поступление, blockTurnover.Выбытие),
        "activity",
        {
          strong: true,
          expandable: true,
        },
      ),
    );
    for (const movement of MOVEMENTS) {
      const sectionRoots = block.roots.filter((node) => placed(node, movement));
      if (sectionRoots.length === 0) continue;
      rows.push(
        row(
          `sec:${block.label}:${movement}`,
          SECTION_LABELS[movement],
          0,
          sumOf(sectionRoots.map(turnoverOf))[movement],
          movement === "Поступление" ? "income" : "expense",
          {
            strong: true,
            expandable: true,
            sign: movement === "Выбытие" ? -1 : 1,
          },
        ),
      );
      for (const node of sectionRoots) articleRows(node, movement, 1, rows);
    }
  }

  rows.push(
    row(
      "grand",
      "Итого за период",
      0,
      netOf(grand.Поступление, grand.Выбытие),
      "total",
      {
        strong: true,
      },
    ),
  );

  rows.push(...balanceBlock("closing"));

  // ------------------------------------------------------------------ metrics
  const metrics = report.metrics;
  rows.push(
    row(
      "metric:income",
      "Доходы",
      0,
      directionOf(metrics.income, metrics.incomeIds, count),
      "metric",
    ),
    row(
      "metric:expense",
      "Расходы",
      0,
      directionOf(metrics.expense, metrics.expenseIds, count),
      "metric",
      {
        sign: -1,
      },
    ),
    row(
      "metric:net",
      "Чистый поток",
      0,
      netOf(
        directionOf(metrics.income, metrics.incomeIds, count),
        directionOf(metrics.expense, metrics.expenseIds, count),
      ),
      "metric",
      { strong: true },
    ),
  );

  // Internal transfers: only the periods that have them carry a figure.
  const transferAmounts: (number | null)[] = Array.from(
    { length: count },
    () => null,
  );
  const transferIds: (string[] | null)[] = Array.from(
    { length: count },
    () => null,
  );
  for (const transfer of report.transfers) {
    transferAmounts[transfer.idx] = transfer.amount;
    transferIds[transfer.idx] = transfer.ids;
  }
  rows.push(
    row(
      "metric:transfers",
      "Сверка внутренних переводов",
      0,
      directionOf(transferAmounts, transferIds, count),
      "metric",
      { strong: true },
    ),
  );

  // ----------------------------------------------------------- VAT reference
  const receipt = own.get(report.vat.receiptArticleId)?.Поступление;
  const outflow = own.get(report.vat.outflowArticleId)?.Выбытие;
  const receiptDirection = directionOf(receipt?.amounts, receipt?.ids, count);
  const outflowDirection = directionOf(outflow?.amounts, outflow?.ids, count);
  rows.push(
    row("ref", "Справочно", 0, emptyDirection(count), "reference", {
      strong: true,
    }),
    row("ref:receipt", "Поступление НДС", 1, receiptDirection, "reference"),
    row("ref:outflow", "Выбытие НДС", 1, outflowDirection, "reference"),
    row(
      "ref:payable",
      "Плановый расчет НДС к уплате",
      1,
      netOf(receiptDirection, outflowDirection),
      "reference",
      { strong: true },
    ),
  );

  return rows;

  /** Balances of every visible wallet and its parts on start / on end. */
  function balanceBlock(metric: "opening" | "closing"): DdsReportRow[] {
    const title =
      metric === "opening"
        ? "Баланс денежных средств на начало"
        : "Баланс денежных средств на конец";
    const tone: DdsReportRowTone = metric === "opening" ? "opening" : "closing";
    const block: DdsReportRow[] = [];
    if (report.wallets.length === 0) return block;

    // The wallet row is the statement: the settlement account plus the used
    // credit (overdraft, factoring). The deposit stands beside it as its own
    // line — the same set the balance panel's wallet row reads over.
    const walletDirections = report.wallets.map((wallet) => {
      const rowParts = WALLET_ROW_PARTS.flatMap((part) => {
        const balance = wallet.parts[part];
        return balance ? [balance[metric]] : [];
      });
      const amounts =
        rowParts.length > 0
          ? rowParts[0].map((_, index) =>
              rowParts.reduce((sum, balance) => sum + balance[index], 0),
            )
          : null;
      return directionOf(amounts, wallet.ids, count);
    });

    block.push(
      row(
        `bal:${metric}`,
        `${title} ${ddsReportScaleNoun(scale)}`,
        0,
        sumDirections(walletDirections),
        tone,
        {
          strong: true,
          expandable: true,
          showZero: true,
          balance: metric,
        },
      ),
    );
    report.wallets.forEach((wallet, index) => {
      block.push(
        row(
          `bal:${metric}:${wallet.id}`,
          wallet.name,
          1,
          walletDirections[index] ?? emptyDirection(count),
          tone,
          {
            strong: true,
            expandable: true,
            collapsed: true,
            showZero: true,
            balance: metric,
          },
        ),
      );
      for (const part of WALLET_PARTS) {
        const balance = wallet.parts[part];
        if (!balance) continue;
        block.push(
          row(
            `bal:${metric}:${wallet.id}:${part}`,
            partDisplayLabel(part),
            2,
            directionOf(balance[metric], balance.ids, count),
            tone,
            {
              showZero: true,
              balance: metric,
            },
          ),
        );
      }
      block.push(...safeRows(wallet, metric, tone));
    });
    return block;
  }

  /**
   * The safes of the wallet under its settlement account: every safe, then
   * «Без сейфа» — what р/с holds outside them — when there is any.
   */
  function safeRows(
    wallet: DdsReportWallet,
    metric: "opening" | "closing",
    tone: DdsReportRowTone,
  ): DdsReportRow[] {
    const rows: DdsReportRow[] = [];
    const options: RowOptions = { showZero: true, balance: metric };
    for (const safe of wallet.safes) {
      rows.push(
        row(
          `bal:${metric}:${wallet.id}:safe:${safe.id}`,
          safe.name,
          3,
          directionOf(safe[metric], safe.ids, count),
          tone,
          options,
        ),
      );
    }
    const main = wallet.parts.main;
    if (!main || wallet.safes.length === 0) return rows;

    const loose = main[metric].map(
      (value, index) =>
        value -
        wallet.safes.reduce((sum, safe) => sum + safe[metric][index], 0),
    );
    const looseIds = wallet.looseSafeIds.map((ids) => ids ?? []);
    const isMoney = (value: number) => Math.abs(value) > EPSILON;
    if (!loose.some(isMoney) && !looseIds.some((ids) => ids.length > 0)) {
      return rows;
    }
    // A period shows its zero only where its operations stand behind it.
    const amounts = loose.map((value, index) =>
      isMoney(value) || looseIds[index].length > 0 ? value : null,
    );
    rows.push(
      row(
        `bal:${metric}:${wallet.id}:safe:loose`,
        LOOSE_SAFE_LABEL,
        3,
        directionOf(amounts, looseIds, count),
        tone,
        options,
      ),
    );
    return rows;
  }
}

/** Refunds belong to the expense total but still bring money in. */
export function ddsOperationSigns(
  { metrics, refundIds }: Pick<DdsReportData, "metrics" | "refundIds">,
  recordIds: readonly string[],
): Map<string, 1 | -1> {
  const selected = new Set(recordIds);
  const signs = new Map<string, 1 | -1>();
  for (const ids of metrics.expenseIds) {
    for (const id of ids) if (selected.has(id)) signs.set(id, -1);
  }
  for (const ids of metrics.incomeIds) {
    for (const id of ids) if (selected.has(id)) signs.set(id, 1);
  }
  for (const id of refundIds) if (selected.has(id)) signs.set(id, 1);
  return signs;
}
