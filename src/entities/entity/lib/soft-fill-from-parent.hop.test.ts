/**
 * Soft-fill on child create: only the parent-entity link, never sibling relations.
 * Run: npx --yes vite-node src/entities/entity/lib/soft-fill-from-parent.hop.test.ts
 */
import { softFillRelationsFromParentRecord } from "./soft-fill-from-parent";
import {
  parseEntityRelationIds,
  serializeEntityRelationIds,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "../model/types";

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
  partial: Pick<Entity, "id" | "name"> & Partial<Pick<Entity, "fields">>,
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
    schemaVersion: 1,
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const users = entity({ id: "entity-users", name: "Пользователи" });
  const legal = entity({ id: "entity-legal", name: "Юрлица" });
  const tasks = entity({
    id: "entity-tasks",
    name: "Задачи",
    fields: [
      field({
        id: "field-task-assignee",
        name: "Исполнитель",
        type: "relation",
        relationEntityId: users.id,
      }),
      field({
        id: "field-task-company",
        name: "Компания-заказчик",
        type: "relation",
        relationEntityId: legal.id,
      }),
    ],
  });
  const subtasks = entity({
    id: "entity-subtasks",
    name: "Подзадачи",
    fields: [
      field({
        id: "field-subtask-parent",
        name: "Задача",
        type: "belonging",
        relationEntityId: tasks.id,
      }),
      field({
        id: "field-subtask-assignee",
        name: "Исполнитель",
        type: "relation",
        relationEntityId: users.id,
      }),
      field({
        id: "field-subtask-company",
        name: "Компания-заказчик",
        type: "relation",
        relationEntityId: legal.id,
      }),
    ],
  });

  const parent = record("task-1", {
    "field-task-assignee": serializeEntityRelationIds(["user-andrey"]),
    "field-task-company": serializeEntityRelationIds(["legal-ipk"]),
  });

  const filled = softFillRelationsFromParentRecord({
    childEntity: subtasks,
    childValues: {
      "field-subtask-parent": "",
      "field-subtask-assignee": "",
      "field-subtask-company": "",
    },
    parentEntity: tasks,
    parentRecord: parent,
    entities: [users, legal, tasks, subtasks],
  });

  assert(
    parseEntityRelationIds(filled["field-subtask-parent"]).join() === "task-1",
    "parent task link is soft-filled",
  );
  assert(
    parseEntityRelationIds(filled["field-subtask-assignee"]).length === 0,
    "assignee stays empty for free pick",
  );
  assert(
    parseEntityRelationIds(filled["field-subtask-company"]).length === 0,
    "company stays empty for free pick",
  );

  console.log("soft-fill-from-parent.hop.test.ts: ok");
}

main();
