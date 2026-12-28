/**
 * C-09 п.3, step 1: `automation_apply_rich_actions` (SQL) against the browser
 * branches of `executeAutomationActions` for setFieldPrevious, updateRecords,
 * copyFields, setRelation, addRelation, notify and startProcess.
 *
 * The browser writes through the store and the network, so record effects are
 * checked against expectations taken from `execute-actions.ts`; the pure
 * helpers (message template, id list) are compared with the TS functions
 * directly. Also: error collection and rollback, unsupported kinds, task-form
 * write permission, idempotency of `p_request_id`.
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  createAdminRole,
  createEmployeeRole,
  type EntityAccess,
  type Role,
} from "@/entities/access";
import type { ErViewerContext } from "@/entities/entity/model/er-types";
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import { serializeEntityRelationIds } from "@/entities/entity/model/field";
import {
  loadAutomationFunctions,
  type AutomationSqlFunction,
} from "../__sql_tests__/automation-sql";
import { renderAutomationNameTemplate } from "./render-name-template";

const MIGRATION = "20261229090000_automation_apply_rich_actions_simple.sql";

/** Kernel with the write commands (`er_record_patch_internal`). */
const KERNEL_MIGRATIONS = [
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

const ACTION_VALUE_MIGRATION =
  "20261222130003_automation_resolve_action_value_paths.sql";

/** `automation_resolve_action_value` with its helpers (C-09 п.2). */
const ACTION_VALUE_FUNCTIONS: readonly AutomationSqlFunction[] = [
  "automation_action_json_id",
  "automation_action_groups_node",
  "automation_action_groups_parse",
  "automation_action_groups_text",
  "automation_action_groups_ids",
  "automation_action_looks_like_record_id",
  "automation_action_groups_from_ids",
  "automation_action_groups_coerce",
  "automation_action_groups_merge",
  "automation_action_record_label",
  "automation_action_relation_label",
  "automation_action_groups_level_entity",
  "automation_action_tab_record_ids",
  "automation_action_copied_value",
  "automation_action_nested_value",
  "automation_action_path_value",
  "automation_resolve_action_value",
].map((name) => [name, ACTION_VALUE_MIGRATION] as const);

/**
 * Test doubles: notifications are captured; recipients come from
 * `resolver.ids` (the real resolver is checked by assignee-parity, C-11).
 */
const TEST_DOUBLES = `
CREATE TABLE IF NOT EXISTS public.test_notifications (
  n serial PRIMARY KEY,
  user_id text, title text, message text, source text,
  entity_id text, record_id text, show_toast boolean
);
CREATE OR REPLACE FUNCTION public.create_notification(
  p_user_id text, p_title text, p_message text,
  p_source text DEFAULT 'rule', p_rule_id text DEFAULT NULL,
  p_entity_id text DEFAULT NULL, p_record_id text DEFAULT NULL,
  p_task_id text DEFAULT NULL, p_show_toast boolean DEFAULT true
) RETURNS text LANGUAGE sql AS $$
  INSERT INTO public.test_notifications
    (user_id, title, message, source, entity_id, record_id, show_toast)
  VALUES (p_user_id, p_title, p_message, p_source, p_entity_id, p_record_id, p_show_toast)
  RETURNING n::text;
$$;
CREATE OR REPLACE FUNCTION public.automation_resolve_assignees(
  resolver jsonb, p_values jsonb, auth_user_id text DEFAULT NULL, p_record_id text DEFAULT NULL
) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(x), array[]::text[])
  FROM jsonb_array_elements_text(coalesce(resolver -> 'ids', '[]'::jsonb)) AS t(x);
$$;
`;

// ---- world -----------------------------------------------------------------

const LEADS = "entity-leads";
const TKP = "entity-tkp";
const CONTACTS = "entity-contacts";
const USERS = "entity-system-users";

type FieldSpec = {
  id: string;
  type: string;
  relationEntityId?: string;
  relationMultiple?: boolean;
  allowManualInput?: boolean;
  locked?: boolean;
  datetimeWithTime?: boolean;
  formula?: { expression: string; decimals: number };
};

function entity(id: string, name: string, fields: FieldSpec[]) {
  return {
    id,
    name,
    namePlural: name,
    nameTemplate: "",
    parentEntityId: null,
    tabs: [],
    fields: fields.map((field) => ({ name: field.id, ...field })),
  };
}

const ENTITIES = [
  entity(USERS, "Пользователи", [{ id: "f-u-name", type: "text" }]),
  entity(LEADS, "Лиды", [
    { id: "f-name", type: "text" },
    { id: "f-note", type: "text" },
    { id: "f-tags", type: "text" },
    {
      id: "f-rel",
      type: "relation",
      relationEntityId: TKP,
      relationMultiple: true,
    },
    { id: "f-contact", type: "relation", relationEntityId: CONTACTS },
    { id: "f-links", type: "relation", relationEntityId: TKP },
  ]),
  entity(TKP, "Разборы ТКП", [
    { id: "f-tkp-lead", type: "relation", relationEntityId: LEADS },
    { id: "f-tkp-stage", type: "text" },
    { id: "f-tkp-date", type: "datetime", datetimeWithTime: false },
    {
      id: "f-tkp-calc",
      type: "formula",
      formula: { expression: "1", decimals: 0 },
    },
  ]),
  entity(CONTACTS, "Контакты", [
    // locked marks the name field: the record label is "Иван".
    { id: "f-c-name", type: "text", locked: true },
    { id: "f-c-stage", type: "list" },
  ]),
];

const RECORDS: Array<[string, string, Record<string, string>]> = [
  ["user-admin", USERS, { "f-u-name": "Админ" }],
  ["user-a", USERS, { "f-u-name": "Алексей" }],
  ["user-b", USERS, { "f-u-name": "Борис" }],
  [
    "lead-1",
    LEADS,
    {
      "f-name": "Лид 1",
      "f-note": "черновик",
      "f-tags": '["ТКП","срочно",7]',
      "f-rel": "tkp-1,tkp-2,contact-1",
      "f-contact": "contact-1",
      "f-links": "tkp-1",
    },
  ],
  ["lead-2", LEADS, { "f-name": "Лид 2" }],
  ["tkp-1", TKP, { "f-tkp-lead": "lead-1", "f-tkp-stage": "" }],
  ["tkp-2", TKP, { "f-tkp-lead": '["lead-1"]', "f-tkp-stage": "" }],
  ["tkp-3", TKP, { "f-tkp-lead": "lead-2", "f-tkp-stage": "" }],
  ["contact-1", CONTACTS, { "f-c-name": "Иван", "f-c-stage": "" }],
];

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

/** Reads everything, updates nothing — writes pass only from a task. */
const READER_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-reader",
  name: "Читатель",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: [LEADS, TKP, CONTACTS, USERS].map((id) =>
      access(id, { update: false, create: false, delete: false }),
    ),
  },
};

