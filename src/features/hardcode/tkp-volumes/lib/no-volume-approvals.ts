/**
 * Which department calculations already closed a «нет объёмов» decision.
 * Reads only — opening the review screen must not write.
 */

import {
  collectDeptCalculationRecordsForParent,
  getEntityConfig,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isEntityNameField,
  parseEntityRelationIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  DEPT_CALC_STATUS_APPROVED,
  deptCalcStatusIs,
} from "../../dept-calculations/model/status";
import type { NoVolumeCalcApproval } from "../model/no-volume";

async function departmentLabel(
  dept: Entity,
  row: EntityRecord,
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
    ? (parseEntityRelationIds(row.values[field.id])[0] ?? "")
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
  return nameField ? (departmentRecord?.values[nameField.id] ?? "").trim() : "";
}

export async function loadNoVolumeCalcApprovals(options: {
  hostEntity: Entity;
  hostRecordId: string;
}): Promise<NoVolumeCalcApproval[]> {
  const entities = getEntityConfig().entities;
  const dept = entities.find((item) => isDeptCalculationsEntity(item));
  if (!dept) return [];
  const rows = await collectDeptCalculationRecordsForParent(dept, {
    entity: options.hostEntity,
    recordId: options.hostRecordId,
  });
  const approvals: NoVolumeCalcApproval[] = [];
  for (const row of rows) {
    approvals.push({
      departmentLabel: await departmentLabel(dept, row, entities),
      approved: deptCalcStatusIs(dept, row, DEPT_CALC_STATUS_APPROVED),
    });
  }
  return approvals;
}
