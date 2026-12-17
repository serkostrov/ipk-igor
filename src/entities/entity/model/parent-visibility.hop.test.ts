/**
 * Parent-link resolution for entity tabs (сквозное отображение).
 * Run: npx --yes vite-node src/entities/entity/model/parent-visibility.hop.test.ts
 */
import {
  listChildLinkFieldsToParent,
  resolveEntityTabParentLinkFieldId,
  resolveEntityTabParentLinkFieldIds,
} from "./parent-visibility";
import type { Entity, EntityField, EntityTab } from "./types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<
      Pick<EntityField, "relationEntityId" | "showOnRecord" | "showOnCreate">
    >,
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
    showOnRecord: partial.showOnRecord ?? true,
    showOnCreate: partial.showOnCreate ?? true,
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

function tab(parentLinkFieldId: string | null): EntityTab {
  return {
    id: "tab-1",
    name: "Заявки",
    locked: false,
    kind: "entity",
    linkedEntityId: "requests",
    parentLinkFieldId,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
  };
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const requests = entity({
    id: "requests",
    name: "Заявка",
    fields: [
      field({
        id: "req-deal",
        name: "Сделка",
        type: "relation",
        relationEntityId: "deals",
      }),
      field({
        id: "req-project-visible",
        name: "Проект",
        type: "relation",
        relationEntityId: "projects",
      }),
      field({
        id: "req-project-hidden",
        name: "Проект",
        type: "relation",
        relationEntityId: "projects",
        showOnRecord: false,
        showOnCreate: false,
      }),
    ],
  });

  assert(
    listChildLinkFieldsToParent(requests, "projects").length === 2,
    "two project links",
  );

  // Hidden tab-link configured → prefer visible twin for writes/presets.
  assert(
    resolveEntityTabParentLinkFieldId(
      tab("req-project-hidden"),
      requests,
      "projects",
    ) === "req-project-visible",
    "prefer visible project field",
  );

  // Discovery unions both fields (preferred first).
  assert(
    resolveEntityTabParentLinkFieldIds(
      tab("req-project-hidden"),
      requests,
      "projects",
    ).join(",") === "req-project-visible,req-project-hidden",
    "union visible then hidden",
  );

  // Wrong configured target is ignored; deal still resolves.
  assert(
    resolveEntityTabParentLinkFieldId(
      tab("req-project-visible"),
      requests,
      "deals",
    ) === "req-deal",
    "ignore wrong configured when resolving deal",
  );

  assert(
    resolveEntityTabParentLinkFieldId(tab(null), requests, "deals") ===
      "req-deal",
    "infer deal when unset",
  );

  console.log("parent-visibility.hop.test.ts: ok");
}

main();
