/**
 * How the wallet balance sheets read their parts. The figures themselves are
 * counted on the server; this only lays them out.
 *
 * The wallet row (аналог выписки) = main + overdraft + factoring: used credit
 * stands in it, the deposit does not — the same set the server's `totals`
 * sums (each operation once, by its own side).
 * Own cash (полосы таймлайна) = main + deposit.
 * Overdraft / factoring «использованный» = closing of that part (not turnover).
 */

import type { EntityAggregateRow } from "@/entities/entity";
import {
  matchWalletPart,
  WALLET_PART_LABELS,
  WALLET_PARTS,
  type WalletPart,
} from "../wallet-parts";
import type { DdsWalletCashFlow, DdsWalletPartBreakdownRow } from "./model";

/** Parts that form «свои денежные средства» (р/с + депозит). */
export const OWN_CASH_PARTS = [
  "main",
  "deposit",
] as const satisfies readonly WalletPart[];

/**
 * Parts the wallet row of the balance panel reads over: the settlement
 * account plus the used credit. The deposit stands beside the row as its own
 * line and stays out of it.
 */
export const WALLET_ROW_PARTS = [
  "main",
  "overdraft",
  "factoring",
] as const satisfies readonly WalletPart[];

export type OwnCashPart = (typeof OWN_CASH_PARTS)[number];

export function isOwnCashPart(part: WalletPart | null | undefined): boolean {
  return part === "main" || part === "deposit";
}

export function isCreditPart(part: WalletPart | null | undefined): boolean {
  return part === "overdraft" || part === "factoring";
}

export function emptyCashFlow(): DdsWalletCashFlow {
  return { opening: null, income: 0, expense: 0, closing: 0 };
}

export function mergeCashFlow(
  left: DdsWalletCashFlow,
  right: DdsWalletCashFlow,
): DdsWalletCashFlow {
  return {
    opening:
      left.opening == null && right.opening == null
        ? null
        : (left.opening ?? 0) + (right.opening ?? 0),
    income: left.income + right.income,
    expense: left.expense + right.expense,
    closing: left.closing + right.closing,
  };
}

export function cashFlowFromParts(
  parts: ReadonlyArray<DdsWalletCashFlow>,
): DdsWalletCashFlow {
  return parts.reduce<DdsWalletCashFlow>(
    (acc, item) => mergeCashFlow(acc, item),
    emptyCashFlow(),
  );
}

/** Used credit position at period end (liability), not get+return turnover. */
export function usedCreditAmount(cashFlow: DdsWalletCashFlow): number {
  return cashFlow.closing;
}

export function partDisplayLabel(part: WalletPart): string {
  if (part === "overdraft") return "Овердрафт (использованный)";
  if (part === "factoring") return "Факторинг (использованный)";
  return WALLET_PART_LABELS[part];
}

function cashFlowHasActivity(cf: DdsWalletCashFlow): boolean {
  return (
    (cf.opening != null && cf.opening !== 0) ||
    cf.income !== 0 ||
    cf.expense !== 0 ||
    cf.closing !== 0
  );
}

/**
 * Ordered wallet-part breakdown. Credit parts keep turnover columns but the
 * meaningful «использованный» figure is `closing`.
 * When `includeInactive`, always lists all four catalog parts (Excel form).
 */
export function buildOwnAwarePartBreakdown(
  partRows: readonly EntityAggregateRow[],
  walletValueId: string,
  options?: { includeInactive?: boolean },
): DdsWalletPartBreakdownRow[] {
  const includeInactive = options?.includeInactive === true;
  const forWallet = partRows.filter(
    (row) => (row.groups[0]?.valueId ?? "") === walletValueId,
  );

  const byPart = new Map<WalletPart, DdsWalletPartBreakdownRow>();
  const extras = new Map<string, DdsWalletPartBreakdownRow>();

  for (const row of forWallet) {
    if (!row.cashFlow) continue;
    const valueId = row.groups[1]?.valueId ?? "";
    const rawLabel = row.groups[1]?.label?.trim() ?? "";
    const part = matchWalletPart(valueId) ?? matchWalletPart(rawLabel);
    const cashFlow: DdsWalletCashFlow = {
      opening: row.cashFlow.opening,
      income: row.cashFlow.income,
      expense: row.cashFlow.expense,
      closing: row.cashFlow.closing,
    };

    if (part) {
      const existing = byPart.get(part);
      byPart.set(part, {
        key: part,
        part,
        label: partDisplayLabel(part),
        cashFlow: existing
          ? mergeCashFlow(existing.cashFlow, cashFlow)
          : cashFlow,
      });
      continue;
    }

    const label =
      valueId.length === 0 || rawLabel.length === 0 ? "Не указано" : rawLabel;
    const key = `other:${valueId || label}`;
    const existing = extras.get(key);
    extras.set(key, {
      key,
      part: null,
      label,
      cashFlow: existing
        ? mergeCashFlow(existing.cashFlow, cashFlow)
        : cashFlow,
    });
  }

  const ordered: DdsWalletPartBreakdownRow[] = [];
  for (const part of WALLET_PARTS) {
    const row = byPart.get(part);
    if (row) {
      if (includeInactive || cashFlowHasActivity(row.cashFlow)) {
        ordered.push(row);
      }
      continue;
    }
    if (includeInactive) {
      ordered.push({
        key: part,
        part,
        label: partDisplayLabel(part),
        cashFlow: emptyCashFlow(),
      });
    }
  }
  for (const row of extras.values()) {
    if (includeInactive || cashFlowHasActivity(row.cashFlow)) {
      ordered.push(row);
    }
  }
  return ordered;
}

/** Own-cash total for a wallet from its part map (timeline). */
function cashFlowFromPartMap(
  byPart: Map<WalletPart, DdsWalletCashFlow | null> | undefined,
  parts: readonly WalletPart[],
): DdsWalletCashFlow {
  if (!byPart) return emptyCashFlow();
  const flows: DdsWalletCashFlow[] = [];
  for (const part of parts) {
    const cf = byPart.get(part);
    if (cf) flows.push(cf);
  }
  return cashFlowFromParts(flows);
}

/** «Свои денежные средства» из карты частей — полосы таймлайна. */
export function ownCashFromPartMap(
  byPart: Map<WalletPart, DdsWalletCashFlow | null> | undefined,
): DdsWalletCashFlow {
  return cashFlowFromPartMap(byPart, OWN_CASH_PARTS);
}

/** Строка кошелька (аналог выписки) из карты частей — панель остатков. */
export function walletRowFromPartMap(
  byPart: Map<WalletPart, DdsWalletCashFlow | null> | undefined,
): DdsWalletCashFlow {
  return cashFlowFromPartMap(byPart, WALLET_ROW_PARTS);
}
