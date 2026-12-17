/**
 * «Только свои» personal match must open a record even when юрлицо is outside
 * the role allow-list (parity with automation assignee bypass).
 * Run: npx --yes vite-node src/entities/access/model/legal-own-bypass.hop.test.ts
 */
import { SYSTEM_USERS_ENTITY_ID } from "@/entities/entity/model/system-entities";
import type {
  Entity,
  EntityField,
  EntityRecord,
} from "@/entities/entity/model/types";
import {
  canViewRecordForLegalEntities,
  canViewRecordForLegalEntitiesAllowingOwn,
  filterVisibleEntityRecords,
} from "./permissions";
import { createEmployeeRole, type EntityAccess, type Role } from "./types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<Pick<EntityField, "relationEntityId">>,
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
    Partial<Pick<Entity, "fields" | "records" | "systemKey">>,
): Entity {
  return {
    namePlural: partial.name,
    description: "",
    nameTemplate: "",
    parentEntityId: null,
    systemKey: partial.systemKey ?? null,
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

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function ownAccess(entityId: string): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: false,
    scope: "own",
    fields: "*",
    tabs: "*",
  };
}

async function main() {
  const CIPK = "le-cipk";
  const AI = "le-ai";
  const legal = entity({
    id: "entity-legal",
    name: "Юрлицо",
    systemKey: "legal_entities",
    fields: [
      field({ id: "field-le-name", name: "Наименование", type: "text" }),
    ],
    records: [
      record(CIPK, { "field-le-name": "ИПК" }),
      record(AI, { "field-le-name": "АИ" }),
    ],
  });
  const users = entity({
    id: SYSTEM_USERS_ENTITY_ID,
    name: "Пользователи",
    records: [record("user-me", {}), record("user-other", {})],
  });
  const assignee = field({
    id: "field-assignee",
    name: "Исполнитель",
    type: "relation",
    relationEntityId: SYSTEM_USERS_ENTITY_ID,
  });
  const company = field({
    id: "field-company",
    name: "Компания-заказчик",
    type: "relation",
    relationEntityId: legal.id,
  });
  const tasks = entity({
    id: "entity-tasks",
    name: "Задачи",
    fields: [assignee, company],
    records: [
      record("task-mine-other-le", {
        "field-assignee": "user-me",
        "field-company": AI,
      }),
      record("task-other-other-le", {
        "field-assignee": "user-other",
        "field-company": AI,
      }),
      record("task-mine-cipk", {
        "field-assignee": "user-me",
        "field-company": CIPK,
      }),
    ],
  });
  const entities = [legal, users, tasks];

  const base = createEmployeeRole();
  const role: Role = {
    ...base,
    permissions: {
      ...base.permissions,
      legalEntityIds: [CIPK],
      entities: [ownAccess(tasks.id)],
    },
  };
  const opts = {
    entities,
    authUserId: null as string | null,
    currentUserRecordId: "user-me",
  };

  assert(
    !(await canViewRecordForLegalEntities(
      role,
      tasks,
      tasks.records[0]!,
      entities,
    )),
    "strict юрлицо must hide AI company task",
  );
  assert(
    await canViewRecordForLegalEntitiesAllowingOwn(
      role,
      tasks,
      tasks.records[0]!,
      opts,
    ),
    "assignee own-scope must bypass юрлицо",
  );
  assert(
    !(await canViewRecordForLegalEntitiesAllowingOwn(
      role,
      tasks,
      tasks.records[1]!,
      opts,
    )),
    "non-assignee AI task stays hidden",
  );

  const visible = await filterVisibleEntityRecords(
    role,
    tasks,
    tasks.records,
    opts,
  );
  assert(
    visible
      .map((item) => item.id)
      .sort()
      .join(",") === "task-mine-cipk,task-mine-other-le",
    `list must show own tasks across юрлица, got ${visible.map((item) => item.id).join(",")}`,
  );

  console.log("legal-own-bypass.hop.test.ts: ok");
}

void main();
