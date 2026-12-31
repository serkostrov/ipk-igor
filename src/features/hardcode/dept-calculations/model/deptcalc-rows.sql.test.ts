/**
 * C-05: `deptcalc_rows(p_tkp_record_id, p_task_id)` on an in-memory PGlite
 * against the rules of `collectDeptCalculationRecordsForParent`
 * (hardcode-tkp-gip.ts), plus the task grant of the task screens.
 * That collector reads the database itself, so the reference below repeats
 * its two sources with the same client helpers, and the order is pinned.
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
  findDeptCalculationParentLinkFields,
  getEntityRelationTargetId,
  parseEntityRelationIds,
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "@/entities/entity/__sql_tests__/sql-test-utils";

const MIGRATIONS = [
  "20261221162001_er_00_infra.sql",
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140000_automation_tasks_queue_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261221120000_module_bindings_tkp_deptcalc.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261225100003_deptcalc_rows.sql",
  "20261231235000_deptcalc_rows_task_grant.sql",
] as const;

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_LIMITED = "22222222-2222-4222-8222-222222222222";

type RowsResult = {
  records: { id: string; cells: Record<string, unknown> }[];
  labels: Record<string, unknown>;
};

function field(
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
    relationEntityId: null,
    relationMultiple: false,
    listOptions: [],
    decimals: 2,
    ...extra,
  } as EntityField;
}

function relation(
  id: string,
  name: string,
  target: string,
  type: "relation" | "belonging" = "relation",
): EntityField {
  return field(id, name, type, { relationEntityId: target });
}

function entity(
  id: string,
  name: string,
  namePlural: string,
  fields: EntityField[],
  records: EntityRecord[],
): Entity {
  return {
    id,
    name,
    namePlural,
    parentEntityId: null,
    fields,
    records,
  } as Entity;
}

function record(
  id: string,
  values: Record<string, string>,
  createdAt = "2026-06-01T10:00:00.000Z",
): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt,
    schemaVersion: 1,
  };
}

const USERS = entity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователь",
  "Пользователи",
  [
    field("f-user-name", "ФИО", "text", { locked: true }),
    field(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
  ],
  [
    record("u-admin", {
      "f-user-name": "Админ",
      [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID,
    }),
    record("u-limited", {
      "f-user-name": "Руководитель отдела",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-limited",
    }),
  ],
);
USERS.records[0]!.authUserId = UID_ADMIN;
USERS.records[1]!.authUserId = UID_LIMITED;

const LEADS = entity(
  "ent-lead",
  "Лид",
  "Лиды",
  [field("f-lead-name", "Название", "text", { locked: true })],
  [record("lead-1", { "f-lead-name": "Лид 1" })],
);

const TKP = entity(
  "ent-tkp",
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    relation("f-tkp-owner", "Ответственный", SYSTEM_USERS_ENTITY_ID),
    // The TKP lists rows of its own: a row may be found only through here.
    relation("f-tkp-calcs", "Расчёты", "ent-calc"),
    relation("f-tkp-lead", "Лид", "ent-lead"),
    relation("f-tkp-calcs-2", "Расчёты (доп.)", "ent-calc"),
    // Not a relation: the client never matches it.
    field("f-tkp-deps", "Зависимости", "dependencies", {
      relationEntityId: "ent-calc",
    }),
  ],
  [
    record("tkp-1", {
      "f-tkp-name": "ТКП 1",
      "f-tkp-owner": "u-limited",
      "f-tkp-calcs": "c6, c1, lead-1, c5, calc-gone",
      "f-tkp-lead": "lead-1",
      "f-tkp-calcs-2": '["c5","c8"]',
      "f-tkp-deps": "c9",
    }),
    record("tkp-2", { "f-tkp-name": "ТКП 2", "f-tkp-owner": "u-admin" }),
    record("tkp-10", { "f-tkp-name": "ТКП 10", "f-tkp-owner": "u-admin" }),
  ],
);

const CALC = entity(
  "ent-calc",
  "Расчет отдела",
  "Расчеты отдела",
  [
    field("f-calc-name", "Название", "text", { locked: true }),
    relation("f-calc-tkp", "Разбор ТКП", "ent-tkp"),
    relation("f-calc-own", "Родитель", "ent-tkp", "belonging"),
    relation("f-calc-lead", "Лид", "ent-lead"),
    relation("f-calc-manager", "Руководитель", SYSTEM_USERS_ENTITY_ID),
    field("f-calc-hours", "Часы", "number"),
    field("f-calc-cost", "Стоимость", "formula", {
      formula: { expression: "{{f-calc-hours}} * 1000", decimals: 2 },
    } as Partial<EntityField>),
  ],
  [
    record("c1", {
      "f-calc-name": "Отдел 1",
      "f-calc-tkp": "tkp-1",
      "f-calc-hours": "3",
    }),
    record(
      "c2",
      { "f-calc-name": "Отдел 2", "f-calc-own": '["tkp-x","tkp-1"]' },
      "2026-06-03T10:00:00.000Z",
    ),
    // `tkp-10` holds `tkp-1` as a substring only.
    record("c3", { "f-calc-name": "Чужой", "f-calc-tkp": "tkp-10" }),
    // Same id in a field to another entity is not a parent link.
    record("c4", { "f-calc-name": "Лид", "f-calc-lead": "tkp-1" }),
    record(
      "c5",
      { "f-calc-name": "Только из ТКП" },
      "2026-06-05T10:00:00.000Z",
    ),
    record("c6", { "f-calc-name": "Другой ТКП", "f-calc-tkp": "tkp-2" }),
    // Same time as c1: the id breaks the tie (newest first, id descending).
    record("c7", {
      "f-calc-name": "Отдел 7",
      "f-calc-tkp": "tkp-1",
      "f-calc-manager": "u-limited",
    }),
    record(
      "c8",
      { "f-calc-name": "Отдел 8", "f-calc-tkp": "tkp-1, tkp-2" },
      "2026-05-20T10:00:00.000Z",
    ),
    record("c9", { "f-calc-name": "Из зависимостей" }),
    // A TKP link holding a lead id: a lead is not a parent.
    record("c10", { "f-calc-name": "Ссылка на лид", "f-calc-tkp": "lead-1" }),
  ],
);

const ENTITIES = [USERS, LEADS, TKP, CALC];

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();
// Sees only the TKP records where they are «Ответственный», and no calc row.
const ROLE_LIMITED: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-limited",
  name: "Руководитель отдела",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    canAccessAutomationTasks: true,
    automationTasksScope: "own",
    entities: [
      {
        entityId: "ent-tkp",
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "own",
        fields: "*",
        tabs: "*",
      },
      {
        entityId: "ent-calc",
        read: false,
        create: false,
        update: false,
        delete: false,
        scope: "own",
        fields: "*",
        tabs: "*",
      },
    ],
  },
};

/** Tasks: id, TKP record, assignee (Users record id). */
const TASKS: readonly [string, string, string][] = [
  ["t-limited-2", "tkp-2", "u-limited"],
  ["t-admin-2", "tkp-2", "u-admin"],
];

