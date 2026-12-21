/**
 * SQL kernel record labels (`er_labels`) parity tests (Stream A, A-11)
 * on in-memory PGlite. Cross-checks `er_labels` and `er_record_label_text`
 * against TypeScript `computeRecordLabel` / `resolveRelationRecordLabel`
 * (`types.ts:2446-2526`).
 *
 * Run: npm run test:sql
 */
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import type { ErLabels } from "./er-types";
import {
  computeRecordLabel,
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "./types";

const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const VISIBILITY_MIGRATION = "20261218192001_er_30_visibility.sql";
const CELLS_MIGRATION = "20261221140001_er_50_cells.sql";
const CONDITIONS_MIGRATION = "20261221150001_er_40_conditions.sql";
const LABELS_MIGRATION = "20261221161001_er_60_labels.sql";

function makeField(
  id: string,
  name: string,
  type: EntityField["type"],
  extra: Partial<EntityField> = {},
): EntityField {
  return {
    id,
    name,
    type,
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
    ...extra,
  } as EntityField;
}

function makeEntity(
  id: string,
  name: string,
  fields: EntityField[],
  records: EntityRecord[] = [],
  extra: Partial<Entity> = {},
): Entity {
  return {
    id,
    name,
    namePlural: name,
    description: "",
    nameTemplate: "",
    parentEntityId: null,
    systemKey: null,
    locked: false,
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
    recordColumns: 2,
    recordsDisplay: "table",
    fields,
    fieldGroups: [],
    tabs: [],
    records,
    timeTracking: null,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
    ...extra,
  } as Entity;
}

function makeRecord(id: string, values: Record<string, string>): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_CLIENT = "entity-client";
const ENT_DEAL = "entity-deal";
const ENT_PAYMENT = "entity-payment";
const ENT_SIMPLE = "entity-simple";

const CLIENT_ENTITY = makeEntity(
  ENT_CLIENT,
  "Клиент",
  [
    makeField("f-cl-name", "Название", "text", { locked: true }),
    makeField("f-cl-inn", "ИНН", "text"),
    makeField("f-cl-notes", "Заметки", "textarea"),
  ],
  [
    makeRecord("cl-1", {
      "f-cl-name": "ООО Север",
      "f-cl-inn": "7701000001",
      "f-cl-notes": "Секретная заметка не должна попасть в ErLabel.values",
    }),
  ],
);

// Entity with 3-field nameTemplate (list + number with unitSuffix + date)
const DEAL_ENTITY = makeEntity(
  ENT_DEAL,
  "Сделка",
  [
    makeField("f-dl-name", "Название", "text", { locked: true }),
    makeField("f-dl-type", "Тип", "list", {
      listOptions: [
        { id: "t-design", name: "ПИР", color: "", parentOptionId: null },
        { id: "t-build", name: "СМР", color: "", parentOptionId: null },
      ],
    }),
    makeField("f-dl-sum", "Сумма", "number", { decimals: 2, unitSuffix: "₽" }),
    makeField("f-dl-date", "Дата", "datetime"),
    makeField("f-dl-secret", "Внутреннее примечание", "text"),
  ],
  [
    makeRecord("dl-template-full", {
      "f-dl-name": "",
      "f-dl-type": "t-design",
      "f-dl-sum": "12500,5",
      "f-dl-date": "2026-06-15",
      "f-dl-secret": "Не должно попасть в values",
    }),
    makeRecord("dl-template-partial", {
      "f-dl-name": "",
      "f-dl-type": "t-build",
      "f-dl-sum": "",
      "f-dl-date": "",
      "f-dl-secret": "Тоже не должно попасть",
    }),
    makeRecord("dl-explicit-name", {
      "f-dl-name": "Спецдоговор №1",
      "f-dl-type": "t-design",
      "f-dl-sum": "500",
      "f-dl-secret": "Скрыто",
    }),
    makeRecord("dl-all-empty", {
      "f-dl-name": "",
      "f-dl-type": "",
      "f-dl-sum": "",
      "f-dl-date": "",
    }),
  ],
  { nameTemplate: "{{f-dl-type}} {{f-dl-sum}} {{f-dl-date}}" },
);

// Entity with relation in nameTemplate (points to CLIENT and DEAL)
const PAYMENT_ENTITY = makeEntity(
  ENT_PAYMENT,
  "Платёж",
  [
    makeField("f-p-name", "Название", "text", { locked: true }),
    makeField("f-p-client", "Клиент", "relation", {
      relationEntityId: ENT_CLIENT,
    }),
    makeField("f-p-deal", "Сделка", "relation", { relationEntityId: ENT_DEAL }),
    makeField("f-p-days", "Отсрочка", "daysCount"),
    makeField("f-p-extra", "Лишнее поле", "text"),
  ],
  [
    makeRecord("pay-1", {
      "f-p-name": "",
      "f-p-client": "cl-1",
      "f-p-deal": "dl-template-full",
      "f-p-days": '{"days":10,"kind":"work"}',
      "f-p-extra": "Не нужно для метки",
    }),
    makeRecord("pay-missing-rel", {
      "f-p-name": "",
      "f-p-client": "cl-deleted",
      "f-p-deal": "",
    }),
  ],
  { nameTemplate: "{{f-p-client}} · {{f-p-deal}} · {{f-p-days}}" },
);

const SIMPLE_ENTITY = makeEntity(
  ENT_SIMPLE,
  "Простая",
  [makeField("f-s-name", "Название", "text", { locked: true })],
  [
    makeRecord("s-ok", { "f-s-name": "Обычная запись" }),
    makeRecord("s-empty", { "f-s-name": "" }),
  ],
);

const ALL_ENTITIES = [
  CLIENT_ENTITY,
  DEAL_ENTITY,
  PAYMENT_ENTITY,
  SIMPLE_ENTITY,
];

async function seedDb(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const entity of ALL_ENTITIES) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      nameTemplate: entity.nameTemplate,
      fields: entity.fields,
    };
    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [entity.id, JSON.stringify(def)],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values)
         VALUES ($1, $2, $3::jsonb)`,
        [rec.id, entity.id, JSON.stringify(rec.values)],
      );
    }
  }
}

async function main() {
  const db = await newPgLite([
    FORMULA_MIGRATION,
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    CELLS_MIGRATION,
    CONDITIONS_MIGRATION,
    LABELS_MIGRATION,
  ]);

  try {
    await seedDb(db);

    const idsToFetch = [
      "s-ok",
      "s-empty",
      "cl-1",
      "dl-template-full",
      "dl-template-partial",
      "dl-explicit-name",
      "dl-all-empty",
      "pay-1",
      "pay-missing-rel",
      "rec-does-not-exist",
    ];

    const labels = await runJson<ErLabels>(
      db,
      "SELECT public.er_labels($1::text[])",
      [idsToFetch],
    );

    // 1. Missing id must be absent from ErLabels.
    assertJsonEqual(
      "rec-does-not-exist" in labels,
      false,
      "missing id is omitted from er_labels result",
    );

    // 2. Parity against TS computeRecordLabel for every existing record.
    const allRecs: Array<[Entity, EntityRecord]> = ALL_ENTITIES.flatMap((e) =>
      e.records.map((r) => [e, r] as [Entity, EntityRecord]),
    );
    for (const [entity, rec] of allRecs) {
      const entry = labels[rec.id];
      assertJsonEqual(entry != null, true, `er_labels contains ${rec.id}`);
      assertJsonEqual(
        entry!.entityId,
        entity.id,
        `er_labels[${rec.id}].entityId`,
      );
      const tsLabel = computeRecordLabel(entity, rec.values, ALL_ENTITIES);
      assertJsonEqual(
        entry!.label,
        tsLabel,
        `er_labels[${rec.id}].label parity with TS computeRecordLabel`,
      );
    }

    // 3. Explicit label spot-checks.
    assertJsonEqual(labels["s-ok"]!.label, "Обычная запись", "simple name");
    assertJsonEqual(
      labels["s-empty"]!.label,
      "Без названия",
      "empty -> Без названия",
    );
    assertJsonEqual(
      labels["dl-all-empty"]!.label,
      "Без названия",
      "all template fields empty -> Без названия",
    );
    assertJsonEqual(
      labels["dl-template-full"]!.label,
      "ПИР 12 500,5 ₽ 15.06.2026",
      "3-field nameTemplate (list + formatted number with unit + date)",
    );
    assertJsonEqual(
      labels["dl-template-partial"]!.label,
      "СМР",
      "partial nameTemplate drops empty parts and collapses spaces",
    );
    assertJsonEqual(
      labels["dl-explicit-name"]!.label,
      "Спецдоговор №1",
      "explicit name field overrides entity nameTemplate",
    );
    assertJsonEqual(
      labels["pay-1"]!.label,
      "ООО Север · ПИР 12 500,5 ₽ 15.06.2026 · 10 раб.",
      "relation in nameTemplate expands nested target nameTemplate recursively",
    );

    // 4. `values` contains ONLY label-needed fields (no unrelated fields leaked).
    assertJsonEqual(
      Object.keys(labels["cl-1"]!.values).sort(),
      ["f-cl-name"],
      "cl-1 values keeps only name field (excludes f-cl-inn, f-cl-notes)",
    );
    assertJsonEqual(
      Object.keys(labels["dl-template-full"]!.values).sort(),
      ["f-dl-date", "f-dl-name", "f-dl-sum", "f-dl-type"],
      "dl-template-full values keeps only name + template fields (excludes f-dl-secret)",
    );
    assertJsonEqual(
      Object.keys(labels["dl-explicit-name"]!.values).sort(),
      ["f-dl-name"],
      "dl-explicit-name values keeps only explicit name field (excludes template & secret)",
    );
    assertJsonEqual(
      Object.keys(labels["pay-1"]!.values).sort(),
      ["f-p-client", "f-p-days", "f-p-deal", "f-p-name"],
      "pay-1 values excludes f-p-extra",
    );

    // 5. Requesting ONLY pay-1 pulls nested target labels (cl-1 and dl-template-full) automatically!
    const nestedOnly = await runJson<ErLabels>(
      db,
      "SELECT public.er_labels(ARRAY['pay-1'])",
    );
    assertJsonEqual(
      Object.keys(nestedOnly).sort(),
      ["cl-1", "dl-template-full", "pay-1"],
      "er_labels(['pay-1']) pulls related template targets up to depth 3",
    );
    // Parity check with resolveRelationRecordLabel as well:
    const tsRelLabel = resolveRelationRecordLabel(
      PAYMENT_ENTITY,
      "pay-1",
      ALL_ENTITIES,
    );
    assertJsonEqual(
      nestedOnly["pay-1"]!.label,
      tsRelLabel,
      "parity with TS resolveRelationRecordLabel",
    );

    console.log("labels.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
