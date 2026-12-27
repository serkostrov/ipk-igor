import { supabase } from "@/shared/api/supabase";

export type TkpRecalcTotals = {
  hours: number;
  labor: number;
  cost: number;
};

export type TkpRecalcEvent = {
  kind: string;
  actorId: string | null;
  actorName: string;
  payload: Record<string, unknown>;
  createdAt: string | null;
};

export type TkpRecalcDepartment = {
  departmentId: string;
  departmentName: string;
  managerUserId: string | null;
  managerName: string;
  participation: string;
  calcRecordId: string | null;
  comment: string;
  totals: TkpRecalcTotals;
  taskStatus: string;
  completedAt: string | null;
  completedBy: string;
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
  startedByName: string;
  startedAt: string | null;
  frozenAt: string | null;
  totals: TkpRecalcTotals;
  departments: TkpRecalcDepartment[];
  events: TkpRecalcEvent[];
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
  actorName: string;
};

export type TkpRecalcPreviousDepartment = {
  departmentId: string;
  departmentName: string;
  managerUserId: string | null;
  managerName: string;
  participation: string;
  calcRecordId: string | null;
};

export type TkpRecalcOtherDepartment = {
  departmentId: string;
  departmentName: string;
  managerUserId: string | null;
  managerName: string;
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
  otherDepartments: TkpRecalcOtherDepartment[];
  reason: string;
  comment: string;
  startedAt: string | null;
  startedByName: string;
  participation: string;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNullable(value: unknown): string | null {
  const text = asString(value).trim();
  return text ? text : null;
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.replace(",", "."));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function asTotals(value: unknown): TkpRecalcTotals {
  const row =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    hours: asNumber(row.hours),
    labor: asNumber(row.labor),
    cost: asNumber(row.cost),
  };
}

function asEvent(value: unknown): TkpRecalcEvent | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const kind = asString(row.kind).trim();
  if (!kind) return null;
  return {
    kind,
    actorId: asNullable(row.actorId),
    actorName: asString(row.actorName),
    payload:
      row.payload && typeof row.payload === "object"
        ? (row.payload as Record<string, unknown>)
        : {},
    createdAt: asNullable(row.createdAt),
  };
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
    departmentName: asString(row.departmentName),
    managerUserId: asNullable(row.managerUserId),
    managerName: asString(row.managerName),
    participation: asString(row.participation),
    calcRecordId: asNullable(row.calcRecordId),
    comment: asString(row.comment),
    totals: asTotals(row.totals),
    taskStatus: asString(row.taskStatus),
    completedAt: asNullable(row.completedAt),
    completedBy: asString(row.completedBy),
  };
}

function asOtherDepartment(value: unknown): TkpRecalcOtherDepartment | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const departmentId = asString(row.departmentId).trim();
  if (!departmentId) return null;
  return {
    departmentId,
    departmentName: asString(row.departmentName),
    managerUserId: asNullable(row.managerUserId),
    managerName: asString(row.managerName),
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
  const events = Array.isArray(row.events)
    ? row.events
        .map(asEvent)
        .filter((item): item is TkpRecalcEvent => item != null)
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
    startedByName: asString(row.startedByName),
    startedAt: asNullable(row.startedAt),
    frozenAt: asNullable(row.frozenAt),
    totals: asTotals(row.totals),
    departments,
    events,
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
  const raw =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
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
  const raw =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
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
        actorName: asString(row.actorName),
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
    otherDepartments: Array.isArray(row.otherDepartments)
      ? row.otherDepartments
          .map(asOtherDepartment)
          .filter((item): item is TkpRecalcOtherDepartment => item != null)
      : [],
    reason: asString(row.reason),
    comment: asString(row.comment),
    startedAt: asNullable(row.startedAt),
    startedByName: asString(row.startedByName),
    participation: asString(row.participation),
  };
}
