import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { todayIsoDate } from "@/shared/lib/business-days";
import type {
  ErByIdsOptions,
  ErLinkedQuery,
  ErLinkedResult,
  ErOptionsQuery,
  ErOptionsResult,
  ErPageQuery,
  ErPageResult,
  ErRecordGetResult,
  ErRecordsByIdsResult,
  ErViewerContext,
} from "../model/er-types";

export class ErError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "ErError";
    this.code = code;
  }
}

type RpcError = {
  message: string;
  details?: string | null;
  hint?: string | null;
  code?: string;
};

/** `DETAIL` of kernel SQL exception carries canonical `er_*` code; falls back to SQLSTATE. */
function toErError(error: RpcError): ErError {
  const detail = error.details?.trim();
  return new ErError(
    error.message,
    detail && detail.startsWith("er_") ? detail : (error.code ?? "unknown"),
  );
}

export async function callEr<T>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new ErError("Supabase is not configured", "er_offline");
  }
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw toErError(error);
  return data as T;
}

/** Read RPCs return empty offline payloads instead of throwing when Supabase is not configured. */
async function readEr<T>(
  name: string,
  args: Record<string, unknown>,
  offline: T,
): Promise<T> {
  if (!isSupabaseConfigured || !supabase) return offline;
  return callEr<T>(name, args);
}

const EMPTY_PAGE: ErPageResult = {
  items: [],
  total: { visible: 0, filtered: 0, hidden: 0 },
  labels: {},
  aggregates: {},
  facets: {},
  permissions: {
    read: false,
    create: false,
    update: false,
    delete: false,
    fields: {},
  },
};

function offlineNotFound(): ErRecordGetResult {
  return {
    status: "not_found",
    record: null,
    related: [],
    labels: {},
    permissions: { canUpdate: false, canDelete: false, fields: {} },
  };
}

function createOfflineViewer(): ErViewerContext {
  return {
    authUserId: null,
    profile: null,
    roleId: "role-system-admin",
    isAdmin: true,
    role: null,
    departmentIds: [],
    legalEntityIds: [],
    today: todayIsoDate(),
    systemEntityIds: {
      users: "entity-system-users",
      departments: null,
      legalEntities: null,
      tkpAnalysis: null,
      deptCalculations: null,
      commercialGroups: [],
    },
  };
}

export async function erViewerContext(): Promise<ErViewerContext> {
  return readEr<ErViewerContext>(
    "er_viewer_context",
    {},
    createOfflineViewer(),
  );
}

export async function erRecordsPage(
  entityId: string,
  query: ErPageQuery,
): Promise<ErPageResult> {
  return readEr<ErPageResult>(
    "er_records_page",
    { p_entity_id: entityId, p_query: query },
    EMPTY_PAGE,
  );
}

export async function erRecordGet(
  recordId: string,
): Promise<ErRecordGetResult> {
  return readEr<ErRecordGetResult>(
    "er_record_get",
    { p_record_id: recordId },
    offlineNotFound(),
  );
}

export async function erRecordsByIds(
  ids: readonly string[],
  options: ErByIdsOptions = {},
): Promise<ErRecordsByIdsResult> {
  return readEr<ErRecordsByIdsResult>(
    "er_records_by_ids",
    { p_ids: [...ids], p_options: options },
    { records: [], labels: {}, missingIds: [...ids] },
  );
}

export async function erRecordsLinked(
  entityId: string,
  fieldId: string,
  recordId: string,
  query: ErLinkedQuery,
): Promise<ErLinkedResult> {
  return readEr<ErLinkedResult>(
    "er_records_linked",
    {
      p_entity_id: entityId,
      p_field_id: fieldId,
      p_record_id: recordId,
      p_query: query,
    },
    EMPTY_PAGE,
  );
}

export async function erRecordOptions(
  entityId: string,
  query: ErOptionsQuery,
): Promise<ErOptionsResult> {
  return readEr<ErOptionsResult>(
    "er_record_options",
    { p_entity_id: entityId, p_query: query },
    {
      items: [],
      total: 0,
      selected: [],
      missingSelectedIds: [...(query.selectedIds ?? [])],
    },
  );
}

export async function erRecordsExport(
  entityId: string,
  query: ErPageQuery,
): Promise<ErPageResult> {
  return readEr<ErPageResult>(
    "er_records_export",
    { p_entity_id: entityId, p_query: query },
    EMPTY_PAGE,
  );
}

// ────────────── write RPCs (A-19) ──────────────

export type ErDeleteItem = { id: string; entityId: string };
export type ErDeleteResult = { deleted: ErDeleteItem[] };
export type ErBulkDeleteResult = {
  deleted: ErDeleteItem[];
  failed: Array<{ id: string; detail: string }>;
};
export type ErWriteOptions = {
  expectedUpdatedAt?: string | null;
  id?: string | null;
  taskId?: string | null;
  taskFormWrite?: boolean;
};
export type ErArrayItemOp = {
  op: "upsert" | "remove";
  item: Record<string, unknown>;
  position?: "start" | "end";
  expectedUpdatedAt?: string | null;
  taskId?: string | null;
  taskFormWrite?: boolean;
};

export async function erRecordCreate(
  entityId: string,
  values: Record<string, string>,
  options: ErWriteOptions = {},
): Promise<ErRecordGetResult> {
  return callEr<ErRecordGetResult>("er_record_create", {
    p_entity_id: entityId,
    p_values: values,
    p_options: options,
  });
}

export async function erRecordPatch(
  recordId: string,
  patch: Record<string, string | null>,
  options: ErWriteOptions = {},
): Promise<ErRecordGetResult> {
  return callEr<ErRecordGetResult>("er_record_patch", {
    p_record_id: recordId,
    p_patch: patch,
    p_options: options,
  });
}

export async function erRecordDelete(
  recordId: string,
): Promise<ErDeleteResult> {
  return callEr<ErDeleteResult>("er_record_delete", {
    p_record_id: recordId,
  });
}

export async function erRecordsDelete(
  ids: readonly string[],
): Promise<ErBulkDeleteResult> {
  return callEr<ErBulkDeleteResult>("er_records_delete", {
    p_ids: [...ids],
  });
}

export async function erRecordPatchRelation(
  recordId: string,
  fieldId: string,
  addIds: readonly string[] = [],
  removeIds: readonly string[] = [],
): Promise<ErRecordGetResult> {
  return callEr<ErRecordGetResult>("er_record_patch_relation", {
    p_record_id: recordId,
    p_field_id: fieldId,
    p_add_ids: [...addIds],
    p_remove_ids: [...removeIds],
  });
}

export async function erRecordArrayItemApply(
  recordId: string,
  fieldId: string,
  op: ErArrayItemOp,
): Promise<ErRecordGetResult> {
  return callEr<ErRecordGetResult>("er_record_array_item_apply", {
    p_record_id: recordId,
    p_field_id: fieldId,
    p_op: op,
  });
}
