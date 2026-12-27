import { isSupabaseConfigured } from "@/shared/api/supabase";
import { queryClient } from "@/shared/api/query-client";
import { erKeys } from "@/entities/entity";
import { erRecordGet } from "@/entities/entity/api/er-api";
import { getErrorMessage } from "@/shared/lib/error-message";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  findSystemUserByAuthId,
  getCurrentUserRecordId,
  getEntityConfig,
  parseEntityListValueIds,
  matchesTaskFormMutationAllowance,
  setEntityRecordMutationGuard,
  syncUsersRoleOptions,
  updateEntityRecord,
  isOwnTabRecordsOnlyPatch,
  isViewerProjectTaskSetter,
  tabContentEditTabIds,
  viewerMayEditProjectTaskRecord,
  type EntityRecord,
} from "@/entities/entity";
import {
  applyRolesImportRpc,
  fetchRolesConfig,
  saveRolesConfig,
} from "../api/roles-config-api";
import type {
  RoleImportItemPlan,
  RolesImportSyncMode,
} from "../lib/roles-bundle";
import {
  cloneDefaultRolesConfig,
  ensureSystemRoles,
  toRolesDocument,
} from "../lib/parse-roles-config";
import {
  canEntity,
  canField,
  canTab,
  canSettingsTab,
  isAdminRole,
} from "../model/permissions";
import {
  ROLE_ADMIN_ID,
  ROLE_EMPLOYEE_ID,
  type Role,
  type RolesConfig,
} from "../model/types";

/** Users «Роль» is a list field — values may be CSV / JSON-array encoded. */
function resolveProfileRoleId(
  values: Record<string, string> | null | undefined,
): string {
  return (
    parseEntityListValueIds(values?.[SYSTEM_USERS_FIELD_ROLE_ID])[0]?.trim() ??
    ""
  );
}

/** «Задачи»: the author (постановщик) deletes own task / subtask without the role's delete right. */
function isViewerProjectTaskAuthor(
  entityId: string,
  record: EntityRecord | null | undefined,
): boolean {
  if (!record) return false;
  const entity = getEntityConfig().entities.find(
    (item) => item.id === entityId,
  );
  if (!entity) return false;
  return (
    isViewerProjectTaskSetter(entity, record, {
      authUserId: currentAuthUserId,
      currentUserRecordId: getCurrentUserRecordId(),
    }) === true
  );
}

