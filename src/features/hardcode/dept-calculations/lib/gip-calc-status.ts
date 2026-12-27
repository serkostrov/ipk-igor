/**
 * GIP calculation status follows the same approval contour as departments:
 * «новый» while GIP fills, «на утверждении ГИ» after the GIP fill task,
 * «утвержден» when the chief engineer accepts, «на доработке» on return.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  childValuesSelectGipDepartment,
  collectDeptCalculationRecordsForParent,
  filterDeptCalculationRowsToSelectedGipStages,
  getEntityConfig,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  isTkpChiefCostApproveAutomationTask,
  isTkpGipFillAutomationTask,
} from "@/features/hardcode/tkp-review/lib/assert-gip-execution-duration";
import {
  DEPT_CALC_STATUS_APPROVED,
  DEPT_CALC_STATUS_AWAITING_GI,
  DEPT_CALC_STATUS_REWORK,
  findDeptCalcStatusField,
  findDeptCalcStatusOptionId,
} from "../model/status";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export function isGipFillSubmitOutcome(
  label: string | null | undefined,
): boolean {
  return normalizeName(label ?? "").includes("готов");
}

export function isChiefCalcAcceptOutcome(
  label: string | null | undefined,
): boolean {
  const name = normalizeName(label ?? "");
  return name.includes("согласован") && !name.includes("не соглас");
}

export function isChiefCalcRejectOutcome(
  label: string | null | undefined,
): boolean {
  return normalizeName(label ?? "").includes("не соглас");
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

async function gipRowsForTkp(tkp: {
  entity: Entity;
  recordId: string;
}): Promise<{ dept: Entity; rows: EntityRecord[] }> {
  const entities = getEntityConfig().entities;
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!dept) return { dept: tkp.entity, rows: [] };
  const hostRecord = await getEntityRecordById(tkp.entity, tkp.recordId);
  const linked = hostRecord
    ? await filterDeptCalculationRowsToSelectedGipStages({
        entity: dept,
        records: await collectDeptCalculationRecordsForParent(dept, tkp),
        entities,
        parentEntity: tkp.entity,
        parentRecord: hostRecord,
      })
    : await collectDeptCalculationRecordsForParent(dept, tkp);
  const rows: EntityRecord[] = [];
  for (const row of linked) {
    const isGip = await childValuesSelectGipDepartment({
      childEntity: dept,
      childValues: row.values,
      entities,
    });
    if (isGip) rows.push(row);
  }
  return { dept, rows };
}

async function writeGipRowsStatus(
  tkpRecordId: string,
  label: string,
): Promise<void> {
  const entities = getEntityConfig().entities;
  const tkp = entities.find((item) => isTkpAnalysisEntity(item));
  if (!tkp) return;
  const { dept, rows } = await gipRowsForTkp({
    entity: tkp,
    recordId: tkpRecordId,
  });
  for (const row of rows) {
    await writeStatus(dept, row, label);
  }
}

export async function syncGipCalcStatusOnTaskComplete(args: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  const entity = getEntityConfig().entities.find(
    (item) => item.id === args.entityId,
  );
  if (!entity || !isTkpAnalysisEntity(entity)) return;

  if (
    isTkpGipFillAutomationTask({
      entityId: args.entityId,
      triggerOptionId: args.triggerOptionId,
      taskName: args.taskName,
    })
  ) {
    if (!isGipFillSubmitOutcome(args.outcomeLabel)) return;
    await writeGipRowsStatus(args.recordId, DEPT_CALC_STATUS_AWAITING_GI);
    return;
  }

  if (
    !isTkpChiefCostApproveAutomationTask({
      entityId: args.entityId,
      triggerOptionId: args.triggerOptionId,
      taskName: args.taskName,
    })
  ) {
    return;
  }

  if (isChiefCalcRejectOutcome(args.outcomeLabel)) {
    await writeGipRowsStatus(args.recordId, DEPT_CALC_STATUS_REWORK);
    return;
  }
  if (isChiefCalcAcceptOutcome(args.outcomeLabel)) {
    await writeGipRowsStatus(args.recordId, DEPT_CALC_STATUS_APPROVED);
  }
}

let registered = false;

export function registerGipCalcStatusHooks(): void {
  if (registered) return;
  registered = true;
  registerBeforeAutomationTaskCompleteHook(
    (args) => syncGipCalcStatusOnTaskComplete(args),
    "gip-calc-status",
  );
}
