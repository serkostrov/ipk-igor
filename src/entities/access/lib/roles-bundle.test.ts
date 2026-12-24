/**
 * Roles export/import bundle: cross-stand ID remapping, validation, diff, and system role protection.
 * Run: npx --yes vite-node src/entities/access/lib/roles-bundle.test.ts
 */
import { SYSTEM_USERS_ENTITY_ID, type Entity } from "@/entities/entity";
import type { MenuEntry } from "@/entities/menu";
import { normalizeRole } from "./parse-roles-config";
import { ROLE_ADMIN_ID, type Role, type RolePermissions } from "../model/types";
import {
  ROLES_BUNDLE_KIND,
  ROLES_BUNDLE_VERSION,
  exportRolesBundle,
  parseRolesBundle,
  planRolesImport,
} from "./roles-bundle";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeStand(prefix: "test" | "prod"): {
  entities: Entity[];
  menuEntries: MenuEntry[];
} {
  const usersEntity = {
    id: SYSTEM_USERS_ENTITY_ID,
    name: "Сотрудник",
    namePlural: "Сотрудники",
    systemKey: "users",
    fields: [
      { id: `${prefix}-u-name`, name: "ФИО", type: "text", locked: true },
      {
        id: `${prefix}-u-dept`,
        name: "Отдел",
        type: "list",
        listOptions: [
          { id: `${prefix}-dept-sales`, name: "Продажи" },
          { id: `${prefix}-dept-ops`, name: "Операции" },
        ],
      },
    ],
    tabs: [{ id: "overview", name: "Основное", kind: "overview" }],
    records: [],
  } as unknown as Entity;

  const dealEntity = {
    id: `${prefix}-ent-deal`,
    name: "Сделка",
    namePlural: "Сделки",
    fields: [
      { id: `${prefix}-d-title`, name: "Название", type: "text", locked: true },
      {
        id: `${prefix}-d-status`,
        name: "Статус",
        type: "list",
        listOptions: [
          { id: `${prefix}-st-open`, name: "В работе" },
          { id: `${prefix}-st-won`, name: "Закрыта" },
        ],
      },
      {
        id: `${prefix}-d-owner`,
        name: "Ответственный",
        type: "relation",
        relationEntityId: SYSTEM_USERS_ENTITY_ID,
      },
      {
        id: `${prefix}-d-dept`,
        name: "Отдел сделки",
        type: "list",
        listOptions: [{ id: `${prefix}-ddept-sales`, name: "Продажи" }],
      },
      { id: `${prefix}-d-amount`, name: "Сумма", type: "number" },
    ],
    tabs: [
      { id: "overview", name: "Основное", kind: "overview" },
      {
        id: `${prefix}-tab-files`,
        name: "Документы",
        kind: "files",
        defaultFolders: [],
      },
    ],
    records: [],
  } as unknown as Entity;

  const menuEntries: MenuEntry[] = [
    { type: "item", id: "sys-home", label: "Главная", icon: "home" },
    { type: "item", id: dealEntity.id, label: "Сделки", icon: "briefcase" },
    {
      type: "item",
      id: `${prefix}-custom-reports`,
      label: "Аналитика продаж",
      icon: "chart",
    },
  ];

  return { entities: [usersEntity, dealEntity], menuEntries };
}

function makeBasePermissions(
  overrides: Partial<RolePermissions> = {},
): RolePermissions {
  return {
    menuItemIds: ["sys-home"],
    menuFlat: false,
    settingsTabs: [],
    canInviteUsers: false,
    canExportUsers: false,
    canAccessHistory: false,
    canAccessAutomationTasks: true,
    canDeleteAutomationTasks: false,
    automationTasksScope: "own",
    canAccessNotifications: true,
    canAccessMessenger: true,
    canAccessMail: true,
    canAccessNewsFeed: true,
    canCreateNewsPosts: false,
    legalEntityIds: [],
    entities: [],
    ...overrides,
  };
}

function makeAdminRole(): Role {
  return normalizeRole({
    id: ROLE_ADMIN_ID,
    name: "Администратор",
    description: "Полный доступ",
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
  });
}