/** The two sources of `collectDeptCalculationRecordsForParent`, store order. */
function referenceIds(tkpRecordId: string): string[] {
  const linkFields = findDeptCalculationParentLinkFields(CALC, TKP).filter(
    (item) => getEntityRelationTargetId(item) === TKP.id,
  );
  const linked = CALC.records
    .filter((row) =>
      linkFields.some((item) =>
        parseEntityRelationIds(row.values[item.id]).includes(tkpRecordId),
      ),
    )
    .sort(
      (a, b) =>
        (b.createdAt ?? "").localeCompare(a.createdAt ?? "") ||
        b.id.localeCompare(a.id),
    );
  const ids = linked.map((row) => row.id);
  const tkp = TKP.records.find((row) => row.id === tkpRecordId);
  for (const item of TKP.fields) {
    if (item.type !== "relation" && item.type !== "dependencies") continue;
    if (getEntityRelationTargetId(item) !== CALC.id) continue;
    for (const id of parseEntityRelationIds(tkp?.values[item.id])) {
      if (ids.includes(id)) continue;
      if (CALC.records.some((row) => row.id === id)) ids.push(id);
    }
  }
  return ids;
}

async function seed(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const item of ENTITIES) {
    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [
        item.id,
        JSON.stringify({
          id: item.id,
          name: item.name,
          namePlural: item.namePlural,
          fields: item.fields,
        }),
      ],
    );
    for (const row of item.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id, created_at)
         VALUES ($1, $2, $3::jsonb, $4::uuid, $5::timestamptz)`,
        [
          row.id,
          item.id,
          JSON.stringify(row.values),
          row.authUserId ?? null,
          row.createdAt,
        ],
      );
    }
  }
  for (const [id, recordId, assignee] of TASKS) {
    await db.query(
      `INSERT INTO public.automation_tasks
         (id, process_id, scenario_id, template_id, entity_id, record_id, assignee_user_id)
       VALUES ($1, 'p', 's', 'tpl', 'ent-tkp', $2, $3)`,
      [id, recordId, assignee],
    );
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles: [ROLE_ADMIN, ROLE_EMPLOYEE, ROLE_LIMITED] })],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify({ entries: [] })],
  );
}

async function rows(
  db: Awaited<ReturnType<typeof newPgLite>>,
  tkpRecordId: string,
  taskId: string | null = null,
): Promise<RowsResult> {
  return runJson<RowsResult>(db, "SELECT public.deptcalc_rows($1, $2)", [
    tkpRecordId,
    taskId,
  ]);
}

const ids = (result: RowsResult) => result.records.map((row) => row.id);

async function main() {
  const db = await newPgLite(MIGRATIONS);
  try {
    await seed(db);

    assertJsonEqual(
      referenceIds("tkp-1"),
      ["c2", "c7", "c1", "c8", "c6", "c5"],
      "reference: linked rows newest first, then rows only in the TKP fields",
    );
    assertJsonEqual(referenceIds("tkp-2"), ["c6", "c8"], "reference tkp-2");

    await setTestAuthUid(db, UID_ADMIN);
    for (const tkpRecordId of ["tkp-1", "tkp-2", "tkp-10"]) {
      assertJsonEqual(
        ids(await rows(db, tkpRecordId)),
        referenceIds(tkpRecordId),
        `admin: rows of ${tkpRecordId}`,
      );
    }

    const first = await rows(db, "tkp-1");
    const c1 = first.records.find((row) => row.id === "c1");
    assertJsonEqual(c1?.cells["f-calc-cost"], 3000, "cells of the rows");
    for (const id of ["c1", "c7", "tkp-1", "u-limited"]) {
      if (!(id in first.labels)) throw new Error(`labels: missing ${id}`);
    }

    assertJsonEqual(ids(await rows(db, "c1")), [], "not a TKP record");
    assertJsonEqual(ids(await rows(db, "lead-1")), [], "a lead is not a TKP");
    assertJsonEqual(ids(await rows(db, " ")), [], "blank id");
    assertJsonEqual(ids(await rows(db, "tkp-missing")), [], "missing TKP");

    // Rows are not filtered by the role scope, only the TKP record is.
    await setTestAuthUid(db, UID_LIMITED);
    assertJsonEqual(
      ids(await rows(db, "tkp-1")),
      referenceIds("tkp-1"),
      "limited: visible TKP gives every row",
    );
    assertJsonEqual(ids(await rows(db, "tkp-2")), [], "limited: hidden TKP");

    // Task screens: a task of the TKP in the viewer's queue opens the rows.
    assertJsonEqual(
      ids(await rows(db, "tkp-2", "t-limited-2")),
      referenceIds("tkp-2"),
      "limited: hidden TKP, own task of it",
    );
    assertJsonEqual(
      ids(await rows(db, "tkp-2", "t-admin-2")),
      [],
      "limited: a task outside the queue",
    );
    assertJsonEqual(
      ids(await rows(db, "tkp-10", "t-limited-2")),
      [],
      "limited: a task of another TKP",
    );
    assertJsonEqual(
      ids(await rows(db, "tkp-2", "t-missing")),
      [],
      "limited: missing task",
    );
    assertJsonEqual(
      ids(await rows(db, "tkp-1", "t-admin-2")),
      referenceIds("tkp-1"),
      "limited: visible TKP, any task id",
    );

    await setTestAuthUid(db, null);
    assertJsonEqual(ids(await rows(db, "tkp-1")), [], "no session");
    assertJsonEqual(
      ids(await rows(db, "tkp-2", "t-limited-2")),
      [],
      "no session, with a task",
    );

    console.log("deptcalc-rows.sql.test: ok");
  } finally {
    await db.close();
  }
}

await main();
