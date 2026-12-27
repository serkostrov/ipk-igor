/**
 * Sync selected departments under «Разбор ТКП». «ГИП» is created only when
 * that stage selected it.
 */

import {
  registerAfterAutomationTaskCompleteHook,
  registerBeforeAutomationStageSpawnHook,
} from "@/entities/automation/lib/hardcode-hooks";
import "../tkp-review/lib/assert-gip-execution-duration";
import {
  getEntityRecordById,
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  findDeptCalculationUserFields,
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityFieldDisplayName,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
  relatedLeadForeignDepartmentIds,
  updateEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import { ensureDeptCalculationGipRows } from "./fan-out-related-persist";
import { maybeHealTkpStageDepartmentRoots } from "./heal-tkp-stage-roots";

function findDeptCalculationsEntity(
  entities: readonly Entity[],
): Entity | null {
  return entities.find((entity) => isDeptCalculationsEntity(entity)) ?? null;
}

/**
 * Create missing stage×department calculation rows for this «Разбор ТКП»
 * parent, including «ГИП» only when that stage selected it.
 * `gipOnly` is for view heal only.
 */
export async function maybeEnsureDeptCalculationGipForParent(options: {
  parentEntity: Entity;
  parentRecord: EntityRecord;
  entities?: readonly Entity[];
  /** Kept for callers; ensure always runs for TKP analysis hosts. */
  triggerOptionId?: string | null;
  triggerFieldId?: string | null;
  taskName?: string | null;
  force?: boolean;
  /** View heal: only create missing «ГИП» rows, not other departments. */
  gipOnly?: boolean;
}): Promise<boolean> {
  const {
    parentEntity,
    parentRecord,
    entities = getEntityConfig().entities,
    gipOnly = false,
    triggerOptionId = null,
  } = options;
  if (!isTkpAnalysisEntity(parentEntity)) return false;

  const deptEntity = findDeptCalculationsEntity(entities);
  if (!deptEntity) return false;

  const liveParent =
    (await getEntityRecordById(
      entities.find((item) => item.id === parentEntity.id),
      parentRecord.id,
    )) ?? parentRecord;

  await ensureDeptCalculationGipRows({
    entity: deptEntity,
    records: [],
    entities,
    parentEntity,
    parentRecord: { ...liveParent, values: parentRecord.values },
    gipOnly,
    triggerOptionId,
  });
  return true;
}

/** After a list-stage change on «Разбор ТКП» — sync selected department rows. */
export async function maybeEnsureDeptCalculationGipAfterStageChange(options: {
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
  toOptionId: string;
  entities: readonly Entity[];
}): Promise<void> {
  const { entity, record, field, toOptionId, entities } = options;
  if (!isTkpAnalysisEntity(entity)) return;
  const nextValues = {
    ...record.values,
    [field.id]: toOptionId,
  };
  await maybeEnsureDeptCalculationGipForParent({
    parentEntity: entity,
    parentRecord: { ...record, values: nextValues },
    entities,
    triggerOptionId: toOptionId,
    triggerFieldId: field.id,
    force: true,
  });
}

/**
 * When opening a TKP task — heal stage roots, then sync selected
 * department rows with the host «Стадия/отделы» draft.
 */
export async function maybeEnsureDeptCalculationGipForTask(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  triggerOptionId: string;
  triggerFieldId?: string | null;
  taskName?: string | null;
  entities?: readonly Entity[];
}): Promise<boolean> {
  const {
    hostEntity,
    hostRecord,
    triggerOptionId,
    triggerFieldId = null,
    taskName = null,
    entities = getEntityConfig().entities,
  } = options;
  const healed = await maybeHealTkpStageDepartmentRoots({
    hostEntity,
    hostRecord,
    entities,
  });
  const parentRecord =
    healed?.healed && healed.values
      ? { ...hostRecord, values: healed.values }
      : hostRecord;
  return maybeEnsureDeptCalculationGipForParent({
    parentEntity: hostEntity,
    parentRecord,
    entities,
    triggerOptionId,
    triggerFieldId,
    taskName,
  });
}

export { tkpStageDepartmentRootsMissing } from "./heal-tkp-stage-roots";

function calcRowDepartmentId(entity: Entity, row: EntityRecord): string {
  const deptField = entity.fields.find((field) => {
    if (field.type !== "relation" && field.type !== "belonging") return false;
    const name = getEntityFieldDisplayName(field)
      .trim()
      .toLocaleLowerCase("ru")
      .replaceAll("ё", "е");
    return name === "отдел" || name.startsWith("отдел ");
  });
  const fromField = deptField
    ? (parseEntityRelationIds(row.values[deptField.id])[0] ?? "")
    : "";
  if (fromField) return fromField;
  const groupsField = findDeptCalculationsGroupsField(entity);
  return (
    collectTkpStageDepartmentPairs(
      groupsField ? row.values[groupsField.id] : undefined,
    )[0]?.departmentId ?? ""
  );
}

