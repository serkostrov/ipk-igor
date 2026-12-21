/**
 * SQL kernel `er_records_by_ids` & `er_record_get` parity tests (Stream A, A-14)
 * on in-memory PGlite. Covers all spec items from `04-stream-A.md` A-14:
 *   1. byIds: arbitrary order, `missingIds` for invisible & deleted records,
 *      `fieldIds: null` -> label fields only, explicit `fieldIds` -> stored + computed cells
 *   2. get: `ok` / `not_found` / `forbidden` (no data leak on forbidden)
 *   3. `related` holds full stored values (no cells) of visible linked records; invisible skipped
 *   4. `permissions.canUpdate` / `canDelete` (incl. foreign-dept denial, delete:false, and Tasks setter policy)
 *   5. `permissions.fields` role matrix & `labels` for all card + related references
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
import type { ErRecordGetResult, ErRecordsByIdsResult } from "./er-types";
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
const BY_IDS_GET_MIGRATION = "20261221170001_er_70c_by_ids_get.sql";

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_HEAD = "22222222-2222-4222-8222-222222222222";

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
  extra: Partial<Pick<EntityRecord, "authUserId" | "createdBy">> = {},
): EntityRecord {
  return {
    id,
    values,
    authUserId: extra.authUserId ?? null,
    createdBy: extra.createdBy ?? null,
    createdAt: "2026-06-01T10:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_DEPT = "entity-dept";
const ENT_CLIENT = "entity-client";
const ENT_PARENT = "entity-project";
const ENT_DEAL = "entity-deal";
const ENT_TASKS = "entity-tasks";

const USERS_ENTITY = makeEntity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователи",
  [
    makeField("f-u-name", "ФИО", "text", { locked: true }),
    makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    makeField("f-u-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
  ],
  [
    makeRecord(
      "u-admin",
      {
        "f-u-name": "Админ",
        [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID,
      },
      { authUserId: UID_ADMIN },
    ),
    makeRecord(
      "u-head",
      {
        "f-u-name": "Руководитель 1",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-head",
        "f-u-dept": "dept-1",
      },
      { authUserId: UID_HEAD },
    ),
    makeRecord("u-other", {
      "f-u-name": "Другой сотрудник",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-head",
      "f-u-dept": "dept-2",
    }),
  ],
);

const DEPT_ENTITY = makeEntity(
  ENT_DEPT,
  "Отделы",
  [makeField("f-d-name", "Название", "text", { locked: true })],
  [
    makeRecord("dept-1", { "f-d-name": "Отдел 1" }),
    makeRecord("dept-2", { "f-d-name": "Отдел 2" }),
  ],
);

const CLIENT_ENTITY = makeEntity(
  ENT_CLIENT,
  "Клиенты",
  [
    makeField("f-c-name", "Название", "text", { locked: true }),
    makeField("f-c-inn", "ИНН", "text"),
  ],
  [makeRecord("cl-1", { "f-c-name": "ООО Восток", "f-c-inn": "7701999888" })],
);

const PARENT_ENTITY = makeEntity(
  ENT_PARENT,
  "Проекты",
  [
    makeField("f-pr-name", "Название", "text", { locked: true }),
    makeField("f-pr-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-pr-client", "Клиент", "relation", {
      relationEntityId: ENT_CLIENT,
    }),
    makeField("f-pr-note", "Полная заметка", "text"),
    makeField("f-pr-sum", "Сумма", "number"),
    makeField("f-pr-calc", "Формула проекта", "formula", {
      formula: { expression: "{{f-pr-sum}} * 10", decimals: 2 },
    }),
  ],
  [
    makeRecord("pr-visible", {
      "f-pr-name": "Проект Отдела 1",
      "f-pr-dept": "dept-1",
      "f-pr-client": "cl-1",
      "f-pr-note": "Важная подробность родителя",
      "f-pr-sum": "50",
    }),
    makeRecord("pr-foreign", {
      "f-pr-name": "Проект Отдела 2",
      "f-pr-dept": "dept-2",
      "f-pr-client": "cl-1",
      "f-pr-note": "Скрытая заметка",
      "f-pr-sum": "99",
    }),
  ],
);

const DEAL_ENTITY = makeEntity(
  ENT_DEAL,
  "Сделка",
  [
    makeField("f-dl-name", "Название", "text", { locked: true }),
    makeField("f-dl-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-dl-proj", "Проект", "relation", {
      relationEntityId: ENT_PARENT,
    }),
    makeField("f-dl-foreign-proj", "Смежный проект", "relation", {
      relationEntityId: ENT_PARENT,
    }),
    makeField("f-dl-amount", "Сумма", "number"),
    makeField("f-dl-double", "Удвоенная", "formula", {
      formula: { expression: "{{f-dl-amount}} * 2", decimals: 2 },
    }),
    makeField("f-dl-secret", "Секретное поле", "text"),
  ],
  [
    makeRecord(
      "deal-dept1",
      {
        "f-dl-name": "Сделка 1",
        "f-dl-dept": "dept-1",
        "f-dl-proj": "pr-visible",
        "f-dl-foreign-proj": "pr-foreign", // invisible to role-head -> must be omitted from `related`!
        "f-dl-amount": "150",
        "f-dl-secret": "Топ секрет",
      },
      { createdBy: "u-admin" },
    ),
    makeRecord("deal-dept2", {
      "f-dl-name": "Сделка Чужая",
      "f-dl-dept": "dept-2",
      "f-dl-proj": "pr-foreign",
      "f-dl-amount": "300",
      "f-dl-secret": "Чужой секрет",
    }),
  ],
);

const TASKS_ENTITY = makeEntity(
  ENT_TASKS,
  "Задачи",
  [
    makeField("f-t-name", "Название", "text", { locked: true }),
    makeField("f-t-setter", "Постановщик", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-t-exec", "Исполнитель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("task-by-other", {
      "f-t-name": "Чужая постановка",
      "f-t-setter": "u-other",
      "f-t-exec": "u-head",
    }),
    makeRecord("task-by-me", {
      "f-t-name": "Моя постановка",
      "f-t-setter": "u-head",
      "f-t-exec": "u-other",
    }),
  ],
);

const ALL_ENTITIES = [
  USERS_ENTITY,
  DEPT_ENTITY,
  CLIENT_ENTITY,
  PARENT_ENTITY,
  DEAL_ENTITY,
  TASKS_ENTITY,
];

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();

const ROLE_HEAD: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-head",
  name: "Руководитель отдела",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_DEAL,
        read: true,
        create: true,
        update: true,
        delete: false,
        scope: "department",
        fields: {
          "f-dl-name": { view: true, edit: true },
          "f-dl-amount": { view: true, edit: false },
          "f-dl-secret": { view: false, edit: false },
        },
        tabs: "*",
      },
      {
        entityId: ENT_PARENT,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "department", // sees pr-visible (dept-1), NOT pr-foreign (dept-2)
        fields: "*",
        tabs: "*",
      },
      {
        entityId: ENT_CLIENT,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
      {
        entityId: ENT_TASKS,
        read: true,
        create: true,
        update: true,
        delete: true,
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
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id, created_by)
         VALUES ($1, $2, $3::jsonb, $4::uuid, $5)`,
        [
          rec.id,
          entity.id,
          JSON.stringify(rec.values),
          rec.authUserId ?? null,
          rec.createdBy ?? null,
        ],
      );
    }
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles: [ROLE_ADMIN, ROLE_EMPLOYEE, ROLE_HEAD] })],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify({ entries: [] })],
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
    BY_IDS_GET_MIGRATION,
  ]);

  try {
    await seedDb(db);
    await setTestAuthUid(db, UID_HEAD);

    // 1. er_records_by_ids: label-only default + missingIds for invisible & deleted records.
    const byIdsDefault = await runJson<ErRecordsByIdsResult>(
      db,
      "SELECT public.er_records_by_ids($1::text[], '{}'::jsonb)",
      [["deal-dept1", "deal-dept2", "pr-visible", "rec-deleted"]],
    );
    assertJsonEqual(
      byIdsDefault.records.map((r) => r.id).sort(),
      ["deal-dept1", "pr-visible"],
      "byIds returns only visible existing records",
    );
    assertJsonEqual(
      [...byIdsDefault.missingIds].sort(),
      ["deal-dept2", "rec-deleted"],
      "byIds puts invisible and deleted ids into missingIds",
    );
    const dealOnlyLabel = byIdsDefault.records.find(
      (r) => r.id === "deal-dept1",
    )!;
    assertJsonEqual(
      Object.keys(dealOnlyLabel.values),
      ["f-dl-name"],
      "byIds with fieldIds:null returns only label fields (no secret/amount)",
    );
    assertJsonEqual(
      dealOnlyLabel.cells,
      {},
      "byIds with fieldIds:null skips cells",
    );
    assertJsonEqual(
      byIdsDefault.labels["deal-dept1"]?.label,
      "Сделка 1",
      "byIds populates labels for returned records",
    );

    // Explicit fieldIds returns label fields + requested stored fields + computed cells.
    const byIdsFields = await runJson<ErRecordsByIdsResult>(
      db,
      "SELECT public.er_records_by_ids($1::text[], $2::jsonb)",
      [
        ["deal-dept1"],
        JSON.stringify({ fieldIds: ["f-dl-amount", "f-dl-double"] }),
      ],
    );
    const dealWithFields = byIdsFields.records[0]!;
    assertJsonEqual(
      Object.keys(dealWithFields.values).sort(),
      ["f-dl-amount", "f-dl-name"],
      "byIds with fieldIds includes requested stored fields + label fields",
    );
    assertJsonEqual(
      dealWithFields.cells["f-dl-double"],
      300,
      "byIds with fieldIds computes requested formula cell (150 * 2 = 300)",
    );

    // 2. er_record_get: not_found & forbidden (no data leak).
    const notFound = await runJson<ErRecordGetResult>(
      db,
      "SELECT public.er_record_get($1)",
      ["rec-nonexistent"],
    );
    assertJsonEqual(
      notFound.status,
      "not_found",
      "get missing record -> not_found",
    );
    assertJsonEqual(notFound.record, null, "not_found record is null");

    const forbidden = await runJson<ErRecordGetResult>(
      db,
      "SELECT public.er_record_get($1)",
      ["deal-dept2"],
    );
    assertJsonEqual(
      forbidden.status,
      "forbidden",
      "get foreign-department record -> forbidden",
    );
    assertJsonEqual(forbidden.record, null, "forbidden leaks no record");
    assertJsonEqual(forbidden.related, [], "forbidden leaks no related");
    assertJsonEqual(forbidden.labels, {}, "forbidden leaks no labels");
    assertJsonEqual(
      forbidden.permissions.canUpdate,
      false,
      "forbidden canUpdate=false for foreign dept record",
    );

    // 3. er_record_get: ok -> full record + cells + visible-only related (full values, no cells) + labels + field matrix.
    const ok = await runJson<ErRecordGetResult>(
      db,
      "SELECT public.er_record_get($1)",
      ["deal-dept1"],
    );
    assertJsonEqual(ok.status, "ok", "get visible record -> ok");
    assertJsonEqual(ok.record?.id, "deal-dept1", "record id matches");
    assertJsonEqual(
      ok.record?.cells["f-dl-double"],
      300,
      "get materializes record formula cells",
    );
    // `related` contains pr-visible (visible dept-1), skips pr-foreign (invisible dept-2)!
    assertJsonEqual(
      ok.related.map((r) => r.id),
      ["pr-visible"],
      "related includes visible parent and skips invisible parent",
    );
    assertJsonEqual(
      ok.related[0]?.values["f-pr-note"],
      "Важная подробность родителя",
      "related carries full stored values of parent",
    );
    assertJsonEqual(
      ok.related[0]?.cells,
      {},
      "related records do not materialize cells (per contract)",
    );
    // `permissions`: canUpdate=true, canDelete=false (role matrix), fields matrix preserved!
    assertJsonEqual(
      ok.permissions.canUpdate,
      true,
      "role-head canUpdate visible deal",
    );
    assertJsonEqual(
      ok.permissions.canDelete,
      false,
      "role-head cannot delete deal",
    );
    assertJsonEqual(
      ok.permissions.fields["f-dl-name"],
      { view: true, edit: true },
      "fields matrix: f-dl-name editable",
    );
    assertJsonEqual(
      ok.permissions.fields["f-dl-amount"],
      { view: true, edit: false },
      "fields matrix: f-dl-amount view-only",
    );
    assertJsonEqual(
      ok.permissions.fields["f-dl-secret"],
      { view: false, edit: false },
      "fields matrix: f-dl-secret hidden",
    );
    // `labels` covers card references (dept-1, pr-visible, pr-foreign, u-admin) AND related references (cl-1)!
    assertJsonEqual(
      ok.labels["dept-1"]?.label,
      "Отдел 1",
      "labels include card dept",
    );
    assertJsonEqual(
      ok.labels["pr-visible"]?.label,
      "Проект Отдела 1",
      "labels include visible parent",
    );
    assertJsonEqual(
      ok.labels["cl-1"]?.label,
      "ООО Восток",
      "labels include related parent's client reference",
    );
    assertJsonEqual(
      ok.labels["u-admin"]?.label,
      "Админ",
      "labels include createdBy user",
    );

    // 4. er_record_get permissions.canUpdate=false on visible «Задачи» record when viewer is NOT setter.
    const taskOther = await runJson<ErRecordGetResult>(
      db,
      "SELECT public.er_record_get($1)",
      ["task-by-other"],
    );
    assertJsonEqual(taskOther.status, "ok", "task-by-other is visible");
    assertJsonEqual(
      taskOther.permissions.canUpdate,
      false,
      "Tasks non-setter gets canUpdate=false",
    );
    assertJsonEqual(
      taskOther.permissions.canDelete,
      false,
      "Tasks non-setter gets canDelete=false",
    );

    const taskMine = await runJson<ErRecordGetResult>(
      db,
      "SELECT public.er_record_get($1)",
      ["task-by-me"],
    );
    assertJsonEqual(
      taskMine.permissions.canUpdate,
      true,
      "Tasks setter gets canUpdate=true",
    );
    assertJsonEqual(
      taskMine.permissions.canDelete,
      true,
      "Tasks setter gets canDelete=true",
    );

    // 5. Validation: non-object p_options raises er_bad_request.
    let badDetail = "";
    try {
      await runJson(
        db,
        "SELECT public.er_records_by_ids(ARRAY['deal-dept1'], '123'::jsonb)",
      );
    } catch (err: unknown) {
      badDetail = (err as { detail?: string })?.detail ?? "";
    }
    assertJsonEqual(
      badDetail,
      "er_bad_request",
      "invalid p_options -> er_bad_request",
    );

    console.log("by-ids-get.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