function viewer(
  profileId: string,
  authUserId: string,
  role: Role,
  isAdmin: boolean,
): ErViewerContext {
  return {
    authUserId,
    profile: {
      id: profileId,
      entityId: USERS,
      values: {},
      cells: {},
      cellIds: {},
      cellErrors: {},
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-01T00:00:00Z",
      createdBy: null,
      authUserId,
      schemaVersion: 1,
    },
    roleId: role.id,
    isAdmin,
    role,
    departmentIds: [],
    legalEntityIds: [],
    today: "2026-06-15",
    systemEntityIds: {
      users: USERS,
      departments: null,
      legalEntities: null,
      tkpAnalysis: null,
      deptCalculations: null,
      commercialGroups: [],
    },
  } as ErViewerContext;
}

const ADMIN = viewer(
  "user-admin",
  "11111111-1111-4111-8111-111111111111",
  createAdminRole(),
  true,
);
const ASSIGNEE = viewer(
  "user-a",
  "22222222-2222-4222-8222-222222222222",
  READER_ROLE,
  false,
);
const STRANGER = viewer(
  "user-b",
  "33333333-3333-4333-8333-333333333333",
  READER_ROLE,
  false,
);

async function seed(db: PGlite): Promise<void> {
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS private;
    DELETE FROM public.entity_records;
    DELETE FROM public.automation_tasks;
    DELETE FROM public.test_notifications;
    DELETE FROM private.automation_rich_action_requests;
  `);
  for (const item of ENTITIES) {
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version)
       VALUES ($1, $2::jsonb, 1)
       ON CONFLICT (id) DO UPDATE SET definition = EXCLUDED.definition`,
      [item.id, JSON.stringify(item)],
    );
  }
  for (const [id, entityId, values] of RECORDS) {
    await db.query(
      `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, updated_at, schema_version)
       VALUES ($1, $2, $3::jsonb, '2026-06-01T00:00:00Z', '2026-06-10T10:00:00Z', 1)`,
      [id, entityId, JSON.stringify(values)],
    );
  }
}

