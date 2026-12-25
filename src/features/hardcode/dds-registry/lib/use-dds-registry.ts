import { useCallback, useEffect } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { notifyError } from "@/shared/lib/notify";
import {
  erQueryHash,
  getCurrentUserRecordId,
  useErUid,
} from "@/entities/entity";
import { ddsKeys } from "../../finance-dashboards/api/dds-query";
import { useDdsChanges } from "../../finance-dashboards/lib/use-dds-changes";
import { fetchDdsRegistryPage } from "../api/registry-api";
import {
  EMPTY_DDS_REGISTRY_CATALOGS,
  NO_DDS_REGISTRY_COLUMNS,
  type DdsRegistryCatalogs,
  type DdsRegistryColumns,
  type DdsRegistryDateSort,
  type DdsRegistryFilter,
  type DdsRegistryRow,
  type DdsRegistryTotals,
} from "../model/types";

export type UseDdsRegistryInput = {
  filter: DdsRegistryFilter;
  page: number;
  pageSize: number;
  dateSort: DdsRegistryDateSort | null;
};

export type UseDdsRegistryResult = {
  rows: DdsRegistryRow[];
  total: number;
  prevRecordId: string | null;
  nextRecordId: string | null;
  totals: DdsRegistryTotals;
  catalogs: DdsRegistryCatalogs;
  columns: DdsRegistryColumns;
  hasOperations: boolean;
  loading: boolean;
  displayedDateSort: DdsRegistryDateSort | null;
  /** The failed read of the current page; null when it is fine. */
  error: unknown;
  /** Re-read every DDS read (the register, its balances and groups). */
  reload: () => void;
};

const ZERO_TOTALS: DdsRegistryTotals = { income: 0, expense: 0, net: 0 };

let reportedError: unknown;

/**
 * One page of the DDS register, keyed on the filter + page so paging and
 * filtering re-read. The previous page stays on screen while the next one is
 * read (no flash to empty), and a change of a bound record re-reads it.
 */
export function useDdsRegistry(
  input: UseDdsRegistryInput,
): UseDdsRegistryResult {
  const { filter, page, pageSize, dateSort } = input;
  const uid = useErUid();
  const queryClient = useQueryClient();
  useDdsChanges();

  const offset = Math.max(0, (page - 1) * pageSize);
  const query = useQuery({
    queryKey: ddsKeys.registry(
      uid,
      erQueryHash({ filter, offset, pageSize, dateSort }),
    ),
    queryFn: async () => {
      const result = await fetchDdsRegistryPage(
        { userId: getCurrentUserRecordId() },
        filter,
        offset,
        pageSize,
        dateSort,
      );
      return { ...result, dateSort };
    },
    enabled: uid != null,
    placeholderData: keepPreviousData,
  });

  const reload = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ddsKeys.all(uid) });
  }, [queryClient, uid]);

  // A failed read stays on the page as an alert instead of falling out of
  // React (there is no error boundary above the view). Every attempt is
  // announced once — the «Подробнее» holds the technical error.
  const error = query.isError ? query.error : null;
  useEffect(() => {
    if (!error || reportedError === error) return;
    reportedError = error;
    notifyError("Не удалось загрузить журнал ДДС", error);
  }, [error]);

  const ready = error ? null : (query.data ?? null);

  return {
    rows: ready?.rows ?? [],
    total: ready?.total ?? 0,
    prevRecordId: ready?.prevRecordId ?? null,
    nextRecordId: ready?.nextRecordId ?? null,
    totals: ready?.totals ?? ZERO_TOTALS,
    catalogs: ready?.catalogs ?? EMPTY_DDS_REGISTRY_CATALOGS,
    columns: ready?.columns ?? NO_DDS_REGISTRY_COLUMNS,
    hasOperations: ready?.hasOperations ?? false,
    loading: ready == null,
    displayedDateSort: ready?.dateSort ?? null,
    error,
    reload,
  };
}