function installRecordMutationGuard() {
  setEntityRecordMutationGuard(async (entityId, action, record, context) => {
    if (
      action === "update" &&
      record &&
      context?.patch &&
      matchesTaskFormMutationAllowance(entityId, record.id)
    ) {
      return true;
    }
    if (
      !canEntity(currentRole, entityId, action) &&
      !(action === "delete" && isViewerProjectTaskAuthor(entityId, record))
    ) {
      return false;
    }
    if (action === "create") return true;
    if (!record) return false;
    const entities = getEntityConfig().entities;
    const entity = entities.find((item) => item.id === entityId);
    if (!entity) return false;
    if (
      (action === "update" || action === "delete") &&
      !isAdminRole(currentRole)
    ) {
      const frozenField = entity.fields.find(
        (field) =>
          field.type === "boolean" &&
          field.name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е") ===
            "заморожено",
      );
      const frozenValue = frozenField
        ? (record.values[frozenField.id] ?? "").trim().toLowerCase()
        : "";
      if (
        frozenValue === "true" ||
        frozenValue === "1" ||
        frozenValue === "да"
      ) {
        return false;
      }
    }
    const currentUserRecordId = getCurrentUserRecordId();

    // Запись-уровень решает сервер (`er_record_get` → permissions): ответ
    // карточки из кэша или свежий запрос. forbidden / not_found / сеть — запрет.
    if (!currentAuthUserId) return false;
    const viewer = queryClient.getQueryData(
      erKeys.viewer(currentAuthUserId),
    ) as { authUserId: string | null } | undefined;
    const recordUserId = viewer?.authUserId ?? currentAuthUserId;
    if (!recordUserId) return false;
    const cached = queryClient.getQueryData(
      erKeys.record(recordUserId, record.id),
    ) as
      | {
          status: "ok" | "not_found" | "forbidden";
          permissions: { canUpdate: boolean; canDelete: boolean };
        }
      | undefined;
    let recordPermissions = cached?.permissions ?? null;
    let recordStatus = cached?.status ?? null;
    if (!cached) {
      try {
        const fresh = await erRecordGet(record.id);
        queryClient.setQueryData(erKeys.record(recordUserId, record.id), fresh);
        recordPermissions = fresh.permissions;
        recordStatus = fresh.status;
      } catch {
        // Сеть недоступна — запись запрещена (не пропускаем молча).
        return false;
      }
    }
    if (recordStatus === "forbidden" || recordStatus === "not_found") {
      return false;
    }
    if (action === "update" && context?.patch) {
      const contentTabIds = tabContentEditTabIds(entity, record, context.patch);
      // Checklist and files follow the role's tab edit, not «Постановщик».
      // Visibility is already checked above; card fields stay setter-only.
      if (
        contentTabIds &&
        contentTabIds.every((tabId) =>
          canTab(currentRole, entityId, tabId, "edit"),
        )
      ) {
        return true;
      }
      for (const [fieldId, nextValue] of Object.entries(context.patch)) {
        if (fieldId.startsWith("__")) continue;
        if (!entity.fields.some((field) => field.id === fieldId)) continue;
        const previous = record.values[fieldId] ?? "";
        if (previous === (nextValue ?? "")) continue;
        if (!canField(currentRole, entityId, fieldId, "edit")) return false;
      }
      // Comments are stored on the parent card; authors may change only their
      // own `__tab_records__` entries without full card edit (постановщик).
      if (
        isOwnTabRecordsOnlyPatch(record, context.patch, currentUserRecordId)
      ) {
        return true;
      }
    }
    if (recordPermissions) {
      if (action === "update" && !recordPermissions.canUpdate) return false;
      if (action === "delete" && !recordPermissions.canDelete) return false;
    }
    if (action === "update" || action === "delete") {
      return viewerMayEditProjectTaskRecord(entity, record, {
        authUserId: currentAuthUserId,
        currentUserRecordId,
        isAdmin: isAdminRole(currentRole),
      });
    }
    return true;
  });
}

export type AccessStatus = "idle" | "loading" | "ready" | "error";

/** Result of a role write. `ok` only after the database row matches the write. */
export type RoleSaveResult = { ok: true } | { ok: false; message: string };

type Listener = () => void;

let config: RolesConfig = cloneDefaultRolesConfig();
/** Last document confirmed to match `app_documents`. Optimistic edits stay out. */
let confirmed: RolesConfig = cloneDefaultRolesConfig();
let currentRole: Role | null = null;
let currentAuthUserId: string | null = null;
let status: AccessStatus = "idle";
let errorMessage: string | null = null;
let initPromise: Promise<void> | null = null;

const listeners = new Set<Listener>();

function notify() {
  installRecordMutationGuard();
  listeners.forEach((listener) => listener());
}

function setStatus(next: AccessStatus, message: string | null = null) {
  status = next;
  errorMessage = message;
  notify();
}

function resolveCurrentRole(authUserId: string | null): Role | null {
  const admin = config.roles.find((role) => role.id === ROLE_ADMIN_ID) ?? null;
  const employee =
    config.roles.find((role) => role.id === ROLE_EMPLOYEE_ID) ?? null;

  // Offline / no session — full local access.
  if (!authUserId) {
    return isSupabaseConfigured ? null : admin;
  }

  // Роль решает сервер (`er_viewer_context`): читаем ответ из кэша react-query
  // (его кладёт useErViewer; подписка на кэш ниже перечитывает роль).
  const viewer = queryClient.getQueryData(erKeys.viewer(authUserId)) as
    { roleId: string | null } | undefined;
  if (!viewer) return null;

  const roleId = viewer.roleId?.trim() ?? "";
  if (!roleId) {
    // Empty role field: least-privilege session until ensureProfileRole assigns.
    return employee;
  }
  const found = config.roles.find((role) => role.id === roleId) ?? null;
  // Unknown id must not silently become Employee (full CRUD via entities:"*").
  return found;
}

