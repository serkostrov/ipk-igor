/**
 * After a department finishes «Заполнить разбор ТКП», GIP gets a task to
 * accept that calculation or send it back. Status lives on the calc row.
 * On a related lead the same person fills and would approve, so the
 * calculation is accepted immediately.
 */

import {
  registerAfterAutomationTaskCompleteHook,
  registerBeforeAutomationTaskCompleteHook,
} from "@/entities/automation/lib/hardcode-hooks";
import {
  fetchAutomationTasks,
  notifyAutomationTasksChanged,
  returnAutomationTaskForRevision,
  setAutomationTasksHighlightNote,
} from "@/entities/automation";
import {
  childValuesSelectGipDepartment,
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  findDeptCalculationUserFields,
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityFieldDisplayName,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isEntityNameField,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  relatedLeadForeignDepartmentIds,
  resolveTkpGipUserIdsFromHost,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { supabase } from "@/shared/api/supabase";
import { filterDeptCalculationRecordsForAssignee } from "../model/assignee-records";
import { resolveDeptCalcDepartmentRecord } from "../model/stage-groups";
import {
  DEPT_CALC_STATUS_APPROVED,
  DEPT_CALC_STATUS_AWAITING,
  DEPT_CALC_STATUS_AWAITING_GI,
  DEPT_CALC_STATUS_REWORK,
  deptCalcStatusIs,
  findDeptCalcStatusField,
  findDeptCalcStatusOptionId,
} from "../model/status";
import { isDeptCalculationFillTask } from "./assert-dept-calc-lines";
import { tkpBelongsToRelatedLead } from "../../related-leads/lib/related-tkp";
import {
  noVolumeIssueWithoutDepartment,
  parseTkpNoVolumeIssues,
  serializeTkpNoVolumeIssues,
  TKP_NO_VOLUME_ISSUES_KEY,
} from "../../tkp-volumes/model/no-volume";

const APPROVAL_TASK_MARK = "согласовать расчет отдела";
const DEPT_CALC_ID_RE = /\[dept-calc:([^\]]+)\]/;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export function isDeptCalcApprovalTask(
  taskName: string | null | undefined,
): boolean {
  return normalizeName(taskName ?? "").includes(APPROVAL_TASK_MARK);
}

export function deptCalcApprovalRecordId(
  description: string | null | undefined,
): string | null {
  const match = DEPT_CALC_ID_RE.exec(description ?? "");
  const id = match?.[1]?.trim() ?? "";
  return id || null;
}

/** Hide the internal calc marker from task lists and the task header. */
export function deptCalcApprovalDisplayDescription(
  description: string | null | undefined,
): string {
  return (description ?? "").replace(DEPT_CALC_ID_RE, "").trim();
}

function isAcceptOutcome(label: string | null | undefined): boolean {
  return normalizeName(label ?? "").includes("принять");
}

function isReworkOutcome(label: string | null | undefined): boolean {
  return normalizeName(label ?? "").includes("доработ");
}

function isFillSubmitOutcome(label: string | null | undefined): boolean {
  const name = normalizeName(label ?? "");
  return name.includes("готов") || name.includes("нет объем");
}

function findReturnReasonField(entity: Entity) {
  return (
    entity.fields.find((field) => {
      const name = normalizeName(getEntityFieldDisplayName(field));
      return name.includes("причин") && name.includes("доработ");
    }) ?? null
  );
}

async function loadParent(
  entityId: string,
  recordId: string,
  values: Record<string, string>,
): Promise<{ entity: Entity; record: EntityRecord } | null> {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return null;
  const live = (await getEntityRecordById(entity, recordId)) ?? null;
  const record: EntityRecord = live
    ? { ...live, values: { ...live.values, ...values } }
    : {
        id: recordId,
        values,
        authUserId: null,
        createdBy: null,
        createdAt: null,
        schemaVersion: 1,
      };
  return { entity, record };
}

async function departmentLabel(
  dept: Entity,
  row: EntityRecord,
  entities: readonly Entity[],
): Promise<string> {
  const paired = resolveDeptCalcDepartmentRecord(dept, row, entities);
  if (paired) {
    const nameField = paired.entity.fields.find((field) =>
      isEntityNameField(field),
    );
    const fromStore = nameField
      ? (paired.record.values[nameField.id] ?? "").trim()
      : "";
    if (fromStore) return fromStore;
    const live = await getEntityRecordById(paired.entity, paired.record.id);
    const fromLive = nameField ? (live?.values[nameField.id] ?? "").trim() : "";
    if (fromLive) return fromLive;
  }
  return "отдел";
}