// 1) Cross-stand export + name-fallback mapping (entity, fields, tabs, list options, user fields, roles, menu items)
{
  const testStand = makeStand("test");
  const prodStand = makeStand("prod");

  const testLeadRole = normalizeRole({
    id: "role-test-lead",
    name: "Руководитель отдела",
    description: "Руководитель",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["sys-home", "test-ent-deal", "test-custom-reports"],
      entities: [
        {
          entityId: "test-ent-deal",
          create: true,
          read: true,
          update: true,
          delete: false,
          scope: "filter",
          fields: {
            "test-d-title": { view: true, edit: true },
            "test-d-amount": { view: true, edit: false },
            "test-d-status": { view: true, edit: true },
          },
          tabs: {
            overview: { view: true, edit: true },
            "test-tab-files": { view: true, edit: false },
          },
          scopeFilter: [
            {
              id: "c1",
              fieldId: "test-d-status",
              operator: "in",
              values: ["test-st-open"],
            },
            {
              id: "c2",
              fieldId: "test-d-dept",
              operator: "equalsCurrentUserField",
              value: "test-u-dept",
            },
            {
              id: "c3",
              fieldId: "test-d-owner",
              operator: "equalsRecordField",
              value: "test-d-owner",
            },
            {
              id: "c4",
              fieldId: "test-d-owner",
              operator: "userRoleIn",
              values: ["role-test-lead"],
            },
          ],
        },
      ],
      automationTasksScope: "filter",
      automationTasksScopeEntityId: "test-ent-deal",
      automationTasksScopeFilter: [
        {
          id: "ac1",
          fieldId: "test-d-status",
          operator: "in",
          values: ["test-st-open"],
        },
      ],
      legalEntityIds: [],
    }),
  });

  const prodExistingLead = normalizeRole({
    id: "role-prod-lead",
    name: "Руководитель отдела",
    description: "Старая версия",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["sys-home"],
      entities: [],
      legalEntityIds: [],
    }),
  });

  const bundle = exportRolesBundle({
    roles: [makeAdminRole(), testLeadRole],
    roleIds: [testLeadRole.id],
    entities: testStand.entities,
    menuEntries: testStand.menuEntries,
  });

  assert(bundle.kind === ROLES_BUNDLE_KIND, "bundle kind");
  assert(bundle.version === ROLES_BUNDLE_VERSION, "bundle version");
  assert(bundle.roles.length === 1, "exported 1 role");

  const parsed = parseRolesBundle(JSON.stringify(bundle));
  assert(
    parsed.ok,
    `parseRolesBundle failed: ${parsed.ok ? "" : parsed.error}`,
  );

  const plan = planRolesImport({
    bundle: parsed.bundle,
    existingRoles: [makeAdminRole(), prodExistingLead],
    entities: prodStand.entities,
    menuEntries: prodStand.menuEntries,
  });

  assert(
    plan.totalErrors === 0,
    `unexpected errors: ${JSON.stringify(plan.roles[0]?.issues)}`,
  );
  assert(
    plan.totalWarnings === 0,
    `unexpected warnings: ${JSON.stringify(plan.roles[0]?.issues)}`,
  );
  assert(plan.roles.length === 1, "planned 1 role");
  const item = plan.roles[0]!;
  assert(item.kind === "update", `expected update, got ${item.kind}`);
  assert(
    item.targetRoleId === "role-prod-lead",
    `expected targetRoleId role-prod-lead, got ${item.targetRoleId}`,
  );
  assert(item.remappedByNameCount > 0, "expected remappedByNameCount > 0");

  const perms = item.role.permissions;
  assert(Array.isArray(perms.menuItemIds), "menuItemIds array");
  assert(perms.menuItemIds.includes("sys-home"), "sys-home kept");
  assert(
    perms.menuItemIds.includes("prod-ent-deal"),
    "entity menu item remapped to prod-ent-deal",
  );
  assert(
    perms.menuItemIds.includes("prod-custom-reports"),
    "custom menu item remapped by label",
  );

  assert(
    Array.isArray(perms.entities) && perms.entities.length === 1,
    "1 entity access",
  );
  const dealAccess = perms.entities[0]!;
  assert(dealAccess.entityId === "prod-ent-deal", "entityId remapped");
  assert(
    dealAccess.fields !== "*" &&
      dealAccess.fields["prod-d-title"]?.edit === true &&
      dealAccess.fields["prod-d-title"]?.view === true,
    "title field remapped",
  );
  assert(
    dealAccess.fields["prod-d-amount"]?.view === true &&
      dealAccess.fields["prod-d-amount"]?.edit === false,
    "amount field remapped",
  );
  assert(
    dealAccess.tabs !== undefined &&
      dealAccess.tabs !== "*" &&
      dealAccess.tabs["prod-tab-files"]?.view === true &&
      dealAccess.tabs["prod-tab-files"]?.edit === false,
    "tab remapped",
  );

  const sf = dealAccess.scopeFilter ?? [];
  assert(
    sf.length === 4,
    `expected 4 scopeFilter conditions, got ${sf.length}`,
  );
  assert(
    sf[0]?.fieldId === "prod-d-status" && sf[0]?.values?.[0] === "prod-st-open",
    "list option remapped",
  );
  assert(
    sf[1]?.fieldId === "prod-d-dept" && sf[1]?.value === "prod-u-dept",
    "equalsCurrentUserField remapped",
  );
  assert(
    sf[2]?.fieldId === "prod-d-owner" && sf[2]?.value === "prod-d-owner",
    "equalsRecordField remapped",
  );
  assert(
    sf[3]?.fieldId === "prod-d-owner" &&
      sf[3]?.operator === "userRoleIn" &&
      sf[3]?.values?.[0] === "role-prod-lead",
    "userRoleIn remapped to target role id",
  );

  assert(
    perms.automationTasksScopeEntityId === "prod-ent-deal",
    "automationTasksScopeEntityId remapped",
  );
  assert(
    perms.automationTasksScopeFilter?.[0]?.fieldId === "prod-d-status" &&
      perms.automationTasksScopeFilter?.[0]?.values?.[0] === "prod-st-open",
    "automationTasksScopeFilter remapped",
  );

  // Round-trip: importing the remapped result back into prodStand yields unchanged with 0 issues
  const roundTripPlan = planRolesImport({
    bundle: parsed.bundle,
    existingRoles: [makeAdminRole(), item.role],
    entities: prodStand.entities,
    menuEntries: prodStand.menuEntries,
  });
  assert(
    roundTripPlan.roles[0]?.kind === "unchanged",
    `expected unchanged on round-trip, got ${roundTripPlan.roles[0]?.kind}`,
  );
  assert(
    roundTripPlan.totalErrors === 0 && roundTripPlan.totalWarnings === 0,
    "0 issues on round-trip",
  );
}

