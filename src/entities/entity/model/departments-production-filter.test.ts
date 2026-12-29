/**
 * TKP department pickers keep only catalog rows whose «Сфера» is «Производство».
 * Run: npx --yes vite-node src/entities/entity/model/departments-production-filter.test.ts
 */
import {
  departmentProductionRelationFilter,
  withDepartmentProductionCatalogFilter,
} from "./departments";
import type { Entity, EntityField, EntityRelationFilter } from "./types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<Pick<EntityField, "listOptions">>,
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
    Partial<Pick<Entity, "namePlural" | "fields">>,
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

const departments = entity({
  id: "entity-departments",
  name: "Отдел",
  namePlural: "Отделы",
  fields: [
    field({
      id: "field-sphere",
      name: "Сфера",
      type: "list",
      listOptions: [
        {
          id: "opt-production",
          name: "Производство",
          color: "#22c55e",
          parentOptionId: null,
        },
      ],
    }),
  ],
});

const stages = entity({
  id: "entity-stages",
  name: "Стадия",
  namePlural: "Стадии проекта",
});

const production = departmentProductionRelationFilter(departments);
assert(production != null, "production filter is built from «Сфера»");
assert(
  production?.conditions[0]?.fieldId === "field-sphere" &&
    production.conditions[0]?.values?.[0] === "opt-production",
  "filter targets the production option",
);

const applied = withDepartmentProductionCatalogFilter(
  [departments, stages],
  departments,
  null,
);
assert(
  applied?.conditions[0]?.values?.[0] === "opt-production",
  "department level gets the production filter",
);

const stagesUntouched = withDepartmentProductionCatalogFilter(
  [departments, stages],
  stages,
  null,
);
assert(stagesUntouched == null, "stage catalog is not filtered by sphere");

const existing: EntityRelationFilter = {
  matches: [],
  conditions: [
    {
      id: "condition-other",
      fieldId: "field-other",
      operator: "notEmpty",
    },
  ],
};
const merged = withDepartmentProductionCatalogFilter(
  [departments, stages],
  departments,
  existing,
);
assert(
  merged?.conditions.length === 2,
  "existing department filter keeps its conditions",
);

const already: EntityRelationFilter = {
  matches: [],
  conditions: [
    {
      id: "condition-dept-sphere-production",
      fieldId: "field-sphere",
      operator: "in",
      values: ["opt-production"],
    },
  ],
};
const same = withDepartmentProductionCatalogFilter(
  [departments, stages],
  departments,
  already,
);
assert(same === already, "existing production filter is not duplicated");

console.log("departments-production-filter.test.ts: ok");
