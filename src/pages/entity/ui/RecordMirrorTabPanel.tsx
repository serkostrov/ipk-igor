import { useMemo, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { RecordLink } from "@/shared/ui/app-location-link";
import { canField, useCurrentRole } from "@/entities/access";
import {
  filterEntityFieldGroupsForTab,
  getEntityFieldDisplayName,
  getEntityFieldGroupArea,
  getEntityFieldGroupName,
  getEntityFieldTabId,
  getEntityTabChecklistValueKey,
  getEntityTabFilesValueKey,
  getEntityTabRecordsValueKey,
  groupEntityFields,
  isEntityFieldVisibleOnRecord,
  isEntityAutomationTasksTab,
  isEntityChecklistTab,
  isEntityFilesTab,
  isEntityHistoryTab,
  isEntityTimeSessionsTab,
  isEntityNameField,
  isEntityRecordsTab,
  isEntityTabWithLinkedEntity,
  PRIMARY_ENTITY_FIELD_GROUP,
  RecordValue,
  resolveEntityMirrorTab,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityTab,
  type EntityValueContext,
} from "@/entities/entity";
import { Loader } from "@/shared/ui/loader";
import { RecordAutomationTasksPanel } from "@/features/automation-tasks";
import { RecordChecklistTabPanel } from "./RecordChecklistTabPanel";
import { RecordEntityTabPanel } from "./RecordEntityTabPanel";
import { RecordFilesTabPanel } from "./RecordFilesTabPanel";
import { RecordHistoryTabPanel } from "./RecordHistoryTabPanel";
import { RecordNotesTabPanel } from "./RecordNotesTabPanel";
import { RecordTimeSessionsTabPanel } from "./RecordTimeSessionsTabPanel";
import {
  isLeadStageArtifactEntity,
  useLeadStageViewOnly,
} from "@/features/hardcode";
import { ServerPageError } from "./ServerPageLimitPlate";
import { useEntityRecordsContext } from "./use-entity-records-context";

type RecordMirrorTabPanelProps = {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  tab: EntityTab;
  onOpenRelation?: (entityId: string, recordId: string) => void;
};

function MirrorEmpty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function MirrorFieldsPanel({
  entity,
  record,
  tab,
  valueContext,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  /** Контекст значений записи-источника (B-08): с сервера, не из стора. */
  valueContext: EntityValueContext;
}) {
  const role = useCurrentRole();

  const groups = useMemo(() => {
    const fields = entity.fields.filter((field) => {
      if (isEntityNameField(field)) return false;
      if (!isEntityFieldVisibleOnRecord(field)) return false;
      if (!canField(role, entity.id, field.id, "view")) return false;
      const groupName = getEntityFieldGroupName(field.group);
      if (groupName === PRIMARY_ENTITY_FIELD_GROUP) return false;
      if (
        getEntityFieldGroupArea(groupName, entity.fieldGroups) === "primary"
      ) {
        return false;
      }
      return getEntityFieldTabId(field) === tab.id;
    });
    return groupEntityFields(
      fields,
      filterEntityFieldGroupsForTab(entity.fieldGroups, tab.id, fields),
    ).filter((group) => group.fields.length > 0);
  }, [entity, role, tab.id]);

  if (groups.length === 0) {
    return <MirrorEmpty>На этой вкладке нет полей.</MirrorEmpty>;
  }

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <section
          key={group.name}
          className="overflow-hidden rounded-xl border border-border bg-card"
        >
          <header className="flex h-9 items-center border-b border-border bg-muted/40 px-4">
            <h3 className="min-w-0 truncate text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              {group.name}
            </h3>
          </header>
          <div className="divide-y divide-border/70">
            {group.fields.map((field: EntityField) => (
              <div
                key={field.id}
                className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] items-center gap-3 px-4 py-2.5"
              >
                <p className="truncate text-xs font-medium text-muted-foreground">
                  {getEntityFieldDisplayName(field)}
                </p>
                <RecordValue
                  ctx={valueContext}
                  entity={entity}
                  record={record}
                  field={field}
                />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function RecordMirrorTabPanel({
  hostEntity,
  hostRecord,
  tab,
  onOpenRelation,
}: RecordMirrorTabPanelProps) {
  const { entities } = useEntityConfig();
  const resolved = resolveEntityMirrorTab(
    tab,
    hostEntity,
    hostRecord,
    entities,
  );
  if (!resolved) {
    return (
      <MirrorEmpty>
        Настройте поле связи и вкладку источника для этой вкладки.
      </MirrorEmpty>
    );
  }

  const { relationField, sourceEntity, sourceRecordId } = resolved;
  if (!sourceRecordId) {
    return (
      <MirrorEmpty>
        В поле «{getEntityFieldDisplayName(relationField)}» не выбрана запись —
        нечего показать.
      </MirrorEmpty>
    );
  }

  return (
    <MirrorSourcePanel
      sourceEntity={sourceEntity}
      sourceRecordId={sourceRecordId}
      sourceTab={resolved.sourceTab}
      relationLabel={getEntityFieldDisplayName(relationField)}
      onOpenRelation={onOpenRelation}
    />
  );
}

/**
 * Tab of the source record, mirrored onto the host card (B-08). The source
 * record is loaded by id with all its fields and the tab's stored content —
 * the host card's `related` carry stored values only, without computed cells,
 * and the local store may hold nothing (cold start).
 */
function MirrorSourcePanel({
  sourceEntity,
  sourceRecordId,
  sourceTab,
  relationLabel,
  onOpenRelation,
}: {
  sourceEntity: Entity;
  sourceRecordId: string;
  sourceTab: EntityTab;
  relationLabel: string;
  onOpenRelation?: (entityId: string, recordId: string) => void;
}) {
  const { entities } = useEntityConfig();
  const valueKeys = useMemo(
    () => [
      getEntityTabFilesValueKey(sourceTab.id),
      getEntityTabRecordsValueKey(sourceTab.id),
      getEntityTabChecklistValueKey(sourceTab.id),
    ],
    [sourceTab.id],
  );
  const source = useEntityRecordsContext(
    sourceEntity,
    [sourceRecordId],
    valueKeys,
  );
  const record = source.records[0] ?? null;
  const sourceViewOnly = useLeadStageViewOnly(sourceEntity, record);

  if (source.query.isPending) {
    return <Loader block label="Загрузка…" />;
  }
  if (source.query.isError) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ServerPageError onRetry={() => void source.query.refetch()} />
      </div>
    );
  }

  if (!record) {
    return (
      <MirrorEmpty>
        Запись из поля «{relationLabel}» не найдена или недоступна.
      </MirrorEmpty>
    );
  }

  const nameField =
    sourceEntity.fields.find((field) => isEntityNameField(field)) ?? null;
  const sourceTitle = nameField
    ? record.values[nameField.id]?.trim() || "Без названия"
    : "Запись";

  const openSource =
    onOpenRelation != null
      ? () => onOpenRelation(sourceEntity.id, record.id)
      : undefined;

  const header = (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
      <p className="min-w-0 text-xs text-muted-foreground">
        Данные записи «{sourceTitle}» · вкладка «{sourceTab.name}»
      </p>
      {openSource ? (
        <RecordLink
          entityId={sourceEntity.id}
          recordId={record.id}
          onNavigate={openSource}
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-foreground hover:bg-muted"
        >
          Открыть
          <ArrowUpRight className="size-3.5" />
        </RecordLink>
      ) : null}
    </div>
  );

  const body: ReactNode = (() => {
    if (isEntityTabWithLinkedEntity(sourceTab) && sourceTab.linkedEntityId) {
      const linkedEntity =
        entities.find((item) => item.id === sourceTab.linkedEntityId) ?? null;
      return linkedEntity ? (
        <RecordEntityTabPanel
          tab={sourceTab}
          linkedEntity={linkedEntity}
          parentEntityId={sourceEntity.id}
          parentRecordId={record.id}
          entities={entities}
          onOpenRelation={onOpenRelation}
          readOnly={sourceViewOnly && isLeadStageArtifactEntity(linkedEntity)}
        />
      ) : (
        <MirrorEmpty>Связанная сущность не найдена.</MirrorEmpty>
      );
    }
    if (isEntityRecordsTab(sourceTab)) {
      return (
        <RecordNotesTabPanel
          entity={sourceEntity}
          record={record}
          tab={sourceTab}
          readOnly={sourceViewOnly}
        />
      );
    }
    if (isEntityChecklistTab(sourceTab)) {
      return (
        <RecordChecklistTabPanel
          entity={sourceEntity}
          record={record}
          tab={sourceTab}
          readOnly={sourceViewOnly}
        />
      );
    }
    if (isEntityFilesTab(sourceTab)) {
      return (
        <RecordFilesTabPanel
          entity={sourceEntity}
          record={record}
          tab={sourceTab}
          readOnly={sourceViewOnly}
        />
      );
    }
    if (isEntityHistoryTab(sourceTab)) {
      return (
        <RecordHistoryTabPanel
          entity={sourceEntity}
          record={record}
          tab={sourceTab}
        />
      );
    }
    if (isEntityTimeSessionsTab(sourceTab)) {
      return (
        <RecordTimeSessionsTabPanel
          entity={sourceEntity}
          record={record}
          tab={sourceTab}
        />
      );
    }
    if (isEntityAutomationTasksTab(sourceTab)) {
      return (
        <RecordAutomationTasksPanel
          entityId={sourceEntity.id}
          recordId={record.id}
        />
      );
    }
    return (
      <MirrorFieldsPanel
        entity={sourceEntity}
        record={record}
        tab={sourceTab}
        valueContext={source.valueContext}
      />
    );
  })();

  return (
    <div>
      {header}
      {body}
    </div>
  );
}
