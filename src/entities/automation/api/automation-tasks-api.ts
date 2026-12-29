import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import {
  erQueryHash,
  invalidateErEntityRecords,
  invalidateErTable,
  registerErInvalidationRule,
} from "@/entities/entity";
import {
  normalizeAutomationTaskHighlightNote,
  normalizeAutomationTaskTemplate,
  type AutomationTask,
  type AutomationTaskHighlightNote,
  type AutomationTaskStatus,
} from "../model/types";
import { notifyRunningAutomationTimersChanged } from "../model/running-automation-timers-store";

function requireClient() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  return supabase;
}

function mapTaskRow(row: Record<string, unknown>): AutomationTask | null {
  const config = normalizeAutomationTaskTemplate(row.config) ?? {
    id: String(row.template_id ?? ""),
    scenarioId: String(row.scenario_id ?? ""),
    name: String(row.name ?? ""),
    nameTemplate: "",
    description: "",
    triggerOptionId: String(row.trigger_option_id ?? ""),
    stepOrder: Number(row.step_order ?? 0),
    isBlocking: row.is_blocking === true,
    enabled: true,
    kind: "decision" as const,
    launchPhase: "onEnter" as const,
    launchConditions: { version: 1 as const, match: "all" as const, rules: [] },
    assignee: { type: "currentUser" as const },
    watchers: { type: "currentUser" as const },
    outcomes: [],
    sla: null,
    materials: [],
    fieldAccess: {
      requiredFieldIds: [],
      visibleFieldIds: [],
      requireAttachment: false,
      commentFieldIds: [],
      recordFieldIds: [],
      relatedVisibleFields: [],
      relatedRequiredIds: [],
      relatedCommentIds: [],
      relatedRecordIds: [],
      reasonFieldId: null,
      relatedReasonId: null,
      fieldAskOptions: {},
    },
    actions: [],
    viewFieldsPlacement: "afterSelect",
  };

  const status = String(row.status ?? "pending") as AutomationTaskStatus;
  return {
    id: String(row.id),
    processId: String(row.process_id),
    scenarioId: String(row.scenario_id),
    templateId: String(row.template_id),
    entityId: String(row.entity_id),
    recordId: String(row.record_id),
    triggerFieldId: String(row.trigger_field_id ?? ""),
    triggerOptionId: String(row.trigger_option_id ?? ""),
    assigneeUserId:
      typeof row.assignee_user_id === "string" ? row.assignee_user_id : null,
    status,
    outcomeId: typeof row.outcome_id === "string" ? row.outcome_id : null,
    isBlocking: row.is_blocking === true,
    stepOrder: Number(row.step_order ?? 0),
    name: String(row.name ?? ""),
    description: String(row.description ?? ""),
    config,
    dueAt: typeof row.due_at === "string" ? row.due_at : null,
    parentTaskId:
      typeof row.parent_task_id === "string" ? row.parent_task_id : null,
    highlightNote: normalizeAutomationTaskHighlightNote(row.highlight_note),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
  };
}

export type AutomationTasksQuery = {
  assigneeUserId?: string | null;
  /** Auth id and/or Users record id — tasks assigned to any of these. */
  assigneeUserIds?: readonly string[] | null;
  status?: AutomationTaskStatus | AutomationTaskStatus[];
  recordId?: string;
  recordIds?: readonly string[];
};

