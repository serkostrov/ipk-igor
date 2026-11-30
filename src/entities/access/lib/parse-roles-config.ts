import { normalizeEntityConditions } from "@/entities/entity";
import {
  createAdminRole,
  createEmployeeRole,
  isDataScope,
  isGeneralDirectorRole,
  isSettingsTabId,
  normalizeEntityAccess,
  ROLE_ADMIN_ID,
  ROLE_EMPLOYEE_ID,
  type DataScope,
  type EntityAccess,
  type FieldAccess,
  type Role,
  type RolePermissions,
  type RolesConfig,
  type SettingsTabId,
} from "../model/types";

/** ГД inbox is always assignee-only — keep the document aligned. */
function pinGeneralDirectorAutomationTasksOwn(role: Role): Role {
  if (!isGeneralDirectorRole(role)) return role;
  if (
    role.permissions.canAccessAutomationTasks === true &&
    role.permissions.automationTasksScope === "own" &&
    role.permissions.automationTasksScopeEntityId == null &&
    role.permissions.automationTasksScopeFilter == null
  ) {
    return role;
  }
  return {
    ...role,
    permissions: {
      ...role.permissions,
      canAccessAutomationTasks: true,
      automationTasksScope: "own",
      automationTasksScopeEntityId: undefined,
      automationTasksScopeFilter: undefined,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDataScope(value: unknown): DataScope {
  return typeof value === "string" && isDataScope(value) ? value : "own";
}

function parseFieldAccess(value: unknown): FieldAccess | null {
  if (!isRecord(value)) return null;
  return {
    view: value.view === true,
    edit: value.edit === true,
  };
}

function parseFields(value: unknown): Record<string, FieldAccess> | "*" {
  if (value === "*") return "*";
  if (!isRecord(value)) return {};
  const fields: Record<string, FieldAccess> = {};
  for (const [fieldId, item] of Object.entries(value)) {
    const parsed = parseFieldAccess(item);
    if (parsed) fields[fieldId] = parsed;
  }
  return fields;
}

function parseTabsAccess(
  value: unknown,
): Record<string, FieldAccess> | "*" | undefined {
  if (value === undefined) return undefined;
  if (value === "*") return "*";
  if (!isRecord(value)) return undefined;
  const tabs: Record<string, FieldAccess> = {};
  for (const [tabId, item] of Object.entries(value)) {
    const parsed = parseFieldAccess(item);
    if (parsed) tabs[tabId] = parsed;
  }
  return tabs;
}

function parseEntityAccess(value: unknown): EntityAccess | null {
  if (!isRecord(value)) return null;
  if (typeof value.entityId !== "string" || !value.entityId.trim()) return null;
  const scope = parseDataScope(value.scope);
  const access: EntityAccess = {
    entityId: value.entityId.trim(),
    create: value.create === true,
    read: value.read === true,
    update: value.update === true,
    delete: value.delete === true,
    scope,
    fields: parseFields(value.fields),
  };
  const tabs = parseTabsAccess(value.tabs);
  if (tabs !== undefined) access.tabs = tabs;
  if (scope === "filter") {
    access.scopeFilter = normalizeEntityConditions(value.scopeFilter);
  }
  if (scope === "own" && Array.isArray(value.ownFieldIds)) {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const item of value.ownFieldIds) {
      if (typeof item !== "string") continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    access.ownFieldIds = ids;
  }
  return normalizeEntityAccess(access);
}

function parseSettingsTabs(value: unknown): SettingsTabId[] | "*" {
  if (value === "*") return "*";
  if (!Array.isArray(value)) return [];
  const tabs: SettingsTabId[] = [];
  for (const item of value) {
    if (typeof item === "string" && isSettingsTabId(item)) tabs.push(item);
  }
  return tabs;
}

function parseMenuItemIds(value: unknown): string[] | "*" {
  if (value === "*") return "*";
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string =>
      typeof item === "string" &&
      item.trim().length > 0 &&
      !item.startsWith("report-"),
  );
}

function parseLegalEntityIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function parseEntities(value: unknown): EntityAccess[] | "*" {
  if (value === "*") return "*";
  if (!Array.isArray(value)) return [];
  const entities: EntityAccess[] = [];
  for (const item of value) {
    const parsed = parseEntityAccess(item);
    if (parsed) entities.push(parsed);
  }
  return entities;
}

function parsePermissions(value: unknown): RolePermissions {
  if (!isRecord(value)) {
    return createEmployeeRole().permissions;
  }
  const automationTasksScope = parseDataScope(
    value.automationTasksScope ?? "all",
  );
  const permissions: RolePermissions = {
    menuItemIds: parseMenuItemIds(value.menuItemIds),
    menuFlat: value.menuFlat === true,
    settingsTabs: parseSettingsTabs(value.settingsTabs),
    canInviteUsers: value.canInviteUsers === true,
    canAccessHistory: value.canAccessHistory === true,
    canAccessAutomationTasks: value.canAccessAutomationTasks === true,
    canDeleteAutomationTasks: value.canDeleteAutomationTasks === true,
    automationTasksScope,
    canAccessNotifications: value.canAccessNotifications !== false,
    canAccessMessenger: value.canAccessMessenger !== false,
    canAccessNewsFeed: value.canAccessNewsFeed !== false,
    canCreateNewsPosts: value.canCreateNewsPosts === true,
    legalEntityIds: parseLegalEntityIds(value.legalEntityIds),
    entities: parseEntities(value.entities),
  };
  if (automationTasksScope === "filter") {
    const entityId =
      typeof value.automationTasksScopeEntityId === "string"
        ? value.automationTasksScopeEntityId.trim()
        : "";
    if (entityId) {
      permissions.automationTasksScopeEntityId = entityId;
    }
    permissions.automationTasksScopeFilter = normalizeEntityConditions(
      value.automationTasksScopeFilter,
    );
  }
  return permissions;
}

export function normalizeRole(role: Role): Role {
  return pinGeneralDirectorAutomationTasksOwn({
    id: role.id.trim(),
    name: role.name.trim() || "Роль",
    description: role.description.trim(),
    isSystem: role.isSystem === true,
    permissions: parsePermissions(role.permissions),
  });
}

function parseRole(value: unknown): Role | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id.trim()) return null;
  if (typeof value.name !== "string") return null;
  return normalizeRole({
    id: value.id,
    name: value.name,
    description: typeof value.description === "string" ? value.description : "",
    isSystem: value.isSystem === true,
    permissions: parsePermissions(value.permissions),
  });
}

