import {
  toEntityRecord,
  useErDisplayValueContext,
  useErRecord,
  type Entity,
} from "@/entities/entity";
import { entityListLocation, useAppNavigate } from "@/shared/lib/navigation";
import { Button } from "@/shared/ui/button";
import {
  isPaymentRegistryEntity,
  isPaymentRegistryPaidRecord,
} from "@/features/hardcode";
import { EntityPageSkeleton } from "./EntityListPage";
import { EntityRecordPage } from "./EntityRecordPage";

type EntityRecordRouteProps = {
  entity: Entity;
  recordId: string;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

/**
 * Единый экран-сообщение маршрута записи: заголовок, текст, одна-две кнопки.
 * Ошибка загрузки, «не найдено» и «нет доступа» — разные экраны (BF-02).
 */
function RecordRouteNotice({
  title,
  description,
  retryAction,
  secondaryAction,
}: {
  title: string;
  description: string;
  retryAction?: () => void;
  secondaryAction: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      <div className="mt-4 flex items-center gap-2">
        {retryAction ? (
          <Button type="button" className="w-fit" onClick={retryAction}>
            Повторить
          </Button>
        ) : null}
        <Button
          type="button"
          variant={retryAction ? "outline" : "default"}
          className="w-fit"
          onClick={secondaryAction.onClick}
        >
          {secondaryAction.label}
        </Button>
      </div>
    </div>
  );
}

/**
 * The record route of an entity page (`/e/:entityId/r/:recordId`).
 * The record comes from `er_record_get` — the store is not read (B-08).
 */
export function EntityRecordRoute({
  entity,
  recordId,
  onOpenRelation,
}: EntityRecordRouteProps) {
  const { data, isPending, isError, refetch } = useErRecord(
    recordId,
    entity.id,
  );
  const { replace, back } = useAppNavigate();
  const goToList = () => replace(entityListLocation(entity.id));
  // Контекст значений карточки — из ответа `er_record_get` (BF-12): запись,
  // её related-записи и labels уже в ответе, стор не читается.
  const serverValueContext = useErDisplayValueContext(
    data && data.record ? [{ kind: "record", data }] : null,
    data?.labels ?? null,
  );

  if (isPending) {
    return <EntityPageSkeleton />;
  }

  if (isError) {
    return (
      <RecordRouteNotice
        title="Не удалось загрузить запись"
        description="Проверьте соединение и повторите попытку."
        retryAction={() => void refetch()}
        secondaryAction={{ label: "К списку", onClick: goToList }}
      />
    );
  }

  if (!data) {
    return <EntityPageSkeleton />;
  }

  if (data.status === "not_found") {
    return (
      <RecordRouteNotice
        title="Запись не найдена"
        description="Возможно, она была удалена."
        secondaryAction={{ label: "К списку", onClick: goToList }}
      />
    );
  }

  if (data.status === "forbidden" || !data.record) {
    return (
      <RecordRouteNotice
        title="Нет доступа"
        description="Недостаточно прав для просмотра этой записи."
        secondaryAction={{ label: "К списку", onClick: goToList }}
      />
    );
  }

  const record = toEntityRecord(data.record);

  if (
    isPaymentRegistryEntity(entity) &&
    isPaymentRegistryPaidRecord(entity, record)
  ) {
    return (
      <RecordRouteNotice
        title="Оплата проведена"
        description="Эта запись больше не входит в реестр платежей."
        secondaryAction={{ label: "К реестру", onClick: goToList }}
      />
    );
  }

  return (
    <EntityRecordPage
      key={`${entity.id}-${record.id}`}
      entity={entity}
      record={record}
      serverValueContext={serverValueContext}
      onBack={() => back(entityListLocation(entity.id))}
      onDeleted={() => replace(entityListLocation(entity.id))}
      onOpenRelation={onOpenRelation}
    />
  );
}