// 2) Canonical key-order equality (different key order in fields/tabs must still be unchanged)
{
  const stand = makeStand("prod");
  const existing = normalizeRole({
    id: "role-canon",
    name: "Менеджер",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["sys-home"],
      entities: [
        {
          entityId: "prod-ent-deal",
          create: false,
          read: true,
          update: true,
          delete: false,
          scope: "all",
          fields: {
            "prod-d-title": { view: true, edit: true },
            "prod-d-amount": { view: true, edit: false },
          },
          tabs: {
            overview: { view: true, edit: true },
            "prod-tab-files": { view: true, edit: false },
          },
        },
      ],
      legalEntityIds: [],
    }),
  });

  const reordered = normalizeRole({
    ...existing,
    permissions: {
      ...existing.permissions,
      entities: [
        {
          entityId: "prod-ent-deal",
          create: false,
          read: true,
          update: true,
          delete: false,
          scope: "all",
          fields: {
            "prod-d-amount": { view: true, edit: false },
            "prod-d-title": { view: true, edit: true },
          },
          tabs: {
            "prod-tab-files": { view: true, edit: false },
            overview: { view: true, edit: true },
          },
        },
      ],
    },
  });

  const bundle = exportRolesBundle({
    roles: [reordered],
    roleIds: [reordered.id],
    entities: stand.entities,
    menuEntries: stand.menuEntries,
  });
  const plan = planRolesImport({
    bundle,
    existingRoles: [existing],
    entities: stand.entities,
    menuEntries: stand.menuEntries,
  });
  assert(
    plan.roles[0]?.kind === "unchanged",
    `expected unchanged despite key order, got ${plan.roles[0]?.kind}`,
  );
}

// 3) Replace mode protects Admin / system roles and reports non-system removals; legalEntityIds emits warning
{
  const stand = makeStand("prod");
  const admin = makeAdminRole();
  const customA = normalizeRole({
    id: "role-a",
    name: "Роль А",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["sys-home"],
      entities: [],
      legalEntityIds: ["le-1", "le-2"],
    }),
  });
  const customB = normalizeRole({
    id: "role-b",
    name: "Роль Б",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["sys-home"],
      entities: [],
      legalEntityIds: [],
    }),
  });

  const bundle = exportRolesBundle({
    roles: [customA],
    roleIds: [customA.id],
    entities: stand.entities,
    menuEntries: stand.menuEntries,
  });

  const plan = planRolesImport({
    bundle,
    existingRoles: [admin, customA, customB],
    entities: stand.entities,
    menuEntries: stand.menuEntries,
  });

  assert(
    plan.removedRoles.length === 1 && plan.removedRoles[0]?.id === "role-b",
    "only customB should be in removedRoles, never admin",
  );
  assert(
    plan.totalWarnings === 1,
    `expected 1 warning for legalEntityIds, got ${plan.totalWarnings}`,
  );
}

// 4) Invalid JSON / wrong kind / wrong version / empty roles rejected cleanly
{
  assert(!parseRolesBundle("").ok, "empty string rejected");
  assert(!parseRolesBundle("{bad json").ok, "bad json rejected");
  assert(
    !parseRolesBundle(JSON.stringify({ kind: "other", version: 1, roles: [] }))
      .ok,
    "wrong kind rejected",
  );
  assert(
    !parseRolesBundle(
      JSON.stringify({ kind: ROLES_BUNDLE_KIND, version: 99, roles: [] }),
    ).ok,
    "wrong version rejected",
  );
  assert(
    !parseRolesBundle(
      JSON.stringify({
        kind: ROLES_BUNDLE_KIND,
        version: ROLES_BUNDLE_VERSION,
        roles: [],
      }),
    ).ok,
    "empty roles rejected",
  );
}

console.log("roles-bundle.test.ts: ALL PASSED");
