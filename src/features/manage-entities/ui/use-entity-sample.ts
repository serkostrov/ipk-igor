import { useMemo } from "react";
import {
  toEntityRecord,
  useErDisplayValueContext,
  useErRecordsPage,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
  type ErPageQuery,
} from "@/entities/entity";

/** Образец для предпросмотра — первая строка серверной страницы (B-09).
 *  Тот же ключ запроса, что у `useFirstEntityRecord`, — общая запись кэша. */
const SAMPLE_QUERY: ErPageQuery = { limit: 1 };

/**
 * Первая запись сущности для предпросмотров в редакторах настроек (BF-09):
 * значения, серверный контекст значений и явные состояния «нет записей» /
 * «ошибка загрузки» вместо молчаливого пустого предпросмотра.
 */
export function useEntitySampleContext(entity: Entity | null | undefined): {
  /** Образец записи (null, пока данные не дошли). */
  sample: EntityRecord | null;
  /** Серверный контекст значений по странице-образцу. */
  valueContext: EntityValueContext;
  /** Сущность успешно прочитана, но записей нет. */
  isEmpty: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const page = useErRecordsPage(entity?.id ?? null, SAMPLE_QUERY);
  const valueContext = useErDisplayValueContext(
    entity && page.data
      ? [{ kind: "page", entityId: entity.id, data: page.data }]
      : null,
    page.data?.labels ?? null,
  );
  const sample = useMemo(
    () => (page.data?.items[0] ? toEntityRecord(page.data.items[0]) : null),
    [page.data],
  );
  return {
    sample,
    valueContext,
    isEmpty: page.isSuccess && !sample,
    isError: page.isError,
    refetch: () => {
      void page.refetch();
    },
  };
}
