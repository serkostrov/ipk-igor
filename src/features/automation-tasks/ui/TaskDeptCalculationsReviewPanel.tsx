/**
 * «Расчёты отделов» on GIP / chief final-cost tasks when the template has no
 * related asks — same table as TaskRelatedAskFields, without field asks.
 */

import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useCurrentRole } from "@/entities/access";
import {
  isDeptCalculationsEntity,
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
  roleCanEditDeptCalculations,
  isTkpGipRole,
  isTkpLeadGipRole,
  resolveEditableDeptCalculationRecordIds,
  useDeptCalcRows,
} from "@/features/hardcode";
import { DeptCalculationsView } from "@/pages/entity/ui/DeptCalculationsView";

const EMPTY_RECORDS: EntityRecord[] = [];

export function TaskDeptCalculationsReviewPanel({
  taskId,
  parentEntity,
  parentRecord,
  assigneeUserId = null,
  readOnly = false,
  /** Chief / GIP final review: every department, not assignee-scoped. */
  forceShowAll = false,
  onlyRecordIds = null,
}: {
  /** The task on screen: opens the rows when the role scope hides the TKP. */
  taskId: string;
  parentEntity: Entity;
  parentRecord: EntityRecord;
  assigneeUserId?: string | null;
  readOnly?: boolean;
  forceShowAll?: boolean;
  /** When set, the table shows only these calculation rows. */
  onlyRecordIds?: ReadonlySet<string> | null;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  const deptEntity = useMemo(
    () => entities.find((item) => isDeptCalculationsEntity(item)) ?? null,
    [entities],
  );
  const restrictToOwnDepartments =
    !forceShowAll && isTkpDepartmentHeadRole(role);
  const browseOnlyDeptCalcs = isTkpDeptCalculationsBrowseOnlyRole(role);
  const aclCanEditDeptCalcs =
    deptEntity != null && roleCanEditDeptCalculations(role, deptEntity.id);
  const forceLeadGip =
    !readOnly && !aclCanEditDeptCalcs && isTkpLeadGipRole(role);
  const forceShowAllDepartments =
    forceShowAll ||
    isTkpGipRole(role) ||
    browseOnlyDeptCalcs ||
    aclCanEditDeptCalcs;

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

  const rowsQuery = useDeptCalcRows(
    deptEntity,
    softFillParent?.record.id ?? null,
    taskId,
  );
  const loaded = rowsQuery.data;

  const recordsValue = useAsyncValue(async () => {
    if (!deptEntity || !softFillParent || !loaded) return EMPTY_RECORDS;
    const scoped = await filterDeptCalculationRecordsForAssignee({
      entity: deptEntity,
      records: loaded,
      entities,
      assigneeUserId,
      assigneeUserIds: viewerUserIds,
      leadParent: softFillParent,
      restrictToOwnDepartments,
      forceShowAllDepartments,
    });
    if (!onlyRecordIds) return scoped;
    return scoped.filter((record) => onlyRecordIds.has(record.id));
  }, [
    assigneeUserId,
    deptEntity,
    entities,
    forceShowAllDepartments,
    loaded,
    onlyRecordIds,
    restrictToOwnDepartments,
    softFillParent,
    viewerUserIds,
  ]);
  const records =
    recordsValue.status === "ready" ? recordsValue.value : EMPTY_RECORDS;

  const editableIdsValue = useAsyncValue(async () => {
    if (!deptEntity || !softFillParent) return new Set<string>();
    if (readOnly) return new Set<string>();
    if (aclCanEditDeptCalcs) return null;
    if (browseOnlyDeptCalcs) return new Set<string>();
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
    aclCanEditDeptCalcs,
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
      : aclCanEditDeptCalcs
        ? null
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
        />
      )}
    </div>
  );
}
