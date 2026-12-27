/**
 * SQL kernel cells part 1 parity tests (Stream A, A-09) on in-memory PGlite.
 * Cross-checks `er_schema_for_record`, `er_cell`, `er_record_cells`, and
 * `er_record_values_jsonb` for `formula`, `numberSum`, and `daysCount` against
 * TypeScript (`field-value.ts`, `field.ts`, `formula.ts`).
 *
 * Run: npm run test:sql
 */
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import {
  formatRecordFieldValue,
  getEntityValueContext,
  getFormulaResult,
  getRecordFieldFormulaValue,
  getRecordFieldIsoDate,
  getRecordFieldNumber,
} from "./field-value";
import type { ErCellValue, ErViewerContext } from "./er-types";
import type { Entity, EntityField, EntityRecord } from "./types";

const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const CELLS_MIGRATION = "20261221140001_er_50_cells.sql";
const FORMULA_DURATION_MIGRATION = "20261222210000_formula_duration.sql";
const TIME_TO_PUBLISH_MIGRATION =
  "20261222211000_dev_request_time_to_publish.sql";

const FIXED_TODAY = "2026-06-15";

const TEST_VIEWER: ErViewerContext = {
  authUserId: null,
  profile: null,
  roleId: "role-system-admin",
  isAdmin: true,
  role: null,
  departmentIds: [],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: "entity-system-users",
    departments: null,
    legalEntities: null,
    tkpAnalysis: null,
    deptCalculations: null,
    commercialGroups: [],
  },
};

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

function makeRecord(
  id: string,
  values: Record<string, string>,
  schemaVersion = 1,
): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    schemaVersion,
  };
}

function extractIsoDateLikeTs(raw: string | undefined): string | null {
  const s = (raw ?? "").trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1]!;
  const ru = s.match(/^(\d{2})\.(\d{2})\.(\d{4})(?:[ T].*)?$/);
  if (ru) return `${ru[3]}-${ru[2]}-${ru[1]}`;
  return null;
}

/** TS expected scalar cell value matching `er_cell` (mirrors `formatRecordFieldValue` + `getRecordFieldNumber`). */
function tsExpectedCell(
  entities: readonly Entity[],
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  today = FIXED_TODAY,
): ErCellValue {
  const ctx = { ...getEntityValueContext(entities, null), today };
  if (field.type === "numberSum") {
    const val = getRecordFieldNumber(ctx, entity, record, field);
    // Postgres sums in exact numeric (0.1 + 0.2 = 0.3), while JS float8 yields 0.30000000000000004.
    return val == null ? null : Math.round(val * 1e12) / 1e12;
  }
  if (field.type === "daysCount") {
    return getRecordFieldNumber(ctx, entity, record, field);
  }
  if (field.type === "formula") {
    if (field.formula?.resultType === "date") {
      return getRecordFieldIsoDate(ctx, entity, record, field);
    }
    const live = getFormulaResult(ctx, entity, record, field);
    if (typeof live === "string") {
      const date = extractIsoDateLikeTs(live);
      if (date) return date;
    }
    const num = getRecordFieldNumber(ctx, entity, record, field);
    if (num != null) return num;
    return extractIsoDateLikeTs(record.values[field.id]);
  }
  return getRecordFieldFormulaValue(ctx, entity, record, field);
}

const ENT_CLIENT = "entity-client";
const ENT_CALC = "entity-calc";
const ENT_VERSIONED = "entity-versioned";

const CLIENT_ENTITY = makeEntity(
  ENT_CLIENT,
  "Клиент",
  [makeField("f-cl-name", "Название", "text", { locked: true })],
  [makeRecord("cl-vip", { "f-cl-name": "VIP" })],
);

function makeFormula(
  expression: string,
  extra: Partial<NonNullable<EntityField["formula"]>> = {},
): NonNullable<EntityField["formula"]> {
  return { expression, decimals: 2, ...extra };
}

