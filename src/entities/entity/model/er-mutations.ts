import { getSessionUser } from "@/entities/session";
import { queryClient } from "@/shared/api/query-client";
import { isSupabaseConfigured } from "@/shared/api/supabase";
import {
  erRecordArrayItemApply,
  erRecordCreate,
  erRecordDelete,
  erRecordPatch,
  erRecordPatchRelation,
  erRecordsDelete,
  type ErBulkDeleteResult,
  type ErDeleteResult,
  type ErWriteOptions,
} from "../api/er-api";
import { ER_OFFLINE_UID } from "../hooks/use-er-uid";
import { invalidateErEntityRecords } from "./er-invalidation";
import { erKeys } from "./er-keys";
import type { ErRecordGetResult } from "./er-types";

function resolveCurrentUid(): string | null {
  return getSessionUser()?.id ?? (isSupabaseConfigured ? null : ER_OFFLINE_UID);
}

/** Write fresh server result into react-query cache and invalidate impacted views. */
function syncRecordResult(
  result: ErRecordGetResult,
  fallbackRecordId?: string,
  fallbackEntityId?: string,
): ErRecordGetResult {
  const uid = resolveCurrentUid();
  const recordId = result.record?.id ?? fallbackRecordId ?? null;
  const entityId = result.record?.entityId ?? fallbackEntityId ?? null;
  if (uid && recordId && result.status === "ok" && result.record) {
    queryClient.setQueryData(erKeys.record(uid, recordId), result);
  }
  invalidateErEntityRecords(entityId, recordId ? [recordId] : []);
  return result;
}

function invalidateDeletedItems(
  deleted: readonly { id: string; entityId: string }[],
): void {
  if (deleted.length === 0) return;
  const uid = resolveCurrentUid();
  const byEntity = new Map<string, string[]>();
  for (const item of deleted) {
    if (uid) {
      queryClient.removeQueries({ queryKey: erKeys.record(uid, item.id) });
    }
    const list = byEntity.get(item.entityId) ?? [];
    list.push(item.id);
    byEntity.set(item.entityId, list);
  }
  for (const [entityId, recordIds] of byEntity) {
    invalidateErEntityRecords(entityId, recordIds);
  }
}

export async function patchErRecord(args: {
  recordId: string;
  patch: Record<string, string | null>;
  expectedUpdatedAt?: string | null;
  taskId?: string | null;
  taskFormWrite?: boolean;
}): Promise<ErRecordGetResult> {
  const options: ErWriteOptions = {};
  if (args.expectedUpdatedAt != null) {
    options.expectedUpdatedAt = args.expectedUpdatedAt;
  }
  if (args.taskId != null) options.taskId = args.taskId;
  if (args.taskFormWrite) options.taskFormWrite = true;

  const result = await erRecordPatch(args.recordId, args.patch, options);
  return syncRecordResult(result, args.recordId);
}

export async function createErRecord(args: {
  entityId: string;
  values: Record<string, string>;
  id?: string | null;
  taskId?: string | null;
  taskFormWrite?: boolean;
}): Promise<ErRecordGetResult> {
  const options: ErWriteOptions = {};
  if (args.id != null) options.id = args.id;
  if (args.taskId != null) options.taskId = args.taskId;
  if (args.taskFormWrite) options.taskFormWrite = true;

  const result = await erRecordCreate(args.entityId, args.values, options);
  return syncRecordResult(result, undefined, args.entityId);
}

export async function deleteErRecord(
  recordId: string,
): Promise<ErDeleteResult> {
  const result = await erRecordDelete(recordId);
  invalidateDeletedItems(result.deleted);
  return result;
}

export async function deleteErRecords(
  ids: readonly string[],
): Promise<ErBulkDeleteResult> {
  const result = await erRecordsDelete(ids);
  invalidateDeletedItems(result.deleted);
  return result;
}

export async function patchErRelation(args: {
  recordId: string;
  fieldId: string;
  addIds?: string[];
  removeIds?: string[];
}): Promise<ErRecordGetResult> {
  const result = await erRecordPatchRelation(
    args.recordId,
    args.fieldId,
    args.addIds ?? [],
    args.removeIds ?? [],
  );
  return syncRecordResult(result, args.recordId);
}

export async function applyErArrayItem(args: {
  recordId: string;
  fieldId: string;
  op: "upsert" | "remove";
  item: Record<string, unknown>;
  position?: "start" | "end";
  expectedUpdatedAt?: string | null;
  taskId?: string | null;
  taskFormWrite?: boolean;
}): Promise<ErRecordGetResult> {
  const result = await erRecordArrayItemApply(args.recordId, args.fieldId, {
    op: args.op,
    item: args.item,
    position: args.position ?? "end",
    ...(args.expectedUpdatedAt != null
      ? { expectedUpdatedAt: args.expectedUpdatedAt }
      : {}),
    ...(args.taskId != null ? { taskId: args.taskId } : {}),
    ...(args.taskFormWrite ? { taskFormWrite: true } : {}),
  });
  return syncRecordResult(result, args.recordId);
}
