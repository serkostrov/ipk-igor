import type { EntityAggregateRow } from "@/entities/entity";
import {
  cashFlowFromParts,
  ownCashFromPartMap,
} from "../../dds/wallet-summary/balance-engine";
import type {
  DdsWalletCashFlow,
  DdsWalletSummaryLegalGroup,
  DdsWalletTimelineBalances,
  DdsWalletTimelineRow,
} from "../../dds/wallet-summary/model";
import {
  WALLET_PART_LABELS,
  WALLET_PARTS,
  type WalletPart,
} from "../../dds/wallet-parts";
import type {
  DdsWalletBalance,
  DdsWalletBalances,
  DdsWalletPartBalance,
  DdsWalletPartFigures,
  DdsWalletPeriodBalance,
  DdsWalletPeriodBalances,
} from "./types";

/** Synthetic group keys of the rows fed to the wallet summary table. */
const WALLET_GROUP_FIELD_ID = "dds-wallet";
const PART_GROUP_FIELD_ID = "dds-wallet-part";
const SAFE_GROUP_FIELD_ID = "dds-safe";
const UNASSIGNED_LEGAL_ENTITY_ID = "__none__";
const UNASSIGNED_LEGAL_ENTITY_LABEL = "Без юрлица";
/** The share of р/с that lies in no safe of the wallet. */
const LOOSE_SAFE_ID = "__loose__";
const LOOSE_SAFE_LABEL = "Без сейфа";
const EPSILON = 0.005;

function sortWallets(
  left: { id: string; name: string },
  right: { id: string; name: string },
): number {
  return (
    left.name.localeCompare(right.name, "ru") || left.id.localeCompare(right.id)
  );
}

function toCashFlow(
  part: DdsWalletPartBalance | undefined,
): DdsWalletCashFlow | null {
  if (!part) return null;
  return {
    opening: part.opening,
    income: part.income,
    expense: part.expense,
    closing: part.closing,
  };
}

function hasMoney(cashFlow: DdsWalletPartBalance): boolean {
  return (
    Math.abs(cashFlow.opening) > EPSILON ||
    Math.abs(cashFlow.income) > EPSILON ||
    Math.abs(cashFlow.expense) > EPSILON ||
    Math.abs(cashFlow.closing) > EPSILON
  );
}

/**
 * The safes of the wallet as rows under its р/с: every safe, then «Без сейфа»
 * — what р/с holds outside them. Together they add up to the р/с row.
 */
function buildSafeRows(wallet: DdsWalletBalance): EntityAggregateRow[] {
  if (wallet.safes.length === 0) return [];
  const walletGroup = {
    fieldId: WALLET_GROUP_FIELD_ID,
    valueId: wallet.id,
    label: wallet.name,
  };
  const mainGroup = {
    fieldId: PART_GROUP_FIELD_ID,
    valueId: "main",
    label: WALLET_PART_LABELS.main,
  };
  const safeRow = (id: string, label: string, cashFlow: DdsWalletCashFlow) => ({
    key: `${wallet.id}:main:${id}`,
    groups: [
      walletGroup,
      mainGroup,
      { fieldId: SAFE_GROUP_FIELD_ID, valueId: id, label },
    ],
    recordIds: [],
    totals: {},
    count: 0,
    cashFlow,
  });
  const rows = wallet.safes.map((safe) =>
    safeRow(
      safe.id,
      safe.name,
      toCashFlow(safe) ?? { opening: 0, income: 0, expense: 0, closing: 0 },
    ),
  );
  const main = wallet.parts.main;
  if (main) {
    const sum = (figure: keyof DdsWalletPartBalance) =>
      wallet.safes.reduce((total, safe) => total + safe[figure], 0);
    const loose = {
      opening: main.opening - sum("opening"),
      income: main.income - sum("income"),
      expense: main.expense - sum("expense"),
      closing: main.closing - sum("closing"),
    };
    if (hasMoney(loose))
      rows.push(safeRow(LOOSE_SAFE_ID, LOOSE_SAFE_LABEL, loose));
  }
  return rows;
}

function buildWalletRows(wallet: DdsWalletBalance): {
  row: EntityAggregateRow;
  partRows: EntityAggregateRow[];
  safeRows: EntityAggregateRow[];
} {
  const walletGroup = {
    fieldId: WALLET_GROUP_FIELD_ID,
    valueId: wallet.id,
    label: wallet.name,
  };
  const byPart = new Map<WalletPart, DdsWalletCashFlow | null>();
  const partRows: EntityAggregateRow[] = [];
  for (const part of WALLET_PARTS) {
    const cashFlow = toCashFlow(wallet.parts[part]);
    byPart.set(part, cashFlow);
    if (!cashFlow) continue;
    partRows.push({
      key: `${wallet.id}:${part}`,
      groups: [
        walletGroup,
        {
          fieldId: PART_GROUP_FIELD_ID,
          valueId: part,
          label: WALLET_PART_LABELS[part],
        },
      ],
      recordIds: [],
      totals: {},
      count: 0,
      cashFlow,
    });
  }
  // Wallet turnover (income/expense): the wallet's own operations, each once
  // by its side — the server counts them in `totals` when it has the field;
  // older servers keep the own-cash part sum. Opening stays the own-cash
  // balance (р/с + депозит); closing follows the row's own arithmetic
  // (начало + приход − расход), so the wallet row reads as a coherent
  // statement — with deposit or credit parts the physical own-cash closing
  // would not match the row's turnover figures.
  const ownCash = ownCashFromPartMap(byPart);
  const totals = wallet.totals;
  const income = totals ? totals.income : ownCash.income;
  const expense = totals ? totals.expense : ownCash.expense;
  return {
    row: {
      key: wallet.id,
      groups: [walletGroup],
      recordIds: [wallet.id],
      totals: {},
      count: 0,
      cashFlow: {
        opening: ownCash.opening,
        income,
        expense,
        closing: (ownCash.opening ?? 0) + income - expense,
      },
    },
    partRows,
    safeRows: buildSafeRows(wallet),
  };
}

