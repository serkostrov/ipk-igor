/**
 * Balance strips of a timeline from the server's period balances: own cash
 * per wallet, the parts of each wallet, the total, and the wallets that are
 * not drawn. Figures — 31.03.2026 ЦИПК / Альфа (письмо Сергея + выписка).
 * Run: npx --yes vite-node src/features/hardcode/dds-registry/model/balances.hop.test.ts
 */
import { buildDdsBalanceTimeline, EMPTY_DDS_WALLET_TIMELINE } from "./balances";
import type {
  DdsWalletPartFigures,
  DdsWalletPeriodBalance,
  DdsWalletPeriodBalances,
} from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function approx(actual: number, expected: number, eps = 0.02) {
  assert(
    Math.abs(actual - expected) <= eps,
    `expected ${expected}, got ${actual}`,
  );
}

/** A money figure of a cell — a cell that should have one. */
function figure(value: number | null | undefined): number {
  assert(value != null, "expected a figure, got none");
  return value;
}

/** Per-period figures as the server returns them (closing is derived). */
function figures(
  opening: number[],
  income: number[],
  expense: number[],
): DdsWalletPartFigures {
  const closing = opening.map(
    (value, index) => value + income[index] - expense[index],
  );
  return { opening, income, expense, closing };
}

const alfa: DdsWalletPeriodBalance = {
  id: "alfa",
  name: "Альфа-банк",
  legalEntityId: null,
  legalEntityName: null,
  parts: {
    main: figures([0, -123_897.37], [390_000, 10_000], [513_897.37, 0]),
    deposit: figures([0, -1_000_000], [6_380_000, 0], [7_380_000, 1_000_000]),
    overdraft: figures([0, 123_897.37], [488_122.45, 0], [364_225.08, 0]),
    factoring: figures([0, 1_799_856.11], [2_957_918.91, 0], [1_158_062.8, 0]),
  },
};
const vtb: DdsWalletPeriodBalance = {
  id: "vtb",
  name: "Банк ВТБ",
  legalEntityId: null,
  legalEntityName: null,
  parts: { main: figures([500, 600], [100, 0], [0, 50]) },
};
const idle: DdsWalletPeriodBalance = {
  id: "idle",
  name: "Пустой кошелёк",
  legalEntityId: null,
  legalEntityName: null,
  parts: { main: figures([0, 0], [0, 0], [0, 0]) },
};
const balances: DdsWalletPeriodBalances = {
  wallets: [vtb, idle, alfa],
};

const { walletRows, totalsByColumn, walletPartByColumn } =
  buildDdsBalanceTimeline(balances, ["march", "april"]);

assert(
  walletRows.map((row) => row.walletId).join(",") === "alfa,vtb",
  "wallets by name, a wallet without money and movement is not drawn",
);

const [alfaRow, vtbRow] = walletRows;
approx(figure(alfaRow?.byColumn.march?.income), 390_000 + 6_380_000);
approx(figure(alfaRow?.byColumn.march?.expense), 513_897.37 + 7_380_000);
approx(figure(alfaRow?.byColumn.march?.closing), -1_123_897.37);
// The next period opens where the previous one closed.
approx(figure(alfaRow?.byColumn.april?.opening), -1_123_897.37);
approx(figure(alfaRow?.byColumn.april?.closing), -2_113_897.37);

// Credit parts are not own cash: their turnover stays out of the wallet row.
assert(
  figure(alfaRow?.byColumn.march?.income) +
    figure(vtbRow?.byColumn.march?.income) ===
    6_770_100,
  "own cash only — р/с + депозит",
);
assert(
  figure(walletPartByColumn.get("alfa")?.get("overdraft")?.march?.closing) ===
    123_897.37,
  "used overdraft is the closing of its part",
);
assert(
  walletPartByColumn.get("vtb")?.get("deposit")?.march === null,
  "a part without figures has no balance",
);

approx(figure(totalsByColumn.march?.closing), -1_123_897.37 + 500 + 100);
approx(figure(totalsByColumn.april?.closing), -2_113_897.37 + 550);
assert(
  Object.keys(totalsByColumn).join(",") === "march,april",
  "a total for every column",
);

assert(
  buildDdsBalanceTimeline({ wallets: [] }, ["march"]).walletRows.length === 0,
  "no wallets — no rows",
);
assert(
  EMPTY_DDS_WALLET_TIMELINE.walletRows.length === 0 &&
    EMPTY_DDS_WALLET_TIMELINE.walletPartByColumn.size === 0,
  "the empty strip has no wallets",
);

console.log("balances.hop.test.ts: ok");