// Ответ зрителя прилетел/обновился — перечитать роль из его roleId.
if (isSupabaseConfigured) {
  queryClient.getQueryCache().subscribe((event) => {
    const key = event.query.queryKey;
    if (event.type === "updated" && key[0] === "er" && key[2] === "viewer") {
      refreshCurrentRole();
    }
  });
}

/** Persist plain role id when the Users field still holds list encoding. */
function healProfileRoleEncoding(
  profileId: string,
  values: Record<string, string>,
) {
  const raw = values[SYSTEM_USERS_FIELD_ROLE_ID] ?? "";
  const roleId = resolveProfileRoleId(values);
  if (!roleId || raw === roleId) return;
  if (!config.roles.some((role) => role.id === roleId)) return;
  void updateEntityRecord(SYSTEM_USERS_ENTITY_ID, profileId, {
    ...values,
    [SYSTEM_USERS_FIELD_ROLE_ID]: roleId,
  }).catch((error: unknown) => {
    console.error("[access] profile role repair skipped", error);
  });
}

function publishRoles(next: RolesConfig) {
  const ensured = ensureSystemRoles(next.roles);
  config = { roles: ensured.roles };
  syncUsersRoleOptions(
    config.roles.map((role) => ({ id: role.id, name: role.name })),
  );
  currentRole = resolveCurrentRole(currentAuthUserId);
  notify();
}

/** Публикация ролей из пути записи (BF-06, план B-03 п. 6): права зрителя
 *  изменились — данные всех экранов считаются заново, включая ключи вне
 *  `["er"]`. Пути загрузки вызывают publishRoles напрямую и кэш не трогают. */
function publishRolesAfterChange(next: RolesConfig) {
  publishRoles(next);
  void queryClient.invalidateQueries();
}

function rememberConfirmed(next: RolesConfig) {
  confirmed = structuredClone(toRolesDocument(next));
}

function restoreConfirmed() {
  publishRolesAfterChange(confirmed);
}

/** Canonical JSON: object key order does not matter, role order does. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sameRolesDocument(left: RolesConfig, right: RolesConfig): boolean {
  return stableJson(left) === stableJson(right);
}

let persistTail: Promise<void> = Promise.resolve();
let persistPending = false;

/**
 * Write the latest roles document, then read it back.
 * A newer edit sets `persistPending` and is written by the same loop, so an
 * older request cannot finish last and overwrite it.
 */
async function flushPendingRoles(): Promise<void> {
  while (persistPending) {
    persistPending = false;
    const document = toRolesDocument(config);
    try {
      await saveRolesConfig(document);
      const remote = await fetchRolesConfig();
      const stored = remote ? toRolesDocument(remote) : null;
      if (!stored || !sameRolesDocument(stored, document)) {
        throw new Error("Изменения не записались в базу");
      }
      rememberConfirmed(stored);
      if (!persistPending) publishRoles(stored);
    } catch (error) {
      if (!persistPending) restoreConfirmed();
      throw error;
    }
  }
}

function schedulePersist(): Promise<RoleSaveResult> {
  if (!isSupabaseConfigured) {
    rememberConfirmed(config);
    return Promise.resolve({ ok: true });
  }

  persistPending = true;
  const job = persistTail.then(flushPendingRoles);
  persistTail = job.then(
    () => undefined,
    () => undefined,
  );
  return job.then(
    () => {
      setStatus("ready");
      return { ok: true };
    },
    (error: unknown) => {
      const raw = getErrorMessage(error, "Не удалось сохранить роли");
      const message = /failed to fetch|networkerror|load failed/i.test(raw)
        ? "Нет связи с базой. Изменения не записались"
        : raw;
      console.error("[access] save roles failed", error);
      setStatus("error", message);
      return { ok: false, message };
    },
  );
}

