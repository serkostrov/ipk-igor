/**
 * Users Excel export helpers.
 * Run: npx --yes vite-node src/pages/entity/lib/users-export.test.ts
 */
import * as XLSX from "xlsx";
import { canExportUsers } from "@/entities/access";
import type { Role } from "@/entities/access";
import type { EntityField } from "@/entities/entity";
import { buildUsersWorkbook, usersExportFields } from "./users-export";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function field(
  id: string,
  name: string,
  type: EntityField["type"],
): EntityField {
  return { id, name, type } as EntityField;
}

const role: Role = {
  id: "role-hr",
  name: "Кадры",
  description: "",
  isSystem: false,
  permissions: {
    menuItemIds: "*",
    menuFlat: false,
    settingsTabs: [],
    canInviteUsers: false,
    canExportUsers: true,
    canAccessHistory: false,
    canAccessAutomationTasks: false,
    canDeleteAutomationTasks: false,
    automationTasksScope: "own",
    canAccessNotifications: true,
    canAccessMessenger: true,
    canAccessMail: true,
    canAccessNewsFeed: true,
    canCreateNewsPosts: false,
    legalEntityIds: [],
    entities: [
      {
        entityId: "users-1",
        create: false,
        read: true,
        update: false,
        delete: false,
        scope: "all",
        fields: {
          name: { view: true, edit: false },
          email: { view: true, edit: false },
          phone: { view: false, edit: false },
        },
      },
    ],
  },
};

assert(
  canExportUsers(role, "users-1"),
  "role with export flag and users read can export",
);
assert(
  !canExportUsers(
    {
      ...role,
      permissions: { ...role.permissions, canExportUsers: false },
    },
    "users-1",
  ),
  "export flag off denies export",
);
assert(
  !canExportUsers(
    {
      ...role,
      permissions: {
        ...role.permissions,
        entities: [
          {
            entityId: "users-1",
            create: false,
            read: false,
            update: false,
            delete: false,
            scope: "all",
            fields: "*",
          },
        ],
      },
    },
    "users-1",
  ),
  "users read is required even with the export flag",
);
assert(
  !canExportUsers(
    {
      ...role,
      id: "role-system-admin",
      permissions: { ...role.permissions, canExportUsers: false },
    },
    "users-1",
  ),
  "admin export stays off until the role switch is on",
);
assert(
  canExportUsers(
    {
      ...role,
      permissions: {
        ...role.permissions,
        canExportUsers: false,
        entities: "*",
      },
    },
    "users-1",
  ),
  "full entity access grants export without the switch",
);

const entity = {
  id: "users-1",
  fields: [
    field("name", "ФИО", "text"),
    field("phone", "Телефон", "phone"),
    field("email", "Email", "email"),
    field("scan", "Скан", "file"),
  ],
} as Parameters<typeof usersExportFields>[1];

const exported = usersExportFields(role, entity).map((item) => item.id);
assert(
  exported.join(",") === "name,email",
  `only viewable non-file fields, got ${exported.join(",")}`,
);

const workbook = buildUsersWorkbook({
  fields: [field("name", "ФИО", "text")],
  rows: [["=1+1"]],
});
const sheet = workbook.Sheets["Пользователи"];
assert(sheet?.A1?.v === "ФИО", "header");
assert(sheet?.A2?.v === "'=1+1", "formula-like text is neutralized");

const written = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
assert(written.byteLength > 0, "workbook writes");

console.log("users-export.test.ts ok");
