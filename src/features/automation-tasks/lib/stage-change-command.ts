/**
 * Stage change command (contract 02-contracts §10.1, C-12): one server
 * transaction for prep / blocking tasks, the stage gateway and the stage write
 * with its triggers. Kanban (B-06) and the record card call it for process
 * stage fields; plain list fields keep `patchErRecord`.
 */
import type { ErRecordView } from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";

export type ChangeRecordStageErrorCode =
  | "automation_order"
  | "automation_blocked"
  | "validation"
  | "forbidden"
  | "conflict";

export type ChangeRecordStageResult = {
  status: "ok" | "blocked";
  /** Record after the command (null when the viewer cannot read it). */
  record: ErRecordView | null;
  stageFieldId: string;
  /** Actual stage: may differ from the requested one (gateway redirect). */
  stageOptionId: string;
  /** Tasks spawned by the stage change; the client opens their dialogs. */
  spawnedTaskIds: string[];
  /** Prep (beforeEnter) tasks of the move, created or already pending. */
  prepTaskIds: string[];
  blockedBy: Array<{
    taskId: string;
    taskName: string;
    assigneeUserIds: string[];
  }>;
  /** `automation_blocked` — blocking tasks; `automation_order` — gateway. */
  error: { code: ChangeRecordStageErrorCode; message: string } | null;
};

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function parseResult(raw: unknown): ChangeRecordStageResult {
  const data = (raw ?? {}) as Record<string, unknown>;
  const error = data.error as Record<string, unknown> | null | undefined;
  return {
    status: data.status === "ok" ? "ok" : "blocked",
    record: (data.record as ErRecordView | null | undefined) ?? null,
    stageFieldId: String(data.stageFieldId ?? ""),
    stageOptionId: String(data.stageOptionId ?? ""),
    spawnedTaskIds: stringList(data.spawnedTaskIds),
    prepTaskIds: stringList(data.prepTaskIds),
    blockedBy: (Array.isArray(data.blockedBy) ? data.blockedBy : []).map(
      (item: Record<string, unknown>) => ({
        taskId: String(item.taskId ?? ""),
        taskName: String(item.taskName ?? ""),
        assigneeUserIds: stringList(item.assigneeUserIds),
      }),
    ),
    error: error
      ? {
          code: String(
            error.code ?? "validation",
          ) as ChangeRecordStageErrorCode,
          message: String(error.message ?? ""),
        }
      : null,
  };
}

export async function changeRecordStage(args: {
  entityId: string;
  recordId: string;
  stageFieldId: string;
  nextOptionId: string;
  /** Card / kanban draft at the moment of the move (applied before the gate). */
  values?: Record<string, string>;
  /** Retry id (crypto.randomUUID()) — idempotency. */
  requestId: string;
}): Promise<ChangeRecordStageResult> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error("Supabase is not configured");
  }
  const { data, error } = await supabase.rpc("automation_change_record_stage", {
    p_entity_id: args.entityId,
    p_record_id: args.recordId,
    p_stage_field_id: args.stageFieldId,
    p_next_option_id: args.nextOptionId,
    p_values: args.values ?? {},
    p_request_id: args.requestId,
  });
  if (error) {
    throw new Error(error.message || "Не удалось сменить стадию");
  }
  return parseResult(data);
}
