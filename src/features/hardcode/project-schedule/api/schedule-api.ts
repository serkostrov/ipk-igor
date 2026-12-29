import { supabase } from "@/shared/api/supabase";
import {
  PROJECT_GANTT_ACTION_IDS,
  type ProjectGanttComparison,
  type ProjectGanttSnapshot,
  type ProjectGanttWorkItem,
  type ProjectWorkItemDependency,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import type { ScheduleImportRow, ScheduleSlice } from "../model/types";

function requireClient() {
  if (!supabase) throw new Error("Supabase не настроен");
  return supabase;
}

function mapWorkItem(
  row: ScheduleSlice["workItems"][number],
): ProjectGanttWorkItem {
  return {
    id: row.id,
    stageId: row.stage_id,
    rowOrder: row.row_order,
    name: row.name,
    startDate: row.task_start_date,
    endDate: row.task_due_date,
    plannedHours: row.planned_hours,
    departmentName: row.department_name,
    departmentId: row.department_id,
    assignees: row.assignee_id
      ? [
          {
            id: row.assignee_id,
            name: row.assignee_name ?? "Без имени",
            role: row.assignee_role,
          },
        ]
      : [],
    status: row.status,
    statusColor: row.status_color,
    isDone: row.is_done,
    completionPercent: row.completion_percent,
    taskType: row.task_type,
    documentType: row.document_type,
    kitCode: row.kit_code,
    sectionCodes: row.section_codes ?? [],
    isMilestone: row.is_milestone,
    durationBusinessDays: row.duration_business_days,
    earlyStart: row.early_start,
    earlyFinish: row.early_finish,
    lateStart: row.late_start,
    lateFinish: row.late_finish,
    totalFloat: row.total_float,
    isCritical: row.is_critical,
    lockReason: row.lock_reason,
    version: row.version,
  };
}

function mapDependency(
  row: ScheduleSlice["dependencies"][number],
): ProjectWorkItemDependency {
  return {
    id: row.id,
    projectId: "",
    predecessorWorkItemId: row.predecessor_work_item_id,
    successorWorkItemId: row.successor_work_item_id,
    dependencyType: row.dependency_type as WorkItemDependencyType,
    lagBusinessDays: row.lag_business_days,
    source: row.source === "auto_rule" ? "auto_rule" : "manual",
    ruleCode: row.rule_code,
  };
}

export function mapScheduleSliceToSnapshot(
  slice: ScheduleSlice,
  canEdit: boolean,
): ProjectGanttSnapshot {
  return {
    availableActions: canEdit ? [...PROJECT_GANTT_ACTION_IDS] : [],
    project: {
      id: slice.project.id,
      title: slice.project.title || "Проект",
      status: slice.project.status,
      startDate: null,
      gip: null,
      manager: null,
      leadingDepartment: slice.project.leadingDepartmentId
        ? {
            id: slice.project.leadingDepartmentId,
            name: slice.project.leadingDepartmentName ?? "",
          }
        : null,
    },
    stages: slice.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      startDate: stage.start_date,
      endDate: stage.end_date,
      sortOrder: stage.sort_order,
    })),
    workItems: slice.workItems.map(mapWorkItem),
    subtasks: [],
    dependencies: slice.dependencies.map((dep) => ({
      ...mapDependency(dep),
      projectId: slice.project.id,
    })),
    truncated: {
      stages: false,
      workItems: false,
      subtasks: false,
      dependencies: false,
    },
  };
}

export async function fetchProjectScheduleSliceData(input: {
  projectEntityId: string;
  projectRecordId: string;
  scopeDepartmentId?: string | null;
}): Promise<ScheduleSlice> {
  const client = requireClient();
  const { data, error } = await client.rpc("project_schedule_slice", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_scope_department_id: input.scopeDepartmentId ?? null,
  });
  if (error) throw error;
  return data as ScheduleSlice;
}

export async function fetchProjectScheduleSlice(input: {
  projectEntityId: string;
  projectRecordId: string;
  scopeDepartmentId?: string | null;
  canEditSchedule?: boolean;
}): Promise<ProjectGanttComparison> {
  const slice = await fetchProjectScheduleSliceData(input);
  return {
    fact: mapScheduleSliceToSnapshot(slice, input.canEditSchedule ?? true),
    baseline: null,
  };
}

export async function commitProjectScheduleImport(input: {
  projectEntityId: string;
  projectRecordId: string;
  rows: ScheduleImportRow[];
  startDate?: string | null;
  replace?: boolean;
}): Promise<{ created: number; startDate: string }> {
  const client = requireClient();
  const payload = input.rows.map((row) => ({
    name: row.name,
    departmentCode: row.departmentCode,
    departmentName: row.departmentName,
    taskType: row.taskType,
    documentType: row.documentType,
    kitCode: row.kitCode,
    sectionCodes: row.sectionCodes,
    stageCode: row.stageCode,
    durationBusinessDays: row.durationBusinessDays,
    isMilestone: row.isMilestone,
  }));
  const { data, error } = await client.rpc("project_schedule_import_commit", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_rows: payload,
    p_start_date: input.startDate ?? null,
    p_replace: input.replace ?? true,
  });
  if (error) throw error;
  const result = data as { created: number; startDate: string };
  return result;
}

