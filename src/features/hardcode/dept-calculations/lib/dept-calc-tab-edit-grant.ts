/**
 * Edit grant for «Расчёты отделов» on the TKP record tab.
 * Same rules as the fill automation task: +Строка / edit only while the
 * viewer has a pending «Заполнить разбор…» (dept head) or GIP fill task
 * on this record — never for browse-only roles.
 */

import { isAdminRole, type Role } from "@/entities/access";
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
  isTkpLeadGipRole,
} from "@/features/hardcode/tkp-review/model/visibility";
import { isDeptCalculationFillTask } from "./assert-dept-calc-lines";

export type DeptCalcTabEditGrant = {
  /** `null` = every row editable (admin). Empty set = view only. */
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