export async function fetchAutomationTasks(
  options?: AutomationTasksQuery,
): Promise<AutomationTask[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const recordIds = [
    ...new Set(
      (options?.recordIds ?? []).map((id) => id.trim()).filter(Boolean),
    ),
  ];
  if (options?.recordIds && recordIds.length === 0) return [];
  if (recordIds.length > 100) {
    const out: AutomationTask[] = [];
    for (let index = 0; index < recordIds.length; index += 100) {
      out.push(
        ...(await fetchAutomationTasks({
          ...options,
          recordIds: recordIds.slice(index, index + 100),
        })),
      );
    }
    return out;
  }
  const assigneeIds = [
    ...new Set(
      [...(options?.assigneeUserIds ?? []), options?.assigneeUserId ?? ""]
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  let query = supabase
    .from("automation_tasks")
    .select("*")
    .order("created_at", {
      ascending: false,
    });
  if (assigneeIds.length === 1) {
    query = query.eq("assignee_user_id", assigneeIds[0]!);
  } else if (assigneeIds.length > 1) {
    query = query.in("assignee_user_id", assigneeIds);
  }
  if (recordIds.length > 0) {
    query = query.in("record_id", recordIds);
  } else if (options?.recordId) {
    query = query.eq("record_id", options.recordId);
  }
  if (options?.status) {
    const statuses = Array.isArray(options.status)
      ? options.status
      : [options.status];
    query = query.in("status", statuses);
  }
  const { data, error } = await query.limit(500);
  if (error) throw error;
  return (data ?? [])
    .map((row) => mapTaskRow(row as Record<string, unknown>))
    .filter((item): item is AutomationTask => item != null);
}

/** Status filter of the task page: `active` = pending + returned. */
export type AutomationTasksPageStatus = AutomationTaskStatus | "active" | "all";

/**
 * Query of `automation_tasks_page`. A filter value that is not among the
 * facets counts as «all» on the server, as in the UI.
 */
export type AutomationTasksPageQuery = {
  status: AutomationTasksPageStatus;
  entityId?: string;
  recordId?: string;
  /** `__none__` — tasks without an assignee. */
  assigneeId?: string;
  search?: string;
  limit: number;
  offset: number;
};

export type AutomationTasksPageRow = {
  task: AutomationTask;
  recordTitle: string | null;
  assigneeName: string | null;
  leadManager: string | null;
};

export type AutomationTasksPageOption = { id: string; label: string };

export type AutomationTasksPage = {
  rows: AutomationTasksPageRow[];
  total: number;
  facets: {
    entities: AutomationTasksPageOption[];
    records: AutomationTasksPageOption[];
    assignees: AutomationTasksPageOption[];
    hasNoAssignee: boolean;
  };
};

const EMPTY_TASKS_PAGE: AutomationTasksPage = {
  rows: [],
  total: 0,
  facets: { entities: [], records: [], assignees: [], hasNoAssignee: false },
};

type AutomationTasksPageResponse = {
  items: (Omit<AutomationTasksPageRow, "task"> & {
    task: Record<string, unknown>;
  })[];
  total: number;
  facets: AutomationTasksPage["facets"];
};

/**
 * Task table page of the viewer: queue visibility by role, silent kinds
 * hidden, filters, search, labels and filter options — all on the server.
 */
export async function fetchAutomationTasksPage(
  query: AutomationTasksPageQuery,
): Promise<AutomationTasksPage> {
  if (!isSupabaseConfigured || !supabase) return EMPTY_TASKS_PAGE;
  const { data, error } = await supabase.rpc("automation_tasks_page", {
    p_query: query,
  });
  if (error) throw error;
  const page = data as AutomationTasksPageResponse;
  return {
    rows: page.items.flatMap(({ task: row, ...labels }) => {
      const task = mapTaskRow(row);
      return task ? [{ task, ...labels }] : [];
    }),
    total: page.total,
    facets: page.facets,
  };
}

/**
 * Spawn missing beforeEnter prep tasks for a move toward `toOptionId`,
 * and return pending prep / destination tasks for the record.
 */
export async function ensureAutomationBeforeEnterPrep(
  recordId: string,
  toOptionId: string,
): Promise<AutomationTask[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase.rpc(
    "automation_ensure_before_enter_prep",
    {
      p_record_id: recordId,
      p_to_option_id: toOptionId,
    },
  );
  if (error) {
    // Pre-migration / missing RPC — fall back to a plain pending fetch.
    if (
      error.code === "PGRST202" ||
      /could not find the function|does not exist/i.test(error.message ?? "")
    ) {
      return fetchAutomationTasks({
        recordId,
        status: ["pending", "returned"],
      });
    }
    throw error;
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  return rows
    .map((row) => mapTaskRow(row))
    .filter((item): item is AutomationTask => item != null);
}

export async function fetchAutomationTask(
  taskId: string,
): Promise<AutomationTask | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase
    .from("automation_tasks")
    .select("*")
    .eq("id", taskId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return mapTaskRow(data as Record<string, unknown>);
}

export async function countAutomationTasksForRecords(
  entityId: string,
  recordIds: string[],
): Promise<number> {
  if (!isSupabaseConfigured || !supabase || recordIds.length === 0) return 0;
  const { count, error } = await supabase
    .from("automation_tasks")
    .select("id", { count: "exact", head: true })
    .eq("entity_id", entityId)
    .in("record_id", recordIds);
  if (error) throw error;
  return count ?? 0;
}

export async function countAutomationTasksForRecord(
  entityId: string,
  recordId: string,
): Promise<number> {
  return countAutomationTasksForRecords(entityId, [recordId]);
}

/** Deletes all automation tasks for the given records (and cascaded task children). */
export async function deleteAutomationTasksForRecords(
  entityId: string,
  recordIds: string[],
): Promise<number> {
  if (!isSupabaseConfigured || !supabase || recordIds.length === 0) return 0;
  const { data, error } = await supabase
    .from("automation_tasks")
    .delete()
    .eq("entity_id", entityId)
    .in("record_id", recordIds)
    .select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

/** Deletes all automation tasks for a record (and cascaded task children). */
export async function deleteAutomationTasksForRecord(
  entityId: string,
  recordId: string,
): Promise<number> {
  return deleteAutomationTasksForRecords(entityId, [recordId]);
}

export async function deleteAutomationTask(taskId: string): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("automation_tasks")
    .delete()
    .eq("id", taskId);
  if (error) throw error;
}

export type AutomationTaskCompleteResult = {
  taskId: string;
  runId: string;
  outcomeId: string;
  /** Record values after the completion and the stage triggers. */
  fieldValues: Record<string, string> | null;
  /** True when other fan-out assignees still have open tasks. */
  waitingForAssignees: boolean;
};

function parseCompleteTaskResult(
  data: unknown,
  taskId: string,
  outcomeId: string,
): AutomationTaskCompleteResult {
  const result = (data ?? {}) as {
    taskId?: string;
    runId?: string;
    outcomeId?: string;
    fieldValues?: unknown;
    waitingForAssignees?: unknown;
  };
  return {
    taskId: result.taskId ?? taskId,
    runId: result.runId ?? "",
    outcomeId: result.outcomeId ?? outcomeId,
    fieldValues: parseRpcFieldValues(result.fieldValues),
    waitingForAssignees: result.waitingForAssignees === true,
  };
}

export async function completeAutomationTaskRpc(
  taskId: string,
  outcomeId: string,
  actorUserId?: string | null,
): Promise<AutomationTaskCompleteResult> {
  const client = requireClient();
  const { data, error } = await client.rpc("complete_automation_task", {
    p_task_id: taskId,
    p_outcome_id: outcomeId,
    p_actor_user_id: actorUserId ?? null,
  });
  if (error) {
    throw new Error(error.message || "Ошибка завершения задачи");
  }
  return parseCompleteTaskResult(data, taskId, outcomeId);
}

/**
 * Task completion on the server in one transaction (C-10 PR 1): required
 * fields, «комм.» notes, rich actions, clearing on return, the completion
 * itself and the return-reason highlight. A repeat with the same `requestId`
 * returns the first answer.
 */
export async function completeAutomationTaskOnServerRpc(input: {
  taskId: string;
  outcomeId: string;
  /** Task form draft; the server reads the record values itself. */
  formValues: Record<string, string>;
  actorUserId: string | null;
  requestId: string;
}): Promise<AutomationTaskCompleteResult> {
  const { data, error } = await requireClient().rpc(
    "automation_complete_task",
    {
      p_task_id: input.taskId,
      p_outcome_id: input.outcomeId,
      p_values: input.formValues,
      p_request_id: input.requestId,
      p_actor_user_id: input.actorUserId,
    },
  );
  if (error) {
    throw new Error(error.message || "Ошибка завершения задачи");
  }
  return parseCompleteTaskResult(data, input.taskId, input.outcomeId);
}

/**
 * Simple rich actions of the outcome on the server (C-09 п.3, step 1):
 * setFieldPrevious, updateRecords, copyFields, setRelation, addRelation,
 * notify, startProcess. One transaction; a repeat with the same `requestId`
 * returns the saved result. Returns the trigger values after the actions.
 */
export async function applyAutomationRichActionsRpc(input: {
  taskId: string;
  outcomeId: string;
  /** Task form draft; the server reads the record values itself. */
  formValues: Record<string, string>;
  actorUserId: string | null;
  requestId: string;
}): Promise<{ values: Record<string, string> }> {
  const { data, error } = await requireClient().rpc(
    "automation_apply_rich_actions",
    {
      p_task_id: input.taskId,
      p_outcome_id: input.outcomeId,
      p_values: input.formValues,
      p_actor_user_id: input.actorUserId,
      p_request_id: input.requestId,
    },
  );
  if (error) {
    throw new Error(error.message || "Ошибка действия автоматизации");
  }
  // Actions may touch several entities: refetch server-side record data.
  invalidateErEntityRecords(null);
  const result = data as { values?: unknown };
  return { values: parseRpcFieldValues(result.values) ?? {} };
}

function parseRpcFieldValues(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item == null) continue;
    // Keep object-shaped values as JSON text (same as entity record load).
    if (typeof item === "string") out[key] = item;
    else if (typeof item === "object") {
      try {
        out[key] = JSON.stringify(item);
      } catch {
        out[key] = "";
      }
    } else out[key] = String(item);
  }
  return out;
}

export async function returnAutomationTaskForRevisionRpc(
  taskId: string,
  actorUserId?: string | null,
): Promise<string> {
  const client = requireClient();
  const { data, error } = await client.rpc(
    "return_automation_task_for_revision",
    {
      p_task_id: taskId,
      p_actor_user_id: actorUserId ?? null,
    },
  );
  if (error) {
    throw new Error(error.message || "Ошибка возврата задачи");
  }
  return String(data);
}

export async function registerOverdueAutomationTasksRpc(): Promise<number> {
  const client = requireClient();
  const { data, error } = await client.rpc("automation_register_overdue_tasks");
  if (error) throw error;
  return typeof data === "number" ? data : 0;
}

/** @deprecated Prefer `@/entities/notification` inbox API. */
export async function fetchAutomationNotifications(userId: string): Promise<
  Array<{
    id: string;
    userId: string;
    taskId: string | null;
    message: string;
    readAt: string | null;
    createdAt: string;
  }>
> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from("notifications")
    .select("*")
    .eq("user_id", userId)
    .eq("source", "automation")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []).map((row) => {
    const item = row as Record<string, unknown>;
    return {
      id: String(item.id),
      userId: String(item.user_id),
      taskId: typeof item.task_id === "string" ? item.task_id : null,
      message: String(item.message ?? ""),
      readAt: typeof item.read_at === "string" ? item.read_at : null,
      createdAt: String(item.created_at ?? ""),
    };
  });
}

