/**
 * Role history diff formatter tests.
 * Run: npx --yes vite-node src/entities/access/lib/role-changes.test.ts
 */
import type { Entity } from "@/entities/entity";
import type { MenuEntry } from "@/entities/menu";
import { normalizeRole } from "./parse-roles-config";
import { describeRoleChanges, parseRoleSnapshot } from "./role-changes";
import type { RolePermissions } from "../model/types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeBasePermissions(
  overrides: Partial<RolePermissions> = {},
): RolePermissions {
  return {
    menuItemIds: ["history", "ent-deal"],
    menuFlat: false,
    settingsTabs: ["roles"],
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
    ddsLevel: null,
    entities: [],
    ...overrides,
  };
}

const entities: Entity[] = [
  {
    id: "ent-deal",
    name: "Сделка",
    namePlural: "Сделки",
    fields: [
      { id: "f-title", name: "Название", type: "text", locked: true },
      { id: "f-amount", name: "Сумма", type: "number" },
      {
        id: "f-status",
        name: "Статус",
        type: "list",
        listOptions: [{ id: "o-new", name: "Новая" }],
      },
    ],
    tabs: [
      { id: "overview", name: "Основное", kind: "overview" },
      { id: "tab-files", name: "Файлы", kind: "files", defaultFolders: [] },
    ],
    records: [],
  } as unknown as Entity,
];

const menuEntries: MenuEntry[] = [
  { type: "item", id: "history", label: "История изменений", icon: "clock" },
  { type: "item", id: "ent-deal", label: "Сделки", icon: "briefcase" },
  { type: "item", id: "feed", label: "Лента", icon: "inbox" },
];

// 1) Identical roles (even with different object key order) -> 0 diffs
{
  const a = normalizeRole({
    id: "r1",
    name: "Менеджер",
    description: "Описание",
    isSystem: false,
    permissions: makeBasePermissions({
      entities: [
        {
          entityId: "ent-deal",
          read: true,
          create: true,
          update: false,
          delete: false,
          scope: "own",
          fields: {
            "f-title": { view: true, edit: true },
            "f-amount": { view: true, edit: false },
          },
          tabs: {
            overview: { view: true, edit: true },
            "tab-files": { view: true, edit: false },
          },
        },
      ],
    }),
  });
  const b = normalizeRole({
    ...a,
    permissions: {
      ...a.permissions,
      entities: [
        {
          entityId: "ent-deal",
          read: true,
          create: true,
          update: false,
          delete: false,
          scope: "own",
          fields: {
            "f-amount": { view: true, edit: false },
            "f-title": { view: true, edit: true },
          },
          tabs: {
            "tab-files": { view: true, edit: false },
            overview: { view: true, edit: true },
          },
        },
      ],
    },
  });

  const diffs = describeRoleChanges(a, b, { entities, menuEntries });
  assert(diffs.length === 0, `expected 0 diffs, got ${JSON.stringify(diffs)}`);
}

