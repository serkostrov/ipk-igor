import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  toEntityRecord,
  useErDisplayValueContext,
  useErRecordsByIds,
  useRecordChanges,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
  type ErRecordsByIdsResult,
} from "@/entities/entity";

export type TimelineCellRecords = {
  /** Состояние `er_records_by_ids`: `isPending` — грузится, `isError` — экран ошибки. */
  query: UseQueryResult<ErRecordsByIdsResult>;
  /** Контекст значений по загруженным записям и их меткам. */
  valueContext: EntityValueContext;
  records: EntityRecord[];
};

/**
 * Записи за ячейкой таймлайна / отчёта (B-07): грузятся по id с сервера,
 * никогда — вся сущность. Видимость определяет сервер, как в таблице: id,
 * которых зритель не видит, приходят в `missingIds`, а не в `records`.
 *
 * Запрашиваются все поля сущности: диалог ищет и фильтрует по любому полю, а
 * вычисляемые поля (формулы, lookup) сервер считает только для запрошенных.
 * Пока записи нужны, диалог подписан на изменения сущности — правка из другой
 * вкладки обновляет открытый диалог.
 */
export function useTimelineCellRecords(
  entity: Entity,
  /** `null` — ничего не грузить (диалог закрыт или записи передал вызывающий). */
  recordIds: readonly string[] | null,
): TimelineCellRecords {
  const fieldIds = useMemo(
    () => entity.fields.map((field) => field.id),
    [entity],
  );
  const query = useErRecordsByIds(recordIds, { fieldIds });
  useRecordChanges(recordIds ? [{ kind: "records", entityId: entity.id }] : []);

  const data = query.data ?? null;
  const valueContext = useErDisplayValueContext(
    data ? [{ kind: "byIds", data }] : null,
    data?.labels,
  );
  const records = useMemo(
    () => (data ? data.records.map(toEntityRecord) : []),
    [data],
  );

  return { query, valueContext, records };
}
