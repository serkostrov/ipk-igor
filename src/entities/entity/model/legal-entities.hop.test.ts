/**
 * Legal-entity scope must use the record’s own «Юрлицо», not a person’s employer.
 * Run: npx --yes vite-node src/entities/entity/model/legal-entities.hop.test.ts
 */
import {
  collectRecordLegalEntityIds,
  entityCanLinkToLegalEntities,
  recordMatchesLegalEntityScope,
} from "./legal-entities";
import { SYSTEM_USERS_ENTITY_ID } from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<Pick<EntityField, "relationEntityId" | "relationMultiple">>,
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
    relationMultiple: partial.relationMultiple ?? false,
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
    Partial<Pick<Entity, "namePlural" | "fields" | "records">>,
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

const LEGAL_ID = "entity-legal";
const LEAD_ID = "entity-lead";
const DEAL_ID = "entity-deal";
const PROJECT_ID = "entity-project";

const CIPK = "record-cipk";
const SAPR = "record-sapr";
const RISKOFF = "record-riskoff";

const legal = entity({
  id: LEGAL_ID,
  name: "Юрлицо",
  namePlural: "Юрлица",
  fields: [
    field({ id: "field-legal-name", name: "Наименование", type: "text" }),
  ],
  records: [
    record(CIPK, { "field-legal-name": "ЦИПК" }),
    record(SAPR, { "field-legal-name": "САПР" }),
    record(RISKOFF, { "field-legal-name": "Рискофф" }),
  ],
});

const users = entity({
  id: SYSTEM_USERS_ENTITY_ID,
  name: "Пользователь",
  namePlural: "Пользователи",
  fields: [
    field({
      id: "field-user-legal",
      name: "Юрлицо",
      type: "relation",
      relationEntityId: LEGAL_ID,
    }),
  ],
  records: [
    record("user-cipk-manager", { "field-user-legal": CIPK }),
    record("user-riskoff-gip", { "field-user-legal": RISKOFF }),
  ],
});

const leads = entity({
  id: LEAD_ID,
  name: "Лид",
  namePlural: "Лиды",
  fields: [
    field({
      id: "field-lead-legal",
      name: "Юрлицо",
      type: "relation",
      relationEntityId: LEGAL_ID,
    }),
    field({
      id: "field-lead-manager",
      name: "Менеджер",
      type: "relation",
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  records: [
    record("lead-riskoff", {
      "field-lead-legal": RISKOFF,
      "field-lead-manager": "user-cipk-manager",
    }),
    record("lead-empty", {
      "field-lead-legal": "",
      "field-lead-manager": "user-cipk-manager",
    }),
    record("lead-sapr", {
      "field-lead-legal": SAPR,
      "field-lead-manager": "user-riskoff-gip",
    }),
  ],
});

const deals = entity({
  id: DEAL_ID,
  name: "Сделка",
  namePlural: "Сделки",
  fields: [
    field({
      id: "field-deal-legal",
      name: "Юрлицо",
      type: "relation",
      relationEntityId: LEGAL_ID,
    }),
  ],
  records: [record("deal-cipk", { "field-deal-legal": CIPK })],
});

const projects = entity({
  id: PROJECT_ID,
  name: "Проект",
  namePlural: "Проекты",
  fields: [
    field({
      id: "field-project-gip",
      name: "ГИП",
      type: "relation",
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    field({
      id: "field-project-deal",
      name: "Сделка",
      type: "relation",
      relationEntityId: DEAL_ID,
    }),
  ],
  records: [
    record("project-via-deal", {
      "field-project-gip": "user-riskoff-gip",
      "field-project-deal": "deal-cipk",
    }),
  ],
});

const entities = [legal, users, leads, deals, projects];

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

async function main() {
  assert(
    entityCanLinkToLegalEntities(leads, LEGAL_ID, entities),
    "leads link directly",
  );
  assert(
    entityCanLinkToLegalEntities(projects, LEGAL_ID, entities),
    "projects link via deal, not users",
  );

  const riskoffLead = leads.records[0]!;
  const linked = await collectRecordLegalEntityIds(
    leads,
    riskoffLead,
    LEGAL_ID,
    entities,
  );
  assert(
    linked.length === 1 && linked[0] === RISKOFF,
    `riskoff lead must not inherit manager CIPK, got ${JSON.stringify(linked)}`,
  );

  const emptyLead = leads.records[1]!;
  const emptyLinked = await collectRecordLegalEntityIds(
    leads,
    emptyLead,
    LEGAL_ID,
    entities,
  );
  assert(
    emptyLinked.length === 0,
    `empty юрлицо must stay empty, got ${JSON.stringify(emptyLinked)}`,
  );

  const allowed = [CIPK, SAPR];
  assert(
    !(await recordMatchesLegalEntityScope(
      leads,
      riskoffLead,
      allowed,
      legal,
      entities,
    )),
    "CIPK/SAPR role must not see Riskoff lead",
  );
  assert(
    await recordMatchesLegalEntityScope(
      leads,
      leads.records[2]!,
      allowed,
      legal,
      entities,
    ),
    "CIPK/SAPR role must see SAPR lead",
  );
  assert(
    await recordMatchesLegalEntityScope(
      leads,
      emptyLead,
      allowed,
      legal,
      entities,
    ),
    "empty юрлицо stays visible when scope is on (draft / not assigned yet)",
  );
  assert(
    await recordMatchesLegalEntityScope(
      users,
      users.records[1]!,
      allowed,
      legal,
      entities,
    ),
    "users stay visible across юрлица",
  );

  const projectLinked = await collectRecordLegalEntityIds(
    projects,
    projects.records[0]!,
    LEGAL_ID,
    entities,
  );
  assert(
    projectLinked.length === 1 && projectLinked[0] === CIPK,
    `project must resolve via deal, got ${JSON.stringify(projectLinked)}`,
  );

  console.log("legal-entities.hop.test.ts: ok");
}

void main();
