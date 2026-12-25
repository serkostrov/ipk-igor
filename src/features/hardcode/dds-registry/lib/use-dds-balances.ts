import { useEffect } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notifyError } from "@/shared/lib/notify";
import { fromDayNumber } from "@/shared/lib/business-days";
import {
  erQueryHash,
  getCurrentUserRecordId,
  useErUid,
} from "@/entities/entity";
import { ddsKeys } from "../../finance-dashboards/api/dds-query";
import { useDdsChanges } from "../../finance-dashboards/lib/use-dds-changes";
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
  const { walletIds, legalIds, dateFrom, dateTo } = input;
  const uid = useErUid();
  useDdsChanges();

  const query = useQuery({
    queryKey: ddsKeys.balances(
      uid,
      erQueryHash({ walletIds, legalIds, dateFrom, dateTo }),
    ),
    queryFn: () =>
      fetchDdsWalletBalances(
        { userId: getCurrentUserRecordId() },
        { walletIds: [...walletIds], legalIds: [...legalIds] },
        dateFrom,
        dateTo,
      ),
    enabled: uid != null,
    placeholderData: keepPreviousData,
  });
  // A failed read shows an empty panel instead of falling out of React;
  // every attempt is announced once.
  const error = query.isError ? query.error : null;
  useEffect(() => {
    if (!error || reportedBalancesError === error) return;
    reportedBalancesError = error;
    notifyError("Не удалось загрузить остатки кошельков", error);
  }, [error]);

  return !error && query.data
    ? { balances: query.data, loading: false }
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
  const { columns, enabled } = input;
  const uid = useErUid();
  const active = enabled && columns.length > 0;
  useDdsChanges(active);

  // The graph rebuilds its `columns` array on every filter change; the key
  // is the content of the column list, not the array identity.
  const query = useQuery({
    queryKey: ddsKeys.timeline(uid, erQueryHash(columns)),
    queryFn: async () => {
      const balances = await fetchDdsWalletPeriodBalances(
        { userId: getCurrentUserRecordId() },
        { walletIds: [], legalIds: [] },
        columns.map(columnPeriod),
      );
      return buildDdsBalanceTimeline(
        balances,
        columns.map((column) => column.key),
      );
    },
    enabled: active && uid != null,
    placeholderData: keepPreviousData,
  });
  // Same as the wallet balances above: a failed read shows empty strips and
  // is announced once.
  const error = query.isError ? query.error : null;
  useEffect(() => {
    if (!error || reportedTimelineError === error) return;
    reportedTimelineError = error;
    notifyError("Не удалось загрузить балансы периодов", error);
  }, [error]);

  if (!active) return { balances: EMPTY_DDS_WALLET_TIMELINE, loading: false };
  return !error && query.data
    ? { balances: query.data, loading: false }
    : { balances: EMPTY_DDS_WALLET_TIMELINE, loading: true };
}
