import type { EntityCondition } from "@/entities/entity";

/** Record visibility for a role on an entity. */
export type DataScope = "all" | "own" | "department" | "filter";

export type FieldAccess = {
  view: boolean;
  edit: boolean;
};

export type EntityAccess = {
  entityId: string;
  create: boolean;
  read: boolean;
  update: boolean;
  delete: boolean;
  scope: DataScope;
  /**
   * Legacy: раньше ограничивал поля для `scope === "own"`.
   * Сейчас игнорируется — всегда учитываются все user-поля сущности.
   * Оставлено для совместимости со старыми ролями в `app_documents`.
   */
  ownFieldIds?: string[];
  /**
   * When `scope === "filter"`: record must match all conditions
   * (same model as entity field filters / relation filters).
   */
  scopeFilter?: EntityCondition[];
  /** `"*"` — все поля; объект — явная матрица (нет ключа = запрет). */
  fields: Record<string, FieldAccess> | "*";
  /**
   * Access to entity tabs (files folders, notes, …).
   * `"*"` — все вкладки; объект — явная матрица (нет ключа = запрет).
   * `undefined` — как `"*"` (совместимость со старыми ролями).
   */
  tabs?: Record<string, FieldAccess> | "*";
};

export const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  all: "Все записи",
  own: "Только свои",
  department: "Своего отдела",
  filter: "По полям",
};

export const DATA_SCOPE_DESCRIPTIONS: Record<DataScope, string> = {
  all: "Все записи сущности",
  own: "Записи, где вы указаны в любом поле-связи с пользователем (ГИП, менеджер, исполнитель и т.п.), плюс созданные вами. Карточка «Пользователи» сама по себе не открывает чужие сущности",
  department:
    "Записи своего отдела по явной привязке или подстановке отдела. Без связи с отделом записи скрыты",
  filter: "Только записи, у которых поля совпадают с условиями",
};

/** Labels for automation-task visibility (not entity catalog scope). */
export const AUTOMATION_TASKS_SCOPE_LABELS: Record<DataScope, string> = {
  all: "Все задания",
  own: "Только свои (исполнитель)",
  department: "Своего отдела",
  filter: "По полям записи",
};

export function isDataScope(value: string): value is DataScope {
  return (
    value === "all" ||
    value === "own" ||
    value === "department" ||
    value === "filter"
  );
}

/**
 * Уровень роли в журнале операций ДДС: роль видит операции своего уровня и
 * ниже. Замены операции (разбивка, исправление) подменяют её только для тех,
 * чей уровень не ниже уровня замены.
 */
export type DdsLevel = 1 | 2 | 3;

/** Уровни ДДС от низшего к высшему. */
export const DDS_LEVELS: readonly DdsLevel[] = [1, 2, 3];

/** Как уровень называется в интерфейсе — в редакторе роли и в настройках ДДС. */
export const DDS_LEVEL_LABELS: Record<DdsLevel, string> = {
  1: "1 — низший",
  2: "2 — средний",
  3: "3 — высший",
};

export function isDdsLevel(value: unknown): value is DdsLevel {
  return DDS_LEVELS.some((level) => level === value);
}

export type SettingsTabId =
  | "menu"
  | "entities"
  | "automations"
  | "notifications"
  | "roles"
  | "timesheet"
  | "schedule"
  | "finance"
  | "payment-calendar"
  | "related-leads"
  | "calendar"
  | "payroll";

export type RolePermissions = {
  menuItemIds: string[] | "*";
  /**
   * When true, sidebar shows a flat list of menu items (no folders).
   * Matches the «Без папок» option in role settings.
   */
  menuFlat: boolean;
  settingsTabs: SettingsTabId[] | "*";
  canInviteUsers: boolean;
  /**
   * Excel export of the Users directory.
   * Default false. Full entity access (`entities: "*"`) grants it.
   */
  canExportUsers: boolean;
  canAccessHistory: boolean;
  canAccessAutomationTasks: boolean;
  /** Delete automation task instances from the tasks list / page. */
  canDeleteAutomationTasks: boolean;
  /**
   * Which automation tasks the role sees in the global list / inbox.
   * Entity card «Задания автоматизации» shows all tasks on that record
   * when the role has the tab. Opening a task also allows a linked record
   * the role can view (even for `own`).
   * `own` — list: assigned to the current user;
   * `department` — assignee or linked record in the viewer’s department;
   * `filter` — linked record matches `automationTasksScopeFilter`
   * on `automationTasksScopeEntityId`.
   */
  automationTasksScope: DataScope;
  /** Entity for `automationTasksScope === "filter"`. */
  automationTasksScopeEntityId?: string;
  /** Record conditions when `automationTasksScope === "filter"`. */
  automationTasksScopeFilter?: EntityCondition[];
  canAccessNotifications: boolean;
  /** Internal messenger («Чаты»). Default true for all roles. */
  canAccessMessenger: boolean;
  /** Personal mail («Почта»). Default true for all roles. */
  canAccessMail: boolean;
  /** System page «Лента». Default true for all roles. */
  canAccessNewsFeed: boolean;
  /** Create / publish posts in «Лента». Default false (admin true). */
  canCreateNewsPosts: boolean;
  /**
   * «Вижу только» выбранные юрлица (multi-select).
   * Empty — без ограничения по юрлицу.
   * Non-empty — записи уже связанные с Юрлицами видны только при пересечении
   * с этим списком; без юрлица (черновики) остаются видимы. Новые юрлица
   * появляются в пикере роли.
   */
  legalEntityIds: string[];
  /** Уровень ДДС роли; нет — роль не участвует в уровнях и видит всё. */
  ddsLevel?: DdsLevel | null;
  entities: EntityAccess[] | "*";
};

