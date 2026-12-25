/**
 * Общие состояния серверной страницы для таблицы и канбана (BF-03):
 * скелетон первой загрузки, ошибка с «Повторить» и плашка «Показаны
 * первые N записей», когда ответ обрезан лимитом.
 */

import { Button } from "@/shared/ui/button";

/** Первая загрузка `er_records_page` — вместо пустого состояния. */
export function ServerPageSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-8">
      <div className="h-5 w-44 animate-pulse rounded bg-muted" />
    </div>
  );
}

/** Ошибка загрузки `er_records_page` — не «нет записей», а явный экран. */
export function ServerPageError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-sm text-muted-foreground">
        Не удалось загрузить записи
      </p>
      <Button type="button" variant="outline" onClick={onRetry}>
        Повторить
      </Button>
    </div>
  );
}

/** Ответ обрезан лимитом (иерархия/канбан 1000, сессии 200). */
export function ServerPageLimitPlate({
  shown,
  total,
}: {
  shown: number;
  /** Всего записей в выборке — тогда текст «первые shown из total». */
  total?: number;
}) {
  return (
    <p className="shrink-0 text-xs text-muted-foreground">
      {total != null ? (
        <>
          Показаны первые {shown.toLocaleString("ru-RU")} из{" "}
          {total.toLocaleString("ru-RU")} записей.
        </>
      ) : (
        <>
          Показаны первые {shown.toLocaleString("ru-RU")} записей — уточните
          поиск или фильтры.
        </>
      )}
    </p>
  );
}
