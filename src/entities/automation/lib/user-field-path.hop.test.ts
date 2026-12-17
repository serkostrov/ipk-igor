/**
 * Assignee paths from user-targeting lookups (via hops).
 * Run: npx --yes vite-node src/entities/automation/lib/user-field-path.hop.test.ts
 */
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_NAME_ID,
  type Entity,
  type EntityField,
} from "@/entities/entity";
import {
  pathFromUserLookupField,
  userLookupPathOptions,
} from "./user-field-path";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<Pick<EntityField, "relationEntityId" | "lookup">>,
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
    relationEntityId: partial.relationEntityId ?? null,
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
  partial: Pick<Entity, "id" | "name"> &
    Partial<Pick<Entity, "fields" | "namePlural">>,
): Entity {
  return {
    namePlural: partial.namePlural ?? partial.name,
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

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const users = entity({
  id: SYSTEM_USERS_ENTITY_ID,
  name: "Пользователи",
  fields: [
    field({
      id: SYSTEM_USERS_FIELD_NAME_ID,
      name: "Имя",
      type: "text",
    }),
    field({
      id: "field-user-dept",
      name: "Отдел",
      type: "relation",
      relationEntityId: "entity-dept",
    }),
  ],
});

const departments = entity({
  id: "entity-dept",
  name: "Отделы",
  fields: [
    field({
      id: "field-dept-head",
      name: "Руководитель",
      type: "relation",
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
});

const initiator = field({
  id: "field-initiator",
  name: "Инициатор",
  type: "relation",
  relationEntityId: SYSTEM_USERS_ENTITY_ID,
});

const headLookup = field({
  id: "field-initiator-head",
  name: "Рук отдела инициатора",
  type: "lookup",
  lookup: {
    relationFieldId: initiator.id,
    viaFieldId: "field-user-dept",
    targetFieldId: "field-dept-head",
  },
});

const payment = entity({
  id: "entity-payment",
  name: "Заявка на оплату",
  fields: [initiator, headLookup],
});

const headPath = pathFromUserLookupField(payment, headLookup, [
  users,
  departments,
  payment,
]);
assert(Boolean(headPath), "head lookup expands");
assert(headPath?.kind === "related", "head lookup is related path");
assert(
  headPath?.kind === "related" &&
    headPath.relationPath[0] === initiator.id &&
    headPath.relationPath[1] === "field-user-dept" &&
    headPath.relationPath.length === 2,
  "path must include via Отдел",
);
assert(
  headPath?.kind === "related" && headPath.fieldId === "field-dept-head",
  "leaf is Руководитель",
);

const options = userLookupPathOptions(payment, [users, departments, payment]);
assert(options.length === 1, "lookup appears as assignee option");
assert(options[0]?.field.id === headLookup.id, "option is head lookup");

const leadGip = field({
  id: "field-lead-gip",
  name: "ГИП",
  type: "relation",
  relationEntityId: SYSTEM_USERS_ENTITY_ID,
});
const leads = entity({
  id: "entity-leads",
  name: "Лиды",
  fields: [leadGip],
});
const leadBridge = field({
  id: "field-lead",
  name: "Лид",
  type: "relation",
  relationEntityId: leads.id,
});
const gipDisplay = field({
  id: "field-gip-display",
  name: "ГИП",
  type: "lookup",
  lookup: {
    relationFieldId: leadBridge.id,
    viaFieldId: leadGip.id,
    targetFieldId: SYSTEM_USERS_FIELD_NAME_ID,
  },
});
const protocol = entity({
  id: "entity-protocol",
  name: "Протокол",
  fields: [leadBridge, gipDisplay],
});
const gipPath = pathFromUserLookupField(protocol, gipDisplay, [
  users,
  leads,
  protocol,
]);
assert(gipPath?.kind === "related", "gip display is related");
assert(
  gipPath?.kind === "related" &&
    gipPath.relationPath.length === 1 &&
    gipPath.relationPath[0] === leadBridge.id &&
    gipPath.fieldId === leadGip.id,
  "gip display leaf is via user relation",
);

const initiatorName = field({
  id: "field-initiator-name",
  name: "Имя инициатора",
  type: "lookup",
  lookup: {
    relationFieldId: initiator.id,
    targetFieldId: SYSTEM_USERS_FIELD_NAME_ID,
  },
});
const paymentWithName = entity({
  id: "entity-payment-2",
  name: "Заявка",
  fields: [initiator, initiatorName],
});
const namePath = pathFromUserLookupField(paymentWithName, initiatorName, [
  users,
  paymentWithName,
]);
assert(namePath?.kind === "direct", "display on host users relation is direct");
assert(
  namePath?.kind === "direct" && namePath.fieldId === initiator.id,
  "direct leaf is initiator",
);

console.log("user-field-path.hop.test.ts: ok");