export type Role = {
  id: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: RolePermissions;
};

export type RolesConfig = {
  roles: Role[];
};

export type EntityAction = "create" | "read" | "update" | "delete";

export type FieldAccessMode = "view" | "edit";

export const ROLE_ADMIN_ID = "role-system-admin";
export const ROLE_EMPLOYEE_ID = "role-system-employee";
/** Canonical «Генеральный директор» role id (ЦИПК seed / TKP approval). */
export const ROLE_GENERAL_DIRECTOR_ID = "role-general-director";
/** Canonical «Учредитель» role id (Codex allowlist / production seed). */
export const ROLE_FOUNDER_ID = "role-d7a00690-ba19-4c81-a997-4a473e91e13b";

function normalizeRoleName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** True for the seeded GD role and any role named «генеральн…директор». */
export function isGeneralDirectorRole(
  role: Pick<Role, "id" | "name"> | null | undefined,
): boolean {
  if (!role) return false;
  if (role.id === ROLE_GENERAL_DIRECTOR_ID) return true;
  const name = normalizeRoleName(role.name);
  return name.includes("генеральн") && name.includes("директор");
}

/**
 * True for the seeded founder role and any role named «учредитель».
 * Excludes assistants («ассистент учредителя», «ассистен учредителя»).
 */
export function isFounderRole(
  role: Pick<Role, "id" | "name"> | null | undefined,
): boolean {
  if (!role) return false;
  if (role.id === ROLE_FOUNDER_ID) return true;
  const name = normalizeRoleName(role.name);
  if (!name.includes("учредитель")) return false;
  // «ассистен» covers both «ассистент» and the typo «ассистен».
  if (name.includes("ассистен")) return false;
  return true;
}

export const SETTINGS_TAB_IDS: SettingsTabId[] = [
  "menu",
  "entities",
  "automations",
  "notifications",
  "roles",
  "timesheet",
  "schedule",
  "finance",
  "payment-calendar",
  "related-leads",
  "calendar",
  "payroll",
];

export function isSettingsTabId(value: string): value is SettingsTabId {
  return (SETTINGS_TAB_IDS as string[]).includes(value);
}

export function createAdminRole(): Role {
  return {
    id: ROLE_ADMIN_ID,
    name: "Администратор",
    description: "Полный доступ ко всей системе",
    isSystem: true,
    permissions: {
      menuItemIds: "*",
      menuFlat: false,
      settingsTabs: "*",
      canInviteUsers: true,
      canExportUsers: false,
      canAccessHistory: true,
      canAccessAutomationTasks: true,
      canDeleteAutomationTasks: true,
      automationTasksScope: "all",
      canAccessNotifications: true,
      canAccessMessenger: true,
      canAccessMail: true,
      canAccessNewsFeed: true,
      canCreateNewsPosts: true,
      legalEntityIds: [],
      entities: "*",
    },
  };
}

export function createEmployeeRole(): Role {
  return {
    id: ROLE_EMPLOYEE_ID,
    name: "Сотрудник",
    description: "Доступ к данным без настроек системы",
    isSystem: false,
    permissions: {
      menuItemIds: "*",
      menuFlat: false,
      settingsTabs: [],
      canInviteUsers: false,
      canExportUsers: false,
      canAccessHistory: true,
      canAccessAutomationTasks: true,
      canDeleteAutomationTasks: false,
      automationTasksScope: "own",
      canAccessNotifications: true,
      canAccessMessenger: true,
      canAccessMail: true,
      canAccessNewsFeed: true,
      canCreateNewsPosts: false,
      legalEntityIds: [],
      entities: "*",
    },
  };
}

export function createEmptyEntityAccess(entityId: string): EntityAccess {
  return {
    entityId,
    create: false,
    read: false,
    update: false,
    delete: false,
    scope: "own",
    fields: {},
    tabs: {},
  };
}

export function createFullEntityAccess(entityId: string): EntityAccess {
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

/**
 * Entity CRUD without a field map used to leave `fields: {}`, which made
 * `canField` deny every field — empty create/edit forms (often on «ГИП»).
 * Empty map + any CRUD means «all fields», same as `"*"`.
 * Non-empty map: missing field id = deny in `canField`. Backfill new field
 * ids as `{ view: true, edit: true }` on role edit/save without overwriting
 * explicit denials.
 * No read ⇒ no create/update/delete (visibility is the master switch).
 */
export function normalizeEntityAccess(access: EntityAccess): EntityAccess {
  const next =
    !access.read && (access.create || access.update || access.delete)
      ? {
          ...access,
          create: false,
          update: false,
          delete: false,
        }
      : access;
  if (next.fields === "*") return next;
  const hasFieldEntries = Object.keys(next.fields).length > 0;
  if (hasFieldEntries) return next;
  if (!(next.create || next.read || next.update || next.delete)) {
    return next;
  }
  return { ...next, fields: "*" };
}