/** @deprecated Prefer `@/entities/notification` inbox API. */
export async function markAutomationNotificationRead(
  notificationId: string,
): Promise<void> {
  const client = requireClient();
  const { error } = await client
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", notificationId);
  if (error) throw error;
}

/** Tasks table: a change re-reads every task list. */
export const AUTOMATION_TASKS_TABLE = "automation_tasks";
/** Time sessions of tasks (task timers). */
export const AUTOMATION_TASK_TIME_SESSIONS_TABLE =
  "automation_task_time_sessions";

/**
 * react-query keys of the task reads (refactoring plan, stream C, module
 * keys). Only what goes to the server is in a key.
 */
export const automationTaskKeys = {
  all: (uid: string | null) => ["automation-tasks", uid] as const,
  list: (uid: string | null, query: AutomationTasksQuery) =>
    ["automation-tasks", uid, "list", erQueryHash(query)] as const,
  page: (uid: string | null, query: AutomationTasksPageQuery) =>
    ["automation-tasks", uid, "page", erQueryHash(query)] as const,
};

for (const table of [
  AUTOMATION_TASKS_TABLE,
  AUTOMATION_TASK_TIME_SESSIONS_TABLE,
]) {
  registerErInvalidationRule({
    table,
    keys: ({ authUserId }) => [[...automationTaskKeys.all(authUserId)]],
  });
}

