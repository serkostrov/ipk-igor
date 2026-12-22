import {
  formatRecordFieldValue,
  getEntityPreviewValueContext,
  getRecordFieldIds,
  getRecordFieldIsoDate,
  getRecordFieldNumber,
} from "./field-value";
import {
  createServerValueContext,
  toEntityRecord,
  type ErRecordSource,
} from "./server-value-context";
import type { ErPageResult, ErRecordView, ErViewerContext } from "./er-types";
import {
  createEntityNameField,
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
} from "./types";

function assertEqual<T>(actual: T, expected: T, message?: string) {
  if (actual !== expected) {
    throw new Error(
      `${message ?? "Assertion failed"}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`,
    );
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message?: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(`${message ?? "Assertion failed"}: ${left} !== ${right}`);
  }
}

function makeField(
  overrides: Partial<EntityField> & Pick<EntityField, "id" | "name" | "type">,
): EntityField {
  return {
    ...createEntityNameField(overrides.id),
    required: false,
    locked: false,
    showInTable: true,
    showOnCreate: true,
    ...overrides,
  };
}

function makeEntity(
  overrides: Partial<Entity> & Pick<Entity, "id" | "name" | "fields">,
): Entity {
  return {
    namePlural: overrides.name,
    description: "",
    nameTemplate: "",
    views: ["table"],
    defaultView: "table",
    headerFieldId: null,
    kanbanFieldId: null,
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    kanbanSumFieldId: null,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    tabs: [],
    fieldGroups: [],
    systemKey: null,
    locked: false,
    parentEntityId: null,
    recordColumns: 2,
    recordsDisplay: "table",
    timeTracking: null,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
    records: [],
    ...overrides,
  };
}

function makeViewer(today = "2026-12-21"): ErViewerContext {
  return {
    authUserId: "auth-1",
    profile: {
      id: "user-rec-1",
      entityId: "entity-system-users",
      values: { "field-user-name": "Иван Петров" },
      cells: {},
      cellIds: {},
      cellErrors: {},
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      authUserId: "auth-1",
      createdBy: "auth-1",
      schemaVersion: 1,
    },
    roleId: "role-admin",
    isAdmin: true,
    role: null,
    departmentIds: [],
    legalEntityIds: [],
    today,
    systemEntityIds: {
      users: "entity-system-users",
      departments: null,
      legalEntities: null,
      tkpAnalysis: null,
      deptCalculations: null,
      commercialGroups: [],
    },
  };
}

// ─── Fixtures ──────────────────────────────────────────────────────────────────

const companyNameField = makeField({
  id: "f-company-name",
  name: "Название",
  type: "text",
  locked: true,
});
const companyEntity = makeEntity({
  id: "ent-companies",
  name: "Компании",
  fields: [companyNameField],
  // Legacy store has records that MUST NOT leak through server context (T7).
  records: [
    {
      id: "comp-legacy",
      values: { "f-company-name": "Устаревшая компания из стора" },
      createdAt: null,
      authUserId: null,
      createdBy: null,
      schemaVersion: 1,
    },
  ],
});

const childDealField = makeField({
  id: "f-child-deal",
  name: "Сделка",
  type: "relation",
  relationEntityId: "ent-deals",
});
const childAmountField = makeField({
  id: "f-child-amount",
  name: "Сумма",
  type: "number",
});
const childEntity = makeEntity({
  id: "ent-payments",
  name: "Оплаты",
  fields: [
    makeField({
      id: "f-child-name",
      name: "Название",
      type: "text",
      locked: true,
    }),
    childDealField,
    childAmountField,
  ],
  // Legacy store has children that MUST NOT be summed locally in server context.
  records: [
    {
      id: "pay-legacy-1",
      values: {
        "f-child-name": "Платёж 1",
        "f-child-deal": "deal-1",
        "f-child-amount": "10",
      },
      createdAt: null,
      authUserId: null,
      createdBy: null,
      schemaVersion: 1,
    },
  ],
});

