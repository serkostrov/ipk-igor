/**
 * Owned tab children inherit entity-level ACL from the parent.
 * Run: npx --yes vite-node src/entities/access/model/owned-child-access.hop.test.ts
 */
import type { Entity } from "@/entities/entity";
import { canEntity, getEntityAccess } from "./permissions";
import {
  createEmployeeRole,
  createEmptyEntityAccess,
  type Role,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function entity(
  partial: Pick<Entity, "id" | "name"> &
    Partial<Pick<Entity, "parentEntityId">>,
): Entity {
  return {
    namePlural: partial.name,
    description: "",
    nameTemplate: "",
    parentEntityId: null,
    systemKey: null,
    locked: false,
    views: ["table"],
    defaultView: null,
    headerFieldId: null,
    kanbanFieldId: null,
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    kanbanSumFieldId: null,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    recordColumns: 2,
    recordsDisplay: "table",
    fields: [],
    fieldGroups: [],
    tabs: [],
    records: [],
    timeTracking: null,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
    ...partial,
  } as Entity;
}

function roleWithParentRead(parentId: string): Role {
  const base = createEmployeeRole();
  return {
    ...base,
    id: "role-office",
    name: "Офис-менеджер",
    permissions: {
      ...base.permissions,
      entities: [
        {
          ...createEmptyEntityAccess(parentId),
          read: true,
          create: true,
          update: true,
          delete: false,
          scope: "all",
          fields: "*",
          tabs: "*",
        },
      ],
    },
  };
}

function main() {
  const parentId = "entity-40393e1d-46a4-4cdd-9cf7-d82f3cf38b1b";
  const childId = "entity-cc6498a0-b906-49e2-bb5b-35300a7429fd";
  const entities = [
    entity({ id: parentId, name: "Задачи" }),
    entity({
      id: childId,
      name: "Подзадачи задачника",
      parentEntityId: parentId,
    }),
  ];

  const role = roleWithParentRead(parentId);

  assert(
    canEntity(role, parentId, "read", entities) === true,
    "parent read stays granted",
  );
  assert(
    canEntity(role, childId, "read", entities) === true,
    "owned child inherits parent read when missing from the matrix",
  );
  assert(
    canEntity(role, childId, "update", entities) === true,
    "owned child inherits parent update",
  );
  assert(
    canEntity(role, childId, "delete", entities) === false,
    "owned child inherits parent delete=false",
  );

  const access = getEntityAccess(role.permissions, childId, entities);
  assert(access?.read === true, "getEntityAccess returns inherited read");
  assert(access?.entityId === childId, "inherited access keeps child entityId");
  assert(access?.fields === "*", "inherited fields default to all");

  // Stale child row that denies read still follows parent CRUD; field matrix kept.
  const parentRow =
    role.permissions.entities === "*" ? null : role.permissions.entities[0]!;
  assert(parentRow != null, "parent row present");
  const withChildFields: Role = {
    ...role,
    permissions: {
      ...role.permissions,
      entities: [
        parentRow!,
        {
          ...createEmptyEntityAccess(childId),
          read: false,
          fields: { "field-title": { view: true, edit: false } },
          tabs: {},
        },
      ],
    },
  };
  assert(
    canEntity(withChildFields, childId, "read", entities) === true,
    "child CRUD still follows parent even when a stale child row denies read",
  );
  const childAccess = getEntityAccess(
    withChildFields.permissions,
    childId,
    entities,
  );
  assert(
    childAccess?.fields !== "*" &&
      childAccess?.fields["field-title"]?.view === true,
    "explicit child field matrix is preserved",
  );

  // Menu-linked child (Подзадачи as its own menu item) is first-class ACL.
  const menuLinked = new Set([childId]);
  assert(
    canEntity(role, childId, "read", entities) === true,
    "precondition: inherited read without menu promotion",
  );
  const promotedAccess = getEntityAccess(
    role.permissions,
    childId,
    entities,
    menuLinked,
  );
  assert(
    promotedAccess == null,
    "menu-promoted child without its own matrix row is not inherited",
  );
  const promotedWithRow = getEntityAccess(
    {
      ...role.permissions,
      entities: [
        parentRow!,
        {
          ...createEmptyEntityAccess(childId),
          read: true,
          create: false,
          update: true,
          delete: false,
          scope: "own",
          fields: "*",
          tabs: "*",
        },
      ],
    },
    childId,
    entities,
    menuLinked,
  );
  assert(promotedWithRow?.read === true, "menu-promoted read from own row");
  assert(promotedWithRow?.update === true, "menu-promoted update from own row");
  assert(
    promotedWithRow?.create === false,
    "menu-promoted create stays false on own row (not parent create)",
  );
  assert(
    promotedWithRow?.scope === "own",
    "menu-promoted scope is independent of parent",
  );

  console.log("owned-child-access: ok");
}

main();
