/**
 * Parent TKP must not close GIP, chief, or commercial steps until the
 * related lead has handed over its price without VAT. Otherwise the chief
 * approves a total that later jumps when the related amount arrives.
 */

import { registerBeforeAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityRecordById,
  getEntityFieldDisplayName,
  getEntityRecordsLinkedByField,
  isDeptCalculationsEntity,
  isEntityNameField,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  relatedLeadForeignDepartmentIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  isChiefCalcAcceptOutcome,
  isGipFillSubmitOutcome,
} from "@/features/hardcode/dept-calculations/lib/gip-calc-status";
import { resolveDeptCalculationsSubtaskFields } from "@/features/hardcode/dept-calculations/model/fields";
import { resolveDeptCalculationsNestedTarget } from "@/features/hardcode/dept-calculations/model/resolve-nested";
import { isTkpCommercialPriceFormAutomationTask } from "@/features/hardcode/tkp-review/model/commercial-stage";
import {
  isTkpChiefCostApproveAutomationTask,
  isTkpGipFillAutomationTask,
} from "@/features/hardcode/tkp-review/lib/assert-gip-execution-duration";

const RELATED_TKP_LINE_TITLE = "ткп связанного лида";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function positiveAmount(raw: string | undefined): boolean {
  const value = Number((raw ?? "").trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0;
}

function calcDepartmentId(dept: Entity, row: EntityRecord): string {
  const field = dept.fields.find((item) => {
    if (item.type !== "relation" && item.type !== "belonging") return false;
    const name = normalizeName(getEntityFieldDisplayName(item));
    return name === "отдел" || name.startsWith("отдел ");
  });
  const fromField = field
    ? (parseEntityRelationIds(row.values[field.id])[0] ?? "")
    : "";
  if (fromField) return fromField;
  const groupsField = findDeptCalculationsGroupsField(dept);
  return (
    collectTkpStageDepartmentPairs(
      groupsField ? row.values[groupsField.id] : undefined,
    )[0]?.departmentId ?? ""
  ).trim();
}

async function departmentLabel(
  dept: Entity,
  row: EntityRecord,
  entities: readonly Entity[],
): Promise<string> {
  const field = dept.fields.find((item) => {
    if (item.type !== "relation" && item.type !== "belonging") return false;
    const name = normalizeName(getEntityFieldDisplayName(item));
    return name === "отдел" || name.startsWith("отдел ");
  });
  const departmentId = calcDepartmentId(dept, row);
  const departmentEntity = field?.relationEntityId
    ? (entities.find((item) => item.id === field.relationEntityId) ?? null)
    : null;
  if (!departmentId || !departmentEntity) return "отдел";
  const departmentRecord = await getEntityRecordById(
    departmentEntity,
    departmentId,
  );
  const nameField =
    departmentEntity.fields.find((item) => isEntityNameField(item)) ?? null;
  const label = nameField
    ? (departmentRecord?.values[nameField.id] ?? "").trim()
    : "";
  return label || "отдел";
}

function shouldCheckRelatedLeadAmount(options: {
  entityId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): boolean {
  if (
    isTkpGipFillAutomationTask(options) &&
    isGipFillSubmitOutcome(options.outcomeLabel)
  ) {
    return true;
  }
  if (
    isTkpChiefCostApproveAutomationTask(options) &&
    isChiefCalcAcceptOutcome(options.outcomeLabel)
  ) {
    return true;
  }
  return isTkpCommercialPriceFormAutomationTask(options);
}

export async function assertRelatedLeadAmountForParent(options: {
  entityId: string;
  recordId: string;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (!shouldCheckRelatedLeadAmount(options)) return;

  const entities = getEntityConfig().entities;
  const host = entities.find((item) => item.id === options.entityId);
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!host || !dept || !isTkpAnalysisEntity(host)) return;

  const foreignDepartments = await relatedLeadForeignDepartmentIds(
    options.recordId,
  );
  if (foreignDepartments.size === 0) return;

  const rows = await collectDeptCalculationRecordsForParent(dept, {
    entity: host,
    recordId: options.recordId,
  });
  const nested = resolveDeptCalculationsNestedTarget(dept, entities);
  const lineFields = nested
    ? resolveDeptCalculationsSubtaskFields(nested.entity)
    : null;
  if (!nested || !lineFields?.sum) {
    throw new Error(
      "Не настроена строка суммы связанного лида в расчёте отдела",
    );
  }

  for (const departmentId of foreignDepartments) {
    const departmentRows = rows.filter(
      (row) => calcDepartmentId(dept, row) === departmentId,
    );
    let hasAmount = false;
    for (const row of departmentRows) {
      const lines = await getEntityRecordsLinkedByField(
        nested.entity,
        nested.parentLinkFieldId,
        row.id,
      );
      if (
        lines.some((line) => {
          const title = lineFields.name
            ? normalizeName(line.values[lineFields.name.id] ?? "")
            : "";
          return (
            title === RELATED_TKP_LINE_TITLE &&
            positiveAmount(line.values[lineFields.sum!.id])
          );
        })
      ) {
        hasAmount = true;
        break;
      }
    }
    if (hasAmount) continue;
    const label = departmentRows[0]
      ? await departmentLabel(dept, departmentRows[0], entities)
      : "отдел";
    throw new Error(
      `Сумма связанного лида ещё не поступила по отделу «${label}». Дождитесь формирования ТКП связанного лида.`,
    );
  }
}

registerBeforeAutomationTaskCompleteHook(
  (args) => assertRelatedLeadAmountForParent(args),
  "tkp-related-lead-amount",
);
