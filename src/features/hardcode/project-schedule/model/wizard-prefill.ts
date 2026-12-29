import {
  FINISH_TO_START_DEPENDENCY_TYPE,
  WORK_ITEM_DEPENDENCY_TYPES,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import {
  departmentDisplayName,
  normalizeDepartmentCode,
  SCHEDULE_DOCUMENT_TYPES,
  SCHEDULE_TASK_TYPES,
  type ScheduleDocumentType,
  type ScheduleTaskType,
} from "./catalog";
import { classifyScheduleTaskName } from "./classify";
import type { ProjectStage } from "./project-stages";
import type { ScheduleSettingsConfig } from "./settings";
import { templateTaskKey } from "./template-catalog";
import type {
  ScheduleImportRow,
  ScheduleSlice,
  ScheduleSliceWorkItem,
} from "./types";

export type ScheduleWizardPrefillTask = ScheduleImportRow & {
  tempId: string;
  defaultDurationBusinessDays: number;
  durationBusinessDays: number;
};

export type ScheduleWizardPrefillLink = {
  predecessorTempId: string;
  successorTempId: string;
  dependencyType: WorkItemDependencyType;
  lagBusinessDays: number;
  source: "auto_rule" | "manual";
  ruleCode: string | null;
};

export type ScheduleWizardPrefill = {
  extraTasks: ScheduleWizardPrefillTask[];
  stageIds: string[];
  departmentCodes: string[];
  selectedIds: string[];
  taskStages: Record<string, string>;
  durations: Record<string, number>;
  links: ScheduleWizardPrefillLink[];
  startDate: string | null;
};

function isoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] ?? null;
}

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function asTaskType(value: string | null | undefined): ScheduleTaskType | null {
  if (!value) return null;
  return (SCHEDULE_TASK_TYPES as readonly string[]).includes(value)
    ? (value as ScheduleTaskType)
    : null;
}

function asDocumentType(
  value: string | null | undefined,
): ScheduleDocumentType | null {
  if (!value) return null;
  return (SCHEDULE_DOCUMENT_TYPES as readonly string[]).includes(value)
    ? value
    : value.trim() || null;
}

function asDependencyType(value: string): WorkItemDependencyType {
  return (WORK_ITEM_DEPENDENCY_TYPES as readonly string[]).includes(value)
    ? (value as WorkItemDependencyType)
    : FINISH_TO_START_DEPENDENCY_TYPE;
}

function resolveDepartmentCode(
  item: ScheduleSliceWorkItem,
  settings: ScheduleSettingsConfig,
): string | null {
  return (
    normalizeDepartmentCode(item.department_id, settings.departments) ??
    normalizeDepartmentCode(item.department_name, settings.departments)
  );
}

