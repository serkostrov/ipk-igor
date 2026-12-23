import { toEntityRecord, useErRecord, type Entity } from "@/entities/entity";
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
 * The record route of an entity page (`/e/:entityId/r/:recordId`).
 * The record comes from `er_record_get` — the store is not read (B-08).
 */
export function EntityRecordRoute({
  entity,
  recordId,
  onOpenRelation,
}: EntityRecordRouteProps) {
  const { data, isPending, isError } = useErRecord(recordId, entity.id);
  const { replace, back } = useAppNavigate();

  if (isPending) {
    return <EntityPageSkeleton />;
  }

  if (isError || !data) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          Запись не найдена
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Возможно, она была удалена.
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 w-fit"
          onClick={() => replace(entityListLocation(entity.id))}
        >
          К списку
        </Button>
      </div>
    );
  }

  if (data.status === "not_found") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          Запись не найдена
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Возможно, она была удалена.
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 w-fit"
          onClick={() => replace(entityListLocation(entity.id))}
        >
          К списку
        </Button>
      </div>
    );
  }

  if (data.status === "forbidden" || !data.record) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Нет доступа</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Недостаточно прав для просмотра этой записи.
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 w-fit"
          onClick={() => replace(entityListLocation(entity.id))}
        >
          К списку
        </Button>
      </div>
    );
  }

  const record = toEntityRecord(data.record);

  if (
    isPaymentRegistryEntity(entity) &&
    isPaymentRegistryPaidRecord(entity, record)
  ) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          Оплата проведена
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Эта запись больше не входит в реестр платежей.
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 w-fit"
          onClick={() => replace(entityListLocation(entity.id))}
        >
          К реестру
        </Button>
      </div>
    );
  }

  return (
    <EntityRecordPage
      key={`${entity.id}-${record.id}`}
      entity={entity}
      record={record}
      onBack={() => back(entityListLocation(entity.id))}
      onDeleted={() => replace(entityListLocation(entity.id))}
      onOpenRelation={onOpenRelation}
    />
  );
}
