import {
  AUTOMATION_TASKS_ITEM_ID,
  CHATS_ITEM_ID,
  MAIL_ITEM_ID,
  FEED_ITEM_ID,
  HISTORY_ITEM_ID,
  NOTIFICATIONS_ITEM_ID,
  SETTINGS_ITEM_ID,
  getEntityLinkedMenuItemIds,
  getMenuConfig,
  isEntityLinkedMenuItem,
} from "@/entities/menu";
import {
  collectDepartmentScopeLinkIds,
  collectOwnScopeLinkIds,
  collectTkpIdsVisibleViaDeptCalculations,
  readOwnScopeLinkedRecord,
  collectUserDepartmentIds,
  collectViewerDepartmentIds,
  findDepartmentsEntity,
  findLegalEntitiesEntity,
  findSystemUserByAuthId,
  getEntityConfig,
  getEntityValueContext,
  getSystemUsersEntity,
  getEntityRecordById,
  parseEntityRelationIds,
  isEntitySubEntity,
  isTkpAnalysisEntity,
  isTkpLeadChiefUser,
  isTkpLeadManagerUser,
  primeEntityRecordsByIds,
  matchesEntityConditions,
  recordMatchesDepartmentScope,
  recordMatchesLegalEntityScope,
  recordMatchesOwnScope,
  recordMatchesParentVisibility,
  tkpRecordVisibleViaDeptCalculationScope,
  type Entity,
  type EntityCondition,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import {
  ROLE_ADMIN_ID,
  SETTINGS_TAB_IDS,
  isDdsLevel,
  isFounderRole,
  normalizeEntityAccess,
  type DataScope,
  type DdsLevel,
  type EntityAccess,
  type EntityAction,
  type FieldAccessMode,
  type Role,
  type RolePermissions,
  type SettingsTabId,
} from "./types";

/**
 * Structural system configuration. Founders may keep operational settings
 * (finance, timesheet, …) but must not reshape the app catalog.
 */
const FOUNDER_BLOCKED_SETTINGS_TABS: ReadonlySet<SettingsTabId> = new Set([
  "menu",
  "entities",
  "roles",
  "automations",
]);

export function isFounderBlockedSettingsTab(tab: SettingsTabId): boolean {
  return FOUNDER_BLOCKED_SETTINGS_TABS.has(tab);
}

export function isAdminRole(role: Role | null | undefined): boolean {
  if (!role) return false;
  // Only the system Administrator role bypasses entity ACL.
  // Full settings access (`settingsTabs: "*"`) must not grant delete/create/etc.
  return role.id === ROLE_ADMIN_ID;
}

/**
 * Owned tab children (`parentEntityId`) share entity-level CRUD / scope with
 * the parent — unless the child has its own sidebar menu item (including
 * nested under the parent entity-as-folder). Menu-linked children are
 * first-class entities for ACL, same as any other menu entity.
 *
 * Field / tab matrices stay per-child when explicitly stored on inherited rows.
 */
export function getEntityAccess(
  permissions: RolePermissions,
  entityId: string,
  entities: readonly Entity[] = getEntityConfig().entities,
  menuEntityIds?: ReadonlySet<string>,
): EntityAccess | null {
  if (permissions.entities === "*") {
    return {
      entityId,
      create: true,
      read: true,
      update: true,
      delete: true,
      scope: "all",
      fields: "*",
      tabs: "*",
    };
  }

  const entity = entities.find((item) => item.id === entityId) ?? null;
  const parentId = entity?.parentEntityId?.trim() || "";
  if (
    parentId &&
    entity &&
    isEntitySubEntity(entity) &&
    !isMenuPromotedEntity(entityId, menuEntityIds)
  ) {
    const parentAccess = getEntityAccess(
      permissions,
      parentId,
      entities,
      menuEntityIds,
    );
    if (!parentAccess) return null;
    const childDirect =
      permissions.entities.find((item) => item.entityId === entityId) ?? null;
    return normalizeEntityAccess({
      ...parentAccess,
      entityId,
      fields: childDirect?.fields ?? "*",
      tabs: childDirect?.tabs ?? "*",
      // Scope stays with the parent — child rows inherit visibility hops via
      // parentEntityId, not a separate data-scope matrix.
      scope: parentAccess.scope,
      scopeFilter: parentAccess.scopeFilter,
      ownFieldIds: parentAccess.ownFieldIds,
    });
  }

  const access =
    permissions.entities.find((item) => item.entityId === entityId) ?? null;
  return access ? normalizeEntityAccess(access) : null;
}

/**
 * Sub-entity with its own menu item (top-level or nested under a folder /
 * entity-as-folder). Such entities keep independent CRUD in role settings.
 */
export function isMenuPromotedEntity(
  entityId: string,
  menuEntityIds?: ReadonlySet<string>,
): boolean {
  if (menuEntityIds) return menuEntityIds.has(entityId);
  return getEntityLinkedMenuItemIds(getMenuConfig()).includes(entityId);
}

export function canEntity(
  role: Role | null | undefined,
  entityId: string,
  action: EntityAction,
  entities?: readonly Entity[],
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  const access = getEntityAccess(
    role.permissions,
    entityId,
    entities ?? getEntityConfig().entities,
  );
  if (!access || !access.read) return false;
  return access[action] === true;
}

export function entityScope(
  role: Role | null | undefined,
  entityId: string,
): DataScope {
  if (!role || isAdminRole(role)) return "all";
  return getEntityAccess(role.permissions, entityId)?.scope ?? "own";
}

/** Field conditions for `scope === "filter"`. Empty array when filter is set but empty. */
export function entityScopeFilter(
  role: Role | null | undefined,
  entityId: string,
): EntityCondition[] | null {
  if (!role || isAdminRole(role)) return null;
  const access = getEntityAccess(role.permissions, entityId);
  if (!access || access.scope !== "filter") return null;
  return access.scopeFilter ?? [];
}

/**
 * Allowed юрлица for «вижу только». Empty — без ограничения.
 * Admin always unrestricted.
 */
export function roleLegalEntityIds(
  role: Role | null | undefined,
): readonly string[] {
  if (!role || isAdminRole(role)) return [];
  return role.permissions.legalEntityIds ?? [];
}

type RecordDataScopeOptions = {
  entities: readonly Entity[];
  authUserId: string | null;
  currentUserRecordId: string | null;
  valueContext?: EntityValueContext;
  /** Shared cycle guard for parent→child view inheritance. */
  parentVisit?: Set<string>;
  /** Computed once per list so each row does not rescan departments. */
  viewerDepartmentIds?: readonly string[];
  /**
   * List filters load linked rows first. Further misses stay local so a
   * catalog of thousands of rows cannot issue one request per record.
   */
  resolveMissing?: boolean;
  /**
   * TKP ids that have a «Расчёты отделов» row in the viewer’s scope.
   * Filled once per «Разбор ТКП» list pass.
   */
  tkpIdsViaDeptCalc?: ReadonlySet<string>;
};

/** Whether a record is visible under the role's юрлицо restriction. */
export async function canViewRecordForLegalEntities(
  role: Role | null | undefined,
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<boolean> {
  const allowed = roleLegalEntityIds(role);
  if (allowed.length === 0) return true;
  return recordMatchesLegalEntityScope(
    entity,
    record,
    allowed,
    findLegalEntitiesEntity(entities),
    entities,
  );
}

/**
 * Catalog / card юрлицо gate.
 * Personal «Только свои» match bypasses the company allow-list — same idea as
 * automation assignees always seeing their queue even when the linked record’s
 * компания-заказчик is outside the role’s юрлица.
 */
export async function canViewRecordForLegalEntitiesAllowingOwn(
  role: Role | null | undefined,
  entity: Entity,
  record: EntityRecord,
  options: Pick<
    RecordDataScopeOptions,
    "entities" | "authUserId" | "currentUserRecordId" | "valueContext"
  >,
): Promise<boolean> {
  if (
    await canViewRecordForLegalEntities(role, entity, record, options.entities)
  ) {
    return true;
  }
  if (await relatedLeadVisibleViaParent(role, entity, record, options)) {
    return true;
  }
  if (!role || isAdminRole(role)) return true;
  if (entityScope(role, entity.id) !== "own") return false;
  return recordMatchesOwnScope(entity, record, {
    authUserId: options.authUserId,
    currentUserRecordId: options.currentUserRecordId,
    entities: options.entities,
    valueContext: options.valueContext,
  });
}

/** Direct entity scope only (no parent inheritance). */
export async function matchesRecordDataScopeDirect(
  role: Role,
  entity: Entity,
  record: EntityRecord,
  options: RecordDataScopeOptions,
): Promise<boolean> {
  const scope = entityScope(role, entity.id);
  if (scope === "all") return true;

  if (scope === "own") {
    return recordMatchesOwnScope(entity, record, {
      authUserId: options.authUserId,
      currentUserRecordId: options.currentUserRecordId,
      entities: options.entities,
      valueContext: options.valueContext,
    });
  }

  if (scope === "department") {
    const viewerDepartmentIds =
      options.viewerDepartmentIds ??
      collectViewerDepartmentIds(options.entities, {
        authUserId: options.authUserId,
        currentUserRecordId: options.currentUserRecordId,
      });
    return recordMatchesDepartmentScope(
      entity,
      record,
      viewerDepartmentIds,
      findDepartmentsEntity(options.entities),
      options.entities,
      {
        authUserId: options.authUserId,
        currentUserRecordId: options.currentUserRecordId,
        valueContext: options.valueContext,
        resolveMissing: options.resolveMissing,
      },
    );
  }

  if (scope === "filter") {
    const conditions = entityScopeFilter(role, entity.id) ?? [];
    if (conditions.length === 0 || !options.valueContext) return false;
    return matchesEntityConditions(
      options.valueContext,
      entity,
      record,
      conditions,
      null,
      {
        missingFieldFails: true,
        authUserId: options.authUserId,
      },
    );
  }

  return true;
}

/**
 * Whether a record is visible under entity data scope (all / own / department /
 * filter), or via a visible owning parent (project → task → subtask).
 * No read on the entity hides the record even when scope is «all» — that
 * scope must not open children through a catalog the role cannot read.
 */
export async function canViewRecordForDataScope(
  role: Role | null | undefined,
  entity: Entity,
  record: EntityRecord,
  options: RecordDataScopeOptions,
): Promise<boolean> {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  if (!canEntity(role, entity.id, "read")) return false;
  if (await matchesRecordDataScopeDirect(role, entity, record, options)) {
    return true;
  }

  const visiting = options.parentVisit ?? new Set<string>();
  const visitKey = `${entity.id}:${record.id}`;
  const scope = entityScope(role, entity.id);

  // «По полям» is an explicit allow-list — do not open «Разбор ТКП» via
  // department-calc / lead hops (that bypass made another GIP’s TKP visible
  // whenever «Расчёты отделов» were readable under a wider child scope).
  // Department head / chief / manager hops stay for «own» / «department».
  if (
    isTkpAnalysisEntity(entity) &&
    scope !== "filter" &&
    !visiting.has(visitKey)
  ) {
    if (options.tkpIdsViaDeptCalc?.has(record.id)) return true;
    visiting.add(visitKey);
    const viaDeptCalc = await tkpRecordVisibleViaDeptCalculationScope({
      tkpEntity: entity,
      tkpRecord: record,
      entities: options.entities,
      isDeptCalcInScope: async (deptCalcEntity, child) => {
        if (!canEntity(role, deptCalcEntity.id, "read")) return false;
        return matchesRecordDataScopeDirect(role, deptCalcEntity, child, {
          ...options,
          parentVisit: visiting,
        });
      },
    });
    if (viaDeptCalc) return true;

    const viewerIds = [options.currentUserRecordId, options.authUserId].filter(
      (id): id is string => Boolean(id?.trim()),
    );
    for (const userId of viewerIds) {
      if (
        await isTkpLeadChiefUser({
          hostEntity: entity,
          hostValues: record.values,
          entities: options.entities,
          userId,
        })
      ) {
        return true;
      }
      if (
        await isTkpLeadManagerUser({
          hostEntity: entity,
          hostValues: record.values,
          entities: options.entities,
          userId,
        })
      ) {
        return true;
      }
    }
  }

  if (
    await relatedLeadVisibleViaParent(role, entity, record, {
      ...options,
      parentVisit: visiting,
    })
  ) {
    return true;
  }

  return recordMatchesParentVisibility(
    entity,
    record,
    options.entities,
    (parentEntity, parentRecord) =>
      canViewRecordForDataScope(role, parentEntity, parentRecord, {
        ...options,
        parentVisit: visiting,
      }),
    0,
    visiting,
  );
}

function relatedLeadParentId(
  entity: Entity,
  record: EntityRecord,
): string | null {
  const label = `${entity.name} ${entity.namePlural}`
    .trim()
    .toLocaleLowerCase("ru");
  if (!label.includes("лид")) return null;
  const field = entity.fields.find(
    (item) =>
      item.type === "relation" &&
      item.name.trim().toLocaleLowerCase("ru") === "основной лид",
  );
  if (!field) return null;
  return parseEntityRelationIds(record.values[field.id])[0] ?? null;
}

/** Связанный лид открывается с карточки основного, даже при ограничении по юрлицу. */
async function relatedLeadVisibleViaParent(
  role: Role | null | undefined,
  entity: Entity,
  record: EntityRecord,
  options: Pick<
    RecordDataScopeOptions,
    | "entities"
    | "authUserId"
    | "currentUserRecordId"
    | "valueContext"
    | "parentVisit"
  >,
): Promise<boolean> {
  const parentId = relatedLeadParentId(entity, record);
  if (!parentId || parentId === record.id) return false;
  const visitKey = `${entity.id}:${record.id}`;
  const visiting = options.parentVisit ?? new Set<string>();
  if (visiting.has(visitKey)) return false;
  visiting.add(visitKey);
  const parent = await getEntityRecordById(entity, parentId);
  if (!parent) return false;
  const parentVisible = await canViewRecordForDataScope(role, entity, parent, {
    ...options,
    parentVisit: visiting,
  });
  if (!parentVisible) return false;
  return canViewRecordForLegalEntities(role, entity, parent, options.entities);
}

export function canField(
  role: Role | null | undefined,
  entityId: string,
  fieldId: string,
  mode: FieldAccessMode,
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  const access = getEntityAccess(role.permissions, entityId);
  if (!access) return false;
  // Create forms write values via "edit" checks — allow when the role may
  // create even without update (create-only access).
  if (mode === "edit" && !access.update && !access.create) return false;
  if (mode === "view" && !access.read) return false;
  if (access.fields === "*") return true;
  const peers = Object.values(access.fields);
  const field = access.fields[fieldId];
  if (field) {
    if (!field.view) return false;
    return mode === "edit" ? field.edit : true;
  }
  // Create-only roles with a stale matrix (no field grants edit) — treat
  // missing ids like «Все поля» so create dialogs are not empty.
  // Never apply this when `update` is on: that would reopen view-only fields
  // (статус, юрлицо, …) for roles that explicitly denied every edit flag.
  if (
    mode === "edit" &&
    access.create &&
    !access.update &&
    peers.length > 0 &&
    !peers.some((item) => item.edit)
  ) {
    return true;
  }
  // Explicit matrix: missing id = deny (same as RoleEditor defaults).
  // New fields are backfilled on save as `{ view: true, edit: true }`.
  return false;
}

/**
 * Access to an entity tab (files folders, notes, …).
 * Legacy roles without `tabs` / `tabs: "*"` keep full tab access.
 * Explicit tab matrix: missing id = deny (safe for salary / tariff tabs).
 */
export function canTab(
  role: Role | null | undefined,
  entityId: string,
  tabId: string,
  mode: FieldAccessMode,
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  const access = getEntityAccess(role.permissions, entityId);
  if (!access) return false;
  if (mode === "edit" && !access.update && !access.create) return false;
  if (mode === "view" && !access.read) return false;
  const tabs = access.tabs;
  if (tabs == null || tabs === "*") return true;
  const tab = tabs[tabId];
  // Explicit matrix: unknown configurable tab stays hidden until granted.
  if (!tab) return false;
  return mode === "edit" ? tab.edit : tab.view;
}

export function canSettingsTab(
  role: Role | null | undefined,
  tab: SettingsTabId,
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  if (isFounderRole(role) && isFounderBlockedSettingsTab(tab)) return false;
  const tabs = role.permissions.settingsTabs;
  if (tabs === "*") return true;
  return tabs.includes(tab);
}

export function canAccessSettings(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  const allowed = allowedSettingsTabs(role);
  return allowed === "*" || allowed.length > 0;
}

export function canInviteUsers(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canInviteUsers;
}

/** Excel export of Users: role flag plus read access to that entity. */
export function canExportUsers(
  role: Role | null | undefined,
  usersEntityId: string,
): boolean {
  if (!role || !usersEntityId) return false;
  if (!canEntity(role, usersEntityId, "read")) return false;
  // Full entity access grants export the same way it grants the rest.
  if (role.permissions.entities === "*") return true;
  return role.permissions.canExportUsers === true;
}

export function canAccessHistory(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessHistory;
}

/** Уровень ДДС роли; null — полный доступ (сисадмин или права без ограничений
 *  по сущностям), уровневые ограничения не применяются. Роль без явного уровня
 *  ограничена уровнем 1. */
export function ddsLevel(role: Role | null | undefined): DdsLevel | null {
  if (!role) return null;
  if (isAdminRole(role) || role.permissions.entities === "*") return null;
  const level = role.permissions.ddsLevel;
  return isDdsLevel(level) ? level : 1;
}

export function canAccessAutomationTasks(
  role: Role | null | undefined,
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessAutomationTasks;
}

export function canDeleteAutomationTasks(
  role: Role | null | undefined,
): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  if (!role.permissions.canAccessAutomationTasks) return false;
  return role.permissions.canDeleteAutomationTasks === true;
}

/** Visibility scope for automation tasks list / task page. */
export function automationTasksScope(role: Role | null | undefined): DataScope {
  if (!role || isAdminRole(role)) return "all";
  // Source of truth: Role Editor → «Задания автоматизации» scope.
  return role.permissions.automationTasksScope ?? "all";
}

/**
 * Auth id + Users record id for «Только свои» task fetches.
 * Empty when neither identity is known yet.
 */
export function viewerAutomationAssigneeUserIds(options: {
  authUserId: string | null | undefined;
  userRecordId: string | null | undefined;
}): string[] {
  return [options.authUserId ?? null, options.userRecordId ?? null].filter(
    (id): id is string => Boolean(id?.trim()),
  );
}

export function automationTasksScopeFilter(
  role: Role | null | undefined,
): { entityId: string; conditions: EntityCondition[] } | null {
  if (!role || isAdminRole(role)) return null;
  if (role.permissions.automationTasksScope !== "filter") return null;
  const entityId = role.permissions.automationTasksScopeEntityId?.trim() ?? "";
  if (!entityId) return null;
  return {
    entityId,
    conditions: role.permissions.automationTasksScopeFilter ?? [],
  };
}

type AutomationTaskVisibilityTarget = {
  assigneeUserId: string | null;
  entityId: string;
  recordId: string;
};

async function taskAssigneeInViewerDepartment(
  assigneeUserId: string | null,
  options: {
    authUserId: string | null;
    userRecordId: string | null;
    entities: Entity[];
  },
): Promise<boolean> {
  if (!assigneeUserId) return false;
  if (options.authUserId != null && assigneeUserId === options.authUserId) {
    return true;
  }
  if (options.userRecordId != null && assigneeUserId === options.userRecordId) {
    return true;
  }

  const departmentsEntity = findDepartmentsEntity(options.entities);
  const usersEntity = getSystemUsersEntity(options.entities);
  if (!departmentsEntity || !usersEntity) return false;

  const viewerDepartmentIds = new Set(
    collectViewerDepartmentIds(options.entities, {
      authUserId: options.authUserId,
      currentUserRecordId: options.userRecordId,
    }),
  );
  if (viewerDepartmentIds.size === 0) return false;

  const assignee =
    (await getEntityRecordById(usersEntity, assigneeUserId)) ??
    findSystemUserByAuthId(options.entities, assigneeUserId);
  if (!assignee) return false;

  return collectUserDepartmentIds(
    assignee,
    usersEntity,
    departmentsEntity,
    options.entities,
  ).some((id) => viewerDepartmentIds.has(id));
}

export async function taskMatchesAutomationScope(
  role: Role | null | undefined,
  task: AutomationTaskVisibilityTarget,
  options: {
    authUserId: string | null;
    userRecordId: string | null;
    entities: Entity[];
    valueContext: EntityValueContext;
  },
): Promise<boolean> {
  const scope = automationTasksScope(role);
  if (scope === "all") return true;

  if (scope === "own") {
    if (!task.assigneeUserId) return false;
    if (
      options.authUserId != null &&
      task.assigneeUserId === options.authUserId
    ) {
      return true;
    }
    if (
      options.userRecordId != null &&
      task.assigneeUserId === options.userRecordId
    ) {
      return true;
    }
    return false;
  }

  if (scope === "department") {
    if (
      await taskAssigneeInViewerDepartment(task.assigneeUserId, {
        authUserId: options.authUserId,
        userRecordId: options.userRecordId,
        entities: options.entities,
      })
    ) {
      return true;
    }
    const entity = options.entities.find((item) => item.id === task.entityId);
    const record = await getEntityRecordById(entity, task.recordId);
    if (!entity || !record) return false;
    const viewerDepartmentIds = collectViewerDepartmentIds(options.entities, {
      authUserId: options.authUserId,
      currentUserRecordId: options.userRecordId,
    });
    return recordMatchesDepartmentScope(
      entity,
      record,
      viewerDepartmentIds,
      findDepartmentsEntity(options.entities),
      options.entities,
      {
        authUserId: options.authUserId,
        currentUserRecordId: options.userRecordId,
        valueContext: options.valueContext,
      },
    );
  }

  const filter = automationTasksScopeFilter(role);
  if (!filter) return false;
  if (task.entityId !== filter.entityId) return false;
  if (filter.conditions.length === 0) return false;
  const entity = options.entities.find((item) => item.id === filter.entityId);
  if (!entity) return false;
  const record = await getEntityRecordById(entity, task.recordId);
  if (!record) return false;
  return matchesEntityConditions(
    options.valueContext,
    entity,
    record,
    filter.conditions,
    null,
    {
      missingFieldFails: true,
      authUserId: options.authUserId,
    },
  );
}

/** The signed-in user is the task assignee (auth id or Users record). */
export function viewerIsAutomationTaskAssignee(
  assigneeUserId: string | null,
  options: {
    authUserId: string | null;
    userRecordId: string | null;
  },
): boolean {
  if (!assigneeUserId) return false;
  if (options.authUserId != null && assigneeUserId === options.authUserId) {
    return true;
  }
  return (
    options.userRecordId != null && assigneeUserId === options.userRecordId
  );
}

/** Whether the role may open / see this automation task instance. */
export async function canViewAutomationTask(
  role: Role | null | undefined,
  task: AutomationTaskVisibilityTarget,
  options: {
    authUserId: string | null;
    userRecordId: string | null;
    entities: Entity[];
    valueContext: EntityValueContext;
  },
): Promise<boolean> {
  if (!canAccessAutomationTasks(role)) return false;

  const isAssignee = viewerIsAutomationTaskAssignee(
    task.assigneeUserId,
    options,
  );

  // Assignee always sees their work queue even when the linked record is
  // outside catalog scope (свои лиды, юрлица, …).
  if (isAssignee) return true;

  const taskScope = automationTasksScope(role);
  // «Только свои» still allows opening a task on a record the role can see
  // (entity «Задания автоматизации» tab / deep link). The global inbox and
  // table keep assignee-only rows via `filterAutomationTasksForRole` + query.
  if (taskScope !== "own") {
    if (!(await taskMatchesAutomationScope(role, task, options))) return false;
  }

  const entity = options.entities.find((item) => item.id === task.entityId);
  const record = await getEntityRecordById(entity, task.recordId);
  if (!entity || !record) return false;
  if (
    !(await canViewRecordForDataScope(role, entity, record, {
      entities: options.entities,
      authUserId: options.authUserId,
      currentUserRecordId: options.userRecordId,
      valueContext: options.valueContext,
    }))
  ) {
    return false;
  }
  return canViewRecordForLegalEntities(role, entity, record, options.entities);
}

/**
 * Explicit matrix entry for a tab, including hardcoded card tabs.
 * `null` — the role has not set this tab (caller may keep a legacy default).
 */
export function explicitTabView(
  role: Role | null | undefined,
  entityId: string,
  tabId: string,
): boolean | null {
  return explicitTabFlag(role, entityId, tabId, "view");
}

export function explicitTabEdit(
  role: Role | null | undefined,
  entityId: string,
  tabId: string,
): boolean | null {
  return explicitTabFlag(role, entityId, tabId, "edit");
}

function explicitTabFlag(
  role: Role | null | undefined,
  entityId: string,
  tabId: string,
  mode: FieldAccessMode,
): boolean | null {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  const access = getEntityAccess(role.permissions, entityId);
  if (!access?.read) return false;
  const tabs = access.tabs;
  if (tabs == null || tabs === "*") return null;
  if (!Object.prototype.hasOwnProperty.call(tabs, tabId)) return null;
  const tab = tabs[tabId];
  if (!tab?.view) return false;
  return mode === "edit" ? tab.edit : true;
}

/**
 * Own scope resolves lookup chains (протокол → лид → ГИП). Prime bridges once,
 * then re-collect nested hops from loaded rows.
 */
async function withOwnListOptions(
  role: Role | null | undefined,
  entity: Entity,
  records: readonly EntityRecord[],
  options: RecordDataScopeOptions,
): Promise<RecordDataScopeOptions> {
  if (!role || isAdminRole(role)) return options;
  if (entityScope(role, entity.id) !== "own") return options;

  let entities = options.entities;

  const hop1 = collectOwnScopeLinkIds(entity, records, entities);
  if (hop1.length > 0) {
    await primeEntityRecordsByIds(hop1);
  }

  if (entities === getEntityConfig().entities) {
    entities = getEntityConfig().entities;
    const hop2 = collectOwnScopeLinkIds(
      entity,
      records,
      entities,
      (entityId, recordId) =>
        readOwnScopeLinkedRecord(entities, entityId, recordId),
    );
    const extra = hop2.filter((id) => !hop1.includes(id));
    if (extra.length > 0) {
      await primeEntityRecordsByIds(extra);
      entities = getEntityConfig().entities;
    }

    return {
      ...options,
      entities,
      valueContext: getEntityValueContext(
        entities,
        options.currentUserRecordId,
      ),
      resolveMissing: false,
    };
  }

  if (hop1.length > 0) {
    return {
      ...options,
      valueContext: getEntityValueContext(
        entities,
        options.currentUserRecordId,
      ),
      resolveMissing: false,
    };
  }
  return options;
}

/**
 * Department scope reads the responsible user (and similar links) of every
 * row. Load those rows once, then match against memory.
 */
async function withDepartmentListOptions(
  role: Role | null | undefined,
  entity: Entity,
  records: readonly EntityRecord[],
  options: RecordDataScopeOptions,
): Promise<RecordDataScopeOptions> {
  if (!role || isAdminRole(role)) return options;
  if (entityScope(role, entity.id) !== "department") return options;

  let next = options;
  if (options.entities === getEntityConfig().entities) {
    const ids = collectDepartmentScopeLinkIds(
      entity,
      records,
      options.entities,
    );
    if (ids.length > 0) await primeEntityRecordsByIds(ids);
    const entities = getEntityConfig().entities;
    next = {
      ...options,
      entities,
      valueContext:
        entities === options.entities
          ? options.valueContext
          : getEntityValueContext(entities, options.currentUserRecordId),
      resolveMissing: false,
    };
  }

  if (next.viewerDepartmentIds) return next;
  return {
    ...next,
    viewerDepartmentIds: collectViewerDepartmentIds(next.entities, {
      authUserId: next.authUserId,
      currentUserRecordId: next.currentUserRecordId,
    }),
  };
}

/**
 * For «Разбор ТКП» lists: collect parent ids once from in-scope department
 * calculation rows so each TKP does not re-query children.
 */
async function withTkpDeptCalcListOptions(
  role: Role | null | undefined,
  entity: Entity,
  options: RecordDataScopeOptions,
): Promise<RecordDataScopeOptions> {
  if (!role || isAdminRole(role)) return options;
  if (!isTkpAnalysisEntity(entity)) return options;
  if (options.tkpIdsViaDeptCalc) return options;
  if (!canEntity(role, entity.id, "read")) return options;
  // Filter scope ignores dept-calc hops — skip the precompute.
  if (entityScope(role, entity.id) === "filter") return options;

  const viewerDepartmentIds =
    options.viewerDepartmentIds ??
    collectViewerDepartmentIds(options.entities, {
      authUserId: options.authUserId,
      currentUserRecordId: options.currentUserRecordId,
    });
  const base = {
    ...options,
    viewerDepartmentIds,
  };
  const tkpIdsViaDeptCalc = await collectTkpIdsVisibleViaDeptCalculations({
    entities: options.entities,
    isDeptCalcInScope: async (deptCalcEntity, child) => {
      if (!canEntity(role, deptCalcEntity.id, "read")) return false;
      return matchesRecordDataScopeDirect(role, deptCalcEntity, child, base);
    },
  });
  return { ...base, tkpIdsViaDeptCalc };
}

/** Records the role may see (data scope, ownership parent, legal entities). */
export async function filterVisibleEntityRecords(
  role: Role | null | undefined,
  entity: Entity,
  records: readonly EntityRecord[],
  options: RecordDataScopeOptions,
): Promise<EntityRecord[]> {
  const scoped = await withTkpDeptCalcListOptions(
    role,
    entity,
    await withDepartmentListOptions(
      role,
      entity,
      records,
      await withOwnListOptions(role, entity, records, options),
    ),
  );
  const visible = await Promise.all(
    records.map(async (record) => {
      if (!(await canViewRecordForDataScope(role, entity, record, scoped))) {
        return false;
      }
      return canViewRecordForLegalEntitiesAllowingOwn(role, entity, record, {
        entities: scoped.entities,
        authUserId: scoped.authUserId,
        currentUserRecordId: scoped.currentUserRecordId,
        valueContext: scoped.valueContext,
      });
    }),
  );
  return records.filter((_, index) => visible[index]);
}

export async function filterAutomationTasksForRole<
  T extends AutomationTaskVisibilityTarget,
>(
  role: Role | null | undefined,
  tasks: T[],
  options: {
    authUserId: string | null;
    userRecordId: string | null;
    entities: Entity[];
    valueContext: EntityValueContext;
  },
): Promise<T[]> {
  if (!canAccessAutomationTasks(role)) return [];
  // Global inbox / table: «Только свои» is assignee-only and must not expand
  // to every process step on visible records.
  if (automationTasksScope(role) === "own") {
    return tasks.filter((task) =>
      viewerIsAutomationTaskAssignee(task.assigneeUserId, options),
    );
  }
  const visible = await Promise.all(
    tasks.map((task) => canViewAutomationTask(role, task, options)),
  );
  return tasks.filter((_, index) => visible[index]);
}

export function canAccessNotifications(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessNotifications;
}

export function canAccessMessenger(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessMessenger;
}

export function canAccessMail(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessMail;
}

export function canAccessNewsFeed(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canAccessNewsFeed;
}

export function canCreateNewsPosts(role: Role | null | undefined): boolean {
  if (!role) return false;
  if (isAdminRole(role)) return true;
  return role.permissions.canCreateNewsPosts;
}

/**
 * Separate switch for a built-in page (лента, история, настройки, …).
 * `null` — the menu item has no switch of its own.
 */
export function systemMenuItemAllowed(
  role: Role | null | undefined,
  menuItemId: string,
): boolean | null {
  if (!role) return null;
  switch (menuItemId) {
    case SETTINGS_ITEM_ID:
      return canAccessSettings(role);
    case HISTORY_ITEM_ID:
      return canAccessHistory(role);
    case AUTOMATION_TASKS_ITEM_ID:
      return canAccessAutomationTasks(role);
    case NOTIFICATIONS_ITEM_ID:
      return canAccessNotifications(role);
    case CHATS_ITEM_ID:
      return canAccessMessenger(role);
    case MAIL_ITEM_ID:
      return canAccessMail(role);
    case FEED_ITEM_ID:
      return canAccessNewsFeed(role);
    default:
      return null;
  }
}

/** Whether a sidebar / app menu item id is visible for the role. */
export function canMenuItem(
  role: Role | null | undefined,
  menuItemId: string,
  entityIdForItem?: string | null,
): boolean {
  if (!role) return false;

  // Administrator always sees the configured menu. A stored checklist is a
  // snapshot: new entities appear in Settings → Menu, but never join that
  // list, so the sidebar would hide items the admin just placed.
  if (isAdminRole(role)) {
    if (entityIdForItem) {
      return canEntity(role, entityIdForItem, "read");
    }
    return true;
  }

  // The menu checklist is the visibility switch for every item, including
  // built-in pages. Their extra switches (лента, история, …) stay an
  // additional off-gate and no longer keep a removed item on screen.
  const allowed = role.permissions.menuItemIds;
  if (allowed !== "*" && !allowed.includes(menuItemId)) return false;
  if (systemMenuItemAllowed(role, menuItemId) === false) return false;

  if (entityIdForItem) {
    return canEntity(role, entityIdForItem, "read");
  }

  return true;
}

/**
 * Sidebar visibility for one menu item.
 * Internal entities stay in the stored menu so their children keep a parent,
 * but they are not pages. Items the role cannot open are hidden too.
 * `filterVisibleMenuEntries` promotes children of a hidden item.
 */
export function isMenuItemHidden(
  role: Role | null | undefined,
  itemId: string,
  internalEntityIds: ReadonlySet<string>,
): boolean {
  if (isEntityLinkedMenuItem(itemId) && internalEntityIds.has(itemId)) {
    return true;
  }
  const entityId = isEntityLinkedMenuItem(itemId) ? itemId : null;
  return !canMenuItem(role, itemId, entityId);
}

export function allowedSettingsTabs(
  role: Role | null | undefined,
): SettingsTabId[] | "*" {
  if (!role) return [];
  if (isAdminRole(role)) return "*";
  const tabs = role.permissions.settingsTabs;
  if (!isFounderRole(role)) return tabs;
  const list = tabs === "*" ? SETTINGS_TAB_IDS : tabs;
  return list.filter((tab) => !isFounderBlockedSettingsTab(tab));
}

/** Sidebar without folders for this role («Без папок» in role settings). */
export function roleMenuFlat(role: Role | null | undefined): boolean {
  if (!role) return false;
  return role.permissions.menuFlat === true;
}