export function ensureSystemRoles(roles: Role[]): {
  roles: Role[];
  changed: boolean;
} {
  let changed = false;
  let next = [...roles];

  // Only Administrator is mandatory. «Сотрудник» is optional and may be removed.
  const adminIndex = next.findIndex((role) => role.id === ROLE_ADMIN_ID);
  if (adminIndex < 0) {
    next = [createAdminRole(), ...next];
    changed = true;
  } else {
    const admin = next[adminIndex]!;
    if (!admin.isSystem) {
      next[adminIndex] = { ...admin, isSystem: true };
      changed = true;
    }
  }

  const employeeIndex = next.findIndex((role) => role.id === ROLE_EMPLOYEE_ID);
  if (employeeIndex >= 0) {
    const employee = next[employeeIndex]!;
    if (employee.isSystem) {
      next[employeeIndex] = { ...employee, isSystem: false };
      changed = true;
    }
  }

  const normalized = next.map(normalizeRole);
  if (
    !changed &&
    normalized.some((role, index) => {
      const before = next[index]!;
      return (
        role.permissions.automationTasksScope !==
          before.permissions.automationTasksScope ||
        role.permissions.canAccessAutomationTasks !==
          before.permissions.canAccessAutomationTasks ||
        role.permissions.automationTasksScopeEntityId !==
          before.permissions.automationTasksScopeEntityId
      );
    })
  ) {
    changed = true;
  }

  return { roles: normalized, changed };
}

export function cloneDefaultRolesConfig(): RolesConfig {
  return {
    roles: [createAdminRole(), createEmployeeRole()],
  };
}

export function parseRolesConfig(value: unknown): RolesConfig {
  if (!isRecord(value) || !Array.isArray(value.roles)) {
    return cloneDefaultRolesConfig();
  }

  const roles: Role[] = [];
  for (const item of value.roles) {
    const parsed = parseRole(item);
    if (parsed) roles.push(parsed);
  }

  const ensured = ensureSystemRoles(roles);
  return { roles: ensured.roles };
}

export function toRolesDocument(config: RolesConfig): RolesConfig {
  const ensured = ensureSystemRoles(config.roles.map(normalizeRole));
  return { roles: ensured.roles };
}
