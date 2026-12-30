/**
 * «Готово» on the GIP fill task needs labor on every GIP section.
 * An empty stage row must not go to the chief engineer.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  childValuesSelectGipDepartment,
  collectTkpStageDepartmentPairs,
  fetchRecordsByIds,
  filterDeptCalculationRowsToSelectedGipStages,
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  isDeptCalculationsEntity,
  isGipDepartmentRecord,
  isTkpAnalysisEntity,
  resolveDepartmentEntity,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { fetchDeptCalcRows } from "../api/deptcalc-rows";
import { isGipFillSubmitOutcome } from "./gip-calc-status";
import { isTkpGipFillAutomationTask } from "@/features/hardcode/tkp-review/lib/assert-gip-execution-duration";
import { tkpBelongsToRelatedLead } from "@/features/hardcode/related-leads/lib/related-tkp";
import {
  resolveDeptCalculationsHostFields,
  resolveDeptCalculationsSubtaskFields,
} from "../model/fields";
import { resolveDeptCalculationsNestedTarget } from "../model/resolve-nested";
import { buildDeptCalculationStageGroups } from "../model/stage-groups";

function positiveAmount(raw: string | undefined): boolean {
  const value = Number((raw ?? "").trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0;
}

function lineHasLabor(
  values: Record<string, string | undefined>,
  hoursFieldId: string | undefined,
  sumFieldId: string | undefined,
): boolean {
  if (hoursFieldId && positiveAmount(values[hoursFieldId])) return true;
  if (sumFieldId && positiveAmount(values[sumFieldId])) return true;
  return false;
}

export function gipSectionFillError(options: {
  stageLabel: string;
  deadline: string;
  deadlineRequired: boolean;
  lineCount: number;
}): string | null {
  const stage = options.stageLabel.trim() || "раздел";
  if (options.deadlineRequired && !options.deadline.trim()) {
    return `Укажите срок выполнения работ ГИПа по разделу «${stage}»`;
  }
  if (options.lineCount === 0) {
    return `Заполните трудозатраты ГИПа по разделу «${stage}»: добавьте хотя бы одну подзадачу`;
  }
  return null;
}

/** «ГИП» в «Стадия/отделы» выбирают явно: без выбора расчёт ГИПа не требуется. */
export function gipCalculationRequired(options: {
  gipRowCount: number;
  gipDepartmentSelected: boolean;
}): boolean {
  return options.gipRowCount > 0 || options.gipDepartmentSelected;
}

async function hostSelectedGipDepartment(
  host: Entity,
  hostRecord: EntityRecord,
  dept: Entity,
  entities: readonly Entity[],
): Promise<boolean> {
  const groupsField =
    findDeptCalculationsGroupsField(host) ??
    host.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ??
    null;
  const departmentEntity = resolveDepartmentEntity(dept, entities);
  if (!groupsField || !departmentEntity) return false;

  const departmentIds = [
    ...new Set(
      collectTkpStageDepartmentPairs(hostRecord.values[groupsField.id])
        .map((pair) => pair.departmentId.trim())
        .filter(Boolean),
    ),
  ];
  if (departmentIds.length === 0) return false;

  const departments = await fetchRecordsByIds(departmentIds);
  if (departments.length < departmentIds.length) return true;
  return departments.some((record) =>
    isGipDepartmentRecord(departmentEntity, record, entities),
  );
}

async function gipRowsForTkp(
  dept: Entity,
  host: Entity,
  hostRecord: EntityRecord,
  entities: readonly Entity[],
  taskId: string | null,
): Promise<EntityRecord[]> {
  const linked = await filterDeptCalculationRowsToSelectedGipStages({
    entity: dept,
    records: await fetchDeptCalcRows(hostRecord.id, taskId),
    entities,
    parentEntity: host,
    parentRecord: hostRecord,
  });
  const rows: EntityRecord[] = [];
  for (const row of linked) {
    if (
      await childValuesSelectGipDepartment({
        childEntity: dept,
        childValues: row.values,
        entities,
      })
    ) {
      rows.push(row);
    }
  }
  return rows;
}

export async function assertGipCalculationLinesForComplete(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (
    !isTkpGipFillAutomationTask({
      entityId: options.entityId,
      triggerOptionId: options.triggerOptionId,
      taskName: options.taskName,
    })
  ) {
    return;
  }
  if (!isGipFillSubmitOutcome(options.outcomeLabel)) return;

  const entities = getEntityConfig().entities;
  const host = entities.find((item) => item.id === options.entityId);
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!host || !dept || !isTkpAnalysisEntity(host)) return;
  const hostRecord = await getEntityRecordById(host, options.recordId);
  if (!hostRecord) return;
  // Смежный лид не ведёт отдельный расчёт ГИПа: ГИ сам заполняет трудозатраты.
  if (await tkpBelongsToRelatedLead(entities, host.id, hostRecord.id)) return;

  const rows = await gipRowsForTkp(
    dept,
    host,
    hostRecord,
    entities,
    options.taskId ?? null,
  );
  const gipSelected = await hostSelectedGipDepartment(
    host,
    hostRecord,
    dept,
    entities,
  );
  if (
    !gipCalculationRequired({
      gipRowCount: rows.length,
      gipDepartmentSelected: gipSelected,
    })
  ) {
    return;
  }
  if (rows.length === 0) {
    throw new Error("Нет расчёта ГИПа для этого разбора ТКП");
  }

  const hostFields = resolveDeptCalculationsHostFields(dept);
  const nested = resolveDeptCalculationsNestedTarget(dept, entities);
  const lineFields = nested
    ? resolveDeptCalculationsSubtaskFields(nested.entity)
    : null;
  const stageByRecordId = new Map<string, string>();
  for (const group of buildDeptCalculationStageGroups(dept, rows, entities)) {
    for (const row of group.records) {
      stageByRecordId.set(row.id, group.label);
    }
  }
  for (const row of rows) {
    const stageLabel = stageByRecordId.get(row.id) ?? "раздел";
    const lines = nested
      ? await getEntityRecordsLinkedByField(
          nested.entity,
          nested.parentLinkFieldId,
          row.id,
        )
      : [];
    const sectionError = gipSectionFillError({
      stageLabel,
      deadline: hostFields.deadline
        ? (row.values[hostFields.deadline.id] ?? "")
        : "",
      deadlineRequired: Boolean(hostFields.deadline),
      lineCount: lines.length,
    });
    if (sectionError) throw new Error(sectionError);

    if (!lineFields) continue;
    for (const line of lines) {
      if (
        !lineHasLabor(line.values, lineFields.hours?.id, lineFields.sum?.id)
      ) {
        throw new Error(
          `Укажите часы или сумму в трудозатратах ГИПа по разделу «${stageLabel}»`,
        );
      }
    }
  }
}

registerBeforeAutomationTaskCompleteHook(
  (args) => assertGipCalculationLinesForComplete(args),
  "gip-calc-lines",
);