type AutomationTasksListener = () => void;

/** Same-tab listeners: realtime comes through `useRecordChanges`. */
const automationTasksListeners = new Set<AutomationTasksListener>();

/**
 * Immediate refresh after a task RPC in this tab (realtime may lag after
 * complete / return): re-reads the task lists and wakes the task host.
 */
export function notifyAutomationTasksChanged() {
  invalidateErTable(AUTOMATION_TASKS_TABLE);
  for (const listener of automationTasksListeners) {
    try {
      listener();
    } catch (error) {
      console.error("[automation] tasks listener failed", error);
    }
  }
}

/** Attach a highlight note to the given pending/returned tasks by id. */
export async function setAutomationTasksHighlightNote(options: {
  taskIds: string[];
  note: AutomationTaskHighlightNote;
}): Promise<number> {
  if (!isSupabaseConfigured || !supabase) return 0;
  const taskIds = [
    ...new Set(options.taskIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (taskIds.length === 0) return 0;
  const { data, error } = await supabase
    .from("automation_tasks")
    .update({ highlight_note: options.note })
    .in("id", taskIds)
    .is("highlight_note", null)
    .select("id");
  if (error) throw error;
  return data?.length ?? 0;
}

/** Listen to task changes made in this tab (`notifyAutomationTasksChanged`). */
export function subscribeAutomationTasks(onChange: () => void): () => void {
  automationTasksListeners.add(onChange);
  return () => {
    automationTasksListeners.delete(onChange);
  };
}

export async function addAutomationTaskAttachment(input: {
  taskId: string;
  fileName: string;
  filePath?: string;
}): Promise<string> {
  const client = requireClient();
  const id = `aatt-${crypto.randomUUID()}`;
  const { error } = await client.from("automation_task_attachments").insert({
    id,
    task_id: input.taskId,
    file_name: input.fileName,
    file_path: input.filePath ?? input.fileName,
  });
  if (error) throw error;
  return id;
}

export async function fetchAutomationTaskAttachments(
  taskId: string,
): Promise<Array<{ id: string; fileName: string; createdAt: string }>> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from("automation_task_attachments")
    .select("*")
    .eq("task_id", taskId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []).map((row) => {
    const item = row as Record<string, unknown>;
    return {
      id: String(item.id),
      fileName: String(item.file_name ?? ""),
      createdAt: String(item.created_at ?? ""),
    };
  });
}

export type AutomationTaskTimeSession = {
  id: string;
  taskId: string;
  userId: string | null;
  startedAt: string;
  endedAt: string | null;
  seconds: number;
};

/** Open timer session for the sidebar badge (entity-style floating card). */
export type RunningAutomationTaskTimer = {
  sessionId: string;
  taskId: string;
  taskName: string;
  startedAt: Date;
};

function mapTimeSessionRow(
  row: Record<string, unknown>,
): AutomationTaskTimeSession {
  return {
    id: String(row.id),
    taskId: String(row.task_id ?? ""),
    userId: typeof row.user_id === "string" ? row.user_id : null,
    startedAt: String(row.started_at ?? new Date().toISOString()),
    endedAt: typeof row.ended_at === "string" ? row.ended_at : null,
    seconds: Number(row.seconds ?? 0) || 0,
  };
}

export async function fetchAutomationTaskTimeSessions(
  taskId: string,
): Promise<AutomationTaskTimeSession[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const { data, error } = await supabase
    .from("automation_task_time_sessions")
    .select("*")
    .eq("task_id", taskId)
    .order("started_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) =>
    mapTimeSessionRow(row as Record<string, unknown>),
  );
}

export async function startAutomationTaskTimeSession(input: {
  taskId: string;
  userId: string;
}): Promise<string> {
  const client = requireClient();
  const id = `ats-${crypto.randomUUID()}`;
  const { error } = await client.from("automation_task_time_sessions").insert({
    id,
    task_id: input.taskId,
    user_id: input.userId,
    started_at: new Date().toISOString(),
  });
  if (error) throw error;
  notifyRunningAutomationTimersChanged();
  return id;
}

export async function stopAutomationTaskTimeSession(
  sessionId: string,
): Promise<AutomationTaskTimeSession | null> {
  const client = requireClient();
  const id = sessionId.trim();
  if (!id) return null;

  const { data, error: loadError } = await client
    .from("automation_task_time_sessions")
    .select("id, task_id, user_id, started_at")
    .eq("id", id)
    .is("ended_at", null)
    .maybeSingle();
  if (loadError) throw loadError;
  if (!data) {
    // Already closed elsewhere (e.g. sidebar vs task panel) — still sync UI.
    notifyRunningAutomationTimersChanged();
    return null;
  }

  const row = data as {
    id: string;
    task_id: string;
    user_id: string | null;
    started_at: string;
  };
  const startedAt = new Date(String(row.started_at));
  const endedAt = new Date();
  const seconds = Number.isFinite(startedAt.getTime())
    ? Math.max(0, Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000))
    : 0;

  const { error } = await client
    .from("automation_task_time_sessions")
    .update({
      ended_at: endedAt.toISOString(),
      seconds,
    })
    .eq("id", id)
    .is("ended_at", null);
  if (error) throw error;
  notifyRunningAutomationTimersChanged();

  const closed: AutomationTaskTimeSession = {
    id: String(row.id),
    taskId: String(row.task_id ?? ""),
    userId: typeof row.user_id === "string" ? row.user_id : null,
    startedAt: String(row.started_at),
    endedAt: endedAt.toISOString(),
    seconds,
  };

  return closed;
}

