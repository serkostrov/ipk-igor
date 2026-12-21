import { useMemo } from "react";
import { AsyncValue } from "@/shared/ui/async-value";
import { Button } from "@/shared/ui/button";
import {
  getEntityRecordById,
  usePageRecordScope,
  type Entity,
} from "@/entities/entity";
import { entityListLocation, useAppNavigate } from "@/shared/lib/navigation";
import { EntityPageSkeleton } from "./EntityListPage";
import { EntityRecordPage } from "./EntityRecordPage";

type EntityRecordRouteProps = {
  entity: Entity;
  recordId: string;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

/**
 * The record route of an entity page (`/e/:entityId/r/:recordId`). The record
 * itself still comes from the page records; its own source moves to the card
 * task (B-08).
 */
export function EntityRecordRoute({
  entity,
  recordId,
  onOpenRelation,
}: EntityRecordRouteProps) {
  const { ready: pageRecordsReady } = usePageRecordScope([entity.id]);
  const viewingRecord = useMemo(
    () => getEntityRecordById(entity, recordId),
    [entity, recordId],
  );
  const { replace, back } = useAppNavigate();

  if (!pageRecordsReady) {
    return <EntityPageSkeleton />;
  }

  return (
    <AsyncValue promise={viewingRecord}>
      {(record) => {
        if (!record) {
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
      }}
    </AsyncValue>
  );
}
