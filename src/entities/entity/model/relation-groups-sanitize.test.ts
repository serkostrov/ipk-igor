/**
 * Relation-group ids missing from an unloaded catalog must stay.
 * Run: npx --yes vite-node src/entities/entity/model/relation-groups-sanitize.test.ts
 */
import {
  collectRelationLabelRefs,
  sanitizeEntityRelationGroupsFieldValue,
} from "./field-value";
import {
  markEntityRecordsLoaded,
  setEntityRecordsLoadStatus,
} from "./record-load-status";
import type { Entity, EntityField, EntityRecord } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> & Partial<EntityField>,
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

const stageName = field({
  id: "field-stage-name",
  name: "Название",
  type: "text",
  locked: true,
});
const stages = entity({
  id: "entity-stages",
  name: "Стадии",
  fields: [stageName],
  records: [],
});

const groupsField = field({
  id: "field-groups",
  name: "Стадия/отделы",
  type: "relationGroups",
  relationGroups: {
    levels: [
      {
        id: "level-stages",
        layout: "column",
        source: { kind: "entity", entityId: stages.id, limitFieldId: null },
        defaultIds: [],
        displayFieldIds: [],
      },
    ],
  },
});

const review = entity({
  id: "entity-review",
  name: "Разбор",
  fields: [groupsField],
});

const value = JSON.stringify([
  { id: "list-otr", children: [] },
  { id: "list-osk", children: [] },
]);

setEntityRecordsLoadStatus(stages.id, "unloaded");
const kept = sanitizeEntityRelationGroupsFieldValue(groupsField, value, [
  review,
  stages,
]);
assert(
  kept.includes("list-otr") && kept.includes("list-osk"),
  "unloaded catalog keeps stored stages",
);

setEntityRecordsLoadStatus(stages.id, "loaded");
const keptEmptyLoaded = sanitizeEntityRelationGroupsFieldValue(
  groupsField,
  value,
  [review, stages],
);
assert(
  keptEmptyLoaded.includes("list-otr") && keptEmptyLoaded.includes("list-osk"),
  "loaded empty catalog keeps stored stages",
);

stages.records = [record("list-otr", { [stageName.id]: "ОТР" })];
markEntityRecordsLoaded(stages.id);
const pruned = sanitizeEntityRelationGroupsFieldValue(groupsField, value, [
  review,
  stages,
]);
assert(pruned.includes("list-otr"), "loaded catalog keeps the present stage");
assert(!pruned.includes("list-osk"), "loaded catalog drops the missing stage");

const refs = collectRelationLabelRefs(
  review,
  [record("record-review", { [groupsField.id]: value })],
  [review, stages],
);
assert(
  refs.some(
    (item) =>
      item.entityId === stages.id &&
      item.ids.includes("list-otr") &&
      item.ids.includes("list-osk"),
  ),
  "relationGroups ids are primed for labels",
);

console.log("relation-groups-sanitize.test.ts ok");
