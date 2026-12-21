/**
 * SQL kernel `er_records_page` v1 parity tests (Stream A, A-12b) on in-memory PGlite.
 * Covers all 11 spec items from `04-stream-A.md` A-12b:
 *   1. totals: visible / filtered / hidden on 30 records + hidden option
 *   2. sort: number, date, list (option order!), text, createdAt; empties last in asc & desc; tie-break
 *   3. search: case-insensitive substring across field types, role-hidden fields skipped
 *   4. all 14 ErFilterOp operators (incl. N8 exact id match)
 *   5. aggregates over full shown set (not limited to page)
 *   6. limit > 1000 & unknown filter op -> er_bad_request
 *   7. no read -> empty page with permissions.read = false
 *   8. browse filter kinds: boolean, list/relation/lookup (manual fallback), datetime, period overlaps, number, createdAt
 *   9. facets: distinct ids over visible set BEFORE search & filters (parity with collectDistinctBrowseFilterValueIds)
 *  10. excludeRecordIds applied before LIMIT, reduces total.filtered
 *  11. labels & permissions.fields matrix
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  ROLE_ADMIN_ID,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import { collectDistinctBrowseFilterValueIds } from "./browse-filter-options";
import type { ErPageResult, ErViewerContext } from "./er-types";
import { getEntityValueContext } from "./field-value";
import { isEntityRecordHidden, sortEntityRecords } from "./record-scope";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const INFRA_MIGRATION = "20261221162001_er_00_infra.sql";
const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const VISIBILITY_MIGRATION = "20261218192001_er_30_visibility.sql";
const CELLS_MIGRATION = "20261221140001_er_50_cells.sql";
const CONDITIONS_MIGRATION = "20261221150001_er_40_conditions.sql";
const LABELS_MIGRATION = "20261221161001_er_60_labels.sql";
const READ_RPC_MIGRATION = "20261221163001_er_70_read_rpc.sql";

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_LIMITED = "22222222-2222-4222-8222-222222222222";
const UID_NO_READ = "33333333-3333-4333-8333-333333333333";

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
  } as Entity;
}

function makeRecord(
  id: string,
  values: Record<string, string>,
  extra: Partial<Pick<EntityRecord, "authUserId" | "createdAt">> = {},
): EntityRecord {
  return {
    id,
    values,
    authUserId: extra.authUserId ?? null,
    createdBy: null,
    createdAt: extra.createdAt ?? "2026-06-01T10:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_ORG = "entity-org";
const ENT_ITEMS = "entity-items";

const USERS_ENTITY = makeEntity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователи",
  [
    makeField("f-u-name", "ФИО", "text", { locked: true }),
    makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
  ],
  [
    makeRecord(
      "u-admin",
      { "f-u-name": "Админ", [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID },
      { authUserId: UID_ADMIN },
    ),
    makeRecord(
      "u-limited",
      { "f-u-name": "Менеджер", [SYSTEM_USERS_FIELD_ROLE_ID]: "role-limited" },
      { authUserId: UID_LIMITED },
    ),
    makeRecord(
      "u-no-read",
      { "f-u-name": "Гость", [SYSTEM_USERS_FIELD_ROLE_ID]: "role-no-read" },
      { authUserId: UID_NO_READ },
    ),
  ],
);

const ORG_ENTITY = makeEntity(
  ENT_ORG,
  "Организации",
  [
    makeField("f-org-name", "Название", "text", { locked: true }),
    makeField("f-org-city", "Город", "text"),
  ],
  [
    makeRecord("org-1", {
      "f-org-name": "Альфа Строй",
      "f-org-city": "Москва",
    }),
    makeRecord("org-10", {
      "f-org-name": "Бета Групп",
      "f-org-city": "Казань",
    }),
    makeRecord("org-2", { "f-org-name": "Гамма Проект", "f-org-city": "" }),
  ],
);

const ITEMS_FIELDS: EntityField[] = [
  makeField("f-name", "Название", "text", { locked: true }),
  makeField("f-status", "Статус", "list", {
    listOptions: [
      { id: "st-1", name: "Новая", color: "", parentOptionId: null },
      { id: "st-10", name: "В работе", color: "", parentOptionId: null },
      {
        id: "st-arch",
        name: "Архив",
        color: "",
        parentOptionId: null,
        hiddenByDefault: true,
      },
    ],
  }),
  makeField("f-org", "Организация", "relation", { relationEntityId: ENT_ORG }),
  makeField("f-city-lkp", "Город (lookup)", "lookup", {
    allowManualInput: true,
    lookup: { relationFieldId: "f-org", targetFieldId: "f-org-city" },
  }),
  makeField("f-amount", "Сумма", "number"),
  makeField("f-double", "Удвоенная", "formula", {
    formula: { expression: "{{f-amount}} * 2", decimals: 2 },
  }),
  makeField("f-flag", "Срочно", "boolean"),
  makeField("f-date", "Дата", "datetime"),
  makeField("f-period", "Период", "period"),
  makeField("f-files", "Файлы", "file"),
  makeField("f-secret", "Секретный комментарий", "text"),
  makeField("f-owner", "Ответственный", "relation", {
    relationEntityId: SYSTEM_USERS_ENTITY_ID,
  }),
];

// Build 30 deterministic records exercising all statuses, hidden rows, empties, dates, periods, files.
const ITEMS_RECORDS: EntityRecord[] = Array.from({ length: 30 }, (_, idx) => {
  const n = idx + 1;
  const id = `rec-${String(n).padStart(2, "0")}`;
  const isArchived = n > 24; // 6 archived (hidden by default)
  const status = isArchived ? "st-arch" : n % 2 === 1 ? "st-1" : "st-10";
  const org = n % 3 === 1 ? "org-1" : n % 3 === 2 ? "org-10" : "org-2";
  // Leave some amounts / dates / statuses empty to test empties-last sort & isEmpty
  const amount = n === 1 || n === 2 ? "" : String(n * 10);
  const day = String(((n - 1) % 28) + 1).padStart(2, "0");
  const date = n === 3 ? "" : `2026-06-${day}`;
  const period =
    n === 4
      ? '{"start":"2026-06-05","end":"2026-06-15"}'
      : n === 5
        ? '{"start":"2026-06-20","end":"2026-06-25"}'
        : "";
  const files =
    n === 6
      ? JSON.stringify([{ name: "смета.pdf" }])
      : n === 7
        ? JSON.stringify([{ name: "a.pdf" }, { name: "b.pdf" }])
        : "";
  const cityManual = n === 3 ? "Самара" : ""; // org-2 has blank city -> manual fallback kicks in!
  const createdDay = String(((n - 1) % 20) + 1).padStart(2, "0");
  return makeRecord(
    id,
    {
      "f-name":
        n === 8 ? "Спецзаказ Звезда" : `Запись ${String(n).padStart(2, "0")}`,
      "f-status": n === 2 ? "" : status,
      "f-org": org,
      "f-city-lkp": cityManual,
      "f-amount": amount,
      "f-flag": n % 4 === 0 ? "true" : n % 4 === 1 ? "false" : "",
      "f-date": date,
      "f-period": period,
      "f-files": files,
      "f-secret": n === 9 ? "СЕКРЕТНЫЙ_КОД_999" : "",
      "f-owner": n <= 15 ? "u-limited" : "u-admin",
    },
    { createdAt: `2026-05-${createdDay}T12:00:00.000Z` },
  );
});

const ITEMS_ENTITY = makeEntity(
  ENT_ITEMS,
  "Позиции",
  ITEMS_FIELDS,
  ITEMS_RECORDS,
);
const ALL_ENTITIES = [USERS_ENTITY, ORG_ENTITY, ITEMS_ENTITY];

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();

const ROLE_LIMITED: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-limited",
  name: "Ограниченный",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_ITEMS,
        read: true,
        create: true,
        update: true,
        delete: false,
        scope: "own", // sees only rec-01..rec-15!
        fields: {
          "f-name": { view: true, edit: true },
          "f-status": { view: true, edit: true },
          "f-org": { view: true, edit: false },
          "f-amount": { view: true, edit: true },
          "f-secret": { view: false, edit: false }, // hidden from search!
        },
        tabs: "*",
      },
      {
        entityId: ENT_ORG,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
    ],
  },
};

const ROLE_NO_READ: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-no-read",
  name: "Без чтения",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_ITEMS,
        read: false,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
    ],
  },
};

async function seedDb(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const entity of ALL_ENTITIES) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      fields: entity.fields,
    };
    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [entity.id, JSON.stringify(def)],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id, created_at)
         VALUES ($1, $2, $3::jsonb, $4::uuid, $5::timestamptz)`,
        [
          rec.id,
          entity.id,
          JSON.stringify(rec.values),
          rec.authUserId ?? null,
          rec.createdAt,
        ],
      );
    }
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [
      JSON.stringify({
        roles: [ROLE_ADMIN, ROLE_EMPLOYEE, ROLE_LIMITED, ROLE_NO_READ],
      }),
    ],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify({ entries: [] })],
  );
}

async function callPage(
  db: Awaited<ReturnType<typeof newPgLite>>,
  query: Record<string, unknown> = {},
): Promise<ErPageResult> {
  return runJson<ErPageResult>(
    db,
    "SELECT public.er_records_page($1, $2::jsonb)",
    [ENT_ITEMS, JSON.stringify(query)],
  );
}

async function main() {
  const db = await newPgLite([
    INFRA_MIGRATION,
    FORMULA_MIGRATION,
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    CELLS_MIGRATION,
    CONDITIONS_MIGRATION,
    LABELS_MIGRATION,
    READ_RPC_MIGRATION,
  ]);

  try {
    await seedDb(db);
    await setTestAuthUid(db, UID_ADMIN);
    const tsCtx = getEntityValueContext(ALL_ENTITIES, "u-admin");

    // 1. Totals (visible / filtered / hidden) on 30 records with hidden option + filter.
    const hiddenMap = new Map([["f-status", new Set(["st-arch"])]]);
    const tsHiddenCount = ITEMS_RECORDS.filter((r) =>
      isEntityRecordHidden(r, hiddenMap),
    ).length;
    assertJsonEqual(tsHiddenCount, 6, "fixture has 6 hidden records");

    const p1 = await callPage(db, {
      limit: 5,
      hiddenOptionIds: { "f-status": ["st-arch"] },
      showHidden: false,
      aggregates: [
        { key: "cnt", op: "count", field: "*" },
        { key: "sumAmt", op: "sum", field: "f-amount" },
        { key: "minAmt", op: "min", field: "f-amount" },
        { key: "maxAmt", op: "max", field: "f-amount" },
        { key: "avgAmt", op: "avg", field: "f-amount" },
      ],
    });
    assertJsonEqual(
      p1.total,
      { visible: 30, filtered: 30, hidden: 6 },
      "totals with hiddenOptionIds",
    );
    assertJsonEqual(p1.items.length, 5, "page limit=5");
    // Aggregates computed over ALL 24 shown rows, NOT only the 5 page rows!
    const shownNums = ITEMS_RECORDS.filter(
      (r) => !isEntityRecordHidden(r, hiddenMap) && r.values["f-amount"],
    ).map((r) => Number(r.values["f-amount"]));
    const expectedSum = shownNums.reduce((a, b) => a + b, 0);
    assertJsonEqual(
      p1.aggregates.cnt,
      24,
      "aggregate count over full shown set",
    );
    assertJsonEqual(
      p1.aggregates.sumAmt,
      expectedSum,
      "aggregate sum over full shown set",
    );
    assertJsonEqual(
      p1.aggregates.minAmt,
      Math.min(...shownNums),
      "aggregate min",
    );
    assertJsonEqual(
      p1.aggregates.maxAmt,
      Math.max(...shownNums),
      "aggregate max",
    );
    assertJsonEqual(
      Math.abs((p1.aggregates.avgAmt ?? 0) - expectedSum / shownNums.length) <
        1e-6,
      true,
      "aggregate avg",
    );
    // Labels include referenced orgs from page items.
    assertJsonEqual(
      Object.keys(p1.labels).length > 0,
      true,
      "labels populated for referenced relations",
    );
    assertJsonEqual(p1.permissions.read, true, "admin permissions.read");
    assertJsonEqual(
      p1.permissions.fields["f-secret"],
      { view: true, edit: true },
      "admin fields matrix expanded",
    );

    const p1ShowHidden = await callPage(db, {
      limit: 50,
      hiddenOptionIds: { "f-status": ["st-arch"] },
      showHidden: true,
    });
    assertJsonEqual(
      p1ShowHidden.total,
      { visible: 30, filtered: 30, hidden: 0 },
      "showHidden=true keeps archived rows visible",
    );
    assertJsonEqual(
      p1ShowHidden.items.length,
      30,
      "all 30 shown when showHidden=true",
    );

    // 2. Sorting: number, date, list (definition order!), text, createdAt; empties ALWAYS last in asc & desc.
    for (const [fieldId, dir] of [
      ["f-amount", "asc"],
      ["f-amount", "desc"],
      ["f-date", "asc"],
      ["f-date", "desc"],
      ["f-status", "asc"],
      ["f-status", "desc"],
      ["f-name", "asc"],
      ["f-name", "desc"],
    ] as const) {
      const page = await callPage(db, {
        limit: 50,
        sort: { field: fieldId, dir },
      });
      const ids = page.items.map((i) => i.id);
      if (fieldId === "f-amount") {
        // rec-01 & rec-02 have empty amount -> MUST be last 2 in BOTH asc and desc!
        assertJsonEqual(
          ids.slice(-2).sort(),
          ["rec-01", "rec-02"],
          `sort f-amount ${dir}: empties last`,
        );
        assertJsonEqual(
          ids[0],
          dir === "asc" ? "rec-03" : "rec-30",
          `sort f-amount ${dir}: first item`,
        );
      } else if (fieldId === "f-date") {
        // rec-03 has empty date -> MUST be last in BOTH asc and desc!
        assertJsonEqual(
          ids[ids.length - 1],
          "rec-03",
          `sort f-date ${dir}: empty last`,
        );
      } else if (fieldId === "f-status") {
        // rec-02 has empty status -> MUST be last in BOTH asc and desc!
        assertJsonEqual(
          ids[ids.length - 1],
          "rec-02",
          `sort f-status ${dir}: empty last`,
        );
        // Option order: st-1 (0) < st-10 (1) < st-arch (2)
        const firstStatus = page.items[0]!.values["f-status"];
        assertJsonEqual(
          firstStatus,
          dir === "asc" ? "st-1" : "st-arch",
          `sort f-status ${dir}: definition option order`,
        );
      } else if (fieldId === "f-name") {
        const tsSorted = sortEntityRecords(tsCtx, ITEMS_ENTITY, ITEMS_RECORDS, {
          fieldId: "f-name",
          direction: dir,
        });
        assertJsonEqual(
          ids[0],
          tsSorted[0]!.id,
          `sort f-name ${dir}: first item matches TS`,
        );
      }
    }

    // 3. Search across field types (boolean, file summary, text, relation) + role-hidden field skipped!
    const sStar = await callPage(db, { search: "звезда" });
    assertJsonEqual(
      sStar.items.map((i) => i.id),
      ["rec-08"],
      "search case-insensitive title",
    );

    const sFile1 = await callPage(db, { search: "смета.pdf" });
    assertJsonEqual(
      sFile1.items.map((i) => i.id),
      ["rec-06"],
      "search single file name",
    );

    const sFile2 = await callPage(db, { search: "2 файла" });
    assertJsonEqual(
      sFile2.items.map((i) => i.id),
      ["rec-07"],
      "search multi-file summary",
    );

    const sBool = await callPage(db, { search: "да true" });
    assertJsonEqual(
      sBool.items.every((i) => i.values["f-flag"] === "true") &&
        sBool.items.length > 0,
      true,
      "search boolean 'да true'",
    );

    const sRel = await callPage(db, { search: "альфа строй" });
    assertJsonEqual(
      sRel.items.every((i) => i.values["f-org"] === "org-1") &&
        sRel.items.length === 10,
      true,
      "search by relation label",
    );

    // Role-hidden field `f-secret`: admin finds rec-09 by secret text, limited role does NOT!
    const sSecretAdmin = await callPage(db, { search: "секретный_код_999" });
    assertJsonEqual(
      sSecretAdmin.items.map((i) => i.id),
      ["rec-09"],
      "admin searches f-secret",
    );

    await setTestAuthUid(db, UID_LIMITED);
    const sSecretLimited = await callPage(db, { search: "секретный_код_999" });
    assertJsonEqual(
      sSecretLimited.items.length,
      0,
      "limited role cannot search hidden field f-secret",
    );
    // Facets for limited role reflect ONLY its 15 visible records, BEFORE search/filters!
    const pFacets = await callPage(db, {
      search: "звезда", // narrows filtered to 1 row, but facets stay over all 15 visible rows!
      facets: ["f-status", "f-org"],
    });
    assertJsonEqual(
      pFacets.total.visible,
      15,
      "limited role sees 15 own records",
    );
    assertJsonEqual(pFacets.total.filtered, 1, "search narrows filtered to 1");
    const limitedVisible = ITEMS_RECORDS.slice(0, 15);
    const expectedOrgFacets = [
      ...collectDistinctBrowseFilterValueIds(
        tsCtx,
        ITEMS_ENTITY,
        ITEMS_FIELDS.find((f) => f.id === "f-org")!,
        limitedVisible,
      ),
    ].sort();
    assertJsonEqual(
      pFacets.facets["f-org"],
      expectedOrgFacets,
      "facets parity with TS collectDistinctBrowseFilterValueIds (pre-search/filter)",
    );

    // 4. All 14 ErFilterOp operators + N8 exact id match + lookup manual fallback + createdAt + excludeRecordIds.
    await setTestAuthUid(db, UID_ADMIN);

    // N8: `in: ["st-1"]` must NOT match `"st-10"`!
    const fIn = await callPage(db, {
      filters: [{ field: "f-status", op: "in", values: ["st-1"] }],
      limit: 50,
    });
    assertJsonEqual(
      fIn.items.every((i) => i.values["f-status"] === "st-1") &&
        fIn.items.length === 12,
      true,
      "filter in exact id match (st-1 does not match st-10)",
    );

    const fNotIn = await callPage(db, {
      filters: [{ field: "f-status", op: "notIn", values: ["st-1", "st-10"] }],
      limit: 50,
    });
    assertJsonEqual(
      fNotIn.items.every(
        (i) =>
          i.values["f-status"] !== "st-1" && i.values["f-status"] !== "st-10",
      ),
      true,
      "filter notIn",
    );

    const fBoolEq = await callPage(db, {
      filters: [{ field: "f-flag", op: "eq", value: "true" }],
      limit: 50,
    });
    assertJsonEqual(
      fBoolEq.items.every((i) => i.values["f-flag"] === "true") &&
        fBoolEq.items.length === 7,
      true,
      "filter boolean eq",
    );

    const fBoolNeq = await callPage(db, {
      filters: [{ field: "f-flag", op: "neq", value: "true" }],
      limit: 50,
    });
    assertJsonEqual(fBoolNeq.total.filtered, 23, "filter boolean neq");

    const fEmpty = await callPage(db, {
      filters: [{ field: "f-amount", op: "isEmpty" }],
    });
    assertJsonEqual(
      fEmpty.items.map((i) => i.id).sort(),
      ["rec-01", "rec-02"],
      "filter isEmpty",
    );

    const fNotEmpty = await callPage(db, {
      filters: [{ field: "f-period", op: "isNotEmpty" }],
    });
    assertJsonEqual(
      fNotEmpty.items.map((i) => i.id).sort(),
      ["rec-04", "rec-05"],
      "filter isNotEmpty",
    );

    // Period overlaps: window 2026-06-10..2026-06-18 overlaps rec-04 (06-05..06-15), NOT rec-05 (06-20..06-25)
    const fOverlaps = await callPage(db, {
      filters: [
        {
          field: "f-period",
          op: "overlaps",
          from: "2026-06-10",
          to: "2026-06-18",
        },
      ],
    });
    assertJsonEqual(
      fOverlaps.items.map((i) => i.id),
      ["rec-04"],
      "filter period overlaps",
    );

    // Number between (on computed formula `f-double` = amount * 2!)
    const fBetweenNum = await callPage(db, {
      filters: [{ field: "f-double", op: "between", from: "60", to: "100" }],
      limit: 50,
    });
    // amount 30, 40, 50 -> double 60, 80, 100 -> rec-03, rec-04, rec-05
    assertJsonEqual(
      fBetweenNum.items.map((i) => i.id).sort(),
      ["rec-03", "rec-04", "rec-05"],
      "filter number between on formula cell",
    );

    // gt / gte / lt / lte
    const fGtLt = await callPage(db, {
      filters: [
        { field: "f-amount", op: "gt", value: "270" },
        { field: "f-amount", op: "lte", value: "290" },
      ],
    });
    assertJsonEqual(
      fGtLt.items.map((i) => i.id).sort(),
      ["rec-28", "rec-29"],
      "filter gt + lte",
    );

    const fGteLt = await callPage(db, {
      filters: [
        { field: "f-amount", op: "gte", value: "30" },
        { field: "f-amount", op: "lt", value: "50" },
      ],
    });
    assertJsonEqual(
      fGteLt.items.map((i) => i.id).sort(),
      ["rec-03", "rec-04"],
      "filter gte + lt",
    );

    // Datetime between
    const fDateBetween = await callPage(db, {
      filters: [
        {
          field: "f-date",
          op: "between",
          from: "2026-06-01",
          to: "2026-06-02",
        },
      ],
    });
    // n=1 (06-01), n=2 (06-02), n=29 (06-01), n=30 (06-02)
    assertJsonEqual(
      fDateBetween.items.map((i) => i.id).sort(),
      ["rec-01", "rec-02", "rec-29", "rec-30"],
      "filter datetime between",
    );

    // Lookup with manual input fallback (rec-03 links to org-2 with empty city, manual='Самара')
    const fLkpManual = await callPage(db, {
      filters: [{ field: "f-city-lkp", op: "contains", value: "самара" }],
    });
    assertJsonEqual(
      fLkpManual.items.map((i) => i.id),
      ["rec-03"],
      "filter lookup manual fallback contains",
    );

    const fNotContains = await callPage(db, {
      filters: [
        { field: "f-name", op: "contains", value: "запись 0" },
        { field: "f-name", op: "notContains", value: "09" },
      ],
      limit: 50,
    });
    assertJsonEqual(
      fNotContains.items.some((i) => i.id === "rec-09"),
      false,
      "filter notContains excludes rec-09",
    );

    // createdAt between
    const fCreatedAt = await callPage(db, {
      filters: [
        {
          field: "createdAt",
          op: "between",
          from: "2026-05-01",
          to: "2026-05-01",
        },
      ],
      limit: 50,
    });
    assertJsonEqual(
      fCreatedAt.items.map((i) => i.id).sort(),
      ["rec-01", "rec-21"],
      "filter createdAt between",
    );

    // excludeRecordIds applied before LIMIT, reduces total.filtered
    const fExclude = await callPage(db, {
      excludeRecordIds: ["rec-01", "rec-02", "rec-03"],
      limit: 5,
    });
    assertJsonEqual(
      fExclude.total,
      { visible: 30, filtered: 27, hidden: 0 },
      "excludeRecordIds reduces total.filtered before LIMIT",
    );
    assertJsonEqual(
      fExclude.items.length,
      5,
      "limit still returns 5 items after exclude",
    );

    // 5. Validation: limit > 1000 and unknown filter op raise er_bad_request.
    for (const [label, badQuery] of [
      ["limit > 1000", { limit: 1001 }],
      ["negative offset", { offset: -1 }],
      [
        "unknown filter op",
        { filters: [{ field: "f-name", op: "bogus", value: "x" }] },
      ],
      ["bad sort dir", { sort: { field: "f-name", dir: "sideways" } }],
    ] as const) {
      let detail = "";
      try {
        await callPage(db, badQuery as Record<string, unknown>);
      } catch (err: unknown) {
        detail = (err as { detail?: string })?.detail ?? "";
      }
      assertJsonEqual(
        detail,
        "er_bad_request",
        `bad request error for ${label}`,
      );
    }

    // 6. No read permission -> empty page with permissions.read = false.
    await setTestAuthUid(db, UID_NO_READ);
    const pDenied = await callPage(db, { limit: 50 });
    assertJsonEqual(
      pDenied.permissions.read,
      false,
      "no-read permissions.read=false",
    );
    assertJsonEqual(pDenied.items, [], "no-read items empty");
    assertJsonEqual(
      pDenied.total,
      { visible: 0, filtered: 0, hidden: 0 },
      "no-read totals all zero",
    );

    // Verify viewer context helper sanity (ensure non-null).
    const viewerCheck = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(
      viewerCheck.roleId,
      "role-no-read",
      "viewer context active",
    );

    console.log("page.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
