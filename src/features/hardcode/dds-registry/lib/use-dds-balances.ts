import { useEffect } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import { fromDayNumber } from "@/shared/lib/business-days";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
import {
  fetchDdsWalletBalances,
  fetchDdsWalletPeriodBalances,
} from "../api/registry-api";
import {
  buildDdsBalanceTimeline,
  EMPTY_DDS_WALLET_TIMELINE,
} from "../model/balances";
import {
  EMPTY_DDS_WALLET_BALANCES,
  type DdsWalletBalances,
  type DdsWalletPeriod,
} from "../model/types";
import type {
  DdsWalletTimelineBalances,
  DdsWalletTimelineColumn,
} from "../../dds/wallet-summary/model";

export type UseDdsWalletBalancesInput = {
  /** The bound operations entity; re-reads when one of its records changes. */
  entity: Entity;
  walletIds: readonly string[];
  legalIds: readonly string[];
  /** The balances period (empty start = from the starting balances). */
  dateFrom: string | null;
  dateTo: string | null;
};

let reportedBalancesError: unknown;
let reportedTimelineError: unknown;

/**
 * Wallet balances for the register's period. Only the wallet and legal-entity
 * filters narrow the panel, so the other register filters never re-read it.
 * `loading` lasts until the first read lands, a later one keeps the previous
 * balances on screen.
 */
export function useDdsWalletBalances(input: UseDdsWalletBalancesInput): {
  balances: DdsWalletBalances;
  loading: boolean;
} {
  const { entity, walletIds, legalIds, dateFrom, dateTo } = input;
  const walletKey = JSON.stringify(walletIds);
  const legalKey = JSON.stringify(legalIds);

  const query = useAsyncValue(async () => {
    // `entity` is only the change signal (see UseDdsWalletBalancesInput.entity).
    void entity;
    return fetchDdsWalletBalances(
      { userId: getCurrentUserRecordId() },
      {
        walletIds: JSON.parse(walletKey) as string[],
        legalIds: JSON.parse(legalKey) as string[],
      },
      dateFrom,
      dateTo,
    );
  }, [entity, walletKey, legalKey, dateFrom, dateTo]);
  // A failed read keeps the previous balances (or an empty panel) instead of
  // falling out of React; every attempt is announced once.
  useEffect(() => {
    if (query.status !== "error" || reportedBalancesError === query.error) {
      return;
    }
    reportedBalancesError = query.error;
    notifyError("Не удалось загрузить остатки кошельков", query.error);
  }, [query]);

  return query.status === "ready"
    ? { balances: query.value, loading: false }
    : { balances: EMPTY_DDS_WALLET_BALANCES, loading: true };
}

/** The period of a graph column: from its first day to its last. */
function columnPeriod(column: DdsWalletTimelineColumn): DdsWalletPeriod {
  const from = fromDayNumber(column.start);
  return {
    from,
    to: fromDayNumber(column.start + Math.max(column.days, 1) - 1),
  };
}

export type UseDdsWalletTimelineBalancesInput = {
  /** The bound operations entity; re-reads when one of its records changes. */
  entity: Entity;
  /** The period columns of the graph (read again when their list changes). */
  columns: readonly DdsWalletTimelineColumn[];
  /** When false, nothing is read (the entity is not bound to the DDS). */
  enabled: boolean;
};

/**
 * Period balances of the wallets for the balance strips of a timeline — one
 * server read for all the columns, with no record filter: the strips show the
 * true balances of the periods. `loading` lasts until the first read lands,
 * a later one keeps the previous balances on screen.
 */
export function useDdsWalletTimelineBalances(
  input: UseDdsWalletTimelineBalancesInput,
): { balances: DdsWalletTimelineBalances; loading: boolean } {
  const { entity, columns, enabled } = input;

  // The graph rebuilds its `columns` array on every filter change; the read
  // follows the column list, so it is keyed by content, not by array identity.
  const columnSpec = JSON.stringify(columns);

  const query = useAsyncValue(async () => {
    // `entity` is only the change signal (see UseDdsWalletBalancesInput.entity).
    void entity;
    const periodColumns = JSON.parse(columnSpec) as DdsWalletTimelineColumn[];
    if (!enabled || periodColumns.length === 0) {
      return EMPTY_DDS_WALLET_TIMELINE;
    }
    const balances = await fetchDdsWalletPeriodBalances(
      { userId: getCurrentUserRecordId() },
      { walletIds: [], legalIds: [] },
      periodColumns.map(columnPeriod),
    );
    return buildDdsBalanceTimeline(
      balances,
      periodColumns.map((column) => column.key),
    );
  }, [entity, columnSpec, enabled]);
  // Same as the wallet balances above: a failed read keeps the previous
  // strips on screen and is announced once.
  useEffect(() => {
    if (query.status !== "error" || reportedTimelineError === query.error) {
      return;
    }
    reportedTimelineError = query.error;
    notifyError("Не удалось загрузить балансы периодов", query.error);
  }, [query]);

  return query.status === "ready"
    ? { balances: query.value, loading: false }
    : { balances: EMPTY_DDS_WALLET_TIMELINE, loading: enabled };
}
