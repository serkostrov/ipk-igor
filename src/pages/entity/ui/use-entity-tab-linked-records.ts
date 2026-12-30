import { useMemo } from "react";
import {
  keepPreviousData,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { queryClient } from "@/shared/api/query-client";
import {
  ER_DISABLED_KEY,
  erKeys,
  erQueryHash,
  erRecordsLinked,
  toEntityRecord,
  useErDisplayValueContext,
  useErRecordsByIds,
  useErUid,
  useRecordChanges,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
  type ErLinkedResult,
  type ErRecordSource,
  type ErRecordView,
  type ErRecordsByIdsResult,
} from "@/entities/entity";

/** One read of a tab's children per link field — the server caps a page here. */
export const TAB_LINKED_LIMIT = 1000;
const TAB_LINKED_QUERY = { limit: TAB_LINKED_LIMIT };

export type EntityTabLinkedRecords = {
  /** First load: no answer yet from a link field or from the ids. */
  isPending: boolean;
  /** A request failed — the error screen instead of «Нет записей». */
  isError: boolean;
  error: Error | null;
  /** A page is cut by the limit: not every child is shown. */
  truncated: boolean;
  refetch: () => void;
  records: EntityRecord[];
  /** Value context over the children and their labels. */
  valueContext: EntityValueContext;
};

/**
 * Children of one tab in the order of `collectLinkedTabRecordIds`: link
 * fields first, then the ids in their order (outgoing self-links of the
 * tab, `extraIds`). An id met twice is taken once.
 */
export function mergeEntityTabLinkedRecords(
  pages: readonly (ErLinkedResult | undefined)[],
  byIds: { ids: readonly string[]; data: ErRecordsByIdsResult | null },
): EntityRecord[] {
  const seen = new Set<string>();
  const records: EntityRecord[] = [];
  const push = (view: ErRecordView) => {
    if (seen.has(view.id)) return;
    seen.add(view.id);
    records.push(toEntityRecord(view));
  };
  for (const page of pages) {
    for (const item of page?.items ?? []) push(item);
  }
  const byId = new Map(
    (byIds.data?.records ?? []).map((record) => [record.id, record]),
  );
  for (const id of byIds.ids) {
    const record = byId.get(id);
    if (record) push(record);
  }
  return records;
}

function combineTabPages(results: UseQueryResult<ErLinkedResult>[]) {
  const error = results.find((result) => result.isError)?.error ?? null;
  return {
    pages: results.map((result) => result.data),
    isPending: results.some((result) => result.isPending),
    isError: error != null,
    error,
    truncated: results.some(
      (result) =>
        result.data != null &&
        result.data.total.filtered > result.data.items.length,
    ),
  };
}

/**
 * Список вкладки-ребёнка на серверных данных (B-08, п. 5).
 *
 * Дети читаются по каждому полю-связи «ребёнок → родитель» вкладки: страница
 * `er_records_linked` на поле — видимость применяет сервер, вычисляемые
 * поля и метки приходят в ответе. Записи по id вне полей-связи (исходящие
 * ссылки самоссылочной вкладки, `extraIds`) грузятся `er_records_by_ids`.
 * Запасной родитель `collectRecordsLinkedToParent` не нужен: набор полей
 * вкладки уже включает каждое поле-связь на родителя.
 *
 * Пока вкладка открыта, она подписана на изменения сущности — правка из
 * другой вкладки обновляет список.
 */
export function useEntityTabLinkedRecords(
  entity: Entity | null,
  /** Child → parent link fields of the tab (`resolveEntityTabParentLinkFieldIds`). */
  linkFieldIds: readonly string[],
  parentRecordId: string | null,
  /** Ids besides the link fields. */
  extraIds: readonly string[] | null,
  options?: { enabled?: boolean },
): EntityTabLinkedRecords {
  const uid = useErUid();
  const active =
    (options?.enabled ?? true) &&
    uid != null &&
    entity != null &&
    parentRecordId != null;
  const combined = useQueries({
    queries: linkFieldIds.map((fieldId) => ({
      queryKey:
        active && uid && entity
          ? [
              ...erKeys.linked(uid, entity.id),
              erQueryHash({
                fieldId,
                recordId: parentRecordId,
                query: TAB_LINKED_QUERY,
              }),
            ]
          : ER_DISABLED_KEY,
      queryFn: () =>
        erRecordsLinked(entity!.id, fieldId, parentRecordId!, TAB_LINKED_QUERY),
      enabled: active,
      placeholderData: keepPreviousData,
    })),
    combine: combineTabPages,
  });
  const { pages } = combined;
  const extraIdsKey = JSON.stringify(extraIds ?? []);
  const extraList = useMemo(
    () => extraIds ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `extraIdsKey` serialises `extraIds`
    [extraIdsKey],
  );
  const extras = useErRecordsByIds(active ? extraList : null, {
    fieldIds: entity?.fields.map((field) => field.id),
  });
  useRecordChanges(
    active && entity ? [{ kind: "records", entityId: entity.id }] : [],
  );

  const records = useMemo(
    () =>
      mergeEntityTabLinkedRecords(pages, {
        ids: extraList,
        data: extras.data ?? null,
      }),
    [pages, extraList, extras.data],
  );
  const sources = useMemo<ErRecordSource[]>(() => {
    const list: ErRecordSource[] = [];
    if (entity) {
      for (const page of pages) {
        if (page) list.push({ kind: "page", entityId: entity.id, data: page });
      }
    }
    if (extras.data) list.push({ kind: "byIds", data: extras.data });
    return list;
  }, [entity, pages, extras.data]);
  const valueContext = useErDisplayValueContext(sources);

  return {
    isPending:
      active &&
      (combined.isPending || (extraList.length > 0 && extras.isPending)),
    isError: combined.isError || extras.isError,
    error: combined.error ?? extras.error,
    truncated: combined.truncated,
    refetch: () => {
      if (uid != null && entity != null) {
        void queryClient.refetchQueries(
          { queryKey: erKeys.linked(uid, entity.id) },
          { cancelRefetch: true },
        );
      }
      void extras.refetch();
    },
    records,
    valueContext,
  };
}