/** Stage after choose-dept «Готово» — live names vary («Расчёт отделами», …). */
function isDeptCalcStageName(name: string): boolean {
  const normalized = name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  if (!normalized || normalized.includes("выбор отдел")) return false;
  if (normalized.includes("заполнении отделами")) return true;
  if (normalized.includes("расчет отделами")) return true;
  return normalized.includes("отделами") && normalized.includes("расчет");
}

/**
 * Step 6 → dept-calc stage: write stage×department rows (with руководители)
 * before SQL fieldEnter spawns step 7 (safety net if draft sync lagged).
 */
registerBeforeAutomationStageSpawnHook(async (args) => {
  const entities = getEntityConfig().entities;
  const parentEntity = entities.find((item) => item.id === args.entityId);
  if (!parentEntity || !isTkpAnalysisEntity(parentEntity)) return;

  const stageField =
    parentEntity.fields.find(
      (field) =>
        field.type === "list" &&
        field.listOptions.some(
          (option) => option.id === args.destinationStageId,
        ),
    ) ?? null;
  const optionName =
    stageField?.listOptions.find(
      (option) => option.id === args.destinationStageId,
    )?.name ?? "";
  if (!isDeptCalcStageName(optionName)) return;

  const groupsField =
    parentEntity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ?? null;
  if (!groupsField) {
    throw new Error("На разборе ТКП нет поля «Стадия/отделы»");
  }
  const groupsValue = (args.values[groupsField.id] ?? "").trim();
  if (!groupsValue || groupsValue === "[]") {
    throw new Error("Выберите стадии и отделы до перехода к расчёту");
  }

  await updateEntityRecord(parentEntity.id, args.recordId, {
    [groupsField.id]: groupsValue,
  });

  const liveParent =
    (await getEntityRecordById(
      getEntityConfig().entities.find((item) => item.id === parentEntity.id),
      args.recordId,
    )) ?? null;
  const parentRecord: EntityRecord = {
    id: args.recordId,
    values: {
      ...(liveParent?.values ?? {}),
      ...args.values,
      [groupsField.id]: groupsValue,
      ...(stageField ? { [stageField.id]: args.destinationStageId } : null),
    },
    authUserId: liveParent?.authUserId ?? null,
    createdBy: liveParent?.createdBy ?? null,
    createdAt: liveParent?.createdAt ?? null,
    schemaVersion: liveParent?.schemaVersion ?? 1,
  };

  await maybeEnsureDeptCalculationGipForParent({
    parentEntity,
    parentRecord,
    entities: getEntityConfig().entities,
    triggerOptionId: args.destinationStageId,
    force: true,
  });

  const deptEntity = findDeptCalculationsEntity(getEntityConfig().entities);
  if (!deptEntity) {
    throw new Error("Не настроена сущность «Расчёты отделов»");
  }
  const rows = await collectDeptCalculationRecordsForParent(deptEntity, {
    entity: parentEntity,
    recordId: args.recordId,
  });
  const foreignDepartments = await relatedLeadForeignDepartmentIds(
    args.recordId,
  );
  const selectedPairs = collectTkpStageDepartmentPairs(groupsValue);
  const localPairs = selectedPairs.filter(
    (pair) => !foreignDepartments.has(pair.departmentId.trim()),
  );
  // Foreign departments are calculated on the related lead. Their placeholder
  // rows on the parent review are already approved and must not block «Готово».
  if (localPairs.length > 0 && rows.length === 0) {
    throw new Error(
      "Не удалось создать строки «Расчёты отделов». Проверьте «Стадия/отделы».",
    );
  }
  const { manager } = findDeptCalculationUserFields(deptEntity);
  if (!manager) return;
  const withoutHead = rows.filter((row) => {
    const departmentId = calcRowDepartmentId(deptEntity, row);
    if (departmentId && foreignDepartments.has(departmentId)) return false;
    return parseEntityRelationIds(row.values[manager.id]).length === 0;
  });
  if (withoutHead.length > 0) {
    throw new Error(
      "Не у всех отделов есть руководитель. Заполните справочник отделов и ГИП лида — иначе задания расчёта некому выдать.",
    );
  }
}, "tkp-gip-dept-calc-stage-spawn");

/** Wire task-complete → sync selected departments with the host tree. */
registerAfterAutomationTaskCompleteHook(
  async ({ entityId, recordId, values, triggerOptionId }) => {
    const entities = getEntityConfig().entities;
    const parentEntity = entities.find((item) => item.id === entityId) ?? null;
    if (!parentEntity || !isTkpAnalysisEntity(parentEntity)) return;
    const parentRecord =
      (await getEntityRecordById(parentEntity, recordId)) ?? null;
    const record: EntityRecord = parentRecord
      ? { ...parentRecord, values: { ...parentRecord.values, ...values } }
      : {
          id: recordId,
          values,
          authUserId: null,
          createdBy: null,
          createdAt: null,
          schemaVersion: 1,
        };
    await maybeEnsureDeptCalculationGipForParent({
      parentEntity,
      parentRecord: record,
      entities,
      triggerOptionId,
    });
  },
  "tkp-gip-dept-calc-after-complete",
);
