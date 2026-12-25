/**
 * Контейнер данных таблицы (B-05): владеет состоянием запроса (поиск,
 * фильтры, сортировка, страница, «Показать скрытые») и читает записи через
 * `er_records_page`. Строки приходят готовыми (поиск/фильтры/сортировка/
 * страница — на сервере), значения ячеек — через серверский контекст.
 *
 * Хранилища состояния — те же ключи localStorage, что были у таблицы, поэтому
 * переключение на серверный путь ничего не сбрасывает у пользователя.
 */

import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
  entityBrowseFacetFieldIds,
  getEntityHiddenListOptionIds,
  parseEntityRecordSort,
  parseEntityTablePageSize,
  toEntityRecord,
  useErDisplayValueContext,
  useErRecordsPage,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityRecordSort,
  type EntityValueContext,
  type ErAggregate,
  type ErFilter,
  type ErLabels,
  type ErPageQuery,
  type ErTotals,
} from "@/entities/entity";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import {
  entityBrowseFilterStorageKeys,
  getEntityBrowseFilterFields,
  usePersistedEntityBrowseFilters,
  type EntityFieldFilter,
  type EntityFiltersState,
} from "./EntityBrowseFilters";

const DEBOUNCE_MS = 300;
const HIERARCHY_LIMIT = 1000;

/** Фильтры таблицы → `ErFilter` ядра (таблица маппинга из карточки B-05). */
export function filtersToEr(
  filters: EntityFiltersState,
  filterFields: readonly EntityField[],
): ErFilter[] {
  const out: ErFilter[] = [];
  for (const field of filterFields) {
    const filter: EntityFieldFilter | undefined = filters[field.id];
    if (!filter) continue;
    switch (filter.kind) {
      case "text": {
        const value = filter.query.trim();
        if (value) out.push({ field: field.id, op: "contains", value });
        break;
      }
      case "boolean": {
        if (filter.value) {
          out.push({ field: field.id, op: "eq", value: filter.value });
        }
        break;
      }
      case "list": {
        const values = filter.optionIds.filter((id) => id.trim().length > 0);
        if (values.length > 0) out.push({ field: field.id, op: "in", values });
        break;
      }
      case "datetime":
      case "period":
      case "number": {
        const from = filter.from.trim() || null;
        const to = filter.to.trim() || null;
        if (from || to) {
          out.push({ field: field.id, op: "between", from, to });
        }
        break;
      }
    }
  }
  return out;
}

export type EntityTablePage = {
  /** Строки текущей страницы (или до 1000 для иерархии). */
  rows: EntityRecord[];
  valueContext: EntityValueContext;
  /** Метки всех id, на которые ссылаются строки (BF-10: фильтры-связи). */
  labels: ErLabels;
  totals: ErTotals;
  aggregates: Record<string, number | null>;
  /** fieldId → distinct id над видимым множеством (до поиска и фильтров). */
  facets: Record<string, string[]>;
  isPending: boolean;
  isError: boolean;
  /** Повторить запрос (кнопка «Повторить» на экране ошибки, BF-03). */
  refetch: () => void;
  search: string;
  setSearch: (value: string) => void;
  filters: EntityFiltersState;
  setFilters: (next: EntityFiltersState) => void;
  sort: EntityRecordSort | null;
  setSort: (next: EntityRecordSort | null) => void;
  page: number;
  setPage: (page: number) => void;
  pageSize: number;
  setPageSize: (size: 25 | 50 | 100) => void;
  showHidden: boolean;
  setShowHidden: (value: boolean) => void;
  hiddenCount: number;
  filteredCount: number;
};

