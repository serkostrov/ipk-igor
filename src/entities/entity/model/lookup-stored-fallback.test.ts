/**
 * Lookup columns keep the value copied onto the host record when the related
 * record is absent from the value context.
 * Run: npx --yes vite-node src/entities/entity/model/lookup-stored-fallback.test.ts
 */
import {
  collectRelationLabelRefs,
  formatRecordFieldValue,
  getEntityValueContext,
} from "./field-value";
import type { Entity, EntityField, EntityRecord } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function field(
  partial: Pick<EntityField, "id" | "name" | "type"> &
    Partial<
      Pick<
        EntityField,
        | "relationEntityId"
        | "lookup"
        | "formula"
        | "unitSuffix"
        | "decimals"
        | "locked"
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
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: partial.unitSuffix ?? null,
    decimals: partial.decimals ?? 2,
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

const counterparty = entity({
  id: "counterparties",
  name: "Контрагент",
  fields: [
    field({ id: "cp-name", name: "Название", type: "text", locked: true }),
  ],
  records: [record("cp-1", { "cp-name": "Волгапетропроект" })],
});

const request = entity({
  id: "requests",
  name: "Заявка на оплату",
  fields: [
    field({
      id: "req-cp",
      name: "Контрагент",
      type: "relation",
      relationEntityId: "counterparties",
    }),
    field({
      id: "req-vat",
      name: "Ставка НДС",
      type: "number",
      unitSuffix: "%",
      decimals: 0,
    }),
  ],
  records: [
    record("req-1", {
      "req-cp": "cp-1",
      "req-vat": "22",
    }),
  ],
});

const paymentFields = [
  field({
    id: "pay-request",
    name: "Заявка на оплату",
    type: "relation",
    relationEntityId: "requests",
  }),
  field({
    id: "pay-cp",
    name: "Контрагент",
    type: "lookup",
    lookup: { relationFieldId: "pay-request", targetFieldId: "req-cp" },
  }),
  field({
    id: "pay-vat",
    name: "Ставка НДС",
    type: "lookup",
    lookup: { relationFieldId: "pay-request", targetFieldId: "req-vat" },
  }),
  field({ id: "pay-net", name: "Сумма", type: "number", decimals: 0 }),
  field({
    id: "pay-tax",
    name: "НДС",
    type: "formula",
    decimals: 0,
    formula: {
      expression: "{{pay-net}} * {{pay-vat}} / 100",
      decimals: 0,
    },
  }),
];

const paymentRecord = record("pay-1", {
  "pay-request": "req-1",
  "pay-cp": "cp-1",
  "pay-vat": "22",
  "pay-net": "800000",
});

const payment = entity({
  id: "payments",
  name: "Реестр платежа",
  fields: paymentFields,
  records: [paymentRecord],
});

const refs = collectRelationLabelRefs(
  payment,
  [paymentRecord],
  [payment, request, counterparty],
);
const refIds = new Map(refs.map((item) => [item.entityId, item.ids]));
assert(
  refIds.get("requests")?.includes("req-1"),
  "bridge request id is collected",
);
assert(
  refIds.get("counterparties")?.includes("cp-1"),
  "stored lookup counterparty id is collected",
);

const live = getEntityValueContext([payment, request, counterparty], null);
assert(
  formatRecordFieldValue(live, payment, paymentRecord, paymentFields[1]!) ===
    "Волгапетропроект",
  "live lookup shows the counterparty",
);

const withoutRequest = entity({
  id: "requests",
  name: "Заявка на оплату",
  fields: request.fields,
  records: [],
});
const fallbackCtx = getEntityValueContext(
  [payment, withoutRequest, counterparty],
  null,
);
assert(
  formatRecordFieldValue(
    fallbackCtx,
    payment,
    paymentRecord,
    paymentFields[1]!,
  ) === "Волгапетропроект",
  "stored counterparty is shown when the request is absent",
);
assert(
  formatRecordFieldValue(
    fallbackCtx,
    payment,
    paymentRecord,
    paymentFields[2]!,
  ) === "22 %",
  "stored VAT rate is shown when the request is absent",
);
const taxDisplay = formatRecordFieldValue(
  fallbackCtx,
  payment,
  paymentRecord,
  paymentFields[4]!,
).replace(/\s/g, " ");
assert(
  taxDisplay === "176 000",
  `VAT formula uses the stored rate when the request is absent, got ${taxDisplay}`,
);

const emptyPayment = record("pay-2", {
  "pay-request": "req-1",
  "pay-net": "800000",
});
assert(
  formatRecordFieldValue(
    fallbackCtx,
    payment,
    emptyPayment,
    paymentFields[1]!,
  ) === "—",
  "empty lookup stays empty when neither the request nor the slot is filled",
);

console.log("lookup-stored-fallback: ok");
