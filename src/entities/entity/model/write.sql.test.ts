/**
 * SQL kernel write commands parity & contract tests (Stream A, A-19, Gate G2)
 * on in-memory PGlite.
 *
 * Covers all 11 required scenarios from 04-stream-A.md A-19 + cascade/bulk delete
 * + task-form write allowance (C-13):
 *  (1) single-key patch leaves sibling keys untouched;
 *  (2) "" clears value, JSON null deletes key, absent key untouched;
 *  (3) expectedUpdatedAt mismatch -> er_conflict;
 *  (4) foreign/inaccessible or frozen record -> er_forbidden;
 *  (5) field without edit permission -> er_forbidden; computed without allowManualInput -> er_validation;
 *  (6) own __tab_records__ without card edit -> allowed; foreign entry -> er_forbidden; task-form allowance;
 *  (7) two sequential array_item_apply calls preserve both items;
 *  (8) patch_relation add/remove on CSV and JSON-array values;
 *  (9) create defaults parity (list/value, relation/currentUser, datetime/today, number/value,
 *      period/value, daysCount/value, files tab defaultFolders, kanban first option) & no overwrite;
 * (10) lookup mirrors on related dependents (parity with collectLookupSoftFillPatchesFromRelated)
 *      and no-op when source relation did not change;
 * (11) array_item_apply position:"start" inserts first, upsert preserves order;
 * (12) er_record_delete cascade + er_records_delete partial deleted/failed.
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
import {
  applyEntityFieldDefaults,
  applyEntityFilesTabDefaults,
  collectLookupSoftFillPatchesFromRelated,
} from "./field-value";
import type { ErRecordGetResult, ErViewerContext } from "./er-types";
import type { Entity, EntityField, EntityRecord, EntityTab } from "./types";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261221170001_er_70c_by_ids_get.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261225200001_er_80_write_rpc.sql",
] as const;

const FIXED_TODAY = "2026-06-15";
const ADMIN_ROLE = createAdminRole();

function access(
  entityId: string,
  extra: Partial<EntityAccess> = {},
): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: true,
    scope: "all",
    fields: "*",
    ...extra,
  };
}

const MANAGER_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-manager",
  name: "Менеджер",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: [
      access("entity-deals", {
        scope: "department",
        fields: {
          "f-deal-name": { view: true, edit: true },
          "f-deal-dept": { view: true, edit: true },
          "f-deal-secret": { view: true, edit: false },
          "f-deal-amount": { view: true, edit: true },
          "f-deal-frozen": { view: true, edit: false },
          "f-deal-calc": { view: true, edit: true },
          "f-deal-manual": { view: true, edit: true },
          "f-deal-tags": { view: true, edit: true },
        },
      }),
      access("entity-readonly-card", {
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
      }),
      access("entity-parent-del", {
        delete: true,
        scope: "all",
      }),
      access("entity-child-nodel", {
        delete: false,
        scope: "all",
      }),
    ],
  },
};

const ADMIN_VIEWER: ErViewerContext = {
  authUserId: "11111111-1111-4111-8111-111111111111",
  profile: {
    id: "user-admin",
    entityId: "entity-system-users",
    values: { "f-u-name": "Админ" },
    cells: {},
    cellIds: {},
    cellErrors: {},
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    createdBy: null,
    authUserId: "11111111-1111-4111-8111-111111111111",
    schemaVersion: 1,
  },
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

const MANAGER_VIEWER: ErViewerContext = {
  authUserId: "22222222-2222-4222-8222-222222222222",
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
    authUserId: "22222222-2222-4222-8222-222222222222",
    schemaVersion: 1,
  },
  roleId: MANAGER_ROLE.id,
  isAdmin: false,
  role: MANAGER_ROLE,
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

function makeTab(
  id: string,
  name: string,
  kind: EntityTab["kind"],
  extra: Partial<EntityTab> = {},
): EntityTab {
  return {
    id,
    name,
    locked: false,
    kind,
    linkedEntityId: null,
    parentLinkFieldId: null,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
    ...extra,
  };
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
    tabs: [makeTab("overview", "Обзор", "fields", { locked: true })],
    fieldGroups: [],
    fields,
    records,
    ...extra,
  } as Entity;
}

function makeRecord(
  id: string,
  values: Record<string, string>,
  updatedAt = "2026-06-10T10:00:00.000Z",
): EntityRecord & { updatedAt: string } {
  return {
    id,
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt,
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
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (id) DO UPDATE SET definition = EXCLUDED.definition, published_version = EXCLUDED.published_version`,
      [entity.id, JSON.stringify(def), entity.publishedVersion ?? 1],
    );
    for (const rec of entity.records) {
      const updated =
        (rec as { updatedAt?: string }).updatedAt ?? "2026-06-10T10:00:00.000Z";
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, updated_at, schema_version)
         VALUES ($1, $2, $3::jsonb, $4::timestamptz, $5::timestamptz, 1)
         ON CONFLICT (id) DO UPDATE SET field_values = EXCLUDED.field_values, updated_at = EXCLUDED.updated_at`,
        [rec.id, entity.id, JSON.stringify(rec.values), rec.createdAt, updated],
      );
    }
  }
}

async function expectErrorDetail(
  fn: () => Promise<unknown>,
  expectedDetail: string,
  label: string,
): Promise<void> {
  let caught = false;
  let detail = "";
  try {
    await fn();
  } catch (err) {
    caught = true;
    detail =
      typeof err === "object" && err !== null && "detail" in err
        ? String((err as { detail?: unknown }).detail ?? "")
        : String(err);
  }
  assertJsonEqual(caught, true, `${label}: expected error`);
  assertJsonEqual(
    detail,
    expectedDetail,
    `${label}: expected detail=${expectedDetail}`,
  );
}

async function main() {
  const db = await newPgLite(MIGRATIONS);

  try {
    // ------------------------------------------------------------------
    // Fixtures
    // ------------------------------------------------------------------

    const usersEntity = makeEntity(
      "entity-system-users",
      "Пользователи",
      [
        makeField("f-u-name", "ФИО", "text", { locked: true }),
        makeField("f-u-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
      ],
      [
        makeRecord("user-admin", { "f-u-name": "Админ" }),
        makeRecord("user-a", { "f-u-name": "Алексей", "f-u-dept": "dept-a" }),
        makeRecord("user-b", { "f-u-name": "Борис", "f-u-dept": "dept-b" }),
      ],
    );

    const deptsEntity = makeEntity(
      "entity-depts",
      "Отделы",
      [
        makeField("f-d-name", "Название", "text", { locked: true }),
        makeField("f-d-heads", "Руководители", "relation", {
          relationEntityId: "entity-system-users",
          relationMultiple: true,
        }),
      ],
      [
        makeRecord("dept-a", { "f-d-name": "Отдел А", "f-d-heads": "" }),
        makeRecord("dept-b", { "f-d-name": "Отдел Б", "f-d-heads": "user-b" }),
      ],
    );

    const dealsEntity = makeEntity(
      "entity-deals",
      "Сделки",
      [
        makeField("f-deal-name", "Название", "text", { locked: true }),
        makeField("f-deal-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
        makeField("f-deal-secret", "Секретная заметка", "text"),
        makeField("f-deal-amount", "Сумма", "number"),
        makeField("f-deal-frozen", "Заморожено", "boolean"),
        makeField("f-deal-calc", "С НДС", "formula", {
          formula: { expression: "{{f-deal-amount}} * 1.2", decimals: 2 },
        }),
        makeField("f-deal-manual", "Ручная формула", "formula", {
          formula: { expression: "{{f-deal-amount}} * 2", decimals: 2 },
          allowManualInput: true,
        }),
        makeField("f-deal-tags", "Участники", "relation", {
          relationEntityId: "entity-system-users",
          relationMultiple: true,
        }),
      ],
      [
        makeRecord(
          "deal-a",
          {
            "f-deal-name": "Сделка А",
            "f-deal-dept": "dept-a",
            "f-deal-secret": "секрет",
            "f-deal-amount": "100",
            "f-deal-tags": "user-a,user-b",
          },
          "2026-06-10T10:00:00.000Z",
        ),
        makeRecord(
          "deal-b",
          {
            "f-deal-name": "Сделка Б (чужой отдел)",
            "f-deal-dept": "dept-b",
            "f-deal-amount": "200",
          },
          "2026-06-10T10:00:00.000Z",
        ),
        makeRecord(
          "deal-frozen",
          {
            "f-deal-name": "Замороженная",
            "f-deal-dept": "dept-a",
            "f-deal-frozen": "true",
          },
          "2026-06-10T10:00:00.000Z",
        ),
        makeRecord(
          "deal-json-rel",
          {
            "f-deal-name": "JSON связь",
            "f-deal-dept": "dept-a",
            "f-deal-tags": JSON.stringify(["user-a", "user-b"]),
          },
          "2026-06-10T10:00:00.000Z",
        ),
      ],
    );

    const readonlyCardEntity = makeEntity(
      "entity-readonly-card",
      "Карточка только чтение",
      [makeField("f-ro-name", "Название", "text", { locked: true })],
      [
        makeRecord("ro-1", {
          "f-ro-name": "Запись 1",
          "__tab_records__:notes": JSON.stringify([
            { id: "n-other", authorId: "user-b", text: "Чужой комментарий" },
          ]),
        }),
      ],
      {
        tabs: [
          makeTab("overview", "Обзор", "fields", { locked: true }),
          makeTab("notes", "Комментарии", "records"),
        ],
      },
    );

    // Defaults entity: covers every defaultValue kind + files tab + kanban list
    const defaultsEntity = makeEntity(
      "entity-defaults",
      "Заявка с дефолтами",
      [
        makeField("f-def-name", "Название", "text", { locked: true }),
        makeField("f-def-status", "Статус", "list", {
          listOptions: [
            {
              id: "st-1",
              name: "Новая",
              color: "#3b82f6",
              parentOptionId: null,
            },
            {
              id: "st-2",
              name: "В работе",
              color: "#10b981",
              parentOptionId: null,
            },
          ],
          defaultValue: { kind: "value", value: "st-2" },
        }),
        makeField("f-def-stage", "Этап канбана", "list", {
          listOptions: [
            {
              id: "kb-1",
              name: "Бэклог",
              color: "#64748b",
              parentOptionId: null,
            },
            {
              id: "kb-2",
              name: "Готово",
              color: "#10b981",
              parentOptionId: null,
            },
          ],
        }),
        makeField("f-def-owner", "Ответственный", "relation", {
          relationEntityId: "entity-system-users",
          defaultValue: { kind: "currentUser" },
        }),
        makeField("f-def-date", "Дата", "datetime", {
          defaultValue: { kind: "today" },
        }),
        makeField("f-def-num", "Ставка", "number", {
          defaultValue: { kind: "value", value: "2500" },
        }),
        makeField("f-def-period", "Период", "period", {
          defaultValue: {
            kind: "value",
            value: JSON.stringify({ start: "2026-06-01", end: "2026-06-30" }),
          },
        }),
        makeField("f-def-days", "Срок", "daysCount", {
          defaultValue: {
            kind: "value",
            value: JSON.stringify({ days: 5, kind: "work" }),
          },
        }),
      ],
      [],
      {
        publishedVersion: 3,
        kanbanFieldId: "f-def-stage",
        tabs: [
          makeTab("overview", "Обзор", "fields", { locked: true }),
          makeTab("docs", "Документы", "files", {
            defaultFolders: [
              { id: "df-1", name: "Договоры", color: "#2563eb" },
              { id: "df-2", name: "Акты", color: "#16a34a" },
            ],
          }),
        ],
      },
    );

    // Lookup-mirror entity: dependent has bridge -> dept, lookup -> dept.heads,
    // and sibling relation `f-dep-heads` filtered by `f-dep-dept`!
    const mirrorDepEntity = makeEntity(
      "entity-mirror-dep",
      "Зависимая от отдела",
      [
        makeField("f-dep-name", "Название", "text", { locked: true }),
        makeField("f-dep-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
        makeField("f-dep-lkp-heads", "Руководители (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-dep-dept",
            targetFieldId: "f-d-heads",
          },
        }),
        makeField("f-dep-heads", "Согласующие", "relation", {
          relationEntityId: "entity-system-users",
          relationMultiple: true,
          relationFilter: {
            matches: [
              { targetFieldId: "f-u-dept", sourceFieldId: "f-dep-dept" },
            ],
            conditions: [],
          },
        }),
      ],
      [
        makeRecord(
          "dep-1",
          {
            "f-dep-name": "Зависимая 1",
            "f-dep-dept": "dept-a",
            "f-dep-heads": "",
          },
          "2026-06-05T10:00:00.000Z",
        ),
      ],
    );

    // Cascade delete entities
    const parentDelEntity = makeEntity(
      "entity-parent-del",
      "Родитель удаления",
      [makeField("f-pd-name", "Название", "text", { locked: true })],
      [
        makeRecord("pd-ok", { "f-pd-name": "Удаляемый" }),
        makeRecord("pd-blocked", { "f-pd-name": "С запрещённым ребёнком" }),
      ],
    );

    const childDelOkEntity = makeEntity(
      "entity-child-delok",
      "Ребёнок удаляемый",
      [
        makeField("f-cdo-name", "Название", "text", { locked: true }),
        makeField("f-cdo-parent", "Родитель", "relation", {
          relationEntityId: "entity-parent-del",
          relationCascadeDelete: true,
        }),
      ],
      [
        makeRecord("cdo-1", {
          "f-cdo-name": "Дочка 1",
          "f-cdo-parent": "pd-ok",
        }),
      ],
    );

    const childNoDelEntity = makeEntity(
      "entity-child-nodel",
      "Ребёнок защищённый",
      [
        makeField("f-cnd-name", "Название", "text", { locked: true }),
        makeField("f-cnd-parent", "Родитель", "relation", {
          relationEntityId: "entity-parent-del",
          relationCascadeDelete: true,
        }),
      ],
      [
        makeRecord("cnd-1", {
          "f-cnd-name": "Защищённая дочка",
          "f-cnd-parent": "pd-blocked",
        }),
      ],
    );

    const allEntities = [
      usersEntity,
      deptsEntity,
      dealsEntity,
      readonlyCardEntity,
      defaultsEntity,
      mirrorDepEntity,
      parentDelEntity,
      childDelOkEntity,
      childNoDelEntity,
    ];
    await seedEntities(db, allEntities);

    // ------------------------------------------------------------------
    // (1) Single-key patch leaves sibling keys untouched
    // ------------------------------------------------------------------
    const p1 = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-amount":"150"}'::jsonb, '{}'::jsonb)`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(p1.status, "ok", "(1) patch status ok");
    assertJsonEqual(
      p1.record!.values["f-deal-amount"],
      "150",
      "(1) patched key updated",
    );
    assertJsonEqual(
      p1.record!.values["f-deal-name"],
      "Сделка А",
      "(1) sibling name untouched",
    );
    assertJsonEqual(
      p1.record!.values["f-deal-secret"],
      "секрет",
      "(1) sibling secret untouched",
    );
    assertJsonEqual(
      p1.record!.cells["f-deal-calc"],
      180,
      "(1) formula cell recomputed (150 * 1.2)",
    );

    // ------------------------------------------------------------------
    // (2) "" clears value, JSON null deletes key, absent key untouched
    // ------------------------------------------------------------------
    const p2 = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-amount":"","f-deal-secret":null}'::jsonb, '{}'::jsonb)`,
      [JSON.stringify(ADMIN_VIEWER)],
    );
    assertJsonEqual(
      p2.record!.values["f-deal-amount"],
      "",
      "(2) empty string keeps key as ''",
    );
    assertJsonEqual(
      "f-deal-secret" in p2.record!.values,
      false,
      "(2) JSON null deletes key",
    );
    assertJsonEqual(
      p2.record!.values["f-deal-name"],
      "Сделка А",
      "(2) absent key untouched",
    );

    // ------------------------------------------------------------------
    // (3) expectedUpdatedAt mismatch -> er_conflict; exact match succeeds
    // ------------------------------------------------------------------
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-name":"X"}'::jsonb, '{"expectedUpdatedAt":"2020-01-01T00:00:00.000Z"}'::jsonb)`,
          [JSON.stringify(ADMIN_VIEWER)],
        ),
      "er_conflict",
      "(3) stale expectedUpdatedAt",
    );
    const p3 = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-name":"Сделка А2"}'::jsonb, jsonb_build_object('expectedUpdatedAt', $2::text))`,
      [JSON.stringify(ADMIN_VIEWER), p2.record!.updatedAt],
    );
    assertJsonEqual(
      p3.record!.values["f-deal-name"],
      "Сделка А2",
      "(3) matching expectedUpdatedAt succeeds",
    );

    // ------------------------------------------------------------------
    // (4) Foreign department record & frozen record -> er_forbidden
    // ------------------------------------------------------------------
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'deal-b', '{"f-deal-name":"Хак"}'::jsonb, '{}'::jsonb)`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(4) foreign department record",
    );
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'deal-frozen', '{"f-deal-name":"Разморозка"}'::jsonb, '{}'::jsonb)`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(4) frozen record blocked for non-admin",
    );

    // ------------------------------------------------------------------
    // (5) Field without edit -> er_forbidden; computed without allowManualInput -> er_validation
    // ------------------------------------------------------------------
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-secret":"new"}'::jsonb, '{}'::jsonb)`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(5) field without edit ACL",
    );
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-calc":"999"}'::jsonb, '{}'::jsonb)`,
          [JSON.stringify(ADMIN_VIEWER)],
        ),
      "er_validation",
      "(5) computed field without allowManualInput",
    );
    const pManual = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'deal-a', '{"f-deal-manual":"777"}'::jsonb, '{}'::jsonb)`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      pManual.record!.cells["f-deal-manual"],
      777,
      "(5) computed field WITH allowManualInput succeeds",
    );

    // ------------------------------------------------------------------
    // (6) Own __tab_records__ without card edit -> passes; foreign entry -> er_forbidden;
    //     task-form write allowance (C-13)
    // ------------------------------------------------------------------
    const ownNote = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_array_item_apply_internal(
        $1::jsonb,
        'ro-1',
        '__tab_records__:notes',
        '{"op":"upsert","position":"start","item":{"id":"n-own","authorId":"user-a","text":"Моя заметка"}}'::jsonb
      )`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    const notesAfterOwn = JSON.parse(
      ownNote.record!.values["__tab_records__:notes"]!,
    ) as Array<{ id: string; text: string }>;
    assertJsonEqual(
      notesAfterOwn.map((n) => n.id),
      ["n-own", "n-other"],
      "(6 & 11) own __tab_records__ allowed without card edit AND position:start inserts first",
    );

    // Foreign entry edit / remove -> er_forbidden
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_array_item_apply_internal(
            $1::jsonb,
            'ro-1',
            '__tab_records__:notes',
            '{"op":"remove","item":{"id":"n-other"}}'::jsonb
          )`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(6) removing foreign __tab_records__ entry forbidden",
    );
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_array_item_apply_internal(
            $1::jsonb,
            'ro-1',
            '__tab_records__:notes',
            '{"op":"upsert","item":{"id":"n-spoof","authorId":"user-b","text":"Подделка"}}'::jsonb
          )`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(6) spoofing foreign authorId forbidden",
    );

    // Task-form allowance (C-13): without active pending task -> er_forbidden; with pending task -> allowed!
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_patch_internal($1::jsonb, 'ro-1', '{"f-ro-name":"Через задачу"}'::jsonb, '{"taskFormWrite":true}'::jsonb)`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(6/C-13) taskFormWrite without pending automation task is rejected",
    );
    await db.query(
      `INSERT INTO public.automation_tasks (id, process_id, scenario_id, template_id, entity_id, record_id, assignee_user_id, status, name)
       VALUES ('task-allow-1', 'p1', 's1', 't1', 'entity-readonly-card', 'ro-1', 'user-a', 'pending', 'Заполнить')`,
    );
    const viaTask = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'ro-1', '{"f-ro-name":"Через задачу"}'::jsonb, '{"taskId":"task-allow-1"}'::jsonb)`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      viaTask.record!.values["f-ro-name"],
      "Через задачу",
      "(6/C-13) taskFormWrite with active pending task succeeds",
    );

    // ------------------------------------------------------------------
    // (7) & (11) Two sequential array_item_apply calls preserve both items;
    //            in-place upsert preserves order; position:"end" appends
    // ------------------------------------------------------------------
    await runJson(
      db,
      `SELECT public.er_record_array_item_apply_internal(
        $1::jsonb, 'ro-1', '__tab_records__:notes',
        '{"op":"upsert","position":"end","item":{"id":"n-tab-1","authorId":"user-a","text":"Вкладка 1"}}'::jsonb
      )`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    const afterTab2 = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_array_item_apply_internal(
        $1::jsonb, 'ro-1', '__tab_records__:notes',
        '{"op":"upsert","position":"end","item":{"id":"n-tab-2","authorId":"user-a","text":"Вкладка 2"}}'::jsonb
      )`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      (
        JSON.parse(
          afterTab2.record!.values["__tab_records__:notes"]!,
        ) as Array<{ id: string }>
      ).map((x) => x.id),
      ["n-own", "n-other", "n-tab-1", "n-tab-2"],
      "(7) two sequential array_item_apply calls keep both items",
    );
    // In-place update of n-tab-1 keeps its index (index 2)
    const afterUpdateInPlace = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_array_item_apply_internal(
        $1::jsonb, 'ro-1', '__tab_records__:notes',
        '{"op":"upsert","position":"start","item":{"id":"n-tab-1","authorId":"user-a","text":"Вкладка 1 (ред)"}}'::jsonb
      )`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    const arrUpdated = JSON.parse(
      afterUpdateInPlace.record!.values["__tab_records__:notes"]!,
    ) as Array<{ id: string; text: string }>;
    assertJsonEqual(
      arrUpdated.map((x) => x.id),
      ["n-own", "n-other", "n-tab-1", "n-tab-2"],
      "(11) upsert of existing item preserves its position",
    );
    assertJsonEqual(
      arrUpdated[2]!.text,
      "Вкладка 1 (ред)",
      "(11) upsert updated item content",
    );

    // ------------------------------------------------------------------
    // (8) patch_relation add/remove on CSV and JSON-array
    // ------------------------------------------------------------------
    // deal-a starts with CSV "user-a,user-b" -> remove user-b, add user-admin
    const relCsv = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_relation_internal($1::jsonb, 'deal-a', 'f-deal-tags', ARRAY['user-admin'], ARRAY['user-b'])`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      JSON.parse(relCsv.record!.values["f-deal-tags"]!),
      ["user-a", "user-admin"],
      "(8) patch_relation on CSV value",
    );
    // deal-json-rel starts with JSON '["user-a","user-b"]' -> remove user-a -> single id 'user-b'
    const relJson = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_patch_relation_internal($1::jsonb, 'deal-json-rel', 'f-deal-tags', ARRAY[]::text[], ARRAY['user-a'])`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      relJson.record!.values["f-deal-tags"],
      "user-b",
      "(8) patch_relation on JSON-array value reduces cleanly to single id",
    );

    // ------------------------------------------------------------------
    // (9) er_record_create + er_record_apply_create_defaults parity with TS
    // ------------------------------------------------------------------
    const inputValues = {
      "f-def-name": "Новая заявка",
      // Explicit key present -> MUST NOT be overwritten by default "2500"
      "f-def-num": "999",
    };
    const created = await runJson<ErRecordGetResult>(
      db,
      `SELECT public.er_record_create_internal($1::jsonb, 'entity-defaults', $2::jsonb, '{}'::jsonb)`,
      [JSON.stringify(ADMIN_VIEWER), JSON.stringify(inputValues)],
    );
    assertJsonEqual(created.status, "ok", "(9) create status ok");
    assertJsonEqual(
      created.record!.schemaVersion,
      3,
      "(9) schema_version = published_version",
    );
    assertJsonEqual(
      created.record!.createdBy,
      ADMIN_VIEWER.authUserId,
      "(9) created_by = authUserId",
    );
    assertJsonEqual(
      created.record!.authUserId,
      null,
      "(9) auth_user_id = null",
    );

    // Cross-check defaults against TS reference helpers
    const tsDefaults = applyEntityFilesTabDefaults(
      defaultsEntity,
      applyEntityFieldDefaults(
        defaultsEntity,
        inputValues,
        ADMIN_VIEWER.profile!.id,
      ),
    );
    const createdVals = created.record!.values;
    assertJsonEqual(
      createdVals["f-def-num"],
      "999",
      "(9) explicit key not overwritten by default",
    );
    assertJsonEqual(
      createdVals["f-def-status"],
      tsDefaults["f-def-status"],
      "(9) list/value default parity",
    );
    assertJsonEqual(
      createdVals["f-def-owner"],
      tsDefaults["f-def-owner"],
      "(9) relation/currentUser default parity",
    );
    assertJsonEqual(
      createdVals["f-def-date"],
      FIXED_TODAY,
      "(9) datetime/today default uses viewer.today",
    );
    assertJsonEqual(
      createdVals["f-def-period"],
      tsDefaults["f-def-period"],
      "(9) period/value default parity",
    );
    assertJsonEqual(
      createdVals["f-def-days"],
      tsDefaults["f-def-days"],
      "(9) daysCount/value default parity",
    );
    // Kanban list default: first option of f-def-stage ("kb-1")
    assertJsonEqual(
      createdVals["f-def-stage"],
      "kb-1",
      "(9) kanban list default = first option",
    );
    // Files tab defaultFolders
    const sqlFolders = JSON.parse(createdVals["__tab_files__:docs"]!) as Array<{
      name: string;
      kind: string;
      color: string;
      parentId: null;
    }>;
    const tsFolders = JSON.parse(tsDefaults["__tab_files__:docs"]!) as Array<{
      name: string;
      kind: string;
      color: string;
      parentId: null;
    }>;
    assertJsonEqual(
      sqlFolders.map(({ name, kind, color, parentId }) => ({
        name,
        kind,
        color,
        parentId,
      })),
      tsFolders.map(({ name, kind, color, parentId }) => ({
        name,
        kind,
        color,
        parentId,
      })),
      "(9) files tab defaultFolders parity",
    );

    // ------------------------------------------------------------------
    // (10) Lookup mirrors on dependent records (parity with TS) & no-op when unchanged
    // ------------------------------------------------------------------
    const depBeforeTs = await runJson<string>(
      db,
      `SELECT updated_at::text FROM public.entity_records WHERE id = 'dep-1'`,
    );

    // Patching a NON-relation field on dept-a must NOT touch dep-1
    await runJson(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'dept-a', '{"f-d-name":"Отдел А (обновлён)"}'::jsonb, '{}'::jsonb)`,
      [JSON.stringify(ADMIN_VIEWER)],
    );
    const depAfterNonRel = await runJson<{
      field_values: Record<string, string>;
      updated_at: string;
    }>(
      db,
      `SELECT jsonb_build_object('field_values', field_values, 'updated_at', updated_at::text) FROM public.entity_records WHERE id = 'dep-1'`,
    );
    assertJsonEqual(
      depAfterNonRel.updated_at,
      depBeforeTs,
      "(10) non-relation patch does not touch dependent record",
    );
    assertJsonEqual(
      depAfterNonRel.field_values["f-dep-heads"],
      "",
      "(10) dependent mirror still empty",
    );

    // Now patch f-d-heads on dept-a -> dep-1.f-dep-heads must be soft-filled!
    await runJson(
      db,
      `SELECT public.er_record_patch_internal($1::jsonb, 'dept-a', '{"f-d-heads":"user-a"}'::jsonb, '{}'::jsonb)`,
      [JSON.stringify(ADMIN_VIEWER)],
    );
    const depAfterMirror = await runJson<Record<string, string>>(
      db,
      `SELECT field_values FROM public.entity_records WHERE id = 'dep-1'`,
    );
    // Compute expected via TS collectLookupSoftFillPatchesFromRelated
    const updatedDeptsEntity: Entity = {
      ...deptsEntity,
      records: deptsEntity.records.map((r) =>
        r.id === "dept-a"
          ? { ...r, values: { ...r.values, "f-d-heads": "user-a" } }
          : r,
      ),
    };
    const tsPatches = await collectLookupSoftFillPatchesFromRelated(
      allEntities.map((e) =>
        e.id === "entity-depts" ? updatedDeptsEntity : e,
      ),
      "entity-depts",
      "dept-a",
      ["f-d-heads"],
    );
    assertJsonEqual(tsPatches.length, 1, "(10) TS produced 1 mirror patch");
    assertJsonEqual(
      depAfterMirror["f-dep-heads"],
      tsPatches[0]!.values["f-dep-heads"],
      "(10) SQL lookup mirror matches TS collectLookupSoftFillPatchesFromRelated",
    );
    assertJsonEqual(
      depAfterMirror["f-dep-heads"],
      "user-a",
      "(10) dependent f-dep-heads filled with user-a",
    );

    // ------------------------------------------------------------------
    // (12) er_record_delete cascade + er_records_delete partial deleted/failed
    // ------------------------------------------------------------------
    // Manager cannot delete pd-blocked because child cnd-1 has delete:false!
    await expectErrorDetail(
      () =>
        runJson(
          db,
          `SELECT public.er_record_delete_internal($1::jsonb, 'pd-blocked')`,
          [JSON.stringify(MANAGER_VIEWER)],
        ),
      "er_forbidden",
      "(12) cascade delete denied when dependent lacks delete permission",
    );

    // Bulk delete as Manager: pd-ok (+ cdo-1) fails? Wait: Manager doesn't have delete on entity-child-delok,
    // so run bulk delete with Admin on [pd-ok, missing-id] and with Manager on [pd-blocked, deal-b]
    const bulkAdmin = await runJson<{
      deleted: Array<{ id: string; entityId: string }>;
      failed: Array<{ id: string; detail: string }>;
    }>(
      db,
      `SELECT public.er_records_delete_internal($1::jsonb, ARRAY['pd-ok', 'no-such-id'])`,
      [JSON.stringify(ADMIN_VIEWER)],
    );
    assertJsonEqual(
      bulkAdmin.deleted.map((d) => d.id).sort(),
      ["cdo-1", "pd-ok"],
      "(12) cascade delete removed both child and parent",
    );
    assertJsonEqual(
      bulkAdmin.failed,
      [{ id: "no-such-id", detail: "er_not_found" }],
      "(12) missing id reported in failed",
    );

    const bulkMgr = await runJson<{
      deleted: Array<{ id: string; entityId: string }>;
      failed: Array<{ id: string; detail: string }>;
    }>(
      db,
      `SELECT public.er_records_delete_internal($1::jsonb, ARRAY['pd-blocked', 'deal-b'])`,
      [JSON.stringify(MANAGER_VIEWER)],
    );
    assertJsonEqual(
      bulkMgr.deleted,
      [],
      "(12) manager deleted 0 forbidden records",
    );
    assertJsonEqual(
      bulkMgr.failed,
      [
        { id: "pd-blocked", detail: "er_forbidden" },
        { id: "deal-b", detail: "er_forbidden" },
      ],
      "(12) forbidden deletes reported in failed with er_forbidden",
    );

    console.log("OK: write.sql.test.ts passed");
  } finally {
    await db.close();
  }
}

await main();