function applyRoles(
  next: RolesConfig,
  persistRemote: boolean,
): Promise<RoleSaveResult> {
  publishRolesAfterChange(next);
  if (!persistRemote) return Promise.resolve({ ok: true });
  return schedulePersist();
}

/**
 * Assign Employee only when the role field is empty.
 * Never overwrite a non-empty value (encoded list / temporarily unknown id).
 */
async function ensureProfileRole(authUserId: string) {
  const entities = getEntityConfig().entities;
  const profile = findSystemUserByAuthId(entities, authUserId);
  if (!profile) return;

  const roleId = resolveProfileRoleId(profile.values);
  if (roleId) {
    healProfileRoleEncoding(profile.id, profile.values);
    return;
  }

  void updateEntityRecord(SYSTEM_USERS_ENTITY_ID, profile.id, {
    ...profile.values,
    [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_EMPLOYEE_ID,
  }).catch((error: unknown) => {
    console.error("[access] default role assignment skipped", error);
  });
}

export function getRolesConfig() {
  return config;
}

export function getCurrentRole() {
  return currentRole;
}

export function getAccessStatus() {
  return status;
}

export function getAccessError() {
  return errorMessage;
}

export function subscribeAccess(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAccessAuthUserId(authUserId: string | null) {
  currentAuthUserId = authUserId;
  currentRole = resolveCurrentRole(authUserId);
  notify();
}

/** Re-resolve role after Users profile / records change. */
export function refreshCurrentRole() {
  currentRole = resolveCurrentRole(currentAuthUserId);
  notify();
}

export async function initAccessConfig(authUserId?: string | null) {
  if (authUserId !== undefined) {
    currentAuthUserId = authUserId;
  }

  if (initPromise) {
    await initPromise;
    currentRole = resolveCurrentRole(currentAuthUserId);
    notify();
    return;
  }

  initPromise = (async () => {
    setStatus("loading");
    try {
      const remote = await fetchRolesConfig();
      const next = remote ?? cloneDefaultRolesConfig();
      const ensured = ensureSystemRoles(next.roles);
      config = { roles: ensured.roles };
      rememberConfirmed(config);
      syncUsersRoleOptions(
        config.roles.map((role) => ({ id: role.id, name: role.name })),
      );

      if (isSupabaseConfigured && (remote == null || ensured.changed)) {
        void schedulePersist();
      }

      if (currentAuthUserId) {
        try {
          await ensureProfileRole(currentAuthUserId);
        } catch (error: unknown) {
          console.error("[access] ensure profile role failed", error);
        }
      }

      currentRole = resolveCurrentRole(currentAuthUserId);
      setStatus("ready");
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Не удалось загрузить роли";
      console.error("[access] load failed", error);
      config = cloneDefaultRolesConfig();
      syncUsersRoleOptions(
        config.roles.map((role) => ({ id: role.id, name: role.name })),
      );
      currentRole = resolveCurrentRole(currentAuthUserId);
      setStatus("error", message);
    }
  })();

  return initPromise;
}

const ROLES_MUTATION_DENIED = {
  ok: false as const,
  message: "Недостаточно прав для изменения ролей",
};

function assertCanMutateRoles(): RoleSaveResult | null {
  if (!canSettingsTab(currentRole, "roles")) return ROLES_MUTATION_DENIED;
  return null;
}

export function setRolesConfig(next: RolesConfig): Promise<RoleSaveResult> {
  const denied = assertCanMutateRoles();
  if (denied) return Promise.resolve(denied);
  return applyRoles(next, true);
}

export function upsertRole(role: Role): Promise<RoleSaveResult> {
  const denied = assertCanMutateRoles();
  if (denied) return Promise.resolve(denied);
  const exists = config.roles.some((item) => item.id === role.id);
  const roles = exists
    ? config.roles.map((item) => (item.id === role.id ? role : item))
    : [...config.roles, role];
  return applyRoles({ roles }, true);
}

export function removeRole(roleId: string): Promise<RoleSaveResult> {
  if (roleId === ROLE_ADMIN_ID) return Promise.resolve({ ok: true });
  const denied = assertCanMutateRoles();
  if (denied) return Promise.resolve(denied);
  return applyRoles(
    { roles: config.roles.filter((role) => role.id !== roleId) },
    true,
  );
}

export function cloneRole(roleId: string): Role | null {
  if (assertCanMutateRoles()) return null;
  const source = config.roles.find((role) => role.id === roleId);
  if (!source) return null;
  const cloned: Role = {
    ...structuredClone(source),
    id: `role-${crypto.randomUUID()}`,
    name: `${source.name} (копия)`,
    isSystem: false,
  };
  void applyRoles({ roles: [...config.roles, cloned] }, true);
  return cloned;
}

export type ApplyRolesImportResult = {
  appliedRoles: number;
  deletedRoles: number;
  totalRoles: number;
};

/**
 * Persist validated role import plans atomically via SQL RPC (`apply_roles_import`),
 * then update local store and Users role options from the confirmed DB snapshot.
 */
export async function applyRolesImportPlan(input: {
  plans: readonly RoleImportItemPlan[];
  syncMode: RolesImportSyncMode;
  removedRoleIds?: readonly string[];
}): Promise<ApplyRolesImportResult> {
  if (assertCanMutateRoles()) {
    throw new Error(ROLES_MUTATION_DENIED.message);
  }
  const validPlans = input.plans.filter((plan) => !plan.hasErrors);
  const removedRoleIds =
    input.syncMode === "replace"
      ? [...new Set(input.removedRoleIds ?? [])].filter(
          (id) => id !== ROLE_ADMIN_ID,
        )
      : [];

  if (validPlans.length === 0 && removedRoleIds.length === 0) {
    return {
      appliedRoles: 0,
      deletedRoles: 0,
      totalRoles: config.roles.length,
    };
  }

  const incomingRoles = validPlans.map((plan) => plan.role);

  if (isSupabaseConfigured) {
    // Wait for any in-flight manual edits before issuing the transactional RPC.
    await persistTail;
    const rpcResult = await applyRolesImportRpc({
      syncMode: input.syncMode,
      roles: incomingRoles,
      removedRoleIds,
    });
    const stored = toRolesDocument(rpcResult.config);
    rememberConfirmed(stored);
    publishRolesAfterChange(stored);
    setStatus("ready");
    return {
      appliedRoles: rpcResult.appliedRoles,
      deletedRoles: rpcResult.deletedRoles,
      totalRoles: rpcResult.totalRoles,
    };
  }

  const incomingById = new Map(incomingRoles.map((role) => [role.id, role]));
  const removedSet = new Set(removedRoleIds);
  const nextRoles: Role[] = [];
  const seen = new Set<string>();
  let deleted = 0;

  for (const existing of config.roles) {
    const replacement = incomingById.get(existing.id);
    if (replacement) {
      nextRoles.push(replacement);
      seen.add(existing.id);
      continue;
    }
    if (
      input.syncMode === "replace" &&
      !existing.isSystem &&
      existing.id !== ROLE_ADMIN_ID &&
      removedSet.has(existing.id)
    ) {
      deleted += 1;
      continue;
    }
    nextRoles.push(existing);
    seen.add(existing.id);
  }
  for (const role of incomingRoles) {
    if (!seen.has(role.id)) {
      nextRoles.push(role);
      seen.add(role.id);
    }
  }

  const stored = toRolesDocument({ roles: nextRoles });
  rememberConfirmed(stored);
  publishRolesAfterChange(stored);
  return {
    appliedRoles: incomingRoles.length,
    deletedRoles: deleted,
    totalRoles: stored.roles.length,
  };
}

export { ROLE_ADMIN_ID, ROLE_EMPLOYEE_ID };
