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

export type EntityRecordsContext = {
  /** Состояние `er_records_by_ids`: `isPending` — грузится, `isError` — экран ошибки. */
  query: UseQueryResult<ErRecordsByIdsResult>;
  /** Контекст значений по загруженным записям и их меткам. */
  valueContext: EntityValueContext;
  records: EntityRecord[];
};

/**
 * Записи одной сущности по id (диалоги расшифровок B-07, зеркала вкладок
 * B-08): грузятся с сервера, никогда — вся сущность. Видимость определяет
 * сервер, как в таблице: id, которых зритель не видит, приходят в
 * `missingIds`, а не в `records`.
 *
 * Запрашиваются все поля сущности: экраны показывают, ищут и фильтруют по
 * любому полю, а вычисляемые поля (формулы, lookup) сервер считает только для
 * запрошенных. Служебные ключи вкладок (`__tab_files__:*`, `__tab_records__:*`,
 * `__tab_checklist__:*`) — не поля, сервер отдаёт их только по имени: их
 * передаёт `valueKeys` экран, который показывает или правит содержимое вкладки
 * (без них правка записала бы пустой список поверх сохранённого).
 *
 * Пока записи нужны, экран подписан на изменения сущности — правка из другой
 * вкладки обновляет его.
 */
export function useEntityRecordsContext(
  entity: Entity,
  /** `null` — ничего не грузить (экран закрыт или записи передал вызывающий). */
  recordIds: readonly string[] | null,
  valueKeys: readonly string[] = [],
): EntityRecordsContext {
  const fieldIds = useMemo(
    () => [...entity.fields.map((field) => field.id), ...valueKeys],
    [entity, valueKeys],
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
