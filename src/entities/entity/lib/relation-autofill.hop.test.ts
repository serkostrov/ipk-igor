/**
 * Relation autofill: mappings, first id, overwrite, empty related.
 * Run: npx --yes vite-node src/entities/entity/lib/relation-autofill.hop.test.ts
 */
import {
  applyRelationAutofill,
  canMapRelationAutofillFields,
  canRelationAutofill,
  getRelationAutofillButtonLabel,
  getRelationAutofillMappings,
  getRelationAutofillSourceFields,
  getRelationAutofillSourceRecordId,
  normalizeRelationAutofillConfig,
  resolveRelationAutofillSourceValue,
} from "./relation-autofill";
import type { Entity, EntityField, EntityRecord } from "../model/types";

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<
      Pick<
        EntityField,
        | "relationEntityId"
        | "relationMultiple"
        | "relationAutofill"
        | "listOptions"
        | "listSourceFieldId"
      >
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
    listOptions: partial.listOptions ?? [],
    listSourceFieldId: partial.listSourceFieldId ?? null,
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

function main() {
  const contracts = entity({
    id: "contracts",
    name: "Договор",
    fields: [
      field({ id: "c-name", name: "Название", type: "text" }),
      field({
        id: "c-project",
        name: "Проект",
        type: "relation",
        relationEntityId: "projects",
      }),
      field({ id: "c-vat", name: "Ставка НДС", type: "number" }),
      field({
        id: "c-vat-formula",
        name: "НДС формула",
        type: "formula",
        formula: { expression: "{{c-vat}}", decimals: 2 },
      } as Partial<EntityField> & Pick<EntityField, "id" | "name" | "type">),
      field({ id: "c-note", name: "Комментарий", type: "textarea" }),
    ],
  });

  const projects = entity({
    id: "projects",
    name: "Проект",
    fields: [field({ id: "p-name", name: "Название", type: "text" })],
  });

  const payments = entity({
    id: "payments",
    name: "Платёж",
    fields: [
      field({
        id: "pay-contract",
        name: "Договор",
        type: "relation",
        relationEntityId: "contracts",
        relationAutofill: {
          mappings: [
            { sourceFieldId: "c-project", targetFieldId: "pay-project" },
            { sourceFieldId: "c-vat", targetFieldId: "pay-vat" },
          ],
        },
      }),
      field({
        id: "pay-project",
        name: "Проект",
        type: "relation",
        relationEntityId: "projects",
      }),
      field({ id: "pay-vat", name: "Ставка НДС", type: "number" }),
      field({ id: "pay-amount", name: "Сумма", type: "number" }),
    ],
  });

  const entitiesList = [contracts, projects, payments];
  const bridge = payments.fields[0]!;

  assert(getRelationAutofillMappings(bridge).length === 2, "two mappings");
  assert(
    normalizeRelationAutofillConfig({ mappings: [] }) === undefined,
    "empty config cleared",
  );
  assert(
    getRelationAutofillSourceRecordId(bridge, {
      "pay-contract": "c1,c2",
    }) === "c1",
    "first related id",
  );
  assert(
    canRelationAutofill(payments, bridge, { "pay-contract": "c1" }),
    "can autofill when selected",
  );
  assert(
    !canRelationAutofill(payments, bridge, { "pay-contract": "" }),
    "cannot autofill when empty",
  );

  // Destination-side config: Project is filled from Contract.Project via button on Contract.
  const payWithFrom = entity({
    id: "payments",
    name: "Платёж",
    fields: [
      field({
        id: "pay-contract",
        name: "Договор",
        type: "relation",
        relationEntityId: "contracts",
      }),
      field({
        id: "pay-project",
        name: "Проект",
        type: "relation",
        relationEntityId: "projects",
        autofillFrom: {
          relationFieldId: "pay-contract",
          sourceFieldId: "c-project",
        },
      } as Partial<EntityField> & Pick<EntityField, "id" | "name" | "type">),
      field({ id: "pay-vat", name: "Ставка НДС", type: "number" }),
    ],
  });
  assert(
    canRelationAutofill(payWithFrom, payWithFrom.fields[0]!, {
      "pay-contract": "c1",
    }),
    "destination autofillFrom enables bridge button",
  );
  const filledFrom = applyRelationAutofill({
    entity: payWithFrom,
    field: payWithFrom.fields[0]!,
    values: {
      "pay-contract": "c1",
      "pay-project": "",
      "pay-vat": "10",
    },
    entities: [contracts, projects, payWithFrom],
    relatedRecord: record("c1", {
      "c-project": "proj-9",
      "c-vat": "22",
    }),
  });
  assert(filledFrom["pay-project"] === "proj-9", "autofillFrom fills project");

  const sourceProject = contracts.fields.find((f) => f.id === "c-project")!;
  const targetProject = payments.fields.find((f) => f.id === "pay-project")!;
  const sourceVat = contracts.fields.find((f) => f.id === "c-vat")!;
  const targetVat = payments.fields.find((f) => f.id === "pay-vat")!;

  assert(
    canMapRelationAutofillFields(
      payments,
      contracts,
      sourceProject,
      targetProject,
      "pay-contract",
      entitiesList,
    ),
    "project→project compatible",
  );
  assert(
    canMapRelationAutofillFields(
      payments,
      contracts,
      sourceVat,
      targetVat,
      "pay-contract",
      entitiesList,
    ),
    "vat→vat compatible",
  );
  assert(
    !canMapRelationAutofillFields(
      payments,
      contracts,
      sourceProject,
      targetVat,
      "pay-contract",
      entitiesList,
    ),
    "project→vat incompatible",
  );

  const sourceFields = getRelationAutofillSourceFields(contracts);
  assert(
    sourceFields.some((item) => item.id === "c-project"),
    "relation is offered as source",
  );
  assert(
    sourceFields.some((item) => item.id === "c-vat-formula"),
    "formula is offered as source",
  );

  const sourceFormula = contracts.fields.find(
    (item) => item.id === "c-vat-formula",
  )!;
  assert(
    canMapRelationAutofillFields(
      payments,
      contracts,
      sourceFormula,
      targetVat,
      "pay-contract",
      entitiesList,
    ),
    "formula→number compatible",
  );

  const formulaValue = resolveRelationAutofillSourceValue(
    contracts,
    record("c1", { "c-vat": "22" }),
    sourceFormula,
    targetVat,
    entitiesList,
  );
  assert(formulaValue === "22" || formulaValue === "22,00", "formula resolves");

  const filled = applyRelationAutofill({
    entity: payments,
    field: bridge,
    values: {
      "pay-contract": "c1",
      "pay-project": "",
      "pay-vat": "10",
      "pay-amount": "100",
    },
    entities: entitiesList,
    relatedRecord: record("c1", {
      "c-project": "proj-1",
      "c-vat": "22",
      "c-note": "ignored",
    }),
  });
  assert(filled["pay-project"] === "proj-1", "project overwritten");
  assert(filled["pay-vat"] === "22", "vat overwritten");
  assert(filled["pay-amount"] === "100", "unmapped amount kept");
  assert(filled["pay-contract"] === "c1", "bridge kept");

  const cleared = applyRelationAutofill({
    entity: payments,
    field: bridge,
    values: {
      "pay-contract": "c1",
      "pay-project": "keep",
      "pay-vat": "10",
    },
    entities: entitiesList,
    relatedRecord: record("c1", {
      "c-project": "",
      "c-vat": "",
    }),
  });
  assert(cleared["pay-project"] === "", "empty source clears target");
  assert(cleared["pay-vat"] === "", "empty vat clears target");

  assert(
    getRelationAutofillButtonLabel(contracts) === "Автозаполнить из «Договор»",
    "button label from entity name",
  );
  assert(
    getRelationAutofillButtonLabel(null) === "Автозаполнить из связи",
    "fallback button label",
  );

  console.log("relation-autofill.hop.test.ts: ok");
}

main();
