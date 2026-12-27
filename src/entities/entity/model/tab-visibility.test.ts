/**
 * Tab «Показывать вкладку, если» rules.
 * Run: npx --yes vite-node src/entities/entity/model/tab-visibility.test.ts
 */
import {
  CURRENT_USER_CONDITION_FIELD_ID,
  CURRENT_USER_ROLE_CONDITION_FIELD_ID,
} from "./condition";
import {
  getEntityValueContext,
  isEntityTabVisibleByConditions,
} from "./field-value";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import {
  normalizeEntityTab,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function field(
  partial: Pick<EntityField, "id" | "name" | "type">,
): EntityField {
  return {
    hint: "",
    group: "",
    tabId: "overview",
    required: false,
    locked: false,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: false,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 1,
    rowSpan: 1,
    ...partial,
  } as EntityField;
}

function entity(
  partial: Partial<Entity> & Pick<Entity, "id" | "name">,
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

function record(id: string, values: Record<string, string>): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

const normalized = normalizeEntityTab({
  id: "tab-finance",
  name: "Финансы",
  locked: false,
  kind: "fields",
  linkedEntityId: null,
  parentLinkFieldId: null,
  visibilityConditions: [
    {
      id: "c1",
      fieldId: CURRENT_USER_ROLE_CONDITION_FIELD_ID,
      operator: "userRoleIn",
      values: ["role-manager"],
    },
    {
      id: "c2",
      fieldId: "field-amount",
      operator: "notEmpty",
    },
  ],
});
assert(
  normalized.visibilityConditions?.length === 2,
  "tab keeps visibility conditions",
);

const users = entity({
  id: SYSTEM_USERS_ENTITY_ID,
  name: "Пользователи",
  fields: [
    field({ id: SYSTEM_USERS_FIELD_ROLE_ID, name: "Роль", type: "list" }),
  ],
  records: [
    record("user-manager", { [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager" }),
    record("user-staff", { [SYSTEM_USERS_FIELD_ROLE_ID]: "role-staff" }),
  ],
});
const leads = entity({
  id: "entity-leads",
  name: "Лиды",
  fields: [field({ id: "field-amount", name: "Сумма", type: "number" })],
});
const filled = record("lead-1", { "field-amount": "10" });
const empty = record("lead-2", { "field-amount": "" });
const tab = {
  visibilityConditions: normalized.visibilityConditions,
};

const managerCtx = getEntityValueContext([users, leads], "user-manager");
const staffCtx = getEntityValueContext([users, leads], "user-staff");

assert(
  isEntityTabVisibleByConditions(managerCtx, leads, filled, tab),
  "manager sees the tab when the amount is filled",
);
assert(
  !isEntityTabVisibleByConditions(managerCtx, leads, empty, tab),
  "empty amount hides the tab",
);
assert(
  !isEntityTabVisibleByConditions(staffCtx, leads, filled, tab),
  "another role does not see the tab",
);
assert(
  isEntityTabVisibleByConditions(managerCtx, leads, filled, {
    visibilityConditions: [
      {
        id: "c3",
        fieldId: CURRENT_USER_CONDITION_FIELD_ID,
        operator: "in",
        values: ["user-manager"],
      },
    ],
  }),
  "current user match shows the tab",
);
assert(
  isEntityTabVisibleByConditions(managerCtx, leads, filled, {
    visibilityConditions: [],
  }),
  "empty conditions keep the tab visible",
);

console.log("tab-visibility: ok");