async function departmentRowsForAssignee(options: {
  parent: { entity: Entity; record: EntityRecord };
  assigneeUserId: string | null | undefined;
}): Promise<{ dept: Entity; rows: EntityRecord[] }> {
  const entities = getEntityConfig().entities;
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!dept) return { dept: options.parent.entity, rows: [] };
  const linked = await collectDeptCalculationRecordsForParent(dept, {
    entity: options.parent.entity,
    recordId: options.parent.record.id,
  });
  const visible = await filterDeptCalculationRecordsForAssignee({
    entity: dept,
    records: linked,
    entities,
    assigneeUserId: options.assigneeUserId,
    leadParent: options.parent,
  });
  const foreignDepartments = await relatedLeadForeignDepartmentIds(
    options.parent.record.id,
  );
  const rows: EntityRecord[] = [];
  for (const row of visible) {
    const isGip = await childValuesSelectGipDepartment({
      childEntity: dept,
      childValues: row.values,
      entities,
    });
    if (isGip) continue;
    const groupsField = findDeptCalculationsGroupsField(dept);
    const departmentId =
      resolveDeptCalcDepartmentRecord(dept, row, entities)?.record.id ||
      collectTkpStageDepartmentPairs(
        groupsField ? row.values[groupsField.id] : undefined,
      )[0]?.departmentId ||
      "";
    // Related-lead placeholders are already approved on the parent review.
    if (departmentId && foreignDepartments.has(departmentId)) continue;
    rows.push(row);
  }
  return { dept, rows };
}

async function writeStatus(
  dept: Entity,
  row: EntityRecord,
  label: string,
): Promise<void> {
  const field = findDeptCalcStatusField(dept);
  if (!field) {
    throw new Error("На расчёте отдела нет поля «Статус»");
  }
  const optionId = findDeptCalcStatusOptionId(field, label);
  if (!optionId) {
    throw new Error(`В статусе расчёта отдела нет варианта «${label}»`);
  }
  if ((row.values[field.id] ?? "") === optionId) return;
  await updateEntityRecord(dept.id, row.id, { [field.id]: optionId });
}

async function spawnApprovalTask(options: {
  tkpRecordId: string;
  calcRecordId: string;
  gipUserId: string;
  title: string;
}): Promise<void> {
  if (!supabase) throw new Error("Supabase is not configured");
  const { error } = await supabase.rpc("deptcalc_spawn_gip_approval", {
    p_tkp_record_id: options.tkpRecordId,
    p_calc_record_id: options.calcRecordId,
    p_gip_user_id: options.gipUserId,
    p_title: options.title,
  });
  if (error)
    throw new Error(error.message || "Не удалось создать задание ГИПу");
  notifyAutomationTasksChanged();
}

async function tryAdvanceAfterApprovals(tkpRecordId: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.rpc("deptcalc_try_advance_after_approvals", {
    p_tkp_record_id: tkpRecordId,
  });
  if (error)
    throw new Error(error.message || "Не удалось продолжить разбор ТКП");
  notifyAutomationTasksChanged();
}

export async function submitDeptCalculationsForGipApproval(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  if (
    !isDeptCalculationFillTask({
      entityId: args.entityId,
      triggerOptionId: args.triggerOptionId,
      taskName: args.taskName,
    })
  ) {
    return;
  }
  if (!isFillSubmitOutcome(args.outcomeLabel)) return;

  const parent = await loadParent(args.entityId, args.recordId, args.values);
  if (!parent) return;
  const { dept, rows } = await departmentRowsForAssignee({
    parent,
    assigneeUserId: args.assigneeUserId,
  });
  if (rows.length === 0) return;

  const entities = getEntityConfig().entities;
  // Смежный лид: ГИ сам вносит расчёт, повторно утверждать его себе не нужно.
  if (
    await tkpBelongsToRelatedLead(entities, parent.entity.id, parent.record.id)
  ) {
    for (const row of rows) {
      await writeStatus(dept, row, DEPT_CALC_STATUS_APPROVED);
    }
    await tryAdvanceAfterApprovals(parent.record.id);
    return;
  }

  const gipIds = await resolveTkpGipUserIdsFromHost({
    hostEntity: parent.entity,
    hostValues: parent.record.values,
    entities,
  });
  const gipUserId = gipIds[0]?.trim() ?? "";
  if (!gipUserId) {
    throw new Error(
      "Не найден ГИП лида — некому отправить расчёт на утверждение",
    );
  }

  for (const row of rows) {
    await writeStatus(dept, row, DEPT_CALC_STATUS_AWAITING);
    await spawnApprovalTask({
      tkpRecordId: parent.record.id,
      calcRecordId: row.id,
      gipUserId,
      title: await departmentLabel(dept, row, entities),
    });
  }
}

