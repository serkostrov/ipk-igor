/**
 * Add one department to the chosen stages of a TKP calculation.
 * The TKP tree is the source of truth: calc rows are then ensured from it.
 */

import { notifyAutomationTasksChanged } from "@/entities/automation";
import {
  collectDeptCalculationRecordsForParent,
  collectTkpStageDepartmentPairs,
  collectTkpStageRootIds,
  findDeptCalculationsGroupsField,
  getEntityConfig,
  getEntityRecordById,
  invalidateErEntityRecords,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  refreshEntityRecordsByIds,
  relatedLeadForeignDepartmentIds,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { supabase } from "@/shared/api/supabase";
import { maybeEnsureDeptCalculationGipForParent } from "../../tkp-gip/gip-filling-phase";

export type AddDepartmentToTkpStagesResult = {
  addedStageIds: string[];
  alreadyPresent: boolean;
};

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export async function addDepartmentToTkpStages(options: {
  parentEntity: Entity;
  parentRecord: EntityRecord;
  departmentId: string;
  stageIds: readonly string[];
  entities?: readonly Entity[];
}): Promise<AddDepartmentToTkpStagesResult> {
  const {
    parentEntity,
    parentRecord,
    departmentId,
    stageIds,
    entities = getEntityConfig().entities,
  } = options;
  if (!isTkpAnalysisEntity(parentEntity)) {
    throw new Error("Отдел можно добавить только в разбор ТКП");
  }
  if (!supabase) throw new Error("Supabase is not configured");

  const department = departmentId.trim();
  if (!department) throw new Error("Выберите отдел");

  const foreign = await relatedLeadForeignDepartmentIds(parentRecord.id);
  if (foreign.has(department)) {
    throw new Error("Этот отдел считается в связанном лиде");
  }

  const groupsField = findDeptCalculationsGroupsField(parentEntity);
  if (!groupsField) {
    throw new Error("На разборе ТКП нет поля «Стадия/отделы»");
  }
  const selectedStages = [
    ...new Set(stageIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (collectTkpStageRootIds(parentRecord.values[groupsField.id]).length === 0) {
    throw new Error("Сначала выберите стадии расчёта");
  }
  if (selectedStages.length === 0) {
    throw new Error("Выберите стадии");
  }

  const { data, error } = await supabase.rpc(
    "deptcalc_add_department_to_stages",
    {
      p_tkp_record_id: parentRecord.id,
      p_department_id: department,
      p_stage_ids: selectedStages,
    },
  );
  if (error) {
    throw new Error(error.message || "Не удалось добавить отдел");
  }

  const payload =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const addedStageIds = asStringArray(payload.addedStageIds);
  const alreadyPresent = payload.alreadyPresent === true;
  const groupsValue =
    typeof payload.groupsValue === "string" ? payload.groupsValue : "";

  await refreshEntityRecordsByIds([parentRecord.id]);
  const liveEntity =
    getEntityConfig().entities.find((item) => item.id === parentEntity.id) ??
    parentEntity;
  const liveFromStore =
    (await getEntityRecordById(liveEntity, parentRecord.id)) ?? parentRecord;
  // `getEntityRecordById` prefers the in-memory snapshot; maybeEnsure then
  // feeds `parentRecord.values` into row creation. Pass the tree the RPC just
  // wrote, otherwise missing stage×department rows are never created.
  const liveParent: EntityRecord = {
    ...liveFromStore,
    values: {
      ...liveFromStore.values,
      [groupsField.id]:
        groupsValue ||
        liveFromStore.values[groupsField.id] ||
        parentRecord.values[groupsField.id] ||
        "",
    },
  };

  await maybeEnsureDeptCalculationGipForParent({
    parentEntity: liveEntity,
    parentRecord: liveParent,
    entities,
    force: true,
  });

  const deptEntity =
    entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  if (deptEntity) {
    const rows = await collectDeptCalculationRecordsForParent(deptEntity, {
      entity: liveEntity,
      recordId: parentRecord.id,
    });
    const calcGroupsField = findDeptCalculationsGroupsField(deptEntity);
    const hasDepartmentRows = rows.some((row) =>
      collectTkpStageDepartmentPairs(
        calcGroupsField ? row.values[calcGroupsField.id] : undefined,
      ).some((pair) => pair.departmentId === department),
    );
    if (!hasDepartmentRows) {
      throw new Error(
        "Отдел добавлен к стадиям, но строки расчёта не создались",
      );
    }
    await refreshEntityRecordsByIds([
      parentRecord.id,
      ...rows.map((row) => row.id),
    ]);
    invalidateErEntityRecords(deptEntity.id, rows.map((row) => row.id));
  }
  invalidateErEntityRecords(parentEntity.id, [parentRecord.id]);

  const spawn = await supabase.rpc("deptcalc_spawn_fill_if_department_stage", {
    p_tkp_record_id: parentRecord.id,
  });
  if (spawn.error) {
    throw new Error(
      spawn.error.message ||
        "Отдел добавлен, но не удалось выдать задание руководителю",
    );
  }
  notifyAutomationTasksChanged();

  return { addedStageIds, alreadyPresent };
}
