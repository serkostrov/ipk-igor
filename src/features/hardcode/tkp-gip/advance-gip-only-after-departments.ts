/**
 * If GIP selected only «ГИП» (no other departments), «Заполнить разбор ТКП»
 * has no assignees and sequential release never starts. Move the review to
 * «На заполнении ГИПа» so the GIP fill task can spawn.
 */

import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  childValuesSelectGipDepartment,
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  findDeptCalculationsGroupsField,
  findTkpAnalysisStageField,
  getEntityConfig,
  getEntityFieldDisplayName,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  isTkpGipFillingStageName,
  parseEntityRelationIds,
  relatedLeadForeignCalculationsReady,
  relatedLeadForeignDepartmentIds,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { isTkpSelectDepartmentsTask } from "./sync-lead-tkp-departments";
import { maybeEnsureDeptCalculationGipForParent } from "./gip-filling-phase";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function isDeptCalcStageName(name: string): boolean {
  const normalized = normalizeName(name);
  if (!normalized || normalized.includes("выбор отдел")) return false;
  if (normalized.includes("заполнении отделами")) return true;
  if (normalized.includes("расчет отделами")) return true;
  return normalized.includes("отделами") && normalized.includes("расчет");
}

function findStageOptionId(
  entity: Entity,
  predicate: (name: string) => boolean,
): string | null {
  const field = findTkpAnalysisStageField(entity);
  if (!field) return null;
  return field.listOptions.find((option) => predicate(option.name))?.id ?? null;
}

export async function advanceTkpWhenOnlyGipDepartment(options: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): Promise<void> {
  if (!isTkpSelectDepartmentsTask(options)) return;

  const entities = getEntityConfig().entities;
  const parentEntity = entities.find((item) => item.id === options.entityId);
  if (!parentEntity || !isTkpAnalysisEntity(parentEntity)) return;

  const live =
    (await getEntityRecordById(parentEntity, options.recordId)) ?? null;
  const parentRecord: EntityRecord = live
    ? { ...live, values: { ...live.values, ...options.values } }
    : {
        id: options.recordId,
        values: options.values,
        authUserId: null,
        createdBy: null,
        createdAt: null,
        schemaVersion: 1,
      };

  await maybeEnsureDeptCalculationGipForParent({
    parentEntity,
    parentRecord,
    entities,
    triggerOptionId: options.triggerOptionId,
    force: true,
  });

  const deptEntity = entities.find((item) => isDeptCalculationsEntity(item));
  if (!deptEntity) return;

  const rows = await collectDeptCalculationRecordsForParent(deptEntity, {
    entity: parentEntity,
    recordId: parentRecord.id,
  });
  const foreignDepartments = await relatedLeadForeignDepartmentIds(
    parentRecord.id,
  );
  const groupsField = findDeptCalculationsGroupsField(deptEntity);
  const deptField = deptEntity.fields.find((field) => {
    if (field.type !== "relation" && field.type !== "belonging") return false;
    const name = getEntityFieldDisplayName(field)
      .trim()
      .toLocaleLowerCase("ru")
      .replaceAll("ё", "е");
    return name === "отдел" || name.startsWith("отдел ");
  });
  let hasDepartmentRow = false;
  let hasGipRow = false;
  for (const row of rows) {
    const isGip = await childValuesSelectGipDepartment({
      childEntity: deptEntity,
      childValues: row.values,
      entities,
    });
    if (isGip) {
      hasGipRow = true;
      continue;
    }
    const departmentId =
      (deptField
        ? parseEntityRelationIds(row.values[deptField.id])[0]
        : undefined) ||
      collectTkpStageDepartmentPairs(
        groupsField ? row.values[groupsField.id] : undefined,
      )[0]?.departmentId ||
      "";
    // Related-lead placeholders are already approved and never get a local fill task.
    if (departmentId && foreignDepartments.has(departmentId)) continue;
    hasDepartmentRow = true;
    break;
  }
  if (hasDepartmentRow || !hasGipRow) return;
  if (
    foreignDepartments.size > 0 &&
    !(await relatedLeadForeignCalculationsReady(parentRecord.id))
  ) {
    return;
  }

  const stageField = findTkpAnalysisStageField(parentEntity);
  const gipStageId = findStageOptionId(parentEntity, isTkpGipFillingStageName);
  if (!stageField || !gipStageId) return;

  const currentStageId = (parentRecord.values[stageField.id] ?? "").trim();
  const currentStageName =
    stageField.listOptions.find((option) => option.id === currentStageId)
      ?.name ?? "";
  if (currentStageId === gipStageId) return;
  if (currentStageName && !isDeptCalcStageName(currentStageName)) return;

  await updateEntityRecord(parentEntity.id, parentRecord.id, {
    [stageField.id]: gipStageId,
  });
}

registerAfterAutomationTaskCompleteHook(
  (args) => advanceTkpWhenOnlyGipDepartment(args),
  "tkp-gip-only-advance",
);
