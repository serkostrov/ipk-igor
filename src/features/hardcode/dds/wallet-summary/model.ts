/**
 * DDS wallet summary: the money figures and the row shapes the summary table
 * and the timeline strips draw. The figures come from the server
 * (`dds_wallet_balances`, `dds_wallet_period_balances`) — nothing is counted
 * here.
 */

import {
  isEntityNumericFieldType,
  type Entity,
  type EntityAggregateRow,
  type EntityField,
  type EntityPageAggregateCashFlow,
  type EntityPageAggregatePanel,
} from "@/entities/entity";
import type { WalletPart } from "../wallet-parts";
import { buildOwnAwarePartBreakdown } from "./balance-engine";

const DATE_FIELD_NAMES = ["Дата"] as const;
const DIRECTION_FIELD_NAMES = ["Движение", "Вид движения"] as const;
const AMOUNT_FIELD_NAMES = ["С НДС", "Сумма с НДС", "Сумма"] as const;
const INCOME_OPTION_NAMES = ["Приход", "Доход", "Поступление"] as const;
const EXPENSE_OPTION_NAMES = ["Расход", "Выбытие"] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function fieldNameMatches(
  field: Pick<EntityField, "name">,
  labels: readonly string[],
): boolean {
  const name = normalizeName(field.name);
  return labels.some((label) => normalizeName(label) === name);
}

function findListOptionIds(
  field: EntityField,
  labels: readonly string[],
): string[] {
  const wanted = new Set(labels.map(normalizeName));
  return field.listOptions
    .filter((option) => wanted.has(normalizeName(option.name)))
    .map((option) => option.id);
}

/**
 * Prefer pageLayout cashFlow; otherwise infer from typical DDS field names.
 */
export function resolveDdsCashFlowConfig(
  entity: Entity,
): EntityPageAggregateCashFlow | null {
  const panel = entity.pageLayout?.panels.find(
    (item): item is EntityPageAggregatePanel => item.type === "aggregate",
  );
  if (panel?.cashFlow) return panel.cashFlow;

  const dateField = entity.fields.find(
    (field) =>
      field.type === "datetime" && fieldNameMatches(field, DATE_FIELD_NAMES),
  );
  const directionField = entity.fields.find(
    (field) =>
      field.type === "list" && fieldNameMatches(field, DIRECTION_FIELD_NAMES),
  );
  const amountField = entity.fields.find(
    (field) =>
      isEntityNumericFieldType(field.type) &&
      fieldNameMatches(field, AMOUNT_FIELD_NAMES),
  );
  if (!dateField || !directionField || !amountField) return null;

  const incomeOptionIds = findListOptionIds(
    directionField,
    INCOME_OPTION_NAMES,
  );
  const expenseOptionIds = findListOptionIds(
    directionField,
    EXPENSE_OPTION_NAMES,
  );
  if (incomeOptionIds.length === 0 || expenseOptionIds.length === 0) {
    return null;
  }

  return {
    dateFieldId: dateField.id,
    directionFieldId: directionField.id,
    amountFieldId: amountField.id,
    incomeOptionIds,
    expenseOptionIds,
  };
}

export type DdsWalletCashFlow = {
  opening: number | null;
  income: number;
  expense: number;
  closing: number;
};

export type DdsWalletPartBreakdownRow = {
  key: string;
  part: WalletPart | null;
  label: string;
  cashFlow: DdsWalletCashFlow;
};

/**
 * Ordered wallet-part breakdown for one wallet from wallet×part cash-flow rows.
 * Credit parts are labeled as «использованный»; own-cash total stays main+deposit.
 * `includeInactive` — always show all four parts (Excel раскрытие).
 */
export function buildDdsWalletPartBreakdown(
  partRows: readonly EntityAggregateRow[],
  walletValueId: string,
  options?: { includeInactive?: boolean },
): DdsWalletPartBreakdownRow[] {
  return buildOwnAwarePartBreakdown(partRows, walletValueId, options);
}

export type DdsWalletSummaryLegalGroup = {
  legalEntityId: string;
  legalEntityLabel: string;
  wallets: EntityAggregateRow[];
};

/** One period column of a graph: the day number of its first day and its length. */
export type DdsWalletTimelineColumn = {
  key: string;
  start: number;
  days: number;
};

/** Money figures of one wallet for every column of a graph. */
export type DdsWalletTimelineRow = {
  walletId: string;
  label: string;
  byColumn: Record<string, DdsWalletCashFlow | null>;
};

/**
 * The balance strips of a graph with period columns: the wallet totals (own
 * cash — р/с + депозит), the parts of every wallet (by wallet id) and the
 * total of all wallets, per column.
 */
export type DdsWalletTimelineBalances = {
  walletRows: DdsWalletTimelineRow[];
  totalsByColumn: Record<string, DdsWalletCashFlow>;
  walletPartByColumn: Map<
    string,
    Map<WalletPart, Record<string, DdsWalletCashFlow | null>>
  >;
};
