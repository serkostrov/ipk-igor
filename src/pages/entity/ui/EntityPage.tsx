import {
  isEntityInternal,
  useEntityConfig,
  useEntityStatus,
} from "@/entities/entity";
import { EntityListPage, EntityPageSkeleton } from "./EntityListPage";
import { EntityRecordRoute } from "./EntityRecordRoute";

type EntityPageProps = {
  entityId: string;
  /** Record id from the URL (`/e/:entityId/r/:recordId`), or null for list. */
  recordId?: string | null;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

/**
 * The entity route fork. Only reads the entity schema: the data hooks of the
 * list live in `EntityListPage`, the ones of the card in `EntityRecordRoute` —
 * so opening a card runs none of the list's record work (B-01).
 */
export function EntityPage({
  entityId,
  recordId = null,
  onOpenRelation,
}: EntityPageProps) {
  const { entities } = useEntityConfig();
  const status = useEntityStatus();
  const entity = entities.find((item) => item.id === entityId);

  if (status === "idle" || status === "loading") {
    return <EntityPageSkeleton />;
  }

  if (!entity) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-8">
        <h1 className="text-2xl font-semibold tracking-tight">
          Сущность не найдена
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Возможно, она была удалена.
        </p>
      </div>
    );
  }

  if (!isEntityInternal(entity) && recordId) {
    return (
      <EntityRecordRoute
        entity={entity}
        recordId={recordId}
        onOpenRelation={onOpenRelation}
      />
    );
  }

  return <EntityListPage entity={entity} onOpenRelation={onOpenRelation} />;
}