const CALC_FIELDS: EntityField[] = [
  makeField("f-a", "A", "number"),
  makeField("f-b", "B", "number"),
  makeField("f-c", "C", "number"),
  makeField("f-type", "Тип расчёта", "list", {
    listOptions: [
      { id: "opt-hours", name: "Часы", color: "", parentOptionId: null },
      { id: "opt-fix", name: "Фикс", color: "", parentOptionId: null },
    ],
  }),
  makeField("f-client", "Клиент", "relation", { relationEntityId: ENT_CLIENT }),
  makeField("f-flag", "Флаг", "boolean"),
  makeField("f-start", "Старт", "datetime"),
  makeField("f-days", "Дни", "daysCount"),
  // numberSum fields
  makeField("f-sum", "Сумма A+B+C", "numberSum", {
    sumFieldIds: ["f-a", "f-b", "f-c"],
  }),
  makeField("f-sum-manual", "Сумма с ручным", "numberSum", {
    sumFieldIds: ["f-a", "f-b"],
    allowManualInput: true,
  }),
  // formula fields
  makeField("f-div", "1/3 округление", "formula", {
    formula: makeFormula("{{f-a}} / {{f-b}}"),
  }),
  makeField("f-chain", "Цепочка через сумму", "formula", {
    formula: makeFormula("{{f-sum}} * 2 + {{f-div}}"),
  }),
  makeField("f-incomplete", "A - B (проверка пустого источника)", "formula", {
    formula: makeFormula("{{f-a}} - {{f-b}}"),
  }),
  makeField("f-manual", "Формула с ручным вводом", "formula", {
    allowManualInput: true,
    formula: makeFormula("{{f-a}} * 10"),
  }),
  makeField("f-if-active", "IF активная ветка", "formula", {
    formula: makeFormula('IF({{f-type}} = "Часы"; {{f-a}} * {{f-b}}; {{f-c}})'),
  }),
  makeField("f-coalesce", "COALESCE активный источник", "formula", {
    formula: makeFormula("COALESCE({{f-a}}; {{f-c}})"),
  }),
  makeField("f-rel-if", "IF по связи", "formula", {
    formula: makeFormula('IF({{f-client}} = "VIP"; 100; 10)'),
  }),
  makeField("f-bool-formula", "Булева формула", "formula", {
    formula: makeFormula("{{f-flag}} AND {{f-a}} > 5"),
  }),
  makeField("f-today-days", "Дней до TODAY", "formula", {
    formula: makeFormula("DAYS({{f-start}}; TODAY())"),
  }),
  makeField("f-end-date", "Дата окончания (date)", "formula", {
    formula: makeFormula("WORKDAY({{f-start}}; {{f-days}})", {
      resultType: "date",
    }),
  }),
  makeField("f-end-date-legacy", "Дата без resultType", "formula", {
    formula: makeFormula("ADDDAYS({{f-start}}; {{f-days}})"),
  }),
  // Cycle fields: cyc1 <-> cyc2 and self-cycle
  makeField("f-cyc1", "Цикл 1", "formula", {
    formula: makeFormula("{{f-cyc2}} + 1"),
  }),
  makeField("f-cyc2", "Цикл 2", "formula", {
    formula: makeFormula("{{f-cyc1}} + 1"),
  }),
  makeField("f-self-cyc", "Самоцикл", "formula", {
    formula: makeFormula("{{f-self-cyc}} + 1"),
  }),
  // Broken syntax formula
  makeField("f-broken", "Битая формула", "formula", {
    formula: makeFormula("1 +"),
  }),
  // Deferred A-16 computed fields (must return null + cellErrors = 'not_implemented')
  makeField("f-lkp", "Lookup заглушка", "lookup", {
    lookup: { relationFieldId: "f-client", targetFieldId: "f-cl-name" },
  }),
  makeField("f-rlp", "Rollup заглушка", "rollup", {
    rollup: {
      sourceEntityId: ENT_CLIENT,
      linkFieldId: "f-cl-name",
      aggregation: "count",
      valueFieldId: null,
      conditions: [],
      decimals: 2,
    },
  }),
  makeField("f-th", "Часы заглушка", "timeHours"),
  makeField("f-rth", "Связанные часы заглушка", "relatedTimeHours"),
];