/** Closed manual session (already finished). */
export async function addAutomationTaskTimeSession(input: {
  taskId: string;
  userId: string;
  seconds: number;
}): Promise<AutomationTaskTimeSession> {
  const client = requireClient();
  const seconds = Math.max(0, Math.round(input.seconds));
  if (seconds <= 0) throw new Error("Укажите длительность больше нуля");
  const id = `ats-${crypto.randomUUID()}`;
  const endedAt = new Date();
  const startedAt = new Date(endedAt.getTime() - seconds * 1000);
  const { error } = await client.from("automation_task_time_sessions").insert({
    id,
    task_id: input.taskId,
    user_id: input.userId,
    started_at: startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    seconds,
  });
  if (error) throw error;
  notifyRunningAutomationTimersChanged();

  const closed: AutomationTaskTimeSession = {
    id,
    taskId: input.taskId,
    userId: input.userId,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    seconds,
  };

  return closed;
}

/**
 * All open (running) timer sessions for a user — used by the sidebar badge.
 * Includes task name for the card title.
 */
export async function fetchOpenAutomationTaskTimeSessionsForUser(
  userId: string,
): Promise<RunningAutomationTaskTimer[]> {
  if (!isSupabaseConfigured || !supabase) return [];
  const uid = userId.trim();
  if (!uid) return [];

  const { data, error } = await supabase
    .from("automation_task_time_sessions")
    .select("id, task_id, started_at, automation_tasks(name)")
    .eq("user_id", uid)
    .is("ended_at", null)
    .order("started_at", { ascending: true });
  if (error) throw error;

  const out: RunningAutomationTaskTimer[] = [];
  for (const row of data ?? []) {
    const record = row as {
      id?: unknown;
      task_id?: unknown;
      started_at?: unknown;
      automation_tasks?: { name?: unknown } | { name?: unknown }[] | null;
    };
    const sessionId = typeof record.id === "string" ? record.id.trim() : "";
    const taskId =
      typeof record.task_id === "string" ? record.task_id.trim() : "";
    if (!sessionId || !taskId) continue;
    const startedAt = new Date(String(record.started_at ?? ""));
    if (!Number.isFinite(startedAt.getTime())) continue;
    const taskJoin = Array.isArray(record.automation_tasks)
      ? record.automation_tasks[0]
      : record.automation_tasks;
    const taskName =
      typeof taskJoin?.name === "string" && taskJoin.name.trim()
        ? taskJoin.name.trim()
        : "Задание";
    out.push({ sessionId, taskId, taskName, startedAt });
  }
  return out;
}

