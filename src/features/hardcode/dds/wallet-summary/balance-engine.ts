/**
 * Single source of truth for DDS wallet balance sheets.
 *
 * Own cash (итог / аналог выписки) = main + deposit.
 * Overdraft / factoring «использованный» = closing of that part (not turnover).
 * Wallet-total income/expense only include own-cash parts so
 * opening + income − expense = closing always holds on the total row.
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
 * Rebuild wallet-level summary rows so totals use only main+deposit.
 * Unknown / empty part values count as main (own cash) so ops are not dropped.
 */
export function rebuildWalletSummaryFromPartRows(options: {
  orderRows: readonly EntityAggregateRow[];
  partRows: readonly EntityAggregateRow[];
  walletFieldId: string;
  walletPartFieldId: string;
}): EntityAggregateRow[] {
  const { orderRows, partRows, walletFieldId, walletPartFieldId } = options;

  const ownByWallet = new Map<string, DdsWalletCashFlow>();

  for (const row of partRows) {
    if (!row.cashFlow) continue;
    const walletGroup =
      row.groups.find((group) => group.fieldId === walletFieldId) ??
      row.groups[0];
    const walletId = walletGroup?.valueId ?? "";
    if (!walletId) continue;

    const partGroup = row.groups.find(
      (group) => group.fieldId === walletPartFieldId,
    );
    const part =
      matchWalletPart(partGroup?.valueId ?? "") ??
      matchWalletPart(partGroup?.label ?? "");

    // Credit parts stay out of the wallet total row.
    if (isCreditPart(part)) continue;
    // Known own parts + unknown/empty → own cash.
    if (part != null && !isOwnCashPart(part)) continue;

    const cf: DdsWalletCashFlow = {
      opening: row.cashFlow.opening,
      income: row.cashFlow.income,
      expense: row.cashFlow.expense,
      closing: row.cashFlow.closing,
    };
    const existing = ownByWallet.get(walletId);
    ownByWallet.set(walletId, existing ? mergeCashFlow(existing, cf) : cf);
  }

  return orderRows.map((row) => {
    const walletId =
      row.groups.find((group) => group.fieldId === walletFieldId)?.valueId ??
      row.groups[0]?.valueId ??
      "";
    const own = ownByWallet.get(walletId);
    if (!own) {
      return {
        ...row,
        cashFlow: {
          opening: row.cashFlow?.opening ?? null,
          income: 0,
          expense: 0,
          closing: row.cashFlow?.opening ?? 0,
        },
      };
    }
    return {
      ...row,
      cashFlow: {
        opening: own.opening,
        income: own.income,
        expense: own.expense,
        closing: own.closing,
      },
    };
  });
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
export function ownCashFromPartMap(
  byPart: Map<WalletPart, DdsWalletCashFlow | null> | undefined,
): DdsWalletCashFlow {
  if (!byPart) return emptyCashFlow();
  const parts: DdsWalletCashFlow[] = [];
  for (const part of OWN_CASH_PARTS) {
    const cf = byPart.get(part);
    if (cf) parts.push(cf);
  }
  return cashFlowFromParts(parts);
}