async function addTask(
  db: PGlite,
  id: string,
  actions: unknown[],
  extra: { status?: string; assignee?: string | null; recordId?: string } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_tasks
       (id, process_id, scenario_id, template_id, entity_id, record_id,
        assignee_user_id, status, config)
     VALUES ($1, 'proc-1', 'scn-1', 'tpl-1', $2, $3, $4, $5, $6::jsonb)`,
    [
      id,
      LEADS,
      extra.recordId ?? "lead-1",
      extra.assignee === undefined ? "user-a" : extra.assignee,
      extra.status ?? "pending",
      JSON.stringify({
        outcomes: [
          { id: "out-other", label: "Другое", actions: [] },
          { id: "out-1", label: "Готово", actions },
        ],
      }),
    ],
  );
}

type ApplyResult = {
  logs: Array<Record<string, unknown>>;
  values: Record<string, string>;
};

function apply(
  db: PGlite,
  who: ErViewerContext,
  taskId: string,
  formValues: Record<string, string> = {},
  outcomeId = "out-1",
): Promise<ApplyResult> {
  return runJson<ApplyResult>(
    db,
    `SELECT public.automation_apply_rich_actions_for($1::jsonb, $2, $3, $4::jsonb, $5)`,
    [
      JSON.stringify(who),
      taskId,
      outcomeId,
      JSON.stringify(formValues),
      who.profile?.id ?? null,
    ],
  );
}

async function errorOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

async function values(
  db: PGlite,
  recordId: string,
): Promise<Record<string, string>> {
  return (
    (await runJson<Record<string, string>>(
      db,
      "SELECT field_values FROM public.entity_records WHERE id = $1",
      [recordId],
    )) ?? {}
  );
}

const failures: string[] = [];
let checks = 0;

/** Key order does not matter (jsonb sorts keys). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function expectEqual(label: string, actual: unknown, expected: unknown): void {
  checks += 1;
  const a = JSON.stringify(canonical(actual));
  const e = JSON.stringify(canonical(expected));
  if (a !== e) failures.push(`${label}: expected ${e}, got ${a}`);
}

// ---- pure helpers vs TS -----------------------------------------------------

const MESSAGE_CASES: Array<[string, Record<string, string>, string]> = [
  ["Лид {{f-name}} готов", { "f-name": "Лид 1" }, "x"],
  ["  {{ f-name }}  ", { "f-name": "Лид 1" }, "x"],
  ["", { "f-name": "Лид 1" }, "Уведомление"],
  ["   ", {}, "   "],
  ["Теги: {{f-tags}}", { "f-tags": '["ТКП","срочно",7]' }, "x"],
  ["Пусто: [{{f-none}}] [{{f-blank}}]", { "f-blank": "  " }, "x"],
  ["Объект: {{f-obj}}", { "f-obj": '{"a":1}' }, "x"],
  ["Число: {{f-num}}", { "f-num": " 42 " }, "x"],
  ["Не JSON: {{f-text}}", { "f-text": "[не json" }, "x"],
  ["Пустой массив: {{f-arr}}", { "f-arr": "[]" }, "x"],
  ["Без повтора: {{f-a}}", { "f-a": "{{f-b}}", "f-b": "нет" }, "x"],
  ["{{f-a}}{{f-a}}-{{}}-{{f-b", { "f-a": "A" }, "x"],
];

const IDS_CASES: string[][] = [
  [],
  ["a"],
  [" a ", "b", "a", "", "  "],
  ["tkp-1", "tkp-2", "tkp-1", "tkp-3"],
];

async function checkPureHelpers(db: PGlite): Promise<void> {
  for (const [template, vals, fallback] of MESSAGE_CASES) {
    expectEqual(
      `render ${JSON.stringify(template)}`,
      await runJson<string>(
        db,
        "SELECT public.automation_action_render_message($1, $2::jsonb, $3)",
        [template, JSON.stringify(vals), fallback],
      ),
      renderAutomationNameTemplate(template, vals, fallback),
    );
  }
  for (const ids of IDS_CASES) {
    expectEqual(
      `serialize ${JSON.stringify(ids)}`,
      await runJson<string>(
        db,
        "SELECT public.automation_action_serialize_ids($1::text[])",
        [ids],
      ),
      serializeEntityRelationIds(ids),
    );
  }
}

// ---- actions ----------------------------------------------------------------

async function checkActions(db: PGlite): Promise<void> {
  // setFieldPrevious: record value before the actions, not the form draft.
  await seed(db);
  await addTask(db, "t-prev", [
    { id: "a1", kind: "setFieldPrevious", fieldId: "f-note" },
  ]);
  const prev = await apply(db, ADMIN, "t-prev", { "f-note": "из формы" });
  expectEqual(
    "setFieldPrevious record",
    (await values(db, "lead-1"))["f-note"],
    "черновик",
  );
  expectEqual("setFieldPrevious values", prev.values["f-note"], "черновик");

  // updateRecords backRelation: every TKP linking the lead (CSV or JSON);
  // computed fields are dropped from the patch; mappings use target types.
  await seed(db);
  await addTask(db, "t-back", [
    {
      id: "a1",
      kind: "updateRecords",
      entityId: TKP,
      linkFieldId: "f-tkp-lead",
      linkMode: "backRelation",
      mappings: [
        { targetFieldId: "f-tkp-stage", source: "{{f-name}}" },
        { targetFieldId: "f-tkp-calc", source: "5" },
        { targetFieldId: "f-tkp-date", source: "2026-07-01T10:30" },
        { targetFieldId: " ", source: "skip" },
      ],
    },
  ]);
  const back = await apply(db, ADMIN, "t-back");
  for (const id of ["tkp-1", "tkp-2"]) {
    const v = await values(db, id);
    expectEqual(`updateRecords back ${id} stage`, v["f-tkp-stage"], "Лид 1");
    expectEqual(`updateRecords back ${id} calc`, v["f-tkp-calc"], undefined);
    expectEqual(
      `updateRecords back ${id} date`,
      v["f-tkp-date"],
      "2026-07-01T10:30",
    );
  }
  expectEqual(
    "updateRecords back tkp-3 untouched",
    (await values(db, "tkp-3"))["f-tkp-stage"],
    "",
  );
  expectEqual(
    "updateRecords back logs",
    back.logs.map((log) => log.recordId).sort(),
    ["tkp-1", "tkp-2"],
  );

  // updateRecords relation: ids from the trigger field, other entities skipped.
  await seed(db);
  await addTask(db, "t-rel", [
    {
      id: "a1",
      kind: "updateRecords",
      entityId: TKP,
      linkFieldId: "f-rel",
      mappings: [{ targetFieldId: "f-tkp-stage", source: "готово" }],
    },
  ]);
  const rel = await apply(db, ADMIN, "t-rel");
  expectEqual(
    "updateRecords relation logs",
    rel.logs.map((log) => [log.recordId, log.linkMode]),
    [
      ["tkp-1", "relation"],
      ["tkp-2", "relation"],
    ],
  );
  expectEqual(
    "updateRecords relation contact untouched",
    (await values(db, "contact-1"))["f-tkp-stage"],
    undefined,
  );
  // Missing entity or link field — nothing, no log.
  await addTask(db, "t-rel-none", [
    {
      id: "a1",
      kind: "updateRecords",
      entityId: "entity-missing",
      linkFieldId: "f-rel",
      mappings: [],
    },
    { id: "a2", kind: "updateRecords", entityId: TKP, linkFieldId: " " },
  ]);
  expectEqual(
    "updateRecords skipped",
    (await apply(db, ADMIN, "t-rel-none")).logs,
    [],
  );

  // copyFields: self, through a relation (owner entity of the record), empty.
  await seed(db);
  await addTask(db, "t-copy", [
    {
      id: "a1",
      kind: "copyFields",
      targetRelationFieldId: "f-contact",
      mappings: [{ targetFieldId: "f-c-name", source: "{{f-name}}" }],
    },
    {
      id: "a2",
      kind: "copyFields",
      targetRelationFieldId: "self",
      mappings: [{ targetFieldId: "f-note", source: "копия {{f-name}}" }],
    },
    {
      id: "a3",
      kind: "copyFields",
      targetRelationFieldId: "f-none",
      mappings: [{ targetFieldId: "f-note", source: "не сюда" }],
    },
  ]);
  const copy = await apply(db, ADMIN, "t-copy");
  expectEqual(
    "copyFields relation",
    (await values(db, "contact-1"))["f-c-name"],
    "Лид 1",
  );
  expectEqual(
    "copyFields self",
    (await values(db, "lead-1"))["f-note"],
    "копия Лид 1",
  );
  expectEqual(
    "copyFields logs",
    copy.logs.map((log) => log.recordId),
    ["contact-1", "lead-1"],
  );
  // copyFields does not update the values of the next actions.
  expectEqual("copyFields values", copy.values["f-note"], "черновик");

  // setRelation / addRelation: same encoding as the browser.
  await seed(db);
  await addTask(db, "t-relations", [
    {
      id: "a1",
      kind: "setRelation",
      fieldId: "f-links",
      value: "{{f-contact}}",
    },
    { id: "a2", kind: "addRelation", fieldId: "f-rel", value: "tkp-3" },
    { id: "a3", kind: "addRelation", fieldId: "f-rel", value: "tkp-1" },
  ]);
  await apply(db, ADMIN, "t-relations");
  const afterRelations = await values(db, "lead-1");
  // Without a field type `{{relation}}` resolves to the record label (TS).
  expectEqual("setRelation", afterRelations["f-links"], "Иван");
  // Each addRelation starts from the values before the actions (browser ctx).
  expectEqual(
    "addRelation",
    afterRelations["f-rel"],
    serializeEntityRelationIds(["tkp-1", "tkp-2", "contact-1", "tkp-1"]),
  );
  await seed(db);
  await addTask(db, "t-relations-2", [
    { id: "a1", kind: "setRelation", fieldId: "f-links", value: '["x","y"]' },
    { id: "a2", kind: "addRelation", fieldId: "f-rel", value: "tkp-3" },
  ]);
  await apply(db, ADMIN, "t-relations-2");
  const afterRelations2 = await values(db, "lead-1");
  expectEqual("setRelation json", afterRelations2["f-links"], '["x","y"]');
  expectEqual(
    "addRelation new id",
    afterRelations2["f-rel"],
    "tkp-1,tkp-2,contact-1,tkp-3",
  );
  await seed(db);
  await addTask(db, "t-relations-3", [
    { id: "a1", kind: "setRelation", fieldId: "f-links", value: "{{f-none}}" },
  ]);
  await apply(db, ADMIN, "t-relations-3");
  expectEqual("setRelation empty", (await values(db, "lead-1"))["f-links"], "");

  // notify: one notification per recipient, message from the values.
  await seed(db);
  await addTask(db, "t-notify", [
    {
      id: "a1",
      kind: "notify",
      recipient: { ids: ["user-a", "user-b"] },
      message: "Лид {{f-name}}: {{f-tags}}",
    },
    { id: "a2", kind: "notify", recipient: { ids: ["user-a"] }, message: "" },
  ]);
  const notify = await apply(db, ADMIN, "t-notify");
  const sent = await runJson<unknown[]>(
    db,
    `SELECT jsonb_agg(jsonb_build_array(user_id, title, message, source, entity_id, record_id, show_toast) ORDER BY n)
     FROM public.test_notifications`,
  );
  const message = renderAutomationNameTemplate(
    "Лид {{f-name}}: {{f-tags}}",
    { "f-name": "Лид 1", "f-tags": '["ТКП","срочно",7]' },
    "x",
  );
  expectEqual("notify rows", sent, [
    ["user-a", "Уведомление", message, "action", LEADS, "lead-1", true],
    ["user-b", "Уведомление", message, "action", LEADS, "lead-1", true],
    ["user-a", "Уведомление", "Уведомление", "action", LEADS, "lead-1", true],
  ]);
  expectEqual("notify log", notify.logs[0], {
    kind: "notify",
    message,
    recipients: ["user-a", "user-b"],
  });

  // startProcess: enter option on the related record, or on the record
  // itself when the relation is empty; spawnTasks / attachToFolder — log only.
  await seed(db);
  await addTask(db, "t-start", [
    {
      id: "a1",
      kind: "startProcess",
      processId: "proc-2",
      targetRelationFieldId: "f-contact",
      enterFieldId: "f-c-stage",
      enterOptionId: "opt-new",
    },
    {
      id: "a2",
      kind: "startProcess",
      processId: "proc-3",
      targetRelationFieldId: "f-none",
      enterFieldId: "f-note",
      enterOptionId: "opt-self",
    },
    { id: "a3", kind: "startProcess", processId: "proc-4", enterFieldId: "" },
    { id: "a4", kind: "spawnTasks" },
    { id: "a5", kind: "attachToFolder" },
  ]);
  const start = await apply(db, ADMIN, "t-start");
  expectEqual(
    "startProcess related",
    (await values(db, "contact-1"))["f-c-stage"],
    "opt-new",
  );
  expectEqual(
    "startProcess self",
    (await values(db, "lead-1"))["f-note"],
    "opt-self",
  );
  expectEqual("startProcess logs", start.logs, [
    { kind: "startProcess", deferred: true },
    { kind: "startProcess", processId: "proc-2", recordId: "contact-1" },
    { kind: "startProcess", deferred: true },
    { kind: "startProcess", processId: "proc-3", recordId: "lead-1" },
    { kind: "startProcess", deferred: true },
    { kind: "spawnTasks", deferred: true },
    { kind: "attachToFolder", deferred: true },
  ]);

  // Skipped kinds are not executed here (SQL complete / UI already do them).
  await seed(db);
  await addTask(db, "t-skip", [
    { id: "a1", kind: "setField", fieldId: "f-note", value: "x" },
    { id: "a2", kind: "noop" },
    { id: "a3", kind: "cancelTasks" },
  ]);
  expectEqual("skipped kinds", (await apply(db, ADMIN, "t-skip")).logs, []);
  expectEqual(
    "skipped kinds untouched",
    (await values(db, "lead-1"))["f-note"],
    "черновик",
  );

  // Outcome not found → the first outcome (here: no actions).
  expectEqual(
    "fallback outcome",
    (await apply(db, ADMIN, "t-skip", {}, "out-missing")).logs,
    [],
  );
}

async function checkErrors(db: PGlite): Promise<void> {
  // Errors are collected, the next actions still run, then everything rolls
  // back with the joined message.
  await seed(db);
  await addTask(db, "t-err", [
    { id: "a1", kind: "setRelation", fieldId: "f-links", value: "tkp-2" },
    {
      id: "a2",
      kind: "copyFields",
      targetRelationFieldId: "f-ghost",
      mappings: [{ targetFieldId: "f-c-name", source: "x" }],
    },
    {
      id: "a3",
      kind: "notify",
      recipient: { ids: ["user-a"] },
      message: "дошло",
    },
    {
      id: "a4",
      kind: "startProcess",
      targetRelationFieldId: "f-ghost",
      enterFieldId: "f-c-stage",
      enterOptionId: "opt-x",
    },
  ]);
  await db.query(
    `UPDATE public.entity_records
     SET field_values = field_values || '{"f-ghost":"ghost-1"}'::jsonb
     WHERE id = 'lead-1'`,
  );
  expectEqual(
    "errors joined",
    await errorOf(() => apply(db, ADMIN, "t-err")),
    "Запись не найдена; Запись не найдена",
  );
  expectEqual(
    "errors rolled back",
    (await values(db, "lead-1"))["f-links"],
    "tkp-1",
  );
  expectEqual(
    "errors rolled back notification",
    await runJson<number>(
      db,
      "SELECT count(*)::int FROM public.test_notifications",
    ),
    0,
  );

  // Unsupported kinds: nothing runs.
  await addTask(db, "t-unsupported", [
    { id: "a1", kind: "setRelation", fieldId: "f-links", value: "tkp-2" },
    { id: "a2", kind: "createRecord", entityId: TKP, mappings: [] },
  ]);
  expectEqual(
    "unsupported",
    await errorOf(() => apply(db, ADMIN, "t-unsupported")),
    "AUTOMATION_RICH_UNSUPPORTED: createRecord",
  );

  // Task state.
  expectEqual(
    "missing task",
    await errorOf(() => apply(db, ADMIN, "t-missing")),
    "Задача не найдена",
  );
  await addTask(db, "t-done", [], { status: "completed" });
  expectEqual(
    "completed task",
    await errorOf(() => apply(db, ADMIN, "t-done")),
    "Task is not pending",
  );
  await addTask(
    db,
    "t-returned",
    [{ id: "a1", kind: "setRelation", fieldId: "f-links", value: "tkp-2" }],
    { status: "returned" },
  );
  await apply(db, ADMIN, "t-returned");
  expectEqual(
    "returned task runs",
    (await values(db, "lead-1"))["f-links"],
    "tkp-2",
  );
}

async function checkPermissions(db: PGlite): Promise<void> {
  // The assignee writes through the task even without update rights; a viewer
  // without a task gets the browser's message.
  await seed(db);
  await addTask(db, "t-perm", [
    {
      id: "a1",
      kind: "updateRecords",
      entityId: TKP,
      linkFieldId: "f-tkp-lead",
      linkMode: "backRelation",
      mappings: [{ targetFieldId: "f-tkp-stage", source: "из задания" }],
    },
  ]);
  await apply(db, ASSIGNEE, "t-perm");
  expectEqual(
    "assignee writes through task",
    (await values(db, "tkp-1"))["f-tkp-stage"],
    "из задания",
  );
  expectEqual(
    "stranger without task",
    await errorOf(() => apply(db, STRANGER, "t-perm")),
    "Недостаточно прав для изменения записи",
  );
}

async function checkIdempotency(db: PGlite): Promise<void> {
  await seed(db);
  // Session viewer of the RPC wrapper.
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.er_viewer_context() RETURNS jsonb
    LANGUAGE sql STABLE AS $$ SELECT '${JSON.stringify(ADMIN).replace(/'/g, "''")}'::jsonb $$;
  `);
  await addTask(db, "t-idem", [
    {
      id: "a1",
      kind: "notify",
      recipient: { ids: ["user-a"] },
      message: "раз",
    },
  ]);
  await addTask(db, "t-idem-2", []);
  const requestId = "5b0f7c1e-2f7d-4c1a-9d1e-0a6c4b2e9f10";
  const call = (taskId: string, request = requestId) =>
    runJson<ApplyResult>(
      db,
      "SELECT public.automation_apply_rich_actions($1, 'out-1', '{}'::jsonb, 'user-admin', $2::uuid)",
      [taskId, request],
    );
  const first = await call("t-idem");
  const second = await call("t-idem");
  expectEqual("idempotent result", second, first);
  expectEqual(
    "idempotent notifications",
    await runJson<number>(
      db,
      "SELECT count(*)::int FROM public.test_notifications",
    ),
    1,
  );
  expectEqual(
    "request id of another task",
    await errorOf(() => call("t-idem-2")),
    "Request id is already used for another task",
  );
  await call("t-idem", "9c2d4e6f-1a3b-4c5d-8e7f-0a1b2c3d4e5f");
  expectEqual(
    "new request id runs again",
    await runJson<number>(
      db,
      "SELECT count(*)::int FROM public.test_notifications",
    ),
    2,
  );
}

async function main(): Promise<void> {
  const db = await newPgLite(KERNEL_MIGRATIONS);
  try {
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
      CREATE SCHEMA IF NOT EXISTS private;
    `);
    await loadAutomationFunctions(db, ACTION_VALUE_FUNCTIONS);
    await db.exec(TEST_DOUBLES);
    await db.exec(loadMigration(MIGRATION));
    // Idempotent migration: a second run must not fail.
    await db.exec(loadMigration(MIGRATION));

    await checkPureHelpers(db);
    await checkActions(db);
    await checkErrors(db);
    await checkPermissions(db);
    await checkIdempotency(db);
  } finally {
    await db.close();
  }
  if (failures.length > 0) {
    throw new Error(
      `rich-actions: ${failures.length} of ${checks} check(s) failed\n${failures.join("\n")}`,
    );
  }
  console.log(`rich-actions.sql.test: ok (${checks} checks)`);
}

await main();
