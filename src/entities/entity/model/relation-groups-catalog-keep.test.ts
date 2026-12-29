/**
 * Stored «Стадия/отделы» ids stay when the current context has not resolved
 * the catalog row. A filled stage root is not a label leaf.
 * Run: npx --yes vite-node src/entities/entity/model/relation-groups-catalog-keep.test.ts
 */
import {
  collectRelationGroupsAllIds,
  keepStoredRelationGroupsCatalogId,
  pruneEntityRelationGroupsNodes,
  serializeEntityRelationGroups,
} from "./relation-groups";
import {
  markEntityRecordsLoaded,
  setEntityRecordsLoadStatus,
} from "./record-load-status";
import { sanitizeEntityRelationGroupsFieldValue } from "./field-value";
import type { Entity, EntityField, EntityRecord } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  keepStoredRelationGroupsCatalogId(false, false),
  "missing catalog row keeps the stored id",
);
assert(
  keepStoredRelationGroupsCatalogId(true, false),
  "resolved catalog row keeps the stored id",
);
assert(
  !keepStoredRelationGroupsCatalogId(true, true),
  "resolved ghost row is dropped",
);

const filled = [
  {
    id: "stage-rd",
    children: [{ id: "dept-gp", children: [] }],
  },
  { id: "stage-tr", children: [] },
];
assert(
  collectRelationGroupsAllIds(filled).join(",") === "stage-rd,dept-gp,stage-tr",
  "all ids include filled stage roots and nested departments",
);

const prunedUnknown = pruneEntityRelationGroupsNodes(filled, (id) =>
  keepStoredRelationGroupsCatalogId(id === "stage-tr", false),
);
assert(
  serializeEntityRelationGroups(prunedUnknown).includes("stage-rd"),
  "prune keeps a filled stage that the context has not resolved",
);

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
  } as unknown as Entity;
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
  id: "entity-stages-keep",
  name: "Стадии",
  fields: [stageName],
  records: [],
});
const groupsField = field({
  id: "field-groups-keep",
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
  id: "entity-review-keep",
  name: "Разбор",
  fields: [groupsField],
});
const value = JSON.stringify([
  { id: "list-otr", children: [{ id: "dept-gp", children: [] }] },
  { id: "list-osk", children: [] },
]);

setEntityRecordsLoadStatus(stages.id, "loaded");
const keptEmptyCatalog = sanitizeEntityRelationGroupsFieldValue(
  groupsField,
  value,
  [review, stages],
);
assert(
  keptEmptyCatalog.includes("list-otr") &&
    keptEmptyCatalog.includes("list-osk"),
  "loaded empty catalog keeps stored stages",
);

stages.records = [record("list-otr", { [stageName.id]: "ОТР" })];
markEntityRecordsLoaded(stages.id);
const prunedPartial = sanitizeEntityRelationGroupsFieldValue(
  groupsField,
  value,
  [review, stages],
);
assert(
  prunedPartial.includes("list-otr"),
  "loaded catalog keeps the present stage",
);
assert(
  !prunedPartial.includes("list-osk"),
  "loaded catalog still drops a stage missing from a non-empty store",
);

console.log("relation-groups-catalog-keep.test.ts ok");
