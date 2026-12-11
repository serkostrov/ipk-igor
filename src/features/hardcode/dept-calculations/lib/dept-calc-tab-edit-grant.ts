/**
 * Edit grant for «Расчёты отделов» on the TKP record tab.
 *
 * Priority:
 * 1. Admin — full edit.
 * 2. Role matrix `update` on the dept-calc entity — correction mode (no task
 *    required). Dept heads stay scoped to their departments; GIP / chief /
 *    browse-class roles with update may edit every visible row (including the
 *    GIP department).
 * 3. Pending fill task (dept head or GIP fill) — same as the assignment form.
 * 4. Otherwise view-only (including name-based browse-only roles).
 */

import { canEntity, isAdminRole, type Role } from "@/entities/access";
import type { AutomationTask } from "@/entities/automation";
import {
  resolveEditableDeptCalculationRecordIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isTkpGipFillAutomationTask } from "@/features/hardcode/tkp-review/lib/assert-gip-execution-duration";
import {
  isTkpDepartmentHeadRole,
  isTkpDeptCalculationsBrowseOnlyRole,
  isTkpGipRole,
  isTkpLeadGipRole,
} from "@/features/hardcode/tkp-review/model/visibility";
import { isDeptCalculationFillTask } from "./assert-dept-calc-lines";

export type DeptCalcTabEditGrant = {
  /** `null` = every row editable (admin / ACL correction). Empty set = view only. */
  editableRecordIds: ReadonlySet<string> | null;
  /**
   * Match task-form line dialog: bypass field ACL so work-templates
   * and create-only line matrices behave like in the assignment.
   */
  taskWriteParity: boolean;
};

const VIEW_ONLY: DeptCalcTabEditGrant = {
  editableRecordIds: new Set(),
  taskWriteParity: false,
};

const ADMIN_FULL: DeptCalcTabEditGrant = {
  editableRecordIds: null,
  taskWriteParity: false,
};

const ACL_FULL: DeptCalcTabEditGrant = {
  editableRecordIds: null,
  // Line dialogs / templates must work like in the fill task.
  taskWriteParity: true,
};

/** Interactive fill tasks that own the dept-calc table UX. */
export function isTkpDeptCalcInteractiveFillTask(task: {
  entityId: string;
  triggerOptionId?: string | null;
  name?: string | null;
}): boolean {
  if (
    isTkpGipFillAutomationTask({
      entityId: task.entityId,
      triggerOptionId: task.triggerOptionId,
      taskName: task.name,
    })
  ) {
    return true;
  }
  return isDeptCalculationFillTask({
    entityId: task.entityId,
    triggerOptionId: task.triggerOptionId,
    taskName: task.name,
  });
}

function taskAssignedToViewer(
  task: AutomationTask,
  viewerUserIds: readonly string[],
): boolean {
  const assignee = task.assigneeUserId?.trim() ?? "";
  if (!assignee) return false;
  return viewerUserIds.some((id) => id.trim() === assignee);
}

/**
 * True when the role matrix grants write on «Расчёты отделов».
 * Name-based browse-only defaults must not override an explicit `update`.
 */
export function roleCanEditDeptCalculations(
  role: Role | null | undefined,
  deptEntityId: string,
): boolean {
  return canEntity(role, deptEntityId, "update");
}

/**
 * Hard read-only chrome (no +Строка / inline edit) for dept-calc surfaces.
 * Skipped when the role matrix grants `update`.
 */
export function isDeptCalculationsHardReadOnly(
  role: Role | null | undefined,
  deptEntityId: string,
): boolean {
  if (roleCanEditDeptCalculations(role, deptEntityId)) return false;
  return (
    isTkpDepartmentHeadRole(role) || isTkpDeptCalculationsBrowseOnlyRole(role)
  );
}

/**
 * Resolve which dept-calc host rows the viewer may edit on the TKP tab.
 * Pass only pending/returned tasks for this TKP record.
 */
export async function resolveDeptCalcTabEditGrant(options: {
  role: Role | null | undefined;
  deptEntity: Entity;
  records: readonly EntityRecord[];
  entities: readonly Entity[];
  leadParent: { entity: Entity; record: EntityRecord } | null;
  viewerUserIds: readonly string[];
  openTasks: readonly AutomationTask[];
}): Promise<DeptCalcTabEditGrant> {
  const {
    role,
    deptEntity,
    records,
    entities,
    leadParent,
    viewerUserIds,
    openTasks,
  } = options;

  if (isAdminRole(role)) return ADMIN_FULL;

  // Explicit Role Editor «Изменение» — correction without a fill task.
  // GIP / chief engineer / GD with update may edit every visible row,
  // including the GIP department («своего в том числе»).
  if (roleCanEditDeptCalculations(role, deptEntity.id)) {
    const restrictToOwnDepartments =
      isTkpDepartmentHeadRole(role) &&
      !isTkpLeadGipRole(role) &&
      !isTkpGipRole(role) &&
      !isTkpDeptCalculationsBrowseOnlyRole(role);
    if (!restrictToOwnDepartments) return ACL_FULL;

    const editableRecordIds = await resolveEditableDeptCalculationRecordIds({
      entity: deptEntity,
      records,
      entities,
      assigneeUserIds: viewerUserIds,
      leadParent,
      restrictToOwnDepartments: true,
      forceLeadGip: false,
    });
    return { editableRecordIds, taskWriteParity: true };
  }

  if (isTkpDeptCalculationsBrowseOnlyRole(role)) return VIEW_ONLY;

  const fillTask = openTasks.find(
    (task) =>
      isTkpDeptCalcInteractiveFillTask(task) &&
      taskAssignedToViewer(task, viewerUserIds),
  );
  if (!fillTask) return VIEW_ONLY;

  const forceLeadGip =
    isTkpLeadGipRole(role) ||
    isTkpGipFillAutomationTask({
      entityId: fillTask.entityId,
      triggerOptionId: fillTask.triggerOptionId,
      taskName: fillTask.name,
    });
  const restrictToOwnDepartments =
    isTkpDepartmentHeadRole(role) && !forceLeadGip;

  const editableRecordIds = await resolveEditableDeptCalculationRecordIds({
    entity: deptEntity,
    records,
    entities,
    assigneeUserId: fillTask.assigneeUserId,
    assigneeUserIds: viewerUserIds,
    leadParent,
    restrictToOwnDepartments,
    forceLeadGip,
  });

  return { editableRecordIds, taskWriteParity: true };
}
