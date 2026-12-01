/**
 * Ensure «ГИП» (+ selected departments) under every stage of «Разбор ТКП».
 */

import {
  registerAfterAutomationTaskCompleteHook,
  registerBeforeAutomationStageSpawnHook,
} from "@/entities/automation/lib/hardcode-hooks";
import "../tkp-review/lib/assert-gip-execution-duration";
import {
  getEntityRecordById,
  collectDeptCalculationRecordsForParent,
  findDeptCalculationUserFields,
  getEntityConfig,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  parseEntityRelationIds,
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
 * Create missing stage×department + stage×ГИП calculation rows for this
 * «Разбор ТКП» parent.
 *
 * `gipOnly: true` — heal «ГИП» only. Selected departments stay on the host
 * «Стадия/отделы» draft until step-6 «Готово» (before-stage-spawn).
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
  /** Skip selected-department fan-out (task open / non-calc stages). */
  gipOnly?: boolean;
  /**
   * Drop non-ГИП calc rows while still on «Выбор отделов».
   * Must not run on after-complete — that would wipe rows just created by
   * before-stage-spawn before the host stage value catches up.
   */
  pruneDeferredDepartments?: boolean;
}): Promise<boolean> {
  const {
    parentEntity,
    parentRecord,
    entities = getEntityConfig().entities,
    gipOnly = false,
    pruneDeferredDepartments = false,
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
    pruneDeferredDepartments,
  });
  return true;
}

/** After a list-stage change on «Разбор ТКП» — ensure rows for the new stage. */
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
  const toName =
    field.listOptions.find((option) => option.id === toOptionId)?.name ?? "";
  // Selected departments fan out only when entering the dept-calc stage.
  const gipOnly = !isDeptCalcStageName(toName);
  const chooseDept = toName
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .includes("выбор отдел");
  await maybeEnsureDeptCalculationGipForParent({
    parentEntity: entity,
    parentRecord: { ...record, values: nextValues },
    entities,
    triggerOptionId: toOptionId,
    triggerFieldId: field.id,
    force: true,
    gipOnly,
    pruneDeferredDepartments: gipOnly && chooseDept,
  });
}

/**
 * When opening a TKP task — heal stage roots and ensure «ГИП» rows only.
 * Selected departments are created later on «Готово» (before-stage-spawn).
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
    gipOnly: true,
    pruneDeferredDepartments: true,
  });
}

export { tkpStageDepartmentRootsMissing } from "./heal-tkp-stage-roots";

/** Stage after choose-dept «Готово» — live names vary («Расчёт отделами», …). */
function isDeptCalcStageName(name: string): boolean {
  const normalized = name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  if (!normalized || normalized.includes("выбор отдел")) return false;
  if (normalized.includes("заполнении отделами")) return true;
  if (normalized.includes("расчет отделами")) return true;
  return normalized.includes("отделами") && normalized.includes("расчет");
}

/**
 * Step 6 → «На заполнении отделами»: write stage×department rows (with
 * руководители) before SQL fieldEnter spawns step 7.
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
      // Stage has not been written yet — treat destination as current so
      // ensure/prune logic does not think we are still on «Выбор отделов».
      ...(stageField ? { [stageField.id]: args.destinationStageId } : null),
    },
    authUserId: liveParent?.authUserId ?? null,
    createdBy: liveParent?.createdBy ?? null,
    schemaVersion: liveParent?.schemaVersion ?? 1,
  };

  await maybeEnsureDeptCalculationGipForParent({
    parentEntity,
    parentRecord,
    entities: getEntityConfig().entities,
    triggerOptionId: args.destinationStageId,
    force: true,
    gipOnly: false,
  });

  const deptEntity = findDeptCalculationsEntity(getEntityConfig().entities);
  if (!deptEntity) {
    throw new Error("Не настроена сущность «Расчёты отделов»");
  }
  const rows = await collectDeptCalculationRecordsForParent(deptEntity, {
    entity: parentEntity,
    recordId: args.recordId,
  });
  if (rows.length === 0) {
    throw new Error(
      "Не удалось создать строки «Расчёты отделов». Проверьте «Стадия/отделы».",
    );
  }
  const { manager } = findDeptCalculationUserFields(deptEntity);
  if (!manager) return;
  const withoutHead = rows.filter(
    (row) => parseEntityRelationIds(row.values[manager.id]).length === 0,
  );
  if (withoutHead.length > 0) {
    throw new Error(
      "Не у всех отделов есть руководитель. Заполните справочник отделов и ГИП лида — иначе задания расчёта некому выдать.",
    );
  }
});

/**
 * After any TKP task — keep «ГИП» rows healthy.
 * Full department fan-out stays in before-stage-spawn when entering
 * «На заполнении отделами» (choose-dept «Готово»), not on every complete.
 */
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
          schemaVersion: 1,
        };
    await maybeEnsureDeptCalculationGipForParent({
      parentEntity,
      parentRecord: record,
      entities,
      triggerOptionId,
      gipOnly: true,
    });
  },
);
