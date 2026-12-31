/**
 * C-06 п.4: `tkp_fix_send_to_customer` (SQL) — the former browser flow of
 * «Зафиксировать отправку» (`assertTkpSendToCustomer`, `buildTkpSendToCustomerPatch`
 * and the writes of `TkpSendToCustomerPanel.handleSubmit`, before C-06): both modes
 * (card / send task), every refusal text, rights, atomicity (a refusal writes
 * nothing) and `p_request_id`. The stage name and «Отправлено» rules are compared
 * with the browser helpers that remain.
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  createAdminRole,
  createEmployeeRole,
  type Role,
} from "@/entities/access";
import type { Entity } from "@/entities/entity";
import type { ErViewerContext } from "@/entities/entity/model/er-types";
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  access,
  createChecker,
  entity,
  errorOf,
  recordValues,
  USERS,
  viewer,
  type RecordSpec,
} from "@/entities/automation/__sql_tests__/rich-actions-harness";
import { isTkpReadyToSendStageName } from "./assert-tkp-send-to-customer";
import { resolveTkpSentStatusOptionId } from "./tkp-approval";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140000_automation_tasks_queue_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261221170001_er_70c_by_ids_get.sql",
  "20261221120000_module_bindings_tkp_deptcalc.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261225190001_tkp_validate.sql",
  "20261225200001_er_80_write_rpc.sql",
] as const;
const MIGRATION = "20261231235500_tkp_fix_send_to_customer.sql";

// ---- world -----------------------------------------------------------------

const TKP = "entity-tkp";
const LEADS = "entity-leads";
const PARTIES = "entity-parties";

const TKP_STATUS = [
  { id: "s-gip", name: "На согласовании ГИПа" },
  { id: "s-ready", name: "Готово к отправке заказчику" },
  { id: "s-sent", name: "Отправлено" },
];
const LEAD_STAGE = [
  { id: "st-new", name: "Новый" },
  { id: "st-cust", name: "ТКП на согласовании у заказчика" },
];

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(PARTIES, "Контрагент", [
    { id: "f-p-name", type: "text", name: "Название", locked: true },
  ]),
  entity(LEADS, "Лид", [
    { id: "f-l-name", type: "text", name: "Название", locked: true },
    {
      id: "f-l-customer",
      type: "relation",
      name: "Заказчик",
      relationEntityId: PARTIES,
    },
    {
      id: "f-l-manager",
      type: "relation",
      name: "Менеджер",
      relationEntityId: USERS,
    },
    { id: "f-l-stage", type: "list", name: "Стадия", listOptions: LEAD_STAGE },
  ]),
  entity(
    TKP,
    "Разбор ТКП",
    [
      { id: "f-t-name", type: "text", name: "Название", locked: true },
      {
        id: "f-t-lead",
        type: "relation",
        name: "Лид",
        relationEntityId: LEADS,
      },
      {
        id: "f-t-status",
        type: "list",
        name: "Статус",
        listOptions: TKP_STATUS,
      },
    ],
    { namePlural: "Разборы ТКП" },
  ),
];

const APPROVED = {
  __tkp_approval_step__: "done",
  __tkp_approval_revision_id__: "rev-1",
  __tkp_approval_submitted_at__: "2026-06-10T08:00:00.000Z",
  __tkp_approval_history__: '[{"id":"h1"}]',
};
const SENT = {
  __tkp_sent_revision_id__: "rev-1",
  __tkp_sent_at__: "2026-06-01T00:00:00.000Z",
  __tkp_next_call_at__: "2026-06-02T00:00:00.000Z",
};

function tkp(id: string, lead: string, extra: object = {}): RecordSpec {
  return [
    id,
    TKP,
    { "f-t-name": id, "f-t-lead": lead, "f-t-status": "s-ready", ...extra },
  ];
}

const RECORDS: RecordSpec[] = [
  ["u-man", USERS, { "f-u-name": "Менеджер" }],
  ["party-1", PARTIES, { "f-p-name": "ООО Заказчик" }],
  [
    "lead-ok",
    LEADS,
    {
      "f-l-customer": "party-1",
      "f-l-manager": "u-man",
      "f-l-stage": "st-new",
    },
  ],
  ["lead-nocust", LEADS, { "f-l-manager": "u-man", "f-l-stage": "st-new" }],
  ["lead-nomgr", LEADS, { "f-l-customer": "party-1", "f-l-stage": "st-new" }],
  tkp("tkp-ok", "lead-ok", APPROVED),
  tkp("tkp-raw", "lead-ok"),
  tkp("tkp-sent", "lead-ok", { ...APPROVED, ...SENT }),
  tkp("tkp-nolead", "", APPROVED),
  tkp("tkp-nocust", "lead-nocust", APPROVED),
  tkp("tkp-nomgr", "lead-nomgr", APPROVED),
];

const SEND_OUTCOMES = [
  { id: "out-back", label: "Не отправлять, вернуть", actions: [] },
  { id: "out-sent", label: "Отправлено заказчику", actions: [] },
];

type TaskSpec = {
  id: string;
  record: string;
  assignee?: string;
  status?: string;
  blocking?: boolean;
  trigger?: string;
  name?: string;
  kind?: string;
  outcomes?: unknown[];
  createdAt?: string;
};

async function seed(db: PGlite, tasks: TaskSpec[] = []): Promise<void> {
  await db.exec(`
    DELETE FROM public.entities;
    DELETE FROM public.entity_records;
    DELETE FROM public.automation_tasks;
    DELETE FROM private.tkp_send_requests;
  `);
  for (const [index, item] of ENTITIES.entries()) {
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version, created_at)
       VALUES ($1, $2::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz + make_interval(secs => $3))`,
      [item.id, JSON.stringify(item), index],
    );
  }
  for (const [index, [id, entityId, values]] of RECORDS.entries()) {
    await db.query(
      `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, updated_at, schema_version)
       VALUES ($1, $2, $3::jsonb, '2026-06-01T00:00:00Z'::timestamptz + make_interval(secs => $4), '2026-06-10T10:00:00Z', 1)`,
      [id, entityId, JSON.stringify(values), index],
    );
  }
  for (const task of tasks) {
    await db.query(
      `INSERT INTO public.automation_tasks
         (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_option_id,
          assignee_user_id, status, is_blocking, name, config, created_at)
       VALUES ($1, 'proc-1', 'scn-1', 'tpl-1', $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::timestamptz)`,
      [
        task.id,
        TKP,
        task.record,
        task.trigger ?? "s-ready",
        task.assignee ?? "u-man",
        task.status ?? "pending",
        task.blocking ?? true,
        task.name ?? "Зафиксировать отправку ТКП",
        JSON.stringify({
          ...(task.kind ? { kind: task.kind } : {}),
          outcomes: task.outcomes ?? SEND_OUTCOMES,
        }),
        task.createdAt ?? "2026-06-11T00:00:00Z",
      ],
    );
  }
}

// ---- viewers -----------------------------------------------------------------

function role(
  id: string,
  tkpUpdate: boolean,
  leadUpdate: boolean,
  tkpRead = true,
): Role {
  const base = createEmployeeRole();
  return {
    ...base,
    id,
    name: id,
    isSystem: false,
    permissions: {
      ...base.permissions,
      canAccessAutomationTasks: true,
      automationTasksScope: "own",
      entities: [
        access(TKP, { read: tkpRead, update: tkpUpdate }),
        access(LEADS, { update: leadUpdate }),
        access(PARTIES),
        access(USERS),
      ],
    },
  } as Role;
}

const UID_MAN = "00000000-0000-4000-8000-0000000000a1";
const UID_OTHER = "00000000-0000-4000-8000-0000000000b2";

const ADMIN = viewer("u-admin", UID_OTHER, createAdminRole(), true);
const MANAGER = viewer("u-man", UID_MAN, role("r-man", true, true), false);
/** Reads the TKP, may not update it. */
const READER = viewer("u-man", UID_MAN, role("r-reader", false, true), false);
/** Updates the TKP, may not update the lead. */
const NO_LEAD = viewer("u-man", UID_MAN, role("r-nolead", true, false), false);
const OTHER = viewer("u-other", UID_OTHER, role("r-other", true, true), false);
/** Does not see the TKP. */
const HIDDEN = viewer(
  "u-man",
  UID_MAN,
  role("r-hidden", true, true, false),
  false,
);