function resolveStageId(
  item: ScheduleSliceWorkItem,
  slice: ScheduleSlice,
  projectStages: readonly ProjectStage[],
): string | null {
  const stageCode = item.stage_code?.trim();
  if (stageCode && projectStages.some((stage) => stage.id === stageCode)) {
    return stageCode;
  }
  const sliceStage = item.stage_id
    ? slice.stages.find((stage) => stage.id === item.stage_id)
    : undefined;
  if (!sliceStage) return null;
  const wanted = normalizeName(sliceStage.name);
  const matches = projectStages.filter(
    (stage) => normalizeName(stage.name) === wanted,
  );
  return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

function extraTaskFromWorkItem(
  item: ScheduleSliceWorkItem,
  departmentCode: string,
  settings: ScheduleSettingsConfig,
  occurrence: number,
): ScheduleWizardPrefillTask {
  const classified = classifyScheduleTaskName(item.name, {
    catalogKits: settings.kits.map((kit) => kit.code),
  });
  const taskType = asTaskType(item.task_type) ?? classified.taskType;
  const duration = Math.max(1, item.duration_business_days ?? 1);
  return {
    sourceLine: item.name,
    departmentCode,
    departmentName: departmentDisplayName(departmentCode, settings.departments),
    name: item.name,
    taskType,
    documentType: asDocumentType(item.document_type) ?? classified.documentType,
    kitCode: item.kit_code ?? classified.kitCode,
    sectionCodes: item.section_codes ?? [],
    durationBusinessDays: duration,
    isMilestone: item.is_milestone || classified.isMilestone,
    confidence: classified.confidence,
    tempId: templateTaskKey(departmentCode, item.name, occurrence),
    defaultDurationBusinessDays: duration,
  };
}

/** Restore wizard choices from the schedule that is already saved. */
export function buildScheduleWizardPrefill(input: {
  slice: ScheduleSlice;
  catalog: readonly ScheduleWizardPrefillTask[];
  projectStages: readonly ProjectStage[];
  settings: ScheduleSettingsConfig;
}): ScheduleWizardPrefill {
  const { slice, catalog, projectStages, settings } = input;
  const workItems = [...slice.workItems].sort(
    (left, right) =>
      left.row_order - right.row_order || left.id.localeCompare(right.id),
  );
  const unusedCatalog = new Map<string, ScheduleWizardPrefillTask[]>();
  for (const task of catalog) {
    const key = `${String(task.departmentCode)}::${normalizeName(task.name)}`;
    const bucket = unusedCatalog.get(key);
    if (bucket) bucket.push(task);
    else unusedCatalog.set(key, [task]);
  }

  const extraTasks: ScheduleWizardPrefillTask[] = [];
  const extraOccurrence = new Map<string, number>();
  for (const task of catalog) {
    const key = `${String(task.departmentCode)}::${normalizeName(task.name)}`;
    extraOccurrence.set(key, (extraOccurrence.get(key) ?? 0) + 1);
  }

  const tempIdByWorkItemId = new Map<string, string>();
  const selectedIds: string[] = [];
  const taskStages: Record<string, string> = {};
  const durations: Record<string, number> = {};
  const usedDepartments = new Set<string>();
  const usedStages = new Set<string>();
  let earliestStart: string | null = null;

  const fallbackStageId = projectStages[0]?.id ?? "";

  for (const item of workItems) {
    const departmentCode = resolveDepartmentCode(item, settings);
    if (!departmentCode) continue;
    usedDepartments.add(departmentCode);

    const key = `${departmentCode}::${normalizeName(item.name)}`;
    const matched = unusedCatalog.get(key)?.shift();
    let tempId = matched?.tempId;
    if (!tempId) {
      const occurrence = extraOccurrence.get(key) ?? 0;
      extraOccurrence.set(key, occurrence + 1);
      const extra = extraTaskFromWorkItem(
        item,
        departmentCode,
        settings,
        occurrence,
      );
      extraTasks.push(extra);
      tempId = extra.tempId;
    }

    tempIdByWorkItemId.set(item.id, tempId);
    selectedIds.push(tempId);

    const stageId =
      resolveStageId(item, slice, projectStages) ?? fallbackStageId;
    if (stageId) {
      taskStages[tempId] = stageId;
      usedStages.add(stageId);
    }

    durations[tempId] = Math.max(1, item.duration_business_days ?? 1);

    const start = isoDate(item.task_start_date);
    if (start && (earliestStart == null || start < earliestStart)) {
      earliestStart = start;
    }
  }

  const departmentCodes = settings.departments
    .map((dept) => dept.code)
    .filter((code) => usedDepartments.has(code));
  for (const code of usedDepartments) {
    if (!departmentCodes.includes(code)) departmentCodes.push(code);
  }

  const stageIds = projectStages
    .map((stage) => stage.id)
    .filter((id) => usedStages.has(id));

  const selected = new Set(selectedIds);
  const links: ScheduleWizardPrefillLink[] = [];
  const seenLinks = new Set<string>();
  for (const dep of slice.dependencies) {
    const predecessorTempId = tempIdByWorkItemId.get(
      dep.predecessor_work_item_id,
    );
    const successorTempId = tempIdByWorkItemId.get(dep.successor_work_item_id);
    if (
      !predecessorTempId ||
      !successorTempId ||
      predecessorTempId === successorTempId ||
      !selected.has(predecessorTempId) ||
      !selected.has(successorTempId)
    ) {
      continue;
    }
    const linkKey = `${predecessorTempId}→${successorTempId}`;
    if (seenLinks.has(linkKey)) continue;
    seenLinks.add(linkKey);
    links.push({
      predecessorTempId,
      successorTempId,
      dependencyType: asDependencyType(dep.dependency_type),
      lagBusinessDays: dep.lag_business_days,
      source: dep.source === "auto_rule" ? "auto_rule" : "manual",
      ruleCode: dep.rule_code,
    });
  }

  return {
    extraTasks,
    stageIds,
    departmentCodes,
    selectedIds,
    taskStages,
    durations,
    links,
    startDate: earliestStart,
  };
}