const CALC_RECORDS: EntityRecord[] = [
  makeRecord("rec-full", {
    "f-a": "10",
    "f-b": "3",
    "f-c": "2,5",
    "f-type": "opt-hours",
    "f-client": "cl-vip",
    "f-flag": "true",
    "f-start": "2026-06-10",
    "f-days": '{"days":5,"kind":"work"}',
    "f-sum-manual": "999",
    "f-manual": "",
  }),
  makeRecord("rec-manual-override", {
    "f-a": "7",
    "f-b": "", // f-b blank -> f-incomplete is source-incomplete!
    "f-c": "42",
    "f-type": "opt-fix",
    "f-client": "",
    "f-flag": "false",
    "f-start": "",
    "f-days": '{"days":14,"kind":"calendar"}',
    "f-incomplete": "123,45", // stored fallback when source incomplete
    "f-manual": "555,5", // manual override beats 7 * 10 = 70
    "f-end-date": "2026-07-01", // stored date fallback when f-start is empty
  }),
  makeRecord("rec-empty-sources", {
    "f-a": "",
    "f-b": "",
    "f-c": "",
    "f-days": '{"days":3,"kind":"business"}',
    "f-sum-manual": "77,5", // manual fallback when all sumFieldIds are empty
  }),
  makeRecord("rec-days-edge", {
    "f-a": "0,1",
    "f-b": "0,2",
    "f-c": "",
    "f-days": "10,5", // JS catch fallback -> trunc(10.5) = 10
  }),
  makeRecord("rec-days-plain-int", {
    // Documented TS parity: JSON.parse("14") is a number (not object), so TS parseEntityDaysCount("14") -> null.
    "f-days": "14",
  }),
];

const CALC_ENTITY = makeEntity(ENT_CALC, "Расчёт", CALC_FIELDS, CALC_RECORDS);

// Versioned entity (N1): v1 = qty * 100, v2 = qty * 250, live (v3) = qty * 500
const VER_FIELD_QTY = makeField("fv-qty", "Количество", "number");
const VER_V1_DEF = makeEntity(
  ENT_VERSIONED,
  "Версионная",
  [
    VER_FIELD_QTY,
    makeField("fv-total", "Итого", "formula", {
      formula: makeFormula("{{fv-qty}} * 100"),
    }),
  ],
  [],
  { publishedVersion: 1 },
);
const VER_V2_DEF = makeEntity(
  ENT_VERSIONED,
  "Версионная",
  [
    VER_FIELD_QTY,
    makeField("fv-total", "Итого", "formula", {
      formula: makeFormula("{{fv-qty}} * 250"),
    }),
  ],
  [],
  { publishedVersion: 2 },
);
const VER_LIVE_ENTITY = makeEntity(
  ENT_VERSIONED,
  "Версионная",
  [
    VER_FIELD_QTY,
    makeField("fv-total", "Итого", "formula", {
      formula: makeFormula("{{fv-qty}} * 500"),
    }),
  ],
  [
    makeRecord("vr-1", { "fv-qty": "2" }, 1),
    makeRecord("vr-2", { "fv-qty": "2" }, 2),
    makeRecord("vr-3", { "fv-qty": "2" }, 3), // no snapshot -> falls back to live definition
  ],
  { publishedVersion: 3 },
);

const ALL_ENTITIES = [CLIENT_ENTITY, CALC_ENTITY, VER_LIVE_ENTITY];

async function seedDb(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const entity of ALL_ENTITIES) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      fields: entity.fields,
    };
    await db.query(
      "INSERT INTO public.entities (id, definition, published_version) VALUES ($1, $2::jsonb, $3)",
      [entity.id, JSON.stringify(def), entity.publishedVersion],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, schema_version)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [rec.id, entity.id, JSON.stringify(rec.values), rec.schemaVersion],
      );
    }
  }

  // Insert schema snapshots for ENT_VERSIONED v1 and v2
  for (const [ver, ent] of [
    [1, VER_V1_DEF],
    [2, VER_V2_DEF],
  ] as const) {
    await db.query(
      `INSERT INTO public.entity_schema_versions (entity_id, version, definition)
       VALUES ($1, $2, $3::jsonb)`,
      [
        ENT_VERSIONED,
        ver,
        JSON.stringify({
          id: ent.id,
          name: ent.name,
          namePlural: ent.namePlural,
          fields: ent.fields,
        }),
      ],
    );
  }
}

