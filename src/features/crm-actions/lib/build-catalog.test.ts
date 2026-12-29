/**
 * Create catalog for the «Действие» tab.
 * Run: npx --yes vite-node src/features/crm-actions/lib/build-catalog.test.ts
 */
import {
  createEmployeeRole,
  createFullEntityAccess,
  type Role,
} from "@/entities/access";
import type { Entity } from "@/entities/entity";
import type { MenuEntry } from "@/entities/menu";
import {
  buildCrmCreateCatalog,
  canCreateEntityFromActions,
  collectTimeJournalEntityIds,
  filterCrmActionGroups,
} from "./build-catalog";

function assertSame(actual: unknown, expected: unknown, message?: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(
      message ? `${message}: ${left} !== ${right}` : `${left} !== ${right}`,
    );
  }
}

function entity(id: string, name: string, extra: Partial<Entity> = {}): Entity {
  return {
    id,
    name,
    namePlural: extra.namePlural ?? name,
    fields: extra.fields ?? [
      {
        id: `${id}-name`,
        name: "Название",
        type: "text",
        locked: true,
        systemKey: "name",
      },
    ],
    tabs: [],
    views: extra.views ?? ["table"],
    parentEntityId: extra.parentEntityId ?? null,
    systemKey: extra.systemKey ?? null,
    timeTracking: extra.timeTracking ?? null,
    ...extra,
  } as Entity;
}

function roleWithCreate(entityIds: string[], invite = false): Role {
  const role = createEmployeeRole();
  return {
    ...role,
    permissions: {
      ...role.permissions,
      canInviteUsers: invite,
      entities: entityIds.map((id) => createFullEntityAccess(id)),
    },
  };
}

const leads = entity("entity-leads", "Лид", { namePlural: "Лиды" });
const deals = entity("entity-deals", "Сделка", { namePlural: "Сделки" });
const nested = entity("entity-lines", "Строка", {
  parentEntityId: "entity-deals",
});
const journal = entity("entity-sessions", "Сессия");
const host = entity("entity-projects", "Проект", {
  timeTracking: {
    entryEntityId: journal.id,
    linkFieldId: "f-link",
    employeeFieldId: "f-user",
    startFieldId: "f-start",
    endFieldId: "f-end",
    hoursFieldId: "f-hours",
    methodFieldId: null,
    timerOptionId: null,
    manualOptionId: null,
    commentFieldId: null,
    statusFieldId: null,
    statusOptionIds: [],
    dailyLimitHours: 0,
    context: [],
  },
});
const users = entity("entity-system-users", "Пользователь", {
  systemKey: "users",
});

const entities = [leads, deals, nested, journal, host, users];
const menu: MenuEntry[] = [
  {
    type: "group",
    id: "group-sales",
    title: "Продажи",
    icon: "handshake",
    entries: [
      { type: "item", id: leads.id, label: "Лиды", icon: "target" },
      { type: "item", id: deals.id, label: "Сделки", icon: "briefcase" },
    ],
  },
];

assertSame(
  [...collectTimeJournalEntityIds(entities)],
  [journal.id],
  "journals are discovered via timeTracking.entryEntityId",
);

const salesRole = roleWithCreate([leads.id, deals.id, nested.id, journal.id]);
assertSame(
  canCreateEntityFromActions({
    role: salesRole,
    entity: nested,
    entities,
    journalIds: collectTimeJournalEntityIds(entities),
    menuEntityIds: new Set([leads.id, deals.id]),
  }),
  false,
  "owned nested entity is hidden without its own menu item",
);
assertSame(
  canCreateEntityFromActions({
    role: salesRole,
    entity: journal,
    entities,
    journalIds: collectTimeJournalEntityIds(entities),
    menuEntityIds: new Set([leads.id, deals.id]),
  }),
  false,
  "time journal is not created from the actions tab",
);

const catalog = buildCrmCreateCatalog({
  role: salesRole,
  entities,
  menuEntries: menu,
});
assertSame(
  catalog.map((group) => ({
    title: group.title,
    ids: group.actions.map((action) => action.entityId),
    icons: group.actions.map((action) => action.icon),
    titles: group.actions.map((action) => action.title),
  })),
  [
    {
      title: "Продажи",
      ids: [leads.id, deals.id],
      icons: ["target", "briefcase"],
      titles: ["Создать Лиды", "Создать Сделки"],
    },
  ],
  "catalog keeps menu grouping, icons and role create rights",
);

const leadsOnly = buildCrmCreateCatalog({
  role: roleWithCreate([leads.id]),
  entities,
  menuEntries: menu,
});
assertSame(
  leadsOnly.flatMap((group) => group.actions.map((action) => action.entityId)),
  [leads.id],
  "entities without create stay out of the catalog",
);

const withUsers = buildCrmCreateCatalog({
  role: roleWithCreate([users.id], true),
  entities,
  menuEntries: menu,
});
assertSame(
  withUsers[0]?.actions[0]?.title,
  "Создать аккаунт",
  "users create uses the invite caption",
);

const withoutInvite = buildCrmCreateCatalog({
  role: roleWithCreate([users.id], false),
  entities,
  menuEntries: menu,
});
assertSame(withoutInvite, [], "users stay hidden without invite rights");

const filtered = filterCrmActionGroups(catalog, "сдел");
assertSame(
  filtered.flatMap((group) => group.actions.map((action) => action.entityId)),
  [deals.id],
  "search matches entity name",
);

assertSame(
  catalog[0]?.actions.map((action) => action.listLabel),
  ["Лиды", "Сделки"],
  "list uses menu labels",
);

const byGroup = filterCrmActionGroups(catalog, "продаж");
assertSame(
  byGroup.flatMap((group) => group.actions.map((action) => action.entityId)),
  [leads.id, deals.id],
  "search matches group title",
);

console.log("crm-actions catalog: ok");
