import { supabase } from "@/shared/api/supabase";

export type ScheduleApprovalDecision = {
  recordId: string;
  departmentId: string;
  departmentName: string;
  role: string;
  queue: number;
  required: boolean;
  decision: string;
  comment: string | null;
  source: string | null;
};

export type ScheduleApprovalSlice = {
  configured: boolean;
  status: string;
  revisionNumber: number | null;
  leadingDepartmentId: string | null;
  leadingDepartmentName: string | null;
  locked: boolean;
  canEditSchedule: boolean;
  canSubmit: boolean;
  canResubmit: boolean;
  submitBlockedReason: string | null;
  rejectedDepartmentId: string | null;
  rejectedDepartmentName: string | null;
  isAssignedGip: boolean;
  isAdmin: boolean;
  decisions: ScheduleApprovalDecision[];
};

function requireClient() {
  if (!supabase) throw new Error("Supabase не настроен");
  return supabase;
}

function asSlice(data: unknown): ScheduleApprovalSlice {
  const row = (data ?? {}) as Partial<ScheduleApprovalSlice>;
  return {
    configured: row.configured === true,
    status: row.status?.trim() || "Черновик",
    revisionNumber: row.revisionNumber ?? null,
    leadingDepartmentId: row.leadingDepartmentId ?? null,
    leadingDepartmentName: row.leadingDepartmentName ?? null,
    locked: row.locked === true,
    canEditSchedule: row.canEditSchedule !== false,
    canSubmit: row.canSubmit === true,
    canResubmit: row.canResubmit === true,
    submitBlockedReason: row.submitBlockedReason ?? null,
    rejectedDepartmentId: row.rejectedDepartmentId ?? null,
    rejectedDepartmentName: row.rejectedDepartmentName ?? null,
    isAssignedGip: row.isAssignedGip === true,
    isAdmin: row.isAdmin === true,
    decisions: Array.isArray(row.decisions) ? row.decisions : [],
  };
}

export async function fetchProjectScheduleApprovalSlice(input: {
  projectEntityId: string;
  projectRecordId: string;
}): Promise<ScheduleApprovalSlice> {
  const client = requireClient();
  const { data, error } = await client.rpc("project_schedule_approval_slice", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
  });
  if (error) throw error;
  return asSlice(data);
}

export async function submitProjectScheduleApproval(input: {
  projectEntityId: string;
  projectRecordId: string;
}): Promise<ScheduleApprovalSlice> {
  const client = requireClient();
  const { data, error } = await client.rpc("project_schedule_approval_submit", {
    p_project_entity_id: input.projectEntityId,
    p_project_record_id: input.projectRecordId,
  });
  if (error) throw error;
  return asSlice(data);
}

export async function resubmitProjectScheduleApproval(input: {
  projectEntityId: string;
  projectRecordId: string;
  mode: "targeted" | "all";
  targetDepartmentId?: string | null;
}): Promise<ScheduleApprovalSlice> {
  const client = requireClient();
  const { data, error } = await client.rpc(
    "project_schedule_approval_resubmit",
    {
      p_project_entity_id: input.projectEntityId,
      p_project_record_id: input.projectRecordId,
      p_mode: input.mode,
      p_target_department_id: input.targetDepartmentId ?? null,
    },
  );
  if (error) throw error;
  return asSlice(data);
}

export async function decideProjectScheduleApprovalFromTask(
  taskId: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client.rpc(
    "project_schedule_approval_decide_from_task",
    { p_task_id: taskId },
  );
  if (error) throw error;
}