async function loadApprovalCalc(
  tkpRecordId: string,
  description: string | null | undefined,
): Promise<{ dept: Entity; row: EntityRecord } | null> {
  const calcId = deptCalcApprovalRecordId(description);
  if (!calcId) return null;
  const entities = getEntityConfig().entities;
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!dept) return null;
  const row = await getEntityRecordById(dept, calcId);
  if (!row) return null;
  const tkp = entities.find((item) => isTkpAnalysisEntity(item));
  if (!tkp) return null;
  const linked = await collectDeptCalculationRecordsForParent(dept, {
    entity: tkp,
    recordId: tkpRecordId,
  });
  if (!linked.some((item) => item.id === row.id)) return null;
  return { dept, row };
}

export async function assertDeptCalcApprovalBeforeComplete(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  taskId?: string | null;
  taskName?: string | null;
  taskDescription?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (!isDeptCalcApprovalTask(args.taskName)) return;
  if (isReworkOutcome(args.outcomeLabel)) {
    const entity = getEntityConfig().entities.find(
      (item) => item.id === args.entityId,
    );
    const field = entity ? findReturnReasonField(entity) : null;
    const text = field ? (args.values[field.id] ?? "").trim() : "";
    if (!text) {
      throw new Error("Укажите причину возврата на доработку");
    }
  }
  await finishDeptCalcApproval(args);
}

export async function finishDeptCalcApproval(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  taskId?: string | null;
  taskName?: string | null;
  taskDescription?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (!isDeptCalcApprovalTask(args.taskName)) return;
  const parent = await loadParent(args.entityId, args.recordId, args.values);
  if (!parent) return;

  let description = args.taskDescription ?? null;
  if (!deptCalcApprovalRecordId(description) && args.taskId) {
    const tasks = await fetchAutomationTasks({ recordId: parent.record.id });
    description =
      tasks.find((item) => item.id === args.taskId)?.description ?? description;
  }
  const loaded = await loadApprovalCalc(parent.record.id, description);
  if (!loaded) {
    throw new Error("Не найден расчёт отдела для этого задания");
  }

  const decidedDepartment = await departmentLabel(
    loaded.dept,
    loaded.row,
    getEntityConfig().entities,
  );

  if (isAcceptOutcome(args.outcomeLabel)) {
    await writeStatus(loaded.dept, loaded.row, DEPT_CALC_STATUS_APPROVED);
    return;
  }
  if (!isReworkOutcome(args.outcomeLabel)) return;

  await writeStatus(loaded.dept, loaded.row, DEPT_CALC_STATUS_REWORK);
  await settleNoVolumeIssuesAfterDecision({
    parent,
    departmentLabel: decidedDepartment,
    decision: "rework",
  });

  const { manager, performer } = findDeptCalculationUserFields(loaded.dept);
  const assigneeIds = new Set<string>();
  for (const field of [manager, performer]) {
    if (!field) continue;
    for (const id of parseEntityRelationIds(loaded.row.values[field.id])) {
      assigneeIds.add(id);
    }
  }
  const history = await fetchAutomationTasks({
    recordId: parent.record.id,
    status: ["completed", "returned", "pending"],
  });
  const fillTask = history.find(
    (item) =>
      isDeptCalculationFillTask({
        entityId: item.entityId,
        triggerOptionId: item.triggerOptionId,
        taskName: item.name,
      }) &&
      item.status === "completed" &&
      Boolean(item.assigneeUserId) &&
      assigneeIds.has(item.assigneeUserId ?? ""),
  );
  if (!fillTask) {
    throw new Error("Не найдено завершённое задание отдела для возврата");
  }
  const returnedId = await returnAutomationTaskForRevision(fillTask.id);
  const reasonField = findReturnReasonField(parent.entity);
  const reason = reasonField
    ? (parent.record.values[reasonField.id] ?? "").trim()
    : "";
  if (reason && returnedId) {
    await setAutomationTasksHighlightNote({
      taskIds: [returnedId],
      note: {
        kind: "return_reason",
        title: "Причина возврата",
        text: reason,
        fieldLabel: reasonField
          ? getEntityFieldDisplayName(reasonField)
          : "Причина возврата на доработку",
        sourceTaskId: args.taskId ?? fillTask.id,
      },
    });
  }
}