// ---- calls ---------------------------------------------------------------------

type SendResult = {
  recordId: string;
  openTaskId: string | null;
  outcomeId: string | null;
};

const INPUT = {
  revisionId: "rev-1",
  sentAt: "2026-06-15T00:00:00.000Z",
  nextCallAt: "2026-06-16T00:00:00.000Z",
};

function send(
  db: PGlite,
  who: ErViewerContext,
  recordId: string,
  input: object = {},
): Promise<SendResult> {
  return runJson<SendResult>(
    db,
    `SELECT public.tkp_fix_send_to_customer_for($1::jsonb, $2, $3::jsonb)`,
    [JSON.stringify(who), recordId, JSON.stringify({ ...INPUT, ...input })],
  );
}

async function sendViaRpc(
  db: PGlite,
  who: ErViewerContext,
  recordId: string,
  requestId: string,
  input: object = {},
): Promise<SendResult> {
  await db.query("SELECT set_config('test.viewer', $1, false)", [
    JSON.stringify(who),
  ]);
  return runJson<SendResult>(
    db,
    `SELECT public.tkp_fix_send_to_customer($1, $2::jsonb, $3::uuid)`,
    [recordId, JSON.stringify({ ...INPUT, ...input }), requestId],
  );
}

/** The send keys and the approval keys cleared, as `buildTkpSendToCustomerPatch`. */
function sentValues(base: object, extra: object = {}): Record<string, string> {
  return {
    ...base,
    __tkp_sent_revision_id__: INPUT.revisionId,
    __tkp_sent_at__: INPUT.sentAt,
    __tkp_next_call_at__: INPUT.nextCallAt,
    __tkp_approval_revision_id__: "",
    __tkp_approval_submitted_at__: "",
    __tkp_approval_step__: "",
    __tkp_approval_return_to_step__: "",
    __tkp_approval_history__: "",
    ...extra,
  } as Record<string, string>;
}

