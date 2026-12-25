/**
 * If GIP selected only «ГИП» (no other departments), «Заполнить разбор ТКП»
 * has no assignees and sequential release never starts. Move the review to
 * «На заполнении ГИПа» so the GIP fill task can spawn.
 */

import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  childValuesSelectGipDepartment,
  collectDeptCalculationRecordsForParent,
  findTkpAnalysisStageField,
  getEntityConfig,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  isTkpGipFillingStageName,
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
  let hasDepartmentRow = false;
  for (const row of rows) {
    const isGip = await childValuesSelectGipDepartment({
      childEntity: deptEntity,
      childValues: row.values,
      entities,
    });
    if (!isGip) {
      hasDepartmentRow = true;
      break;
    }
  }
  if (hasDepartmentRow || rows.length === 0) return;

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