async function settleNoVolumeIssuesAfterDecision(options: {
  parent: { entity: Entity; record: EntityRecord };
  departmentLabel: string;
  decision: "accept" | "rework";
}): Promise<void> {
  const live =
    (await getEntityRecordById(
      options.parent.entity,
      options.parent.record.id,
    )) ?? options.parent.record;
  const current = parseTkpNoVolumeIssues(live.values);
  if (current.length === 0) return;

  if (options.decision !== "rework") return;
  const next = current
    .map((issue) =>
      noVolumeIssueWithoutDepartment(issue, options.departmentLabel),
    )
    .filter((issue): issue is NonNullable<typeof issue> => issue != null);

  if (serializeTkpNoVolumeIssues(next) === serializeTkpNoVolumeIssues(current)) {
    return;
  }
  await updateEntityRecord(options.parent.entity.id, options.parent.record.id, {
    [TKP_NO_VOLUME_ISSUES_KEY]: serializeTkpNoVolumeIssues(next),
  });
}

export async function advanceTkpAfterDeptCalcApproval(args: {
  entityId: string;
  recordId: string;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (!isDeptCalcApprovalTask(args.taskName)) return;
  if (!isAcceptOutcome(args.outcomeLabel)) return;
  const entity = getEntityConfig().entities.find(
    (item) => item.id === args.entityId,
  );
  if (!entity || !isTkpAnalysisEntity(entity)) return;
  await tryAdvanceAfterApprovals(args.recordId);
}

async function finishRelatedLeadAfterLabor(args: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (
    !isDeptCalculationFillTask({
      entityId: args.entityId,
      triggerOptionId: args.triggerOptionId,
      taskName: args.taskName,
    })
  ) {
    return;
  }
  if (!isFillSubmitOutcome(args.outcomeLabel)) return;
  const entities = getEntityConfig().entities;
  if (!(await tkpBelongsToRelatedLead(entities, args.entityId, args.recordId))) {
    return;
  }
  if (!supabase) return;
  const { error } = await supabase.rpc("related_leads_finish_after_labor", {
    p_tkp_id: args.recordId,
  });
  if (error) {
    throw new Error(error.message || "Не удалось завершить разбор смежного лида");
  }
  notifyAutomationTasksChanged();
}

export function deptCalcRowAwaitingOrApproved(
  dept: Entity,
  row: EntityRecord,
): boolean {
  return (
    deptCalcStatusIs(dept, row, DEPT_CALC_STATUS_AWAITING) ||
    deptCalcStatusIs(dept, row, DEPT_CALC_STATUS_AWAITING_GI) ||
    deptCalcStatusIs(dept, row, DEPT_CALC_STATUS_APPROVED)
  );
}

let registered = false;

export function registerDeptCalcApprovalHooks(): void {
  if (registered) return;
  registered = true;
  registerBeforeAutomationTaskCompleteHook(
    (args) => submitDeptCalculationsForGipApproval(args),
    "dept-calc-approval-submit",
  );
  registerBeforeAutomationTaskCompleteHook(
    (args) => assertDeptCalcApprovalBeforeComplete(args),
    "dept-calc-approval-finish",
  );
  registerAfterAutomationTaskCompleteHook(
    (args) => advanceTkpAfterDeptCalcApproval(args),
    "dept-calc-approval-advance",
  );
  registerAfterAutomationTaskCompleteHook(
    (args) => finishRelatedLeadAfterLabor(args),
    "related-lead-labor-finish",
  );
}
