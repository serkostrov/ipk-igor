/**
 * Field ACL: update roles must not reopen view-only fields via create bypass.
 * Run: npx --yes vite-node src/entities/access/model/can-field.hop.test.ts
 */
import { canField } from "./permissions";
import { createEmployeeRole, type EntityAccess, type Role } from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function roleWithUsersAccess(access: EntityAccess): Role {
  const base = createEmployeeRole();
  return {
    ...base,
    id: "role-hr",
    name: "HR",
    permissions: {
      ...base.permissions,
      entities: [access],
    },
  };
}

function main() {
  const usersId = "entity-system-users";
  const statusId = "field-status";

  const denied = roleWithUsersAccess({
    entityId: usersId,
    create: true,
    read: true,
    update: true,
    delete: false,
    scope: "all",
    fields: {
      "field-name": { view: true, edit: false },
      [statusId]: { view: true, edit: false },
    },
    tabs: "*",
  });
  assert(
    canField(denied, usersId, statusId, "edit") === false,
    "explicit edit:false must deny status",
  );
  assert(
    canField(denied, usersId, statusId, "view") === true,
    "view may stay allowed",
  );

  const missingWhileUpdate = roleWithUsersAccess({
    entityId: usersId,
    create: true,
    read: true,
    update: true,
    delete: false,
    scope: "all",
    fields: {
      "field-name": { view: true, edit: false },
    },
    tabs: "*",
  });
  assert(
    canField(missingWhileUpdate, usersId, statusId, "edit") === false,
    "missing field + update must not use create bypass",
  );

  const createOnlyStale = roleWithUsersAccess({
    entityId: usersId,
    create: true,
    read: true,
    update: false,
    delete: false,
    scope: "all",
    fields: {
      "field-name": { view: true, edit: false },
    },
    tabs: "*",
  });
  assert(
    canField(createOnlyStale, usersId, statusId, "edit") === true,
    "create-only stale matrix still allows missing fields for create forms",
  );

  console.log("can-field.hop.test.ts: ok");
}

main();
