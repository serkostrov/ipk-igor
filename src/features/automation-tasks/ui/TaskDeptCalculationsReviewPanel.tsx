/**
 * «Расчёты отделов» on GIP / chief final-cost tasks when the template has no
 * related asks — same table as TaskRelatedAskFields, without field asks.
 */

import { useMemo, useState } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useCurrentRole } from "@/entities/access";
import {
  collectDeptCalculationRecordsForParent,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  isDeptCalculationsEntity,
  isEntityRelationLikeFieldType,
  runAsTaskFormWrite,
  updateEntityRecord,
  useCurrentUserRecordId,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { getSessionUser } from "@/entities/session";
import {
  filterDeptCalculationRecordsForAssignee,
  isTkpAnalysisEntity,
  isTkpDepartmentHeadRole,
  isTkpDeptCalculationsBrowseOnlyRole,
  isTkpGipRole,
  isTkpLeadGipRole,
  resolveEditableDeptCalculationRecordIds,
} from "@/features/hardcode";
import { DeptCalculationsView } from "@/pages/entity/ui/DeptCalculationsView";
import { EntityRecordDialog } from "@/pages/entity/ui/EntityRecordDialog";

const EMPTY_RECORDS: EntityRecord[] = [];

async function loadDeptCalculationsForParent(
  deptEntity: Entity,
  parent: { entity: Entity; record: EntityRecord },
): Promise<EntityRecord[]> {
  // Prefer DB-backed belonging lookup — page scope often has no child entity.
  const parentFields = deptEntity.fields.filter(
    (field) =>
      isEntityRelationLikeFieldType(field.type) &&
      getEntityRelationTargetId(field) === parent.entity.id,
  );
  const byLink = new Map<string, EntityRecord>();
  for (const field of parentFields) {
    const rows = await getEntityRecordsLinkedByField(
      deptEntity,
      field.id,
      parent.record.id,
    );
    for (const row of rows) byLink.set(row.id, row);
  }
  if (byLink.size > 0) return [...byLink.values()];
  return collectDeptCalculationRecordsForParent(deptEntity, {
    entity: parent.entity,
    recordId: parent.record.id,
  });
}

export function TaskDeptCalculationsReviewPanel({
  parentEntity,
  parentRecord,
  assigneeUserId = null,
  readOnly = false,
  /** Chief / GIP final review: every department, not assignee-scoped. */
  forceShowAll = false,
}: {
  parentEntity: Entity;
  parentRecord: EntityRecord;
  assigneeUserId?: string | null;
  readOnly?: boolean;
  forceShowAll?: boolean;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  const restrictToOwnDepartments =
    !forceShowAll && isTkpDepartmentHeadRole(role);
  const browseOnlyDeptCalcs = isTkpDeptCalculationsBrowseOnlyRole(role);
  const forceLeadGip = !readOnly && isTkpLeadGipRole(role);
  const forceShowAllDepartments =
    forceShowAll || isTkpGipRole(role) || browseOnlyDeptCalcs;
  const [editingDeptRecord, setEditingDeptRecord] =
    useState<EntityRecord | null>(null);

  const softFillParent = useMemo(() => {
    if (!isTkpAnalysisEntity(parentEntity)) return null;
    return { entity: parentEntity, record: parentRecord };
  }, [parentEntity, parentRecord]);

  const viewerUserIds = useMemo(() => {
    const sessionId = getSessionUser()?.id ?? null;
    return [assigneeUserId, currentUserRecordId, sessionId].filter(
      (id): id is string => Boolean(id),
    );
  }, [assigneeUserId, currentUserRecordId]);

  const deptEntity = useMemo(
    () => entities.find((item) => isDeptCalculationsEntity(item)) ?? null,
    [entities],
  );

  const recordsValue = useAsyncValue(async () => {
    if (!deptEntity || !softFillParent) return EMPTY_RECORDS;
    const loaded = await loadDeptCalculationsForParent(
      deptEntity,
      softFillParent,
    );
    return filterDeptCalculationRecordsForAssignee({
      entity: deptEntity,
      records: loaded,
      entities,
      assigneeUserId,
      assigneeUserIds: viewerUserIds,
      leadParent: softFillParent,
      restrictToOwnDepartments,
      forceShowAllDepartments,
    });
  }, [
    assigneeUserId,
    deptEntity,
    entities,
    forceShowAllDepartments,
    restrictToOwnDepartments,
    softFillParent,
    viewerUserIds,
  ]);
  const records =
    recordsValue.status === "ready" ? recordsValue.value : EMPTY_RECORDS;

  const editableIdsValue = useAsyncValue(async () => {
    if (!deptEntity || !softFillParent) return new Set<string>();
    if (readOnly || browseOnlyDeptCalcs) {
      return new Set<string>();
    }
    return resolveEditableDeptCalculationRecordIds({
      entity: deptEntity,
      records,
      entities,
      assigneeUserId,
      assigneeUserIds: viewerUserIds,
      leadParent: softFillParent,
      restrictToOwnDepartments,
      forceLeadGip,
    });
  }, [
    assigneeUserId,
    browseOnlyDeptCalcs,
    deptEntity,
    entities,
    forceLeadGip,
    readOnly,
    records,
    restrictToOwnDepartments,
    softFillParent,
    viewerUserIds,
  ]);
  const editableRecordIds =
    editableIdsValue.status === "ready"
      ? editableIdsValue.value
      : browseOnlyDeptCalcs || restrictToOwnDepartments
        ? new Set<string>()
        : null;

  if (!deptEntity || !softFillParent) return null;

  return (
    <div
      className="flex flex-col gap-2"
      data-testid="task-dept-calculations-review"
    >
      <div className="flex flex-col gap-0.5">
        <p className="truncate text-[11px] font-medium text-foreground">
          {deptEntity.namePlural.trim() ||
            deptEntity.name.trim() ||
            "Расчёты отделов"}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Состав каждой суммы раскрывается до отдела и строки расчёта
        </p>
      </div>
      {records.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border/80 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground">
          Нет расчётов отделов. Дождитесь заполнения на предыдущем шаге.
        </p>
      ) : (
        <DeptCalculationsView
          entity={deptEntity}
          records={records}
          leadParent={softFillParent}
          editableRecordIds={
            readOnly || editableRecordIds == null
              ? new Set()
              : editableRecordIds
          }
          onEditRecord={
            readOnly || restrictToOwnDepartments || browseOnlyDeptCalcs
              ? undefined
              : (record) => setEditingDeptRecord(record)
          }
        />
      )}
      {editingDeptRecord &&
      !restrictToOwnDepartments &&
      !browseOnlyDeptCalcs ? (
        <EntityRecordDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditingDeptRecord(null);
          }}
          entity={deptEntity}
          record={editingDeptRecord}
          entities={entities}
          softFillParent={softFillParent}
          onSubmit={async (nextValues) => {
            await runAsTaskFormWrite(() =>
              updateEntityRecord(
                deptEntity.id,
                editingDeptRecord.id,
                nextValues,
              ),
            );
            setEditingDeptRecord(null);
          }}
        />
      ) : null}
    </div>
  );
}