export async function fetchOpenAutomationTaskTimeSession(
  taskId: string,
  userId: string,
): Promise<string | null> {
  if (!isSupabaseConfigured || !supabase) return null;
  const { data, error } = await supabase
    .from("automation_task_time_sessions")
    .select("id")
    .eq("task_id", taskId)
    .eq("user_id", userId)
    .is("ended_at", null)
    .maybeSingle();
  if (error) throw error;
  return data ? String((data as { id: string }).id) : null;
}

/** Closed-session seconds → hours (same rounding as entity «Учёт времени»). */
export function automationTaskSecondsToHours(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round((seconds / 3600) * 100) / 100;
}

/**
 * Sum closed timer sessions of all automation tasks for the given host records.
 * Open (running) sessions are skipped — same rule as journal `timeHours`.
 * Missing records are returned as 0.
 */
export async function fetchAutomationTaskTimeHoursByRecordIds(input: {
  entityId: string;
  recordIds: readonly string[];
}): Promise<Map<string, number>> {
  const entityId = input.entityId.trim();
  const recordIds = [
    ...new Set(input.recordIds.map((id) => id.trim()).filter(Boolean)),
  ];
  const result = new Map<string, number>();
  for (const id of recordIds) result.set(id, 0);
  if (!entityId || recordIds.length === 0) return result;
  if (!isSupabaseConfigured || !supabase) return result;

  const chunkSize = 100;
  const taskToRecord = new Map<string, string>();
  for (let index = 0; index < recordIds.length; index += chunkSize) {
    const chunk = recordIds.slice(index, index + chunkSize);
    const { data, error } = await supabase
      .from("automation_tasks")
      .select("id, record_id")
      .eq("entity_id", entityId)
      .in("record_id", chunk);
    if (error) throw error;
    for (const row of data ?? []) {
      const item = row as { id?: unknown; record_id?: unknown };
      const taskId = typeof item.id === "string" ? item.id : "";
      const recordId =
        typeof item.record_id === "string" ? item.record_id.trim() : "";
      if (!taskId || !recordId) continue;
      taskToRecord.set(taskId, recordId);
    }
  }

  const taskIds = [...taskToRecord.keys()];
  if (taskIds.length === 0) return result;

  const secondsByRecord = new Map<string, number>();
  for (const id of recordIds) secondsByRecord.set(id, 0);

  for (let index = 0; index < taskIds.length; index += chunkSize) {
    const chunk = taskIds.slice(index, index + chunkSize);
    const { data, error } = await supabase
      .from("automation_task_time_sessions")
      .select("task_id, seconds, ended_at")
      .in("task_id", chunk)
      .not("ended_at", "is", null);
    if (error) throw error;
    for (const row of data ?? []) {
      const item = row as {
        task_id?: unknown;
        seconds?: unknown;
        ended_at?: unknown;
      };
      if (typeof item.ended_at !== "string" || !item.ended_at) continue;
      const taskId = typeof item.task_id === "string" ? item.task_id : "";
      const recordId = taskToRecord.get(taskId);
      if (!recordId) continue;
      const seconds = Number(item.seconds ?? 0);
      if (!Number.isFinite(seconds) || seconds <= 0) continue;
      secondsByRecord.set(
        recordId,
        (secondsByRecord.get(recordId) ?? 0) + seconds,
      );
    }
  }

  for (const [recordId, seconds] of secondsByRecord) {
    result.set(recordId, automationTaskSecondsToHours(seconds));
  }
  return result;
}