export async function generateProjectScheduleLinks(input: {
  projectEntityId: string;
  projectRecordId: string;
  regenerate?: boolean;
}): Promise<{ linksCreated: number }> {
  const client = requireClient();
  const { data, error } = await client.rpc("project_schedule_generate_links", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_regenerate: input.regenerate ?? false,
  });
  if (error) throw error;
  return data as { linksCreated: number };
}

export type ScheduleGenerateLink = {
  predecessorTempId: string;
  successorTempId: string;
  dependencyType?: string;
  lagBusinessDays?: number;
  source?: "auto_rule" | "manual";
  ruleCode?: string | null;
};

export type ScheduleGenerateStage = {
  code: string;
  name: string;
  order: number;
};

export async function generateProjectSchedule(input: {
  projectEntityId: string;
  projectRecordId: string;
  rows: Array<ScheduleImportRow & { tempId: string }>;
  links: ScheduleGenerateLink[];
  startDate?: string | null;
  stages?: ScheduleGenerateStage[];
}): Promise<{ created: number; linksCreated: number; startDate: string }> {
  const client = requireClient();
  const payload = input.rows.map((row) => ({
    tempId: row.tempId,
    name: row.name,
    departmentCode: row.departmentCode,
    departmentName: row.departmentName,
    taskType: row.taskType,
    documentType: row.documentType,
    kitCode: row.kitCode,
    sectionCodes: row.sectionCodes,
    stageCode: row.stageCode,
    durationBusinessDays: row.durationBusinessDays,
    isMilestone: row.isMilestone,
  }));
  const { data, error } = await client.rpc("project_schedule_generate", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_rows: payload,
    p_links: input.links,
    p_start_date: input.startDate ?? null,
    p_stages: input.stages ?? null,
  });
  if (error) throw error;
  return data as { created: number; linksCreated: number; startDate: string };
}

export async function recalcProjectScheduleCpm(input: {
  projectEntityId: string;
  projectRecordId: string;
}): Promise<{ critical: number; projectEnd: string | null }> {
  const client = requireClient();
  const { data, error } = await client.rpc("project_schedule_recalc_cpm", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
  });
  if (error) throw error;
  return data as { critical: number; projectEnd: string | null };
}

export async function reorderProjectScheduleWorkItem(input: {
  projectEntityId: string;
  projectRecordId: string;
  workItemId: string;
  direction: "up" | "down";
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("project_schedule_reorder_work_item", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_work_item_id: input.workItemId,
    p_direction: input.direction,
  });
  if (error) throw error;
}

export async function updateProjectScheduleWorkItem(input: {
  projectEntityId: string;
  projectRecordId: string;
  workItemId: string;
  name: string;
  durationBusinessDays: number;
  stageId: string | null;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("project_schedule_update_work_item", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_work_item_id: input.workItemId,
    p_name: input.name,
    p_duration_business_days: input.durationBusinessDays,
    p_stage_id: input.stageId,
  });
  if (error) throw error;
}

export async function applyProjectScheduleDependency(input: {
  projectEntityId: string;
  projectRecordId: string;
  predecessorWorkItemId: string;
  successorWorkItemId: string;
  dependencyType?: WorkItemDependencyType;
  lagBusinessDays?: number;
  enabled?: boolean;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("project_schedule_apply_dependency", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_predecessor_work_item_id: input.predecessorWorkItemId,
    p_successor_work_item_id: input.successorWorkItemId,
    p_dependency_type: input.dependencyType ?? "finish_to_start",
    p_lag_business_days: input.lagBusinessDays ?? 0,
    p_enabled: input.enabled ?? true,
  });
  if (error) throw error;
}

export async function setProjectScheduleDependency(input: {
  projectEntityId: string;
  projectRecordId: string;
  predecessorWorkItemId: string;
  successorWorkItemId: string;
  dependencyType?: WorkItemDependencyType;
  lagBusinessDays?: number;
  enabled?: boolean;
}): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc("project_schedule_set_dependency", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
    p_predecessor_work_item_id: input.predecessorWorkItemId,
    p_successor_work_item_id: input.successorWorkItemId,
    p_dependency_type: input.dependencyType ?? "finish_to_start",
    p_lag_business_days: input.lagBusinessDays ?? 0,
    p_enabled: input.enabled ?? true,
  });
  if (error) throw error;
}
