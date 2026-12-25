/**
 * SQL kernel read RPC v2 tests: er_records_page (all cell types, filter by formula/lookup/rollup,
 * sort by rollup/lookup/timeHours), er_records_linked (201 children, N8 exact id match, visibility),
 * and er_records_export (no OFFSET, limit <= 5000) — Stream A, A-17 (Gate G2).
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  type EntityAccess,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import type {
  ErLinkedQuery,
  ErLinkedResult,
  ErPageQuery,
  ErPageResult,
  ErViewerContext,
} from "./er-types";
import type { Entity, EntityField, EntityRecord } from "./types";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261223200001_er_70d_page_v2_linked_export.sql",
] as const;

const FIXED_TODAY = "2026-06-15";

const ADMIN_ROLE = createAdminRole();

function access(
  entityId: string,
  scope: EntityAccess["scope"],
  read = true,
): EntityAccess {
  return {
    entityId,
    create: read,
    read,
    update: read,
    delete: false,
    scope,
    fields: "*",
  };
}

const DEPT_A_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-dept-a",
  name: "Руководитель отдела А",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: [
      access("entity-child", "department", true),
      access("entity-parent", "all", true),
      access("entity-bulk", "all", false),
    ],
  },
};

const ADMIN_VIEWER: ErViewerContext = {
  authUserId: null,
  profile: null,
  roleId: ADMIN_ROLE.id,
  isAdmin: true,
  role: ADMIN_ROLE,
  departmentIds: [],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: "entity-system-users",
    departments: "entity-depts",
    legalEntities: null,
    tkpAnalysis: null,
    deptCalculations: null,
    commercialGroups: [],
  },
};

const DEPT_A_VIEWER: ErViewerContext = {
  authUserId: "00000000-0000-4000-8000-0000000000a1",
  profile: {
    id: "user-a",
    entityId: "entity-system-users",
    values: { "f-u-name": "Алексей", "f-u-dept": "dept-a" },
    cells: {},
    cellIds: {},
    cellErrors: {},
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    createdBy: null,
    authUserId: "00000000-0000-4000-8000-0000000000a1",
    schemaVersion: 1,
  },
  roleId: DEPT_A_ROLE.id,
  isAdmin: false,
  role: DEPT_A_ROLE,
  departmentIds: ["dept-a"],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: "entity-system-users",
    departments: "entity-depts",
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
    kanbanGroupFilterIds: [],
    kanbanFilters: [],
    kanbanShowSummary: false,
    kanbanSummaryFieldIds: [],
    calendarFieldId: null,
    ganttStartFieldId: null,
    ganttEndFieldId: null,
    ganttGroupFieldId: null,
    ganttColorFieldId: null,
    ganttAssigneeFieldId: null,
    ganttStatusFieldId: null,
    ganttDependenciesFieldId: null,
    ganttSummaryFieldIds: [],
    ganttStageFieldId: null,
    tableCompactColumns: [],
    tableDefaultSortFieldId: null,
    tableDefaultSortDirection: "asc",
    tableShowFilters: true,
    tableFilters: [],
    tableFiltersByTab: {},
    tableViews: [],
    showOverviewTab: true,
    tabs: [],
    fieldGroups: [],
    fields,
    records,
    ...extra,
  } as Entity;
}

function makeRecord(
  id: string,
  values: Record<string, string>,
  createdAt = "2026-06-01T00:00:00Z",
): EntityRecord {
  return {
    id,
    createdAt,
    schemaVersion: 1,
    authUserId: null,
    createdBy: null,
    values,
  };
}

async function seedEntities(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entities: readonly Entity[],
): Promise<void> {
  for (const entity of entities) {
    const def = { ...entity, records: [] };
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version)
       VALUES ($1, $2::jsonb, 1)
       ON CONFLICT (id) DO UPDATE SET definition = EXCLUDED.definition`,
      [entity.id, JSON.stringify(def)],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, schema_version)
         VALUES ($1, $2, $3::jsonb, $4::timestamptz, 1)
         ON CONFLICT (id) DO UPDATE SET field_values = EXCLUDED.field_values`,
        [rec.id, entity.id, JSON.stringify(rec.values), rec.createdAt],
      );
    }
  }
}

async function sqlPage(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entityId: string,
  query: ErPageQuery = {},
  viewer: ErViewerContext = ADMIN_VIEWER,
): Promise<ErPageResult> {
  return runJson<ErPageResult>(
    db,
    `SELECT public.er_records_page_internal($1::jsonb, $2, $3::jsonb)`,
    [JSON.stringify(viewer), entityId, JSON.stringify(query)],
  );
}

async function sqlLinked(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entityId: string,
  fieldId: string,
  recordId: string,
  query: ErLinkedQuery = {},
  viewer: ErViewerContext = ADMIN_VIEWER,
): Promise<ErLinkedResult> {
  return runJson<ErLinkedResult>(
    db,
    `SELECT public.er_records_linked_internal($1::jsonb, $2, $3, $4, $5::jsonb)`,
    [
      JSON.stringify(viewer),
      entityId,
      fieldId,
      recordId,
      JSON.stringify(query),
    ],
  );
}

async function sqlExport(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entityId: string,
  query: ErPageQuery = {},
  viewer: ErViewerContext = ADMIN_VIEWER,
): Promise<ErPageResult> {
  return runJson<ErPageResult>(
    db,
    `SELECT public.er_records_export_internal($1::jsonb, $2, $3::jsonb)`,
    [JSON.stringify(viewer), entityId, JSON.stringify(query)],
  );
}

async function expectBadRequest(
  fn: () => Promise<unknown>,
  label: string,
): Promise<void> {
  let failed = false;
  let detail = "";
  try {
    await fn();
  } catch (err) {
    failed = true;
    detail =
      typeof err === "object" && err !== null && "detail" in err
        ? String((err as { detail?: unknown }).detail ?? "")
        : String(err);
  }
  assertJsonEqual(failed, true, `${label}: expected error`);
  assertJsonEqual(
    detail,
    "er_bad_request",
    `${label}: expected er_bad_request`,
  );
}

async function main() {
  const db = await newPgLite(MIGRATIONS);

  try {
    const deptsEntity = makeEntity(
      "entity-depts",
      "Отделы",
      [makeField("f-d-name", "Название", "text", { locked: true })],
      [
        makeRecord("dept-a", { "f-d-name": "Отдел А" }),
        makeRecord("dept-b", { "f-d-name": "Отдел Б" }),
      ],
    );

    const catalogEntity = makeEntity(
      "entity-catalog",
      "Прайс",
      [
        makeField("f-cat-name", "Название", "text", { locked: true }),
        makeField("f-cat-rate", "Тариф", "number"),
        makeField("f-cat-tier", "Уровень", "list", {
          listOptions: [
            {
              id: "tier-std",
              name: "Стандарт",
              color: "#3b82f6",
              parentOptionId: null,
            },
            {
              id: "tier-pro",
              name: "Профи",
              color: "#10b981",
              parentOptionId: null,
            },
          ],
        }),
      ],
      [
        makeRecord("cat-low", {
          "f-cat-name": "Базовый",
          "f-cat-rate": "100",
          "f-cat-tier": "tier-std",
        }),
        makeRecord("cat-high", {
          "f-cat-name": "Премиум",
          "f-cat-rate": "250",
          "f-cat-tier": "tier-pro",
        }),
      ],
    );

    const sessionEntity = makeEntity(
      "entity-sessions",
      "Сессия",
      [
        makeField("f-s-parent", "Проект", "relation", {
          relationEntityId: "entity-parent",
        }),
        makeField("f-s-emp", "Сотрудник", "relation", {
          relationEntityId: "entity-system-users",
        }),
        makeField("f-s-start", "Начало", "datetime"),
        makeField("f-s-end", "Конец", "datetime"),
        makeField("f-s-hours", "Часы", "number"),
      ],
      [
        makeRecord("ses-1", {
          "f-s-parent": "par-1",
          "f-s-emp": "user-a",
          "f-s-start": "2026-06-01T09:00",
          "f-s-end": "2026-06-01T11:30",
          "f-s-hours": "2.5",
        }),
        makeRecord("ses-2", {
          "f-s-parent": "par-2",
          "f-s-emp": "user-a",
          "f-s-start": "2026-06-02T09:00",
          "f-s-end": "2026-06-02T16:30",
          "f-s-hours": "7.5",
        }),
      ],
    );

    const childEntity = makeEntity(
      "entity-child",
      "Подзадачи",
      [
        makeField("f-c-name", "Название", "text", { locked: true }),
        makeField("f-c-parent", "Проект", "relation", {
          relationEntityId: "entity-parent",
          relationMultiple: true,
        }),
        makeField("f-c-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
        makeField("f-c-amount", "Сумма", "number"),
        makeField("f-c-status", "Статус", "list", {
          listOptions: [
            {
              id: "st-open",
              name: "Открыта",
              color: "#94a3b8",
              parentOptionId: null,
            },
            {
              id: "st-done",
              name: "Готово",
              color: "#10b981",
              parentOptionId: null,
              final: true,
            },
          ],
        }),
      ],
      [],
    );

    const parentEntity = makeEntity(
      "entity-parent",
      "Проекты",
      [
        makeField("f-p-name", "Название", "text", { locked: true }),
        makeField("f-p-cat", "Тариф (связь)", "relation", {
          relationEntityId: "entity-catalog",
        }),
        makeField("f-p-rate", "Тариф (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-p-cat",
            targetFieldId: "f-cat-rate",
          },
        }),
        makeField("f-p-tier", "Уровень (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-p-cat",
            targetFieldId: "f-cat-tier",
          },
        }),
        makeField("f-p-sum", "Сумма подзадач (rollup)", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-c-parent",
            aggregation: "sum",
            valueFieldId: "f-c-amount",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-pct", "% готовности (rollup)", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-c-parent",
            aggregation: "percentFinal",
            valueFieldId: "f-c-status",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-hours", "Часы", "timeHours"),
        makeField("f-p-cost", "Стоимость (formula)", "formula", {
          formula: {
            expression: "{{f-p-sum}} + {{f-p-rate}} * {{f-p-hours}}",
            decimals: 2,
          },
        }),
      ],
      [
        // par-1: 201 children (sum = 201 * 10 = 2010), rate = 100, hours = 2.5 -> cost = 2260, pct = 50% (100/201 -> 49.75...)
        makeRecord(
          "par-1",
          { "f-p-name": "Проект 1", "f-p-cat": "cat-low" },
          "2026-06-01T10:00:00Z",
        ),
        // par-2: 2 children (sum = 5000), rate = 250, hours = 7.5 -> cost = 6875, pct = 100%
        makeRecord(
          "par-2",
          { "f-p-name": "Проект 2", "f-p-cat": "cat-high" },
          "2026-06-02T10:00:00Z",
        ),
        // par-10: 1 child (sum = 300), rate = 250, hours = 0 -> cost = 300, pct = 0% (tests N8: par-1 must NOT match par-10)
        makeRecord(
          "par-10",
          { "f-p-name": "Проект 10", "f-p-cat": "cat-high" },
          "2026-06-03T10:00:00Z",
        ),
        // par-empty: 0 children (sum = 0, pct = null!), rate = 100, hours = 0 -> cost = 0
        makeRecord(
          "par-empty",
          { "f-p-name": "Проект пустой", "f-p-cat": "cat-low" },
          "2026-06-04T10:00:00Z",
        ),
      ],
      {
        timeTracking: {
          entryEntityId: "entity-sessions",
          linkFieldId: "f-s-parent",
          employeeFieldId: "f-s-emp",
          startFieldId: "f-s-start",
          endFieldId: "f-s-end",
          hoursFieldId: "f-s-hours",
          methodFieldId: null,
          timerOptionId: null,
          manualOptionId: null,
          commentFieldId: null,
          statusFieldId: null,
          statusOptionIds: [],
          dailyLimitHours: 0,
          context: [],
        },
      },
    );

    const bulkEntity = makeEntity(
      "entity-bulk",
      "Массовый реестр",
      [
        makeField("f-b-name", "Название", "text", { locked: true }),
        makeField("f-b-num", "Номер", "number"),
      ],
      [],
    );

    await seedEntities(db, [
      deptsEntity,
      catalogEntity,
      sessionEntity,
      childEntity,
      parentEntity,
      bulkEntity,
    ]);

    // Seed 201 children for par-1 (first 120 in dept-a, last 81 in dept-b; 201st has unique name & CSV multi-link)
    await db.query(`
      INSERT INTO public.entity_records (id, entity_id, field_values, created_at, schema_version)
      SELECT
        'ch-' || g,
        'entity-child',
        jsonb_build_object(
          'f-c-name', CASE WHEN g = 201 THEN 'Ребёнок 201 (уникальный маркер)' ELSE 'Ребёнок ' || g END,
          'f-c-parent', CASE
            WHEN g = 201 THEN '["par-1","par-2"]'
            WHEN g = 200 THEN 'par-1,par-other'
            ELSE 'par-1'
          END,
          'f-c-dept', CASE WHEN g <= 120 THEN 'dept-a' ELSE 'dept-b' END,
          'f-c-amount', '10',
          'f-c-status', CASE WHEN g % 2 = 0 THEN 'st-done' ELSE 'st-open' END
        ),
        timestamp with time zone '2026-06-01T00:00:00Z' + (g || ' minutes')::interval,
        1
      FROM generate_series(1, 201) AS g
    `);

    // Extra child for par-2 (so par-2 has ch-201 (10) + ch-p2 (4990) = 5000, both done? Make ch-201 open and ch-p2 done -> 50% vs 100%)
    // Wait: g=201 is odd -> st-open. Add 1 done child for par-2 (4990) so par-2 sum = 5000, pct = 50%.
    // And 1 child for par-10 (300, st-open -> pct = 0%).
    await db.query(`
      INSERT INTO public.entity_records (id, entity_id, field_values, created_at, schema_version) VALUES
        ('ch-p2',  'entity-child', '{"f-c-name":"Задача П2","f-c-parent":"par-2","f-c-dept":"dept-a","f-c-amount":"4990","f-c-status":"st-done"}'::jsonb, '2026-06-02T00:00:00Z', 1),
        ('ch-p10', 'entity-child', '{"f-c-name":"Задача П10","f-c-parent":"par-10","f-c-dept":"dept-a","f-c-amount":"300","f-c-status":"st-open"}'::jsonb, '2026-06-03T00:00:00Z', 1)
    `);

    // Seed 1200 rows in entity-bulk to verify er_records_export (> 1000, <= 5000)
    await db.query(`
      INSERT INTO public.entity_records (id, entity_id, field_values, created_at, schema_version)
      SELECT
        'bulk-' || g,
        'entity-bulk',
        jsonb_build_object('f-b-name', 'Строка ' || g, 'f-b-num', g::text),
        timestamp with time zone '2026-06-01T00:00:00Z' + (g || ' seconds')::interval,
        1
      FROM generate_series(1, 1200) AS g
    `);

    // ------------------------------------------------------------------
    // 1. er_records_page v2: all cell types populated, zero not_implemented
    // ------------------------------------------------------------------

    const allParents = await sqlPage(db, "entity-parent", {
      sort: { field: "f-p-sum", dir: "desc" },
    });
    assertJsonEqual(allParents.total.visible, 4, "page v2 total.visible");
    assertJsonEqual(
      allParents.items.map((r) => r.id),
      ["par-2", "par-1", "par-10", "par-empty"],
      "sort by rollup sum desc: 5000, 2010, 300, 0",
    );
    for (const item of allParents.items) {
      assertJsonEqual(
        item.cellErrors,
        {},
        `page v2 ${item.id} has no cellErrors (no not_implemented)`,
      );
    }
    const par1Row = allParents.items.find((r) => r.id === "par-1")!;
    assertJsonEqual(
      par1Row.cells["f-p-rate"],
      100,
      "par-1 lookup numeric cell",
    );
    assertJsonEqual(
      par1Row.cells["f-p-tier"],
      "Стандарт",
      "par-1 lookup list label",
    );
    assertJsonEqual(
      par1Row.cellIds["f-p-tier"],
      ["tier-std"],
      "par-1 lookup cellIds",
    );
    assertJsonEqual(par1Row.cells["f-p-sum"], 2010, "par-1 rollup sum");
    assertJsonEqual(par1Row.cells["f-p-hours"], 2.5, "par-1 timeHours");
    assertJsonEqual(
      par1Row.cells["f-p-cost"],
      2260,
      "par-1 formula over rollup + lookup + timeHours",
    );

    // ------------------------------------------------------------------
    // 2. Sort by rollup with NULLs (percentFinal = null on par-empty)
    //    Empty values MUST always come LAST for both asc and desc!
    // ------------------------------------------------------------------

    const sortPctAsc = await sqlPage(db, "entity-parent", {
      sort: { field: "f-p-pct", dir: "asc" },
    });
    // par-10: 0%, par-1: 100/201 = 49.75124378%, par-2: 50%, par-empty: null (LAST!)
    assertJsonEqual(
      sortPctAsc.items.map((r) => r.id),
      ["par-10", "par-1", "par-2", "par-empty"],
      "sort by rollup percentFinal asc (null last)",
    );

    const sortPctDesc = await sqlPage(db, "entity-parent", {
      sort: { field: "f-p-pct", dir: "desc" },
    });
    assertJsonEqual(
      sortPctDesc.items.map((r) => r.id),
      ["par-2", "par-1", "par-10", "par-empty"],
      "sort by rollup percentFinal desc (null still last!)",
    );

    // Sort by numeric lookup & timeHours
    const sortRateDesc = await sqlPage(db, "entity-parent", {
      sort: { field: "f-p-rate", dir: "desc" },
    });
    assertJsonEqual(
      sortRateDesc.items.slice(0, 2).map((r) => r.id),
      ["par-10", "par-2"],
      "sort by numeric lookup desc (tie-break created_at desc)",
    );

    // ------------------------------------------------------------------
    // 3. Filters & aggregates on computed fields (formula, lookup, rollup)
    // ------------------------------------------------------------------

    // Filter by formula: cost >= 2000 -> par-2 (6875) & par-1 (2260)
    const byFormula = await sqlPage(db, "entity-parent", {
      filters: [{ field: "f-p-cost", op: "gte", value: 2000 }],
      sort: { field: "f-p-cost", dir: "asc" },
      aggregates: [
        { key: "cnt", op: "count", field: "*" },
        { key: "sumCost", op: "sum", field: "f-p-cost" },
        { key: "sumRollup", op: "sum", field: "f-p-sum" },
        { key: "avgLookup", op: "avg", field: "f-p-rate" },
      ],
    });
    assertJsonEqual(
      byFormula.items.map((r) => r.id),
      ["par-1", "par-2"],
      "filter by formula >= 2000",
    );
    assertJsonEqual(byFormula.aggregates.cnt, 2, "aggregate count");
    assertJsonEqual(
      byFormula.aggregates.sumCost,
      9135,
      "aggregate sum on formula (2260 + 6875)",
    );
    assertJsonEqual(
      byFormula.aggregates.sumRollup,
      7010,
      "aggregate sum on rollup (2010 + 5000)",
    );
    assertJsonEqual(
      byFormula.aggregates.avgLookup,
      175,
      "aggregate avg on numeric lookup ((100+250)/2)",
    );

    // Filter by numeric lookup: rate between 200..300 -> par-2 & par-10
    const byNumLookup = await sqlPage(db, "entity-parent", {
      filters: [{ field: "f-p-rate", op: "between", from: 200, to: 300 }],
      sort: { field: "f-p-sum", dir: "desc" },
    });
    assertJsonEqual(
      byNumLookup.items.map((r) => r.id),
      ["par-2", "par-10"],
      "filter by numeric lookup between 200..300",
    );

    // Filter by list lookup `in`: tier in [tier-pro] -> par-2 & par-10
    const byListLookup = await sqlPage(db, "entity-parent", {
      filters: [{ field: "f-p-tier", op: "in", values: ["tier-pro"] }],
      sort: { field: "f-p-sum", dir: "desc" },
    });
    assertJsonEqual(
      byListLookup.items.map((r) => r.id),
      ["par-2", "par-10"],
      "filter by list lookup in [tier-pro]",
    );

    // Filter by rollup isEmpty / isNotEmpty on percentFinal (par-empty is null)
    const emptyPct = await sqlPage(db, "entity-parent", {
      filters: [{ field: "f-p-pct", op: "isEmpty" }],
    });
    assertJsonEqual(
      emptyPct.items.map((r) => r.id),
      ["par-empty"],
      "filter rollup percentFinal isEmpty -> par-empty",
    );

    // ------------------------------------------------------------------
    // 4. er_records_linked: 201 children, N8 exact id match, search finds 201st,
    //    multi-link JSON/CSV, aggregates over all 201, visibility scope
    // ------------------------------------------------------------------

    // Admin fetches first page of 20 linked children for par-1
    const linkedPage1 = await sqlLinked(
      db,
      "entity-child",
      "f-c-parent",
      "par-1",
      {
        limit: 20,
        offset: 0,
        aggregates: [
          { key: "cnt", op: "count", field: "*" },
          { key: "totalAmt", op: "sum", field: "f-c-amount" },
        ],
      },
    );
    // Exact id match (N8): must be 201 (includes JSON ["par-1","par-2"] and CSV "par-1,par-other"),
    // MUST NOT include ch-p10 (which has "par-10")!
    assertJsonEqual(
      linkedPage1.total.visible,
      201,
      "er_records_linked total.visible = 201 (excludes par-10)",
    );
    assertJsonEqual(
      linkedPage1.items.length,
      20,
      "er_records_linked page size = 20",
    );
    assertJsonEqual(
      linkedPage1.aggregates.cnt,
      201,
      "er_records_linked aggregate count = 201",
    );
    assertJsonEqual(
      linkedPage1.aggregates.totalAmt,
      2010,
      "er_records_linked aggregate sum = 2010",
    );

    // 201st child is found by search even with limit = 10 (exact predicate BEFORE LIMIT — B1)
    const find201 = await sqlLinked(db, "entity-child", "f-c-parent", "par-1", {
      search: "уникальный маркер",
      limit: 10,
    });
    assertJsonEqual(
      find201.total.visible,
      201,
      "201st search total.visible = 201",
    );
    assertJsonEqual(
      find201.total.filtered,
      1,
      "201st search total.filtered = 1",
    );
    assertJsonEqual(
      find201.items.map((r) => r.id),
      ["ch-201"],
      "201st child found via er_records_linked",
    );

    // par-2 also sees ch-201 (shared via JSON array ["par-1","par-2"]) + ch-p2
    const linkedPar2 = await sqlLinked(
      db,
      "entity-child",
      "f-c-parent",
      "par-2",
      {
        sort: { field: "f-c-amount", dir: "desc" },
      },
    );
    assertJsonEqual(
      linkedPar2.items.map((r) => r.id),
      ["ch-p2", "ch-201"],
      "er_records_linked matches multi-link JSON array for par-2",
    );

    // Visibility in er_records_linked: DEPT_A_VIEWER sees only 120 children of par-1 (dept-a), not 201
    const linkedDeptA = await sqlLinked(
      db,
      "entity-child",
      "f-c-parent",
      "par-1",
      {
        limit: 10,
        aggregates: [{ key: "totalAmt", op: "sum", field: "f-c-amount" }],
      },
      DEPT_A_VIEWER,
    );
    assertJsonEqual(
      linkedDeptA.total.visible,
      120,
      "er_records_linked respects department visibility (120/201)",
    );
    assertJsonEqual(
      linkedDeptA.aggregates.totalAmt,
      1200,
      "er_records_linked aggregates only visible children",
    );

    // Validation on er_records_linked
    await expectBadRequest(
      () => sqlLinked(db, "entity-child", "", "par-1", {}),
      "er_records_linked empty fieldId",
    );
    await expectBadRequest(
      () =>
        sqlLinked(db, "entity-child", "f-c-parent", "par-1", { limit: 1001 }),
      "er_records_linked limit > 1000",
    );

    // ------------------------------------------------------------------
    // 5. er_records_export: limit <= 5000, no OFFSET, same filters/permissions
    // ------------------------------------------------------------------

    // Default export returns all 1200 rows (> 1000 page limit) in one call
    const exportedAll = await sqlExport(db, "entity-bulk", {
      sort: { field: "f-b-num", dir: "asc" },
    });
    assertJsonEqual(
      exportedAll.total.visible,
      1200,
      "er_records_export total.visible = 1200",
    );
    assertJsonEqual(
      exportedAll.items.length,
      1200,
      "er_records_export returns all 1200 rows (> 1000)",
    );
    assertJsonEqual(
      exportedAll.items[0]!.id,
      "bulk-1",
      "er_records_export first row sorted asc",
    );
    assertJsonEqual(
      exportedAll.items[1199]!.id,
      "bulk-1200",
      "er_records_export last row sorted asc",
    );

    // Export with filter + explicit limit
    const exportedFiltered = await sqlExport(db, "entity-bulk", {
      filters: [{ field: "f-b-num", op: "gt", value: 1100 }],
      limit: 50,
    });
    assertJsonEqual(
      exportedFiltered.total.filtered,
      100,
      "er_records_export filtered = 100",
    );
    assertJsonEqual(
      exportedFiltered.items.length,
      50,
      "er_records_export respects explicit limit",
    );

    // Export without read permission -> empty + permissions.read = false
    const exportDenied = await sqlExport(db, "entity-bulk", {}, DEPT_A_VIEWER);
    assertJsonEqual(
      exportDenied.items.length,
      0,
      "er_records_export denied returns 0 items",
    );
    assertJsonEqual(
      exportDenied.permissions.read,
      false,
      "er_records_export denied permissions.read = false",
    );

    // Export rejects offset > 0 and limit > 5000
    await expectBadRequest(
      () => sqlExport(db, "entity-bulk", { offset: 10 }),
      "er_records_export forbids offset > 0",
    );
    await expectBadRequest(
      () => sqlExport(db, "entity-bulk", { limit: 5001 }),
      "er_records_export forbids limit > 5000",
    );

    console.log("OK: linked-export.sql.test.ts passed");
  } finally {
    await db.close();
  }
}

await main();
