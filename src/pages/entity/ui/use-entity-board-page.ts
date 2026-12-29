/**
 * Контейнер данных доски (B-07): записи доски — одна серверная страница
 * до 1000 строк без OFFSET (доска ищет и фильтрует их на клиенте, как и
 * раньше; реестр платежей на PROD — сотни записей), значения — через
 * серверский контекст. Видимость и правило скрытых опций применяет сервер.
 */

import { useMemo, useState } from "react";
import {
  entityBrowseFacetFieldIds,
  getEntityHiddenListOptionIds,
  toEntityRecord,
  useErDisplayValueContext,
  useErRecordsPage,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
  type ErLabels,
  type ErPageQuery,
  type ErTotals,
} from "@/entities/entity";
import { getEntityBrowseFilterFields } from "./EntityBrowseFilters";

export const BOARD_PAGE_LIMIT = 1000;

export type EntityBoardPage = {
  rows: EntityRecord[];
  valueContext: EntityValueContext;
  /** Метки всех id, на которые ссылаются строки — опции фильтров-связей. */
  labels: ErLabels;
  /** fieldId → distinct id над видимым множеством — опции фильтров доски. */
  facets: Record<string, string[]>;
  totals: ErTotals;
  hiddenCount: number;
  showHidden: boolean;
  setShowHidden: (value: boolean) => void;
  /** Скрытые опции списков по определению сущности. */
  hiddenOptionIds: Map<string, Set<string>>;
  isPending: boolean;
  isError: boolean;
  refetch: () => void;
};

export function useEntityBoardPage(args: {
  entity: Entity | null;
  entities: readonly Entity[];
  enabled: boolean;
}): EntityBoardPage {
  const { entity, enabled } = args;
  const [showHidden, setShowHidden] = useState(false);

  const hiddenOptionIds = useMemo(
    () =>
      entity
        ? getEntityHiddenListOptionIds(entity, args.entities)
        : new Map<string, Set<string>>(),
    [entity, args.entities],
  );
  const facetFieldIds = useMemo(
    () =>
      entity
        ? entityBrowseFacetFieldIds(getEntityBrowseFilterFields(entity))
        : [],
    [entity],
  );

  const query = useMemo<ErPageQuery | null>(() => {
    if (!enabled || !entity) return null;
    const hidden: Record<string, string[]> = {};
    for (const [fieldId, ids] of hiddenOptionIds) {
      const list = [...ids];
      if (list.length > 0) hidden[fieldId] = list;
    }
    return {
      limit: BOARD_PAGE_LIMIT,
      showHidden: showHidden || undefined,
      hiddenOptionIds: Object.keys(hidden).length > 0 ? hidden : undefined,
      facets: facetFieldIds.length > 0 ? facetFieldIds : undefined,
    };
  }, [enabled, entity, facetFieldIds, hiddenOptionIds, showHidden]);

  const page = useErRecordsPage(entity?.id ?? null, query);
  const data = page.data ?? null;

  const rows = useMemo(
    () => (data ? data.items.map(toEntityRecord) : []),
    [data],
  );
  const valueContext = useErDisplayValueContext(
    entity && data ? [{ kind: "page", entityId: entity.id, data }] : null,
    data?.labels ?? null,
  );

  return {
    rows,
    valueContext,
    labels: data?.labels ?? {},
    facets: data?.facets ?? {},
    totals: data?.total ?? { visible: 0, filtered: 0, hidden: 0 },
    hiddenCount: data?.total.hidden ?? 0,
    showHidden,
    setShowHidden,
    hiddenOptionIds,
    isPending: page.isPending,
    isError: page.isError,
    refetch: () => {
      void page.refetch();
    },
  };
}