// 2) Comprehensive changes across metadata, menu, settings, flags, DDS, legal entities, and entity permissions
{
  const before = normalizeRole({
    id: "r2",
    name: "Менеджер",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["history", "ent-deal"],
      menuFlat: false,
      settingsTabs: ["roles"],
      canInviteUsers: false,
      ddsLevel: null,
      legalEntityIds: [],
      entities: [
        {
          entityId: "ent-deal",
          read: true,
          create: false,
          update: false,
          delete: false,
          scope: "own",
          fields: {
            "f-title": { view: true, edit: false },
            "f-amount": { view: true, edit: false },
          },
          tabs: {
            overview: { view: true, edit: false },
            "tab-files": { view: false, edit: false },
          },
        },
      ],
    }),
  });

  const after = normalizeRole({
    id: "r2",
    name: "Старший менеджер",
    description: "Расширенные права",
    isSystem: false,
    permissions: makeBasePermissions({
      menuItemIds: ["ent-deal", "feed"],
      menuFlat: true,
      settingsTabs: ["roles", "entities"],
      canInviteUsers: true,
      ddsLevel: 2,
      legalEntityIds: ["le-1", "le-2"],
      entities: [
        {
          entityId: "ent-deal",
          read: true,
          create: true,
          update: true,
          delete: false,
          scope: "filter",
          scopeFilter: [
            {
              id: "c1",
              fieldId: "f-status",
              operator: "in",
              values: ["o-new"],
            },
          ],
          fields: {
            "f-title": { view: true, edit: true },
            "f-amount": { view: true, edit: false },
          },
          tabs: {
            overview: { view: true, edit: false },
            "tab-files": { view: true, edit: false },
          },
        },
      ],
    }),
  });

  const snapBefore = parseRoleSnapshot(JSON.parse(JSON.stringify(before)));
  const snapAfter = parseRoleSnapshot(JSON.parse(JSON.stringify(after)));
  assert(snapBefore && snapAfter, "parseRoleSnapshot parsed both snapshots");

  const diffs = describeRoleChanges(snapBefore, snapAfter, {
    entities,
    menuEntries,
    roles: [after],
  });

  const byKey = new Map(diffs.map((d) => [d.key, d]));
  assert(
    byKey.get("name")?.before === "Менеджер" &&
      byKey.get("name")?.after === "Старший менеджер",
    "name diff",
  );
  assert(byKey.get("menu:added")?.after === "Лента", "menu added");
  assert(
    byKey.get("menu:removed")?.before === "История изменений",
    "menu removed",
  );
  assert(byKey.get("menuFlat")?.after === "Без папок", "menuFlat diff");
  assert(
    byKey.get("settingsTabs:added")?.after === "Сущности",
    "settingsTabs added",
  );
  assert(byKey.get("flag:canInviteUsers")?.after === "Да", "flag diff");
  assert(byKey.get("ddsLevel")?.after?.includes("2"), "ddsLevel diff");
  assert(
    byKey.get("legalEntityIds")?.after?.includes("2"),
    "legalEntityIds diff",
  );
  assert(
    byKey.get("ent:ent-deal:crud")?.after ===
      "Просмотр, Создание, Редактирование",
    "crud diff",
  );
  assert(byKey.get("ent:ent-deal:scope")?.after === "По полям", "scope diff");
  assert(
    byKey.get("ent:ent-deal:scopeFilter")?.after?.includes("Новая"),
    "scopeFilter formatted option name",
  );
  assert(
    byKey.get("ent:ent-deal:field:f-title")?.before === "Просмотр" &&
      byKey.get("ent:ent-deal:field:f-title")?.after === "Редактирование",
    "field access diff",
  );
  assert(
    byKey.get("ent:ent-deal:tab:tab-files")?.before === "Скрыто" &&
      byKey.get("ent:ent-deal:tab:tab-files")?.after === "Просмотр",
    "tab access diff",
  );
}

// 3) Invalid snapshot returns null
{
  assert(parseRoleSnapshot(null) === null, "null snapshot");
  assert(parseRoleSnapshot({}) === null, "empty object snapshot");
  assert(parseRoleSnapshot("bad") === null, "string snapshot");
}

// 4) Mail access flag is labeled in history diffs
{
  const before = normalizeRole({
    id: "r-mail",
    name: "Менеджер",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({ canAccessMail: true }),
  });
  const after = normalizeRole({
    id: "r-mail",
    name: "Менеджер",
    description: "",
    isSystem: false,
    permissions: makeBasePermissions({ canAccessMail: false }),
  });
  const diffs = describeRoleChanges(before, after, { entities, menuEntries });
  const mail = diffs.find((item) => item.key === "flag:canAccessMail");
  assert(mail?.label === "Почта", "mail flag label");
  assert(mail?.before === "Да" && mail?.after === "Нет", "mail flag values");
}

console.log("role-changes.test.ts: ALL PASSED");
