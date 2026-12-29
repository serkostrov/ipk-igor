/**
 * Default landing page follows sidebar order and role visibility.
 * Run: npx --yes vite-node src/app/routing/default-location.test.ts
 */
import {
  createAdminRole,
  createEmployeeRole,
  createFullEntityAccess,
  type Role,
} from "@/entities/access";
import type { EntityView } from "@/entities/entity";
import type { MenuEntry } from "@/entities/menu";
import {
  firstVisibleMenuLocation,
  isLocationAllowed,
} from "./default-location";

function assertSame(actual: unknown, expected: unknown, message?: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(
      message ? `${message}: ${left} !== ${right}` : `${left} !== ${right}`,
    );
  }
}

function entity(id: string, internal = false) {
  const views: EntityView[] = internal ? ["internal"] : ["table"];
  return { id, views };
}

function role(menuItemIds: string[] | "*", entityIds: "*" | string[]): Role {
  const base = createEmployeeRole();
  return {
    ...base,
    permissions: {
      ...base.permissions,
      menuItemIds,
      entities:
        entityIds === "*"
          ? "*"
          : entityIds.map((id) => createFullEntityAccess(id)),
    },
  };
}

const leads = "entity-leads";
const contracts = "entity-contracts";
const internal = "entity-internal";

const menu: MenuEntry[] = [
  {
    type: "group",
    id: "group-commercial",
    title: "Коммерческий отдел",
    icon: "hand-coins",
    entries: [
      {
        type: "item",
        id: internal,
        label: "Служебная",
        icon: "folder",
        entries: [{ type: "item", id: leads, label: "Лиды", icon: "target" }],
      },
      {
        type: "item",
        id: contracts,
        label: "Договоры",
        icon: "file-text",
      },
    ],
  },
  { type: "item", id: "history", label: "История", icon: "clock" },
  { type: "item", id: "settings", label: "Настройки", icon: "settings" },
];

const entities = [entity(leads), entity(contracts), entity(internal, true)];

const admin = firstVisibleMenuLocation({
  role: createAdminRole(),
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(
  admin,
  { type: "entity", entityId: leads },
  "admin opens the first visible page, not settings",
);

const employee = firstVisibleMenuLocation({
  role: role("*", "*"),
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(
  employee,
  { type: "entity", entityId: leads },
  "employee skips settings and the internal parent",
);

const contractsOnly = firstVisibleMenuLocation({
  role: role([contracts], [contracts]),
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(
  contractsOnly,
  { type: "entity", entityId: contracts },
  "hidden earlier items are skipped",
);

const historyOnly = firstVisibleMenuLocation({
  role: role(["history"], []),
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(historyOnly, { type: "history" });

const missingLeads = firstVisibleMenuLocation({
  role: createAdminRole(),
  entries: menu,
  entities: [entity(contracts), entity(internal, true)],
  entityStatus: "ready",
});
assertSame(
  missingLeads,
  { type: "entity", entityId: contracts },
  "a menu item whose entity is gone is skipped",
);

const settingsFirst: MenuEntry[] = [
  { type: "item", id: "settings", label: "Настройки", icon: "settings" },
  { type: "item", id: "history", label: "История", icon: "clock" },
  { type: "item", id: leads, label: "Лиды", icon: "target" },
];

assertSame(
  firstVisibleMenuLocation({
    role: createAdminRole(),
    entries: settingsFirst,
    entities,
    entityStatus: "ready",
  }),
  { type: "history" },
  "settings is skipped as landing when other pages exist",
);

assertSame(
  firstVisibleMenuLocation({
    role: role("*", "*"),
    entries: settingsFirst,
    entities,
    entityStatus: "ready",
  }),
  { type: "history" },
  "employee also skips settings as landing",
);

assertSame(
  firstVisibleMenuLocation({
    role: createAdminRole(),
    entries: [
      { type: "item", id: "settings", label: "Настройки", icon: "settings" },
    ],
    entities,
    entityStatus: "ready",
  }),
  { type: "settings" },
  "settings remains the fallback when nothing else is available",
);

const nobody = firstVisibleMenuLocation({
  role: null,
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(nobody, { type: "settings" });

// Record deep-link: entity read is enough (menu checklist is sidebar-only).
const readWithoutMenu = role([contracts], [leads]);
assertSame(
  isLocationAllowed(
    { type: "record", entityId: leads, recordId: "r1" },
    readWithoutMenu,
  ),
  true,
  "record opens with entity read even when the menu item is unchecked",
);
assertSame(
  isLocationAllowed({ type: "entity", entityId: leads }, readWithoutMenu),
  false,
  "entity list still requires the menu checklist",
);
assertSame(
  isLocationAllowed(
    { type: "entity", entityId: internal },
    role([contracts], [internal]),
    new Set([internal]),
  ),
  true,
  "internal entity list opens with read even without a menu item",
);
assertSame(
  isLocationAllowed(
    { type: "entity", entityId: internal },
    role([contracts], []),
    new Set([internal]),
  ),
  false,
  "internal entity list stays closed without entity read",
);
assertSame(
  isLocationAllowed(
    { type: "record", entityId: leads, recordId: "r1" },
    role([leads], []),
  ),
  false,
  "record is denied without entity read",
);

const feedHidden = role(["notifications"], []);
feedHidden.permissions.canAccessNewsFeed = true;
assertSame(
  isLocationAllowed({ type: "feed-post", postId: "post-1" }, feedHidden),
  true,
  "feed post opens when the feed section is hidden but feed access remains",
);
assertSame(
  isLocationAllowed({ type: "feed" }, feedHidden),
  false,
  "feed list still requires the menu checklist",
);

assertSame(
  isLocationAllowed({ type: "actions" }, role(["actions"], [])),
  true,
  "actions page opens when the menu item is checked",
);
assertSame(
  isLocationAllowed({ type: "actions" }, role(["history"], [])),
  false,
  "actions page stays closed without the menu checklist",
);
assertSame(
  isLocationAllowed({ type: "actions" }, createAdminRole()),
  true,
  "admin opens the actions page",
);
feedHidden.permissions.canAccessNewsFeed = false;
assertSame(
  isLocationAllowed({ type: "feed-post", postId: "post-1" }, feedHidden),
  false,
  "feed post is denied without feed access",
);

const adminWithoutFeedMenu = createAdminRole();
adminWithoutFeedMenu.permissions.menuItemIds = ["notifications"];
assertSame(
  isLocationAllowed(
    { type: "feed-post", postId: "post-1" },
    adminWithoutFeedMenu,
  ),
  true,
  "admin opens a feed post even when the feed menu item is unchecked",
);
assertSame(
  isLocationAllowed({ type: "feed" }, adminWithoutFeedMenu),
  true,
  "admin still opens the feed list when the stored menu checklist is stale",
);

const taskHidden = role(["notifications"], []);
taskHidden.permissions.canAccessAutomationTasks = true;
assertSame(
  isLocationAllowed({ type: "task", taskId: "task-1" }, taskHidden),
  true,
  "automation task opens when the tasks section is hidden but task access remains",
);
assertSame(
  isLocationAllowed({ type: "tasks" }, taskHidden),
  false,
  "tasks list still requires the menu checklist",
);

console.log("default-location: ok");