export function useEntityTablePage(args: {
  entity: Entity | null;
  entities: readonly Entity[];
  enabled: boolean;
  /** Операции, скрытые реестром ДДС для зрителя (исключаются до LIMIT). */
  ddsHiddenRecordIds?: ReadonlySet<string>;
  /** Иерархическая таблица: до 1000 строк без OFFSET, пагинация корней клиентская. */
  hierarchy: boolean;
}): EntityTablePage {
  const { entities, enabled, hierarchy } = args;
  const entityId = args.entity?.id ?? "null";
  const { search, setSearch, filters, setFilters } =
    usePersistedEntityBrowseFilters(entityBrowseFilterStorageKeys(entityId));
  const [sort, setSort] = useLocalStorageState(
    `entity-table-sort:${entityId}`,
    parseEntityRecordSort,
    null,
  );
  const [pageSize, setPageSize] = useLocalStorageState(
    ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
    parseEntityTablePageSize,
    DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  );
  const [page, setPage] = useState(1);
  const [showHidden, setShowHidden] = useState(false);

  // Debounced search — запрос стреляет через 300 мс после последней клавиши.
  const [debouncedSearch, setDebouncedSearch] = useState(search.trim());
  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedSearch(search.trim()),
      DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [search]);

  const hiddenOptionIds = useMemo(() => {
    if (!args.entity) return {};
    const map = getEntityHiddenListOptionIds(args.entity, entities);
    const out: Record<string, string[]> = {};
    for (const [fieldId, ids] of map) {
      const list = [...ids];
      if (list.length > 0) out[fieldId] = list;
    }
    return out;
  }, [args.entity, entities]);

  // Суммы includeInTotal-колонок на сервере (по всему отфильтрованному).
  const totalFieldIds = useMemo(
    () =>
      (args.entity?.fields ?? [])
        .filter((field) => field.includeInTotal)
        .map((field) => field.id),
    [args.entity],
  );
  const facetFieldIds = useMemo(
    () =>
      args.entity
        ? entityBrowseFacetFieldIds(getEntityBrowseFilterFields(args.entity))
        : [],
    [args.entity],
  );

  const filtersKey = JSON.stringify(filters);
  const sortKey = sort ? `${sort.fieldId}:${sort.direction}` : "";
  // Любое изменение запроса сбрасывает страницу (правило клиентского
  // пайплайна; настройка state в рендере — каноничный паттерн React).
  const resetKey = `${debouncedSearch}|${filtersKey}|${sortKey}`;
  const [appliedResetKey, setAppliedResetKey] = useState(resetKey);
  if (appliedResetKey !== resetKey) {
    setAppliedResetKey(resetKey);
    setPage(1);
  }

  const query = useMemo<ErPageQuery | null>(() => {
    if (!enabled) return null;
    const filterFields = (args.entity?.fields ?? []).filter((field) =>
      filters[field.id] ? true : false,
    );
    const erFilters = filtersToEr(filters, filterFields);
    const aggregates: ErAggregate[] = totalFieldIds.map((fieldId) => ({
      key: `total:${fieldId}`,
      op: "sum",
      field: fieldId,
    }));
    const q: ErPageQuery = {
      search: debouncedSearch || null,
      filters: erFilters.length > 0 ? erFilters : undefined,
      sort: sort ? { field: sort.fieldId, dir: sort.direction } : null,
      limit: hierarchy ? HIERARCHY_LIMIT : pageSize,
      aggregates: aggregates.length > 0 ? aggregates : undefined,
      showHidden: showHidden || undefined,
      hiddenOptionIds:
        Object.keys(hiddenOptionIds).length > 0 ? hiddenOptionIds : undefined,
      facets: facetFieldIds.length > 0 ? facetFieldIds : undefined,
    };
    if (!hierarchy) q.offset = (page - 1) * pageSize;
    if (args.ddsHiddenRecordIds && args.ddsHiddenRecordIds.size > 0) {
      q.excludeRecordIds = [...args.ddsHiddenRecordIds];
    }
    return q;
  }, [
    enabled,
    hierarchy,
    pageSize,
    page,
    showHidden,
    debouncedSearch,
    filters,
    sort,
    hiddenOptionIds,
    totalFieldIds,
    facetFieldIds,
    args.entity,
    args.ddsHiddenRecordIds,
  ]);

  const pageQuery = useErRecordsPage(args.entity?.id ?? null, query);
  const data = pageQuery.data ?? null;

  const rows = useMemo(
    () => (data ? data.items.map(toEntityRecord) : []),
    [data],
  );
  const valueContext = useErDisplayValueContext(
    args.entity && data
      ? [{ kind: "page", entityId: args.entity.id, data }]
      : null,
    data?.labels ?? null,
  );

  return {
    rows,
    valueContext,
    labels: data?.labels ?? {},
    totals: data?.total ?? { visible: 0, filtered: 0, hidden: 0 },
    aggregates: data?.aggregates ?? {},
    facets: data?.facets ?? {},
    isPending: pageQuery.isPending,
    isError: pageQuery.isError,
    refetch: () => {
      void pageQuery.refetch();
    },
    search,
    setSearch,
    filters,
    setFilters,
    sort,
    setSort,
    page,
    setPage,
    pageSize,
    setPageSize,
    showHidden,
    setShowHidden,
    hiddenCount: data?.total.hidden ?? 0,
    filteredCount: data?.total.filtered ?? 0,
  };
}
