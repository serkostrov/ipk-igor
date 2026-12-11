/**
 * After dept-calc task completes with «Нет объёмов» — store issue + notify GIP.
 */

import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  collectDeptCalculationRecordsForParent,
  filterDeptCalculationRecordsForAssignee,
  getEntityRecordById,
  getEntityConfig,
  getEntityRecordTitle,
  getEntityValueContext,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  resolveTkpGipUserIdsFromHost,
} from "@/entities/entity";
import { createNotification } from "@/entities/notification";
import { resolveDeptCalculationDepartmentLabel } from "../../dept-calculations/model/stage-groups";
import {
  appendTkpNoVolumeIssue,
  formatNoVolumeNotifyBody,
  formatNoVolumeNotifyTitle,
  isNoVolumeOutcomeLabel,
  resolveAssigneeDisplayName,
} from "../model/no-volume";

let registered = false;

/** Idempotent — import once from hardcode barrel / app boot. */
export function registerTkpNoVolumeAfterCompleteHook(): void {
  if (registered) return;
  registered = true;
  registerAfterAutomationTaskCompleteHook(
    handleNoVolumeAfterComplete,
    "tkp-no-volume",
  );
}

export async function handleNoVolumeAfterComplete(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskId?: string | null;
  taskName?: string | null;
  outcomeId?: string | null;
  outcomeLabel?: string | null;
  assigneeUserId?: string | null;
}): Promise<void> {
  if (!isNoVolumeOutcomeLabel(args.outcomeLabel)) return;
  if (!args.taskId) return;

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === args.entityId);
  if (!entity || !isTkpAnalysisEntity(entity)) return;

  const record = (await getEntityRecordById(entity, args.recordId)) ?? null;
  const hostRecord = record
    ? { ...record, values: { ...record.values, ...args.values } }
    : {
        id: args.recordId,
        values: args.values,
        authUserId: null,
        createdBy: null,
        createdAt: null,
        schemaVersion: 1 as const,
      };

  const assigneeName = resolveAssigneeDisplayName(args.assigneeUserId);
  const outcomeLabel = args.outcomeLabel?.trim() || "Нет объёмов";

  const { departmentLabel, stageLabel } = await resolveNoVolumeDeptLabels({
    hostEntity: entity,
    hostRecord,
    entities,
    assigneeUserId: args.assigneeUserId,
  });

  await appendTkpNoVolumeIssue({
    entity,
    record: hostRecord,
    issue: {
      taskId: args.taskId,
      taskName: args.taskName?.trim() || "Заполнить разбор ТКП",
      assigneeUserId: args.assigneeUserId ?? null,
      assigneeName,
      departmentLabel,
      stageLabel,
      outcomeLabel,
    },
  });

  const gipIds = await resolveTkpGipUserIdsFromHost({
    hostEntity: entity,
    hostValues: hostRecord.values,
    entities,
  });
  if (gipIds.length === 0) return;

  const ctx = getEntityValueContext(entities);
  const leadTitle =
    getEntityRecordTitle(ctx, entity, hostRecord, "").trim() || "лид";
  const title = formatNoVolumeNotifyTitle({
    departmentLabel,
    leadTitle,
    outcomeLabel,
  });
  const body = formatNoVolumeNotifyBody({
    assigneeName,
    outcomeLabel,
  });

  for (const userId of gipIds) {
    try {
      await createNotification({
        userId,
        title,
        message: body,
        entityId: entity.id,
        recordId: hostRecord.id,
        taskId: args.taskId,
        showToast: true,
      });
    } catch (error: unknown) {
      console.error("[tkp-volumes] notify GIP failed", error);
    }
  }
}

async function resolveNoVolumeDeptLabels(options: {
  hostEntity: import("@/entities/entity").Entity;
  hostRecord: import("@/entities/entity").EntityRecord;
  entities: readonly import("@/entities/entity").Entity[];
  assigneeUserId?: string | null;
}): Promise<{ departmentLabel: string; stageLabel: string }> {
  const deptEntity =
    options.entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  if (!deptEntity) {
    return { departmentLabel: "отдел", stageLabel: "" };
  }
  try {
    const allRows = await collectDeptCalculationRecordsForParent(deptEntity, {
      entity: options.hostEntity,
      recordId: options.hostRecord.id,
    });
    const rows = await filterDeptCalculationRecordsForAssignee({
      entity: deptEntity,
      records: allRows,
      entities: options.entities,
      assigneeUserId: options.assigneeUserId,
      leadParent: {
        entity: options.hostEntity,
        record: options.hostRecord,
      },
      restrictToOwnDepartments: true,
    });
    const ctx = getEntityValueContext(options.entities);
    const deptNames: string[] = [];
    for (const row of rows) {
      const label = resolveDeptCalculationDepartmentLabel(
        ctx,
        deptEntity,
        row,
        options.entities,
      ).trim();
      if (label && label !== "Без названия" && !deptNames.includes(label)) {
        deptNames.push(label);
      }
    }
    return {
      departmentLabel: deptNames.join(", ") || "отдел",
      stageLabel: "",
    };
  } catch (error: unknown) {
    console.error("[tkp-volumes] resolve dept labels failed", error);
    return { departmentLabel: "отдел", stageLabel: "" };
  }
}