const dealNameField = makeField({
  id: "f-deal-name",
  name: "Название",
  type: "text",
  locked: true,
});
const dealPriceField = makeField({
  id: "f-deal-price",
  name: "Цена",
  type: "number",
});
const dealQtyField = makeField({
  id: "f-deal-qty",
  name: "Кол-во",
  type: "number",
});
const dealCompanyField = makeField({
  id: "f-deal-company",
  name: "Компания",
  type: "relation",
  relationEntityId: "ent-companies",
});
const dealTotalFormula = makeField({
  id: "f-deal-total",
  name: "Итого",
  type: "formula",
  formula: {
    expression: "{{f-deal-price}} * {{f-deal-qty}}",
    decimals: 0,
  },
});
const dealPaidRollup = makeField({
  id: "f-deal-paid",
  name: "Оплачено",
  type: "rollup",
  rollup: {
    sourceEntityId: "ent-payments",
    linkFieldId: "f-child-deal",
    aggregation: "sum",
    valueFieldId: "f-child-amount",
    conditions: [],
    decimals: 0,
  },
});
const dealBalanceFormula = makeField({
  id: "f-deal-balance",
  name: "Остаток",
  type: "formula",
  formula: {
    expression: "{{f-deal-total}} - {{f-deal-paid}}",
    decimals: 0,
  },
});
const dealDateFormula = makeField({
  id: "f-deal-due",
  name: "Дата оплаты",
  type: "formula",
  formula: {
    expression: "TODAY()",
    resultType: "date",
    decimals: 0,
  },
});
const dealBrokenFormula = makeField({
  id: "f-deal-broken",
  name: "Ошибочная формула",
  type: "formula",
  formula: {
    expression: "1 / 0",
    decimals: 2,
  },
});
const dealLookupField = makeField({
  id: "f-deal-company-lookup",
  name: "Компания (lookup)",
  type: "lookup",
  lookup: {
    relationFieldId: "f-deal-company",
    targetFieldId: "f-company-name",
  },
});

const dealEntity = makeEntity({
  id: "ent-deals",
  name: "Сделки",
  fields: [
    dealNameField,
    dealPriceField,
    dealQtyField,
    dealCompanyField,
    dealTotalFormula,
    dealPaidRollup,
    dealBalanceFormula,
    dealDateFormula,
    dealBrokenFormula,
    dealLookupField,
  ],
});

const usersEntity = makeEntity({
  id: "entity-system-users",
  name: "Пользователи",
  fields: [
    makeField({
      id: "field-user-name",
      name: "Название",
      type: "text",
      locked: true,
    }),
  ],
});

const entities = [usersEntity, companyEntity, childEntity, dealEntity];

const dealView: ErRecordView = {
  id: "deal-1",
  entityId: "ent-deals",
  values: {
    "f-deal-name": "Сделка №1",
    "f-deal-price": "100",
    "f-deal-qty": "2",
    "f-deal-company": "comp-42",
  },
  cells: {
    // Deliberately different from local 100 * 2 = 200 to prove server cell is read directly!
    "f-deal-total": 999,
    // Server rollup = 75 (even though childEntity isn't in sources and legacy store has 10)
    "f-deal-paid": 75,
    "f-deal-balance": 924,
    "f-deal-due": "2026-12-31",
    "f-deal-broken": 123,
    "f-deal-company-lookup": "ООО Альфа",
  },
  cellIds: {
    "f-deal-company-lookup": ["comp-42"],
  },
  cellErrors: {
    "f-deal-broken": "div_by_zero",
  },
  createdAt: "2026-12-20T10:00:00Z",
  updatedAt: "2026-12-20T12:00:00Z",
  authUserId: "auth-1",
  createdBy: "auth-1",
  schemaVersion: 1,
};

const pageData: ErPageResult = {
  items: [dealView],
  total: { visible: 1, filtered: 1, hidden: 0 },
  labels: {
    "comp-42": {
      entityId: "ent-companies",
      label: "ООО Альфа",
      values: { "f-company-name": "ООО Альфа" },
    },
  },
  aggregates: {},
  facets: {},
  permissions: {
    read: true,
    create: true,
    update: true,
    delete: true,
    fields: {},
  },
};

const sources: ErRecordSource[] = [
  { kind: "page", entityId: "ent-deals", data: pageData },
];

// ─── Tests ─────────────────────────────────────────────────────────────────────

const ctx = createServerValueContext({
  entities,
  viewer: makeViewer(),
  sources,
});
const dealRecord = toEntityRecord(dealView);

// (1) formatRecordFieldValue for `formula` returns server cell without recomputing
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealTotalFormula),
  "999",
  "formula should render server cell (999) rather than locally computing 100 * 2 = 200",
);
assertEqual(
  getRecordFieldNumber(ctx, dealEntity, dealRecord, dealTotalFormula),
  999,
  "getRecordFieldNumber should return server cell for formula",
);
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealPaidRollup),
  "75",
  "rollup should render server cell (75)",
);
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealBrokenFormula),
  "—",
  "cellErrors entry must render as em-dash",
);
assertEqual(
  getRecordFieldIsoDate(ctx, dealEntity, dealRecord, dealDateFormula),
  "2026-12-31",
  "date formula should read ISO date from server cell",
);
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealDateFormula),
  "31.12.2026",
  "date formula should format server ISO date",
);
assertDeepEqual(
  getRecordFieldIds(ctx, dealEntity, dealRecord, dealLookupField),
  ["comp-42"],
  "lookup getRecordFieldIds should read from serverCellIds",
);
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealLookupField),
  "ООО Альфа",
  "lookup formatRecordFieldValue should read from serverCells",
);