function recordOf(id: string): object {
  return RECORDS.find((item) => item[0] === id)![2];
}

// ---- run ---------------------------------------------------------------------

async function main(): Promise<void> {
  const db = await newPgLite(MIGRATIONS);
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS private;
  `);
  // Idempotent: a second run must not fail.
  for (let pass = 0; pass < 2; pass++) await db.exec(loadMigration(MIGRATION));
  // Test double: the viewer of the RPC wrapper.
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.er_viewer_context() RETURNS jsonb
    LANGUAGE sql STABLE AS $$ SELECT current_setting('test.viewer')::jsonb $$;
  `);

  const check = createChecker("tkp-fix-send");
  const fail = (label: string, actual: string, expected: string) =>
    check.expectEqual(
      label,
      actual.includes(expected) ? expected : actual,
      expected,
    );

  // ---- name rules = browser helpers ----
  for (const name of [
    "Готово к отправке заказчику",
    "Готово к отправке",
    "Отправка заказчику",
    "Отправлено заказчику",
    "Отправлено",
    "Решение заказчика",
    "  ГОТОВО К ОТПРАВКЕ  ",
    "",
  ]) {
    const sql = await runJson<boolean>(
      db,
      "SELECT to_jsonb(public.tkp_send_is_ready_stage_name($1))",
      [name],
    );
    check.expectEqual(`ready «${name}»`, sql, isTkpReadyToSendStageName(name));
  }
  // «Отправлено» on the TKP status (both matchers) = resolveTkpSentStatusOptionId.
  for (const options of [
    TKP_STATUS,
    [
      { id: "a", name: "На согласовании" },
      { id: "b", name: "ТКП отправлено" },
    ],
    [
      { id: "a", name: "Отправлено на согласование" },
      { id: "b", name: "Отправлен заказчику" },
    ],
    [{ id: "a", name: "Отправлено на согласование" }],
  ]) {
    const status = {
      id: "f-st",
      type: "list",
      name: "Статус",
      listOptions: options,
    };
    await seed(db);
    await db.query(
      `UPDATE public.entities SET definition = jsonb_set(definition, '{fields,2,listOptions}', $1::jsonb) WHERE id = $2`,
      [JSON.stringify(options), TKP],
    );
    await send(db, ADMIN, "tkp-ok");
    const client = resolveTkpSentStatusOptionId(
      { fields: [status] } as unknown as Entity,
      [],
    );
    check.expectEqual(
      `sent option ${options.map((item) => item.name).join(" | ")}`,
      (await recordValues(db, "tkp-ok"))["f-t-status"],
      client?.optionId ?? "s-ready",
    );
  }
  // Lead «Стадия»: an option with «ТКП», «заказчик» and «согласован» / «отправ».
  for (const [options, expected] of [
    [LEAD_STAGE, "st-cust"],
    [[{ id: "x", name: "ТКП отправлено заказчику" }], "x"],
    [[{ id: "x", name: "Согласование с заказчиком" }], "st-new"],
    [[{ id: "x", name: "ТКП у заказчика" }], "st-new"],
  ] as const) {
    await seed(db);
    await db.query(
      `UPDATE public.entities SET definition = jsonb_set(definition, '{fields,3,listOptions}', $1::jsonb) WHERE id = $2`,
      [JSON.stringify(options), LEADS],
    );
    await send(db, ADMIN, "tkp-ok");
    check.expectEqual(
      `lead option ${options[0]!.name}`,
      (await recordValues(db, "lead-ok"))["f-l-stage"],
      expected,
    );
  }

  // ---- card mode ----
  await seed(db);
  check.expectEqual("card: ok", await send(db, MANAGER, "tkp-ok"), {
    recordId: "tkp-ok",
    openTaskId: null,
    outcomeId: null,
  });
  check.expectEqual(
    "card: TKP patch + «Отправлено»",
    await recordValues(db, "tkp-ok"),
    sentValues(recordOf("tkp-ok"), { "f-t-status": "s-sent" }),
  );
  check.expectEqual(
    "card: lead stage",
    (await recordValues(db, "lead-ok"))["f-l-stage"],
    "st-cust",
  );

  await seed(db);
  fail(
    "card: not approved",
    await errorOf(() => send(db, MANAGER, "tkp-raw")),
    "только после полного согласования",
  );
  fail(
    "card: other revision",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { revisionId: "rev-2" })),
    "файл из другой версии",
  );
  fail(
    "card: already sent",
    await errorOf(() => send(db, MANAGER, "tkp-sent")),
    "Отправка этой версии уже зафиксирована",
  );
  fail(
    "no revision",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { revisionId: " " })),
    "Нет согласованной ревизии ТКП",
  );
  fail(
    "no lead",
    await errorOf(() => send(db, MANAGER, "tkp-nolead")),
    "У разбора нет менеджера / лида",
  );
  fail(
    "lead without customer",
    await errorOf(() => send(db, MANAGER, "tkp-nocust")),
    "В лиде не указан заказчик",
  );
  fail(
    "lead without manager",
    await errorOf(() => send(db, MANAGER, "tkp-nomgr")),
    "У разбора нет менеджера",
  );
  fail(
    "bad date",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { sentAt: "завтра" })),
    "Укажите дату отправки и дату следующего звонка",
  );
  fail(
    "call before send",
    await errorOf(() =>
      send(db, MANAGER, "tkp-ok", { nextCallAt: "2026-06-14T00:00:00.000Z" }),
    ),
    "Дата звонка не может быть раньше даты отправки",
  );
  fail(
    "not a TKP record",
    await errorOf(() => send(db, ADMIN, "lead-ok")),
    "Record not found",
  );
  fail(
    "card: hidden record",
    await errorOf(() => send(db, HIDDEN, "tkp-ok")),
    "Record not found",
  );
  fail(
    "card: no update right",
    await errorOf(() => send(db, READER, "tkp-ok")),
    "Insufficient permissions to update record",
  );
  fail(
    "card: no lead right",
    await errorOf(() => send(db, NO_LEAD, "tkp-ok")),
    "Insufficient permissions to update record",
  );
  check.expectEqual(
    "refusals write nothing (TKP)",
    await recordValues(db, "tkp-ok"),
    recordOf("tkp-ok"),
  );
  check.expectEqual(
    "refusals write nothing (lead)",
    await recordValues(db, "lead-ok"),
    recordOf("lead-ok"),
  );

  // ---- open send task ----
  await seed(db, [
    { id: "t-old", record: "tkp-ok", createdAt: "2026-06-11T00:00:00Z" },
    { id: "t-new", record: "tkp-ok", createdAt: "2026-06-12T00:00:00Z" },
    {
      id: "t-done",
      record: "tkp-ok",
      status: "completed",
      createdAt: "2026-06-13T00:00:00Z",
    },
    {
      id: "t-free",
      record: "tkp-ok",
      blocking: false,
      createdAt: "2026-06-13T00:00:00Z",
    },
    {
      id: "t-auto",
      record: "tkp-ok",
      kind: "autofill",
      createdAt: "2026-06-13T00:00:00Z",
    },
    {
      id: "t-review",
      record: "tkp-ok",
      trigger: "s-gip",
      name: "Решение заказчика",
      createdAt: "2026-06-13T00:00:00Z",
    },
  ]);
  check.expectEqual(
    "card + open task: newest send task, status kept",
    await send(db, MANAGER, "tkp-ok"),
    { recordId: "tkp-ok", openTaskId: "t-new", outcomeId: "out-sent" },
  );
  check.expectEqual(
    "card + open task: no «Отправлено»",
    await recordValues(db, "tkp-ok"),
    sentValues(recordOf("tkp-ok")),
  );

  // Name fallback and the first outcome when none matches.
  await seed(db, [
    {
      id: "t-named",
      record: "tkp-ok",
      trigger: "",
      name: "Зафиксировать отправку заказчику",
      outcomes: [{ id: "out-x", label: "Далее", actions: [] }],
    },
  ]);
  check.expectEqual(
    "task by name, first outcome",
    await send(db, MANAGER, "tkp-ok"),
    { recordId: "tkp-ok", openTaskId: "t-named", outcomeId: "out-x" },
  );
  await seed(db, [
    {
      id: "t-move",
      record: "tkp-ok",
      trigger: "",
      name: "Переход: зафиксировать отправку",
    },
  ]);
  check.expectEqual(
    "«переход» is not a send task",
    (await send(db, MANAGER, "tkp-ok")).openTaskId,
    null,
  );

  await seed(db, [{ id: "t-empty", record: "tkp-ok", outcomes: [] }]);
  fail(
    "open task without outcomes",
    await errorOf(() => send(db, MANAGER, "tkp-ok")),
    "нет результата «Отправлено»",
  );
  check.expectEqual(
    "open task without outcomes writes nothing",
    await recordValues(db, "tkp-ok"),
    recordOf("tkp-ok"),
  );

  // ---- task mode ----
  await seed(db, [
    { id: "t-send", record: "tkp-sent" },
    { id: "t-raw", record: "tkp-raw" },
    { id: "t-other", record: "tkp-ok", assignee: "u-other" },
    { id: "t-closed", record: "tkp-ok", status: "completed" },
    { id: "t-gip", record: "tkp-ok", trigger: "s-gip", name: "Согласовать" },
  ]);
  check.expectEqual(
    "task: second loop over the previous send",
    await send(db, MANAGER, "tkp-sent", { taskId: "t-send" }),
    { recordId: "tkp-sent", openTaskId: "t-send", outcomeId: "out-sent" },
  );
  check.expectEqual(
    "task: keys rewritten, status kept",
    await recordValues(db, "tkp-sent"),
    sentValues(recordOf("tkp-sent")),
  );
  check.expectEqual(
    "task: approval not required",
    (await send(db, MANAGER, "tkp-raw", { taskId: "t-raw" })).openTaskId,
    "t-raw",
  );
  fail(
    "task: not in the viewer's queue",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { taskId: "t-other" })),
    "не найдено или уже закрыто",
  );
  fail(
    "task: closed",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { taskId: "t-closed" })),
    "не найдено или уже закрыто",
  );
  fail(
    "task: of another record",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { taskId: "t-raw" })),
    "не найдено или уже закрыто",
  );
  fail(
    "task: not a send task",
    await errorOf(() => send(db, MANAGER, "tkp-ok", { taskId: "t-gip" })),
    "не найдено или уже закрыто",
  );
  fail(
    "task: missing",
    await errorOf(() => send(db, ADMIN, "tkp-ok", { taskId: "t-none" })),
    "не найдено или уже закрыто",
  );
  await seed(db, [{ id: "t-send", record: "tkp-ok" }]);
  check.expectEqual(
    "task: the task form allows a reader of the TKP",
    (await send(db, READER, "tkp-ok", { taskId: "t-send" })).openTaskId,
    "t-send",
  );
  await seed(db, [{ id: "t-send", record: "tkp-ok", assignee: "u-other" }]);
  check.expectEqual(
    "task: the assignee in another queue scope",
    (await send(db, OTHER, "tkp-ok", { taskId: "t-send" })).openTaskId,
    "t-send",
  );

  // ---- RPC: p_request_id ----
  await seed(db);
  const requestId = "11111111-2222-4333-8444-555555555555";
  const first = await sendViaRpc(db, MANAGER, "tkp-ok", requestId);
  check.expectEqual(
    "rpc: replay returns the saved answer",
    await sendViaRpc(db, MANAGER, "tkp-ok", requestId),
    first,
  );
  fail(
    // The send clears the approval, so the first check refuses (browser order).
    "rpc: a new request after the send",
    await errorOf(() =>
      sendViaRpc(db, MANAGER, "tkp-ok", "11111111-2222-4333-8444-666666666666"),
    ),
    "только после полного согласования",
  );
  fail(
    "rpc: the same request for another record",
    await errorOf(() => sendViaRpc(db, MANAGER, "tkp-sent", requestId)),
    "already used for another record",
  );
  await seed(db);
  const refused = "11111111-2222-4333-8444-777777777777";
  await errorOf(() => sendViaRpc(db, READER, "tkp-ok", refused));
  check.expectEqual(
    "rpc: a refusal is not saved",
    (await sendViaRpc(db, MANAGER, "tkp-ok", refused)).recordId,
    "tkp-ok",
  );

  // ---- grants ----
  check.expectEqual(
    "grants",
    await runJson(
      db,
      `SELECT jsonb_build_object(
         'rpc', has_function_privilege('authenticated', 'public.tkp_fix_send_to_customer(text, jsonb, uuid)', 'execute'),
         'for', has_function_privilege('authenticated', 'public.tkp_fix_send_to_customer_for(jsonb, text, jsonb)', 'execute'),
         'anon', has_function_privilege('anon', 'public.tkp_fix_send_to_customer(text, jsonb, uuid)', 'execute'))`,
    ),
    { rpc: true, for: false, anon: false },
  );

  check.finish();
}

await main();
