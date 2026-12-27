/**
 * «Готово» on «Заполнить разбор ТКП» needs a calculation line.
 * «Нет объёмов» stays allowed with an empty table.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import type { Entity, EntityRecord } from "@/entities/entity";
import {
  collectDeptCalculationRecordsForParent,
  entityRelationIncludesId,
  filterDeptCalculationRecordsForAssignee,
  getEntityConfig,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  isDeptCalculationsEntity,
  isEntityNameField,
  parseEntityRelationIds,
  isTkpAnalysisEntity,
  isTkpGipFillingOptionId,
  resolveEditableDeptCalculationRecordIds,
} from "@/entities/entity";
import { fetchScheduleSettings } from "@/features/hardcode/project-schedule";
import { scheduleKitsForDepartment } from "../model/department-kits";
import { resolveDeptCalculationsSubtaskFields } from "../model/fields";
import { resolveDeptCalculationsNestedTarget } from "../model/resolve-nested";
import { validateDeptCalcLineValues } from "./validate-dept-calc-line";

async function departmentLabelForCalc(
  dept: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<string> {
  const field = dept.fields.find((item) => {
    if (item.type !== "relation" && item.type !== "belonging") return false;
    const name = (item.name ?? "")
      .trim()
      .toLocaleLowerCase("ru")
      .replaceAll("ё", "е");
    return name === "отдел" || name.startsWith("отдел ");
  });
  const departmentId = field
    ? (parseEntityRelationIds(record.values[field.id])[0] ?? "")
    : "";
  const departmentEntity = field?.relationEntityId
    ? (entities.find((item) => item.id === field.relationEntityId) ?? null)
    : null;
  if (!departmentId || !departmentEntity) return "";
  const departmentRecord = await getEntityRecordById(
    departmentEntity,
    departmentId,
  );
  const nameField =
    departmentEntity.fields.find((item) => isEntityNameField(item)) ?? null;
  return nameField
    ? (departmentRecord?.values[nameField.id] ?? "").trim()
    : "";
}

function isNoVolumeOutcome(label: string | null | undefined): boolean {
  const name = (label ?? "")
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  return name.includes("нет объем");
}

function normalizeTaskName(name: string): string {
  return name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

export function isDeptCalculationFillTask(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
}): boolean {
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === options.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return false;

  const optionId = options.triggerOptionId?.trim() ?? "";
  if (optionId && isTkpGipFillingOptionId(entity, optionId, entities)) {
    return false;
  }

  const name = normalizeTaskName(options.taskName ?? "");
  return name.includes("заполнить разбор");
}

export async function assertDeptCalculationLinesForComplete(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  if (
    !isDeptCalculationFillTask({
      entityId: options.entityId,
      triggerOptionId: options.triggerOptionId,
      taskName: options.taskName,
    })
  ) {
    return;
  }
  if (isNoVolumeOutcome(options.outcomeLabel)) return;

  const entities = getEntityConfig().entities;
  const host = entities.find((item) => item.id === options.entityId);
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  const hostRecord = await getEntityRecordById(host, options.recordId);
  if (!host || !dept || !hostRecord) return;

  const linked = await collectDeptCalculationRecordsForParent(dept, {
    entity: host,
    recordId: hostRecord.id,
  });
  const leadParent = { entity: host, record: hostRecord };
  const visible = await filterDeptCalculationRecordsForAssignee({
    entity: dept,
    records: linked,
    entities,
    assigneeUserId: options.assigneeUserId,
    leadParent,
  });
  const editableIds = await resolveEditableDeptCalculationRecordIds({
    entity: dept,
    records: visible,
    entities,
    assigneeUserId: options.assigneeUserId,
    leadParent,
  });
  const scoped = visible.filter((record) => editableIds.has(record.id));
  if (scoped.length === 0) {
    throw new Error(
      "Нет расчёта отдела для этого исполнителя. Проверьте выбор отделов на предыдущем шаге",
    );
  }

  const nested = resolveDeptCalculationsNestedTarget(dept, entities);
  // Page scope often has not loaded «Подзадачи отдела». Linked lookup reads
  // the database so «Готово» does not demand a line that is already on screen.
  const nestedRecords =
    nested == null
      ? []
      : (
          await Promise.all(
            scoped.map((record) =>
              getEntityRecordsLinkedByField(
                nested.entity,
                nested.parentLinkFieldId,
                record.id,
              ),
            ),
          )
        ).flat();
  // «Хотя бы одна» среди строк, которые исполнитель может править
  // (у ГИПа несколько стадий — пустая соседняя не блокирует).
  const scopedLines =
    nested == null
      ? []
      : nestedRecords.filter((child) =>
          scoped.some((record) =>
            entityRelationIncludesId(
              child.values[nested.parentLinkFieldId],
              record.id,
            ),
          ),
        );
  if (scopedLines.length === 0) {
    throw new Error(
      "Добавьте хотя бы одну строку расчёта перед завершением задания",
    );
  }

  if (!nested) return;
  const lineFields = resolveDeptCalculationsSubtaskFields(nested.entity);
  const schedule = await fetchScheduleSettings();
  for (const line of scopedLines) {
    const hostRecord =
      scoped.find((record) =>
        entityRelationIncludesId(
          line.values[nested.parentLinkFieldId],
          record.id,
        ),
      ) ?? null;
    const departmentLabel = hostRecord
      ? await departmentLabelForCalc(dept, hostRecord, entities)
      : "";
    const scope = scheduleKitsForDepartment({
      departmentLabel,
      sheets: schedule.templateSheets,
      departments: schedule.departments,
      kits: schedule.kits,
    });
    const error = validateDeptCalcLineValues({
      fields: lineFields,
      values: line.values,
      entities,
      departmentKits: {
        ready: true,
        matched: scope.matched,
        departmentLabel,
        allowedCodes: scope.kits.map((kit) => kit.code),
      },
    });
    if (error) throw new Error(error);
  }
}

registerBeforeAutomationTaskCompleteHook(
  (args) => assertDeptCalculationLinesForComplete(args),
  "dept-calc-lines",
);