async function sqlCell(
  db: Awaited<ReturnType<typeof newPgLite>>,
  recordId: string,
  fieldId: string,
): Promise<ErCellValue> {
  return runJson<ErCellValue>(
    db,
    `SELECT public.er_cell($1::jsonb, r, $3)
     FROM public.entity_records r
     WHERE r.id = $2`,
    [JSON.stringify(TEST_VIEWER), recordId, fieldId],
  );
}

async function main() {
  const db = await newPgLite([
    FORMULA_MIGRATION,
    FORMULA_DURATION_MIGRATION,
    VIEWER_MIGRATION,
    CELLS_MIGRATION,
    TIME_TO_PUBLISH_MIGRATION,
  ]);

  try {
    await seedDb(db);

    // 1. Cross-check all formula / numberSum / daysCount fields on every CALC_ENTITY record against TS.
    const checkedFieldIds = [
      "f-days",
      "f-sum",
      "f-sum-manual",
      "f-div",
      "f-chain",
      "f-incomplete",
      "f-manual",
      "f-if-active",
      "f-coalesce",
      "f-rel-if",
      "f-bool-formula",
      "f-today-days",
      "f-end-date",
      "f-end-date-legacy",
      "f-cyc1",
      "f-cyc2",
      "f-self-cyc",
      "f-broken",
    ];

    for (const rec of CALC_RECORDS) {
      for (const fieldId of checkedFieldIds) {
        const field = CALC_FIELDS.find((f) => f.id === fieldId)!;
        const sqlVal = await sqlCell(db, rec.id, fieldId);
        const tsVal = tsExpectedCell(ALL_ENTITIES, CALC_ENTITY, rec, field);
        assertJsonEqual(sqlVal, tsVal, `er_cell parity: ${rec.id}.${fieldId}`);
      }
    }

    // 2. Explicit spot-checks for critical A-09 guarantees.
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-div"),
      3.33333333,
      "8-decimal rounding (10/3)",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-sum"),
      15.5,
      "numberSum with comma decimal (10 + 3 + 2.5)",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-sum-manual"),
      13,
      "numberSum sources beat manual fallback when any source is filled",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-empty-sources", "f-sum"),
      null,
      "numberSum all empty without allowManualInput -> null",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-empty-sources", "f-sum-manual"),
      77.5,
      "numberSum all empty with allowManualInput -> manual fallback",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-days-edge", "f-sum"),
      0.3,
      "numberSum avoids float drift (0.1 + 0.2 = 0.3)",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-days"),
      5,
      "daysCount work -> 5",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-days"),
      14,
      "daysCount calendar -> 14",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-empty-sources", "f-days"),
      3,
      "daysCount business alias -> 3",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-days-edge", "f-days"),
      10,
      "daysCount decimal comma fallback -> 10",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-days-plain-int", "f-days"),
      null,
      "daysCount plain int parity with TS parseEntityDaysCount -> null",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-today-days"),
      5,
      "TODAY() uses p_viewer.today (2026-06-15 - 2026-06-10 = 5)",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-end-date"),
      "2026-06-17",
      "WORKDAY(2026-06-10, 5) -> 2026-06-17",
    );
    const legacyDateField = CALC_FIELDS.find(
      (f) => f.id === "f-end-date-legacy",
    )!;
    assertJsonEqual(
      formatRecordFieldValue(
        { ...getEntityValueContext(ALL_ENTITIES, null), today: FIXED_TODAY },
        CALC_ENTITY,
        CALC_RECORDS[0]!,
        legacyDateField,
      ),
      "15.06.2026",
      "TS formatRecordFieldValue renders legacy date formula as 15.06.2026",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-end-date-legacy"),
      "2026-06-15",
      "legacy date formula without resultType returns ISO 2026-06-15",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-end-date"),
      "2026-07-01",
      "date formula falls back to stored ISO date when live is null",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-manual"),
      555.5,
      "formula allowManualInput overrides computed value",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-incomplete"),
      123.45,
      "formula with incomplete source falls back to stored number",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-if-active"),
      42,
      "IF active branch ignores empty unused branch",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-if-active"),
      30,
      "IF true branch computes 10 * 3 = 30",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-manual-override", "f-coalesce"),
      7,
      "COALESCE returns first complete non-empty arg",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-cyc1"),
      null,
      "cycle a -> b -> a returns null without hanging",
    );
    assertJsonEqual(
      await sqlCell(db, "rec-full", "f-self-cyc"),
      null,
      "self-cycle returns null without hanging",
    );

    // 3. Schema versioning (N1): two records with different schema_version use their snapshot formulas;
    //    record without snapshot falls back to live definition.
    assertJsonEqual(
      await sqlCell(db, "vr-1", "fv-total"),
      200,
      "schema_version=1 snapshot formula (2 * 100)",
    );
    assertJsonEqual(
      await sqlCell(db, "vr-2", "fv-total"),
      500,
      "schema_version=2 snapshot formula (2 * 250)",
    );
    assertJsonEqual(
      await sqlCell(db, "vr-3", "fv-total"),
      1000,
      "schema_version=3 (no snapshot) falls back to live formula (2 * 500)",
    );

    // 4. er_record_cells: computes formula/numberSum/daysCount, marks deferred types not_implemented,
    //    records syntax error for broken formula, and respects p_field_ids filter.
    const fullBundle = await runJson<{
      cells: Record<string, ErCellValue>;
      cellIds: Record<string, string[]>;
      cellErrors: Record<string, string>;
    }>(
      db,
      `SELECT public.er_record_cells($1::jsonb, r, NULL)
       FROM public.entity_records r
       WHERE r.id = 'rec-full'`,
      [JSON.stringify(TEST_VIEWER)],
    );
    assertJsonEqual(fullBundle.cells["f-sum"], 15.5, "bundle cells.f-sum");
    assertJsonEqual(
      fullBundle.cells["f-div"],
      3.33333333,
      "bundle cells.f-div",
    );
    assertJsonEqual(fullBundle.cells["f-days"], 5, "bundle cells.f-days");
    assertJsonEqual(fullBundle.cells["f-lkp"], null, "bundle lookup null");
    assertJsonEqual(
      fullBundle.cellErrors["f-lkp"],
      "not_implemented",
      "bundle lookup error = not_implemented",
    );
    assertJsonEqual(
      fullBundle.cellErrors["f-rlp"],
      "not_implemented",
      "bundle rollup error = not_implemented",
    );
    assertJsonEqual(
      fullBundle.cellErrors["f-th"],
      "not_implemented",
      "bundle timeHours error = not_implemented",
    );
    assertJsonEqual(
      fullBundle.cellErrors["f-rth"],
      "not_implemented",
      "bundle relatedTimeHours error = not_implemented",
    );
    assertJsonEqual(
      typeof fullBundle.cellErrors["f-broken"] === "string" &&
        fullBundle.cellErrors["f-broken"]!.length > 0,
      true,
      "bundle broken formula recorded in cellErrors",
    );

    const filteredBundle = await runJson<{
      cells: Record<string, ErCellValue>;
      cellIds: Record<string, string[]>;
      cellErrors: Record<string, string>;
    }>(
      db,
      `SELECT public.er_record_cells($1::jsonb, r, ARRAY['f-sum', 'f-end-date'])
       FROM public.entity_records r
       WHERE r.id = 'rec-full'`,
      [JSON.stringify(TEST_VIEWER)],
    );
    assertJsonEqual(
      Object.keys(filteredBundle.cells).sort(),
      ["f-end-date", "f-sum"],
      "er_record_cells p_field_ids restricts output keys",
    );

    // 5. er_record_values_jsonb merges stored values + computed cells as text.
    const mergedVals = await runJson<Record<string, string>>(
      db,
      `SELECT public.er_record_values_jsonb($1::jsonb, r, NULL)
       FROM public.entity_records r
       WHERE r.id = 'rec-full'`,
      [JSON.stringify(TEST_VIEWER)],
    );
    assertJsonEqual(mergedVals["f-a"], "10", "merged keeps stored values");
    assertJsonEqual(
      mergedVals["f-sum"],
      "15.5",
      "merged overlays computed sum",
    );
    assertJsonEqual(
      mergedVals["f-end-date"],
      "2026-06-17",
      "merged overlays computed date",
    );

    console.log("cells-formula.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
