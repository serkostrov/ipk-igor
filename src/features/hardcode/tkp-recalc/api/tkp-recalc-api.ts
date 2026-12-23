import { supabase } from "@/shared/api/supabase";

export type TkpRecalcDepartment = {
  departmentId: string;
  managerUserId: string | null;
  participation: string;
  calcRecordId: string | null;
};

export type TkpRecalcVersion = {
  id: string;
  versionNo: number;
  status: string;
  protocolId: string | null;
  reviewId: string | null;
  gipUserId: string | null;
  reason: string;
  comment: string;
  startedBy: string | null;
  startedAt: string | null;
  frozenAt: string | null;
  departments: TkpRecalcDepartment[];
};

export type TkpRecalcHistory = {
  leadId: string;
  versions: TkpRecalcVersion[];
};

export type TkpRecalcCompareRow = {
  fieldId: string;
  fieldName: string;
  oldValue: string;
  newValue: string;
  changedAt: string | null;
  actorId: string | null;
};

export type TkpRecalcPreviousDepartment = {
  departmentId: string;
  departmentName: string;
  managerUserId: string | null;
  managerName: string;
  participation: string;
  calcRecordId: string | null;
};

export type TkpRecalcTaskContext = {
  leadId: string;
  versionNo: number | null;
  status: string | null;
  protocolId: string | null;
  previousProtocolId: string | null;
  reviewId: string | null;
  previousReviewId: string | null;
  previousCalcId: string | null;
  previousDepartments: TkpRecalcPreviousDepartment[];
  reason: string;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullable(value: unknown): string | null {
  const text = asString(value).trim();
  return text ? text : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asPreviousDepartment(
  value: unknown,
): TkpRecalcPreviousDepartment | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const departmentId = asString(row.departmentId).trim();
  if (!departmentId) return null;
  return {
    departmentId,
    departmentName: asString(row.departmentName),
    managerUserId: asNullable(row.managerUserId),
    managerName: asString(row.managerName),
    participation: asString(row.participation),
    calcRecordId: asNullable(row.calcRecordId),
  };
}

function asDepartment(value: unknown): TkpRecalcDepartment | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const departmentId = asString(row.departmentId).trim();
  if (!departmentId) return null;
  return {
    departmentId,
    managerUserId: asNullable(row.managerUserId),
    participation: asString(row.participation),
    calcRecordId: asNullable(row.calcRecordId),
  };
}

function asVersion(value: unknown): TkpRecalcVersion | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = asString(row.id).trim();
  if (!id) return null;
  const departments = Array.isArray(row.departments)
    ? row.departments
        .map(asDepartment)
        .filter((item): item is TkpRecalcDepartment => item != null)
    : [];
  return {
    id,
    versionNo: asNumber(row.versionNo),
    status: asString(row.status),
    protocolId: asNullable(row.protocolId),
    reviewId: asNullable(row.reviewId),
    gipUserId: asNullable(row.gipUserId),
    reason: asString(row.reason),
    comment: asString(row.comment),
    startedBy: asNullable(row.startedBy),
    startedAt: asNullable(row.startedAt),
    frozenAt: asNullable(row.frozenAt),
    departments,
  };
}

export async function startTkpRecalc(
  leadId: string,
  reason: string,
  comment: string,
): Promise<void> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { error } = await supabase.rpc("tkp_recalc_start", {
    p_lead_id: leadId,
    p_reason: reason,
    p_comment: comment,
  });
  if (error) throw error;
}

export async function assignTkpRecalcGip(
  leadId: string,
  gipUserId: string,
): Promise<void> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { error } = await supabase.rpc("tkp_recalc_assign_gip", {
    p_lead_id: leadId,
    p_gip_user_id: gipUserId,
  });
  if (error) throw error;
}

export async function createTkpRecalcReview(leadId: string): Promise<void> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { error } = await supabase.rpc("tkp_recalc_create_review", {
    p_lead_id: leadId,
  });
  if (error) throw error;
}

export async function commitTkpRecalcDepartments(
  reviewId: string,
): Promise<void> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { error } = await supabase.rpc("tkp_recalc_commit_departments", {
    p_review_id: reviewId,
  });
  if (error) throw error;
}

export async function fetchTkpRecalcHistory(
  leadId: string,
): Promise<TkpRecalcHistory> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("tkp_recalc_history", {
    p_lead_id: leadId,
  });
  if (error) throw error;
  const raw = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const versions = Array.isArray(raw.versions)
    ? raw.versions
        .map(asVersion)
        .filter((item): item is TkpRecalcVersion => item != null)
    : [];
  return { leadId, versions };
}

export async function compareTkpRecalcProtocols(
  leftId: string,
  rightId: string,
): Promise<TkpRecalcCompareRow[]> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("tkp_recalc_compare_protocols", {
    p_left_id: leftId,
    p_right_id: rightId,
  });
  if (error) throw error;
  const raw = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  if (!Array.isArray(raw.rows)) return [];
  return raw.rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return [
      {
        fieldId: asString(row.fieldId),
        fieldName: asString(row.fieldName),
        oldValue: asString(row.oldValue),
        newValue: asString(row.newValue),
        changedAt: asNullable(row.changedAt),
        actorId: asNullable(row.actorId),
      },
    ];
  });
}

export async function fetchTkpRecalcTaskContext(
  recordId: string,
): Promise<TkpRecalcTaskContext | null> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("tkp_recalc_task_context", {
    p_record_id: recordId,
  });
  if (error) throw error;
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  const leadId = asString(row.leadId).trim();
  if (!leadId) return null;
  const versionNo =
    typeof row.versionNo === "number" && Number.isFinite(row.versionNo)
      ? row.versionNo
      : null;
  return {
    leadId,
    versionNo,
    status: asNullable(row.status),
    protocolId: asNullable(row.protocolId),
    previousProtocolId: asNullable(row.previousProtocolId),
    reviewId: asNullable(row.reviewId),
    previousReviewId: asNullable(row.previousReviewId),
    previousCalcId: asNullable(row.previousCalcId),
    previousDepartments: Array.isArray(row.previousDepartments)
      ? row.previousDepartments
          .map(asPreviousDepartment)
          .filter((item): item is TkpRecalcPreviousDepartment => item != null)
      : [],
    reason: asString(row.reason),
  };
}
