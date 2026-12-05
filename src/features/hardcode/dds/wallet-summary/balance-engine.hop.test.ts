/**
 * DDS own-cash balance sheet vs Excel «Остатки по рсч_ДДС» / письмо Сергея.
 * Run: npx --yes vite-node src/features/hardcode/dds/wallet-summary/balance-engine.hop.test.ts
 */
import {
  cashFlowFromParts,
  isCreditPart,
  isOwnCashPart,
  usedCreditAmount,
} from "./balance-engine";
import type { DdsWalletCashFlow } from "./model";
import { matchWalletPartFromArticle } from "../wallet-parts";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function approx(actual: number, expected: number, eps = 0.02) {
  assert(
    Math.abs(actual - expected) <= eps,
    `expected ${expected}, got ${actual}`,
  );
}

function cf(
  opening: number,
  income: number,
  expense: number,
): DdsWalletCashFlow {
  return {
    opening,
    income,
    expense,
    closing: opening + income - expense,
  };
}

// --- 31.03.2026 ЦИПК / Альфа (письмо Сергея + выписка) ---
const main = cf(0, 390_000, 513_897.37);
const deposit = cf(0, 6_380_000, 7_380_000); // 6380000 in, 6380000+1000000 out
const overdraft = cf(0, 488_122.45, 364_225.08);
const factoring = cf(0, 2_957_918.91, 1_158_062.8);

approx(main.closing, -123_897.37);
approx(overdraft.closing, 123_897.37);
approx(usedCreditAmount(overdraft), 123_897.37);
approx(factoring.closing, 1_799_856.11);
approx(usedCreditAmount(factoring), 1_799_856.11);
assert(
  usedCreditAmount(overdraft) !== 488_122.45 + 364_225.08,
  "used credit must not be get+return turnover",
);

const own = cashFlowFromParts([main, deposit]);
approx(own.income, 390_000 + 6_380_000);
approx(own.expense, 513_897.37 + 7_380_000);
approx(own.closing, own.opening! + own.income - own.expense);

assert(isOwnCashPart("main") && isOwnCashPart("deposit"), "own parts");
assert(isCreditPart("overdraft") && isCreditPart("factoring"), "credit parts");

assert(
  matchWalletPartFromArticle("Овердрафт получение/возврат") === "overdraft",
  "article→overdraft",
);
assert(
  matchWalletPartFromArticle("Движение средств по депозиту") === "deposit",
  "article→deposit",
);
assert(
  matchWalletPartFromArticle("Факторинг получение/возврат") === "factoring",
  "article→factoring",
);
assert(
  matchWalletPartFromArticle("% и расходы по овердрафту") === "main",
  "interest stays on main",
);

console.log("balance-engine.hop.test.ts: ok");