export type DdsBalanceTable = {
  /** One row per wallet. */
  rows: EntityAggregateRow[];
  /** One row per wallet × part. */
  partRows: EntityAggregateRow[];
  /** One row per wallet safe (and its money outside the safes), under р/с. */
  safeRows: EntityAggregateRow[];
  /** The same wallet rows grouped under their legal entity. */
  legalGroups: DdsWalletSummaryLegalGroup[];
};

/**
 * Rows for the wallet summary table (the Excel «Остатки по р/сч» shape):
 * Юрлицо → Кошелёк → части. Wallets without a legal entity go last.
 */
export function buildDdsBalanceTable(
  balances: DdsWalletBalances,
): DdsBalanceTable {
  const rows: EntityAggregateRow[] = [];
  const partRows: EntityAggregateRow[] = [];
  const safeRows: EntityAggregateRow[] = [];
  const byLegal = new Map<string, DdsWalletSummaryLegalGroup>();

  const wallets = [...balances.wallets].sort(sortWallets);
  for (const wallet of wallets) {
    const built = buildWalletRows(wallet);
    rows.push(built.row);
    partRows.push(...built.partRows);
    safeRows.push(...built.safeRows);

    const legalEntityId = wallet.legalEntityId ?? UNASSIGNED_LEGAL_ENTITY_ID;
    const group = byLegal.get(legalEntityId) ?? {
      legalEntityId,
      legalEntityLabel: wallet.legalEntityName ?? UNASSIGNED_LEGAL_ENTITY_LABEL,
      wallets: [],
    };
    group.wallets.push(built.row);
    byLegal.set(legalEntityId, group);
  }

  const legalGroups = [...byLegal.values()];
  legalGroups.sort((left, right) => {
    if (left.legalEntityId === UNASSIGNED_LEGAL_ENTITY_ID) return 1;
    if (right.legalEntityId === UNASSIGNED_LEGAL_ENTITY_ID) return -1;
    return left.legalEntityLabel.localeCompare(right.legalEntityLabel, "ru");
  });

  return { rows, partRows, safeRows, legalGroups };
}

export const EMPTY_DDS_WALLET_TIMELINE: DdsWalletTimelineBalances = {
  walletRows: [],
  totalsByColumn: {},
  walletPartByColumn: new Map(),
};

/** A wallet without money and movement in every period is not drawn. */
function hasPeriodMoney(wallet: DdsWalletPeriodBalance): boolean {
  return Object.values(wallet.parts).some((figures) =>
    [...figures.opening, ...figures.income, ...figures.expense].some(
      (value) => value != null && Math.abs(value) > EPSILON,
    ),
  );
}

function periodCashFlow(
  figures: DdsWalletPartFigures,
  index: number,
): DdsWalletCashFlow {
  return {
    opening: figures.opening[index],
    income: figures.income[index],
    expense: figures.expense[index],
    closing: figures.closing[index],
  };
}

/**
 * The balance strips of a graph with period columns: per column every wallet's
 * own cash (р/с + депозит), the parts of each wallet and the total of all
 * wallets. `columnKeys` follow the periods the balances were read for.
 */
export function buildDdsBalanceTimeline(
  balances: DdsWalletPeriodBalances,
  columnKeys: readonly string[],
): DdsWalletTimelineBalances {
  const walletRows: DdsWalletTimelineRow[] = [];
  const walletPartByColumn: DdsWalletTimelineBalances["walletPartByColumn"] =
    new Map();

  const wallets = [...balances.wallets].sort(sortWallets);
  for (const wallet of wallets) {
    if (!hasPeriodMoney(wallet)) continue;

    const byPart = new Map<
      WalletPart,
      Record<string, DdsWalletCashFlow | null>
    >();
    for (const part of WALLET_PARTS) {
      const byColumn: Record<string, DdsWalletCashFlow | null> = {};
      const figures = wallet.parts[part];
      columnKeys.forEach((key, index) => {
        byColumn[key] = figures ? periodCashFlow(figures, index) : null;
      });
      byPart.set(part, byColumn);
    }
    walletPartByColumn.set(wallet.id, byPart);

    const byColumn: DdsWalletTimelineRow["byColumn"] = {};
    for (const key of columnKeys) {
      const parts = new Map<WalletPart, DdsWalletCashFlow | null>();
      for (const [part, partByColumn] of byPart) {
        parts.set(part, partByColumn[key] ?? null);
      }
      byColumn[key] = ownCashFromPartMap(parts);
    }
    walletRows.push({
      walletId: wallet.id,
      label: wallet.name,
      byColumn,
    });
  }

  const totalsByColumn: Record<string, DdsWalletCashFlow> = {};
  for (const key of columnKeys) {
    totalsByColumn[key] = cashFlowFromParts(
      walletRows.flatMap((row) => {
        const cashFlow = row.byColumn[key];
        return cashFlow ? [cashFlow] : [];
      }),
    );
  }

  return { walletRows, totalsByColumn, walletPartByColumn };
}
