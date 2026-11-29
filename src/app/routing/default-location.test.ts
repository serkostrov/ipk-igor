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
import { firstVisibleMenuLocation } from "./default-location";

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
  { type: "settings" },
  "when settings is the first visible page, it stays the landing page",
);

assertSame(
  firstVisibleMenuLocation({
    role: role("*", "*"),
    entries: settingsFirst,
    entities,
    entityStatus: "ready",
  }),
  { type: "history" },
  "a role without settings opens the next visible page",
);

const nobody = firstVisibleMenuLocation({
  role: null,
  entries: menu,
  entities,
  entityStatus: "ready",
});
assertSame(nobody, { type: "settings" });

console.log("default-location: ok");