// (2) With formulaSource: "local" (and via getEntityPreviewValueContext), formula
//     recomputes from draft values while rollup still reads from server
const previewCtx = getEntityPreviewValueContext(ctx);
assertEqual(previewCtx.formulaSource, "local");

const draftDealRecord = {
  ...dealRecord,
  values: {
    ...dealRecord.values,
    "f-deal-price": "150",
    "f-deal-qty": "3",
  },
};

assertEqual(
  formatRecordFieldValue(
    previewCtx,
    dealEntity,
    draftDealRecord,
    dealTotalFormula,
  ),
  "450",
  "local preview formula should recompute from draft values (150 * 3 = 450)",
);
assertEqual(
  formatRecordFieldValue(
    previewCtx,
    dealEntity,
    draftDealRecord,
    dealPaidRollup,
  ),
  "75",
  "rollup must still come from server cell in local preview mode (not 10 from legacy store, not 0)",
);
assertEqual(
  formatRecordFieldValue(
    previewCtx,
    dealEntity,
    draftDealRecord,
    dealBalanceFormula,
  ),
  "375",
  "formula referencing both local formula (450) and server rollup (75) should compute 375",
);

// Also verify explicit formulaSource: "local" passed to createServerValueContext
const explicitLocalCtx = createServerValueContext({
  entities,
  viewer: makeViewer(),
  sources,
  formulaSource: "local",
});
assertEqual(
  formatRecordFieldValue(
    explicitLocalCtx,
    dealEntity,
    draftDealRecord,
    dealTotalFormula,
  ),
  "450",
);
assertEqual(
  formatRecordFieldValue(
    explicitLocalCtx,
    dealEntity,
    draftDealRecord,
    dealPaidRollup,
  ),
  "75",
);

// (3) resolveRelationRecordLabel resolves label from server `labels` stub
assertEqual(
  resolveRelationRecordLabel(companyEntity, "comp-42", entities, ctx),
  "ООО Альфа",
  "resolveRelationRecordLabel should resolve stub from server labels",
);
assertEqual(
  formatRecordFieldValue(ctx, dealEntity, dealRecord, dealCompanyField),
  "ООО Альфа",
  "formatRecordFieldValue for relation field should display label from server labels",
);

// Also verify template-based label stub where server pre-resolved `label.label`
const templatedEntity = makeEntity({
  id: "ent-templated",
  name: "Договоры",
  nameTemplate: "{{f-tpl-rel}}",
  fields: [
    makeField({
      id: "f-tpl-name",
      name: "Название",
      type: "text",
      locked: true,
    }),
    makeField({
      id: "f-tpl-rel",
      name: "Компания",
      type: "relation",
      relationEntityId: "ent-companies",
    }),
  ],
});
const tplCtx = createServerValueContext({
  entities: [...entities, templatedEntity],
  viewer: makeViewer(),
  sources: [],
  labels: {
    "tpl-1": {
      entityId: "ent-templated",
      label: "Договор — ООО Альфа",
      values: { "f-tpl-name": "", "f-tpl-rel": "comp-42" },
    },
  },
});
assertEqual(
  resolveRelationRecordLabel(
    templatedEntity,
    "tpl-1",
    [...entities, templatedEntity],
    tplCtx,
  ),
  "Договор — ООО Альфа",
  "templated entity label stub should resolve server-computed label",
);

// (4) T7: getRecords(otherEntityId) returns 0 records for entities not delivered in sources,
//     even when legacy `entity.records` has items or `labels` has stubs for that entity.
assertEqual(
  ctx.getRecords("ent-deals").length,
  1,
  "delivered page entity should have its 1 server record",
);
assertEqual(
  ctx.getRecords("ent-payments").length,
  0,
  "unrequested entity must return 0 records despite non-empty legacy entity.records",
);
assertEqual(
  ctx.getRecords("ent-companies").length,
  0,
  "entity present only in labels stubs must return 0 records from getRecords()",
);
assertEqual(
  ctx.getRecords("entity-system-users").length,
  0,
  "viewer profile stub must not populate getRecords(users)",
);

console.log("server-value-context.test.ts: PASS");
