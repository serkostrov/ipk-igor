import { useCallback, useEffect, useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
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
  /**
   * The bound operations entity. Its identity changes whenever one of its
   * records does, which is what re-reads the page after an edit or a sync.
   */
  entity: Entity;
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
  reload: () => void;
};

const ZERO_TOTALS: DdsRegistryTotals = { income: 0, expense: 0, net: 0 };

let reportedError: unknown;

/**
 * One page of the DDS register, keyed on the filter + page so paging and
 * filtering re-read. `useAsyncValue` keeps the previous value in flight, so
 * the rows and the dropdown catalogs stay visible across a page change (no
 * flash to empty) without any extra state.
 */
export function useDdsRegistry(
  input: UseDdsRegistryInput,
): UseDdsRegistryResult {
  const { entity, filter, page, pageSize, dateSort } = input;
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => setReloadTick((tick) => tick + 1), []);

  const query = useAsyncValue(async () => {
    // `entity` and `reloadTick` are change signals.
    void entity;
    void reloadTick;
    const result = await fetchDdsRegistryPage(
      { userId: getCurrentUserRecordId() },
      filter,
      Math.max(0, (page - 1) * pageSize),
      pageSize,
      dateSort,
    );
    return { ...result, dateSort };
  }, [filter, page, pageSize, entity, dateSort, reloadTick]);

  // A failed read stays on the page as an alert instead of falling out of
  // React (there is no error boundary above the view). Every attempt is
  // announced once — the «Подробнее» holds the technical error.
  useEffect(() => {
    if (query.status !== "error" || reportedError === query.error) {
      return;
    }
    reportedError = query.error;
    notifyError("Не удалось загрузить журнал ДДС", query.error);
  }, [query]);
  const error = query.status === "error" ? query.error : null;

  const ready = query.status === "ready" ? query.value : null;

  return {
    rows: ready?.rows ?? [],
    total: ready?.total ?? 0,
    prevRecordId: ready?.prevRecordId ?? null,
    nextRecordId: ready?.nextRecordId ?? null,
    totals: ready?.totals ?? ZERO_TOTALS,
    catalogs: ready?.catalogs ?? EMPTY_DDS_REGISTRY_CATALOGS,
    columns: ready?.columns ?? NO_DDS_REGISTRY_COLUMNS,
    hasOperations: ready?.hasOperations ?? false,
    loading: query.status !== "ready",
    displayedDateSort: ready?.dateSort ?? null,
    error,
    reload,
  };
}
