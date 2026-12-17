/**
 * Lookup display fields (via user relation → Users.Имя) behave as relations in
 * conditions and record scope. Run: npx --yes vite-node src/entities/entity/model/lookup-user-anchor.test.ts
 */
import {
  getEntityFieldValueKind,
  getEntityValueContext,
  getRecordFieldIds,
  matchesEntityConditions,
  resolveLookupUserRelationAnchor,
} from "./field-value";
import {
  fieldParticipatesInOwnScope,
  fieldTargetsUsers,
  recordMatchesOwnScope,
} from "./own-scope";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_NAME_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<Pick<EntityField, "relationEntityId" | "lookup" | "ownScope">>,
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
    Partial<Pick<Entity, "fields" | "records">>,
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

function record(
  id: string,
  values: Record<string, string>,
  createdBy: string | null = null,
): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy,
    createdAt: null,
    schemaVersion: 1,
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const users = entity({
    id: SYSTEM_USERS_ENTITY_ID,
    name: "Пользователи",
    fields: [
      field({
        id: SYSTEM_USERS_FIELD_NAME_ID,
        name: "Имя",
        type: "text",
      }),
    ],
    records: [
      record("user-me", { [SYSTEM_USERS_FIELD_NAME_ID]: "Я" }),
      record("user-other", { [SYSTEM_USERS_FIELD_NAME_ID]: "Другой" }),
    ],
  });

  const leadManager = field({
    id: "field-lead-manager",
    name: "Менеджер",
    type: "relation",
    relationEntityId: SYSTEM_USERS_ENTITY_ID,
  });
  const leadGip = field({
    id: "field-lead-gip",
    name: "ГИП",
    type: "relation",
    relationEntityId: SYSTEM_USERS_ENTITY_ID,
  });
  const leadBridge = field({
    id: "field-proto-lead",
    name: "Лид",
    type: "relation",
    relationEntityId: "entity-leads",
  });

  const leads = entity({
    id: "entity-leads",
    name: "Лиды",
    fields: [leadManager, leadGip],
    records: [
      record("lead-1", {
        [leadManager.id]: "user-me",
        [leadGip.id]: "user-other",
      }),
    ],
  });

  const gipDisplayLookup = field({
    id: "field-proto-gip",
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
    name: "Протокол запуска",
    fields: [leadBridge, gipDisplayLookup],
    records: [
      record("proto-1", { [leadBridge.id]: "lead-1" }),
      record("proto-2", { [leadBridge.id]: "lead-1" }),
    ],
  });

  const contractLead = field({
    id: "field-contract-lead",
    name: "Лид",
    type: "relation",
    relationEntityId: leads.id,
  });
  const contractGipLookup = field({
    id: "field-contract-gip",
    name: "ГИП",
    type: "lookup",
    lookup: {
      relationFieldId: contractLead.id,
      viaFieldId: leadGip.id,
      targetFieldId: SYSTEM_USERS_FIELD_NAME_ID,
    },
  });
  const contractBridge = field({
    id: "field-add-contract",
    name: "Договор",
    type: "relation",
    relationEntityId: "entity-contract",
  });
  const contracts = entity({
    id: "entity-contract",
    name: "Договор",
    fields: [contractLead, contractGipLookup],
    records: [record("contract-1", { [contractLead.id]: "lead-1" })],
  });

  const addGipLookup = field({
    id: "field-add-gip",
    name: "ГИП",
    type: "lookup",
    lookup: {
      relationFieldId: contractBridge.id,
      targetFieldId: contractGipLookup.id,
    },
  });
  const additional = entity({
    id: "entity-additional",
    name: "Доп соглашение",
    fields: [contractBridge, addGipLookup],
    records: [record("add-1", { [contractBridge.id]: "contract-1" })],
  });

  const entities = [users, leads, protocol, contracts, additional];

  assert(
    getEntityFieldValueKind(protocol, gipDisplayLookup, entities) ===
      "relation",
    "protocol GIP display lookup has relation kind",
  );
  assert(
    getEntityFieldValueKind(additional, addGipLookup, entities) === "relation",
    "nested additional GIP lookup has relation kind",
  );
  assert(
    fieldTargetsUsers(protocol, gipDisplayLookup, entities),
    "fieldTargetsUsers for display lookup",
  );
  assert(
    fieldParticipatesInOwnScope(protocol, gipDisplayLookup, entities),
    "display user lookup participates in own scope",
  );

  const ctx = getEntityValueContext(entities, "user-other");
  assert(
    recordMatchesOwnScope(protocol, protocol.records[0]!, {
      authUserId: null,
      currentUserRecordId: "user-other",
      entities,
      valueContext: ctx,
    }),
    "own scope by GIP lookup without being creator",
  );
  assert(
    !recordMatchesOwnScope(protocol, protocol.records[0]!, {
      authUserId: null,
      currentUserRecordId: "user-me",
      entities,
    }),
    "own scope rejects viewer not in user fields",
  );

  const gipIds = getRecordFieldIds(
    ctx,
    protocol,
    protocol.records[0]!,
    gipDisplayLookup,
  );
  assert(
    gipIds.length === 1 && gipIds[0] === "user-other",
    "getRecordFieldIds resolves via user relation ids",
  );

  assert(
    matchesEntityConditions(
      ctx,
      protocol,
      protocol.records[0]!,
      [
        {
          id: "cond-gip",
          fieldId: gipDisplayLookup.id,
          operator: "isCurrentUser",
        },
      ],
      null,
      { missingFieldFails: true },
    ),
    "isCurrentUser matches on display lookup",
  );
  const ctxManager = getEntityValueContext(entities, "user-me");
  assert(
    !matchesEntityConditions(
      ctxManager,
      protocol,
      protocol.records[0]!,
      [
        {
          id: "cond-gip-block",
          fieldId: gipDisplayLookup.id,
          operator: "isCurrentUser",
        },
      ],
      null,
      { missingFieldFails: true },
    ),
    "isCurrentUser rejects another user on display lookup",
  );

  const managerDisplay = field({
    id: "field-proto-mgr",
    name: "Менеджер",
    type: "lookup",
    lookup: {
      relationFieldId: leadBridge.id,
      viaFieldId: leadManager.id,
      targetFieldId: SYSTEM_USERS_FIELD_NAME_ID,
    },
  });
  assert(
    getEntityFieldValueKind(protocol, managerDisplay, entities) === "relation",
    "manager display lookup kind",
  );

  const deptLookup = field({
    id: "field-lead-dept",
    name: "Отдел менеджера",
    type: "lookup",
    lookup: {
      relationFieldId: leadBridge.id,
      viaFieldId: leadManager.id,
      targetFieldId: "field-user-dept",
    },
  });
  const usersWithDept = {
    ...users,
    fields: [
      ...users.fields,
      field({
        id: "field-user-dept",
        name: "Отдел",
        type: "relation",
        relationEntityId: "entity-dept",
      }),
    ],
  };
  const entitiesWithDept = [
    usersWithDept,
    ...entities.filter((item) => item.id !== users.id),
  ];
  assert(
    !resolveLookupUserRelationAnchor(protocol, deptLookup, entitiesWithDept),
    "lookup via manager to department is not a user anchor",
  );
  assert(
    getEntityFieldValueKind(protocol, deptLookup, entitiesWithDept) ===
      "relation",
    "department lookup on Users stays relation kind",
  );

  console.log("ok: lookup user anchor");
}

main();
