/**
 * C-10 PR 3: `codex_task_action` runs the same completion core as the CRM
 * button (`automation_complete_task_for`). Parity: the same step finished from
 * the CRM dialog and through codex leaves the same record, «комм.» note,
 * mentions, rich-action effects (decision Ч-3) and core call. Codex-only:
 * replay of `p_request_id`, button fields, the blocking step, refusals for
 * steps the server cannot run yet.
 *
 * The completion core `complete_automation_task` is a test double (see the
 * completion harness); codex token, task binding and step blocker are doubles
 * (see the codex harness).
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import { createAdminRole } from "@/entities/access";
import { runJson } from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  codexAction,
  newCodexTaskDb,
  resetCodex,
} from "../__sql_tests__/codex-task-harness";
import {
  addTask,
  completeCalls,
  notifications,
  resetCompletion,
  taskRow,
  type CompleteTaskSpec,
} from "../__sql_tests__/complete-task-harness";
import {
  createChecker,
  entity,
  errorOf,
  recordValues as values,
  seedWorld,
  USERS,
  viewer,
  type RecordSpec,
} from "../__sql_tests__/rich-actions-harness";

// ---- world -----------------------------------------------------------------

const LEADS = "entity-leads";
const NOTES_KEY = "__tab_records__:tab-notes";

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(
    LEADS,
    "Лид",
    [
      { id: "f-name", type: "text", name: "Название", locked: true },
      { id: "f-note", type: "text", name: "Комментарий" },
      { id: "f-reason", type: "textarea", name: "Причина" },
      { id: "f-sum", type: "number", name: "Сумма" },
      {
        id: "f-kind",
        type: "list",
        name: "Вид",
        listOptions: [
          { id: "opt-a", name: "Первый" },
          { id: "opt-b", name: "Второй" },
        ],
      },
    ],
    { tabs: [{ id: "tab-notes", name: "Записи", kind: "records" }] },
  ),
];

const AUTH = {
  ivan: "00000000-0000-4000-8000-000000000001",
  ann: "00000000-0000-4000-8000-000000000002",
};

const OLD_NOTE = {
  id: "note-old",
  text: "Старая заметка",
  createdAt: "2026-06-01T00:00:00.000Z",
  authorId: "user-ivan",
  editedAt: null,
};

const RECORDS: RecordSpec[] = [
  ["user-ivan", USERS, { "f-u-name": "Иван Петров" }],
  ["user-ann", USERS, { "f-u-name": "Анна" }],
  ["user-petr", USERS, { "f-u-name": "Пётр" }],
  [
    "lead-1",
    LEADS,
    {
      "f-name": "Лид 1",
      "f-note": "",
      [NOTES_KEY]: JSON.stringify([OLD_NOTE]),
    },
  ],
];

const ANN = viewer("user-ann", AUTH.ann, createAdminRole(), true);

/** Step: comment and required «Комментарий», required «Причина», notify Пётр. */
const STEP: CompleteTaskSpec = {
  outcome: {
    fieldAccess: {
      commentFieldIds: ["f-note", "f-kind"],
      requiredFieldIds: ["f-note"],
    },
    actions: [
      { id: "a-0", kind: "setField", fieldId: "f-kind", value: "opt-a" },
      { id: "a-1", kind: "requireFields", fieldIds: ["f-reason"] },
      {
        id: "a-2",
        kind: "notify",
        recipient: { ids: ["user-petr"] },
        message: "Готово",
      },
    ],
  },
};

const FORM = {
  "f-note": "Позвонить @Иван Петров",
  "f-reason": "Клиент согласен",
};

const REQUEST = "22222222-2222-4222-8222-222222222222";

async function seed(db: PGlite, step: CompleteTaskSpec = STEP): Promise<void> {
  await seedWorld(db, ENTITIES, RECORDS);
  await resetCompletion(db);
  await resetCodex(db);
  for (const [id, auth] of [
    ["user-ivan", AUTH.ivan],
    ["user-ann", AUTH.ann],
  ]) {
    await db.query(
      "UPDATE public.entity_records SET auth_user_id = $2::uuid WHERE id = $1",
      [id, auth],
    );
  }
  await db.query(
    "INSERT INTO public.test_viewers (auth_uid, viewer) VALUES ($1::uuid, $2::jsonb)",
    [AUTH.ann, JSON.stringify(ANN)],
  );
  await addTask(db, "t-1", step);
}

/** CRM dialog: save the form to the record, then the completion command. */
async function completeFromCrm(db: PGlite): Promise<void> {
  const lead = await values(db, "lead-1");
  await db.query(
    "UPDATE public.entity_records SET field_values = $2::jsonb WHERE id = $1",
    ["lead-1", JSON.stringify({ ...lead, ...FORM })],
  );
  await runJson(
    db,
    "SELECT public.automation_complete_task_for($1::jsonb, 't-1', 'out-1', $2::jsonb, $3)",
    [JSON.stringify(ANN), JSON.stringify(FORM), AUTH.ann],
  );
}

function completeFromCodex(db: PGlite, requestId = REQUEST) {
  return codexAction(db, {
    authUid: AUTH.ann,
    requestId,
    recordId: "lead-1",
    automationTaskId: "t-1",
    values: FORM,
  });
}

/** Notes without generated id / time. */
function notes(record: Record<string, string>) {
  return (
    JSON.parse(record[NOTES_KEY] ?? "[]") as Array<Record<string, unknown>>
  ).map(({ text, authorId, editedAt }) => ({ text, authorId, editedAt }));
}

/** Everything a completion leaves behind, comparable across worlds. */
async function effects(db: PGlite) {
  const lead = await values(db, "lead-1");
  const fields = { ...lead };
  delete fields[NOTES_KEY];
  return {
    fields,
    notes: notes(lead),
    notifications: await notifications(db),
    core: (await completeCalls(db)).map((call) => ({
      task: call.task_id,
      outcome: call.outcome_id,
      actor: call.actor,
      notes: notes(call.record_values),
    })),
    richRuns: await runJson<number>(
      db,
      "SELECT count(*)::int FROM public.automation_runs WHERE cause = 'richActions' AND task_id = 't-1'",
    ),
    status: (await taskRow(db, "t-1"))?.status,
  };
}

// ---- checks ----------------------------------------------------------------

type Expect = (label: string, actual: unknown, expected: unknown) => void;

async function main() {
  const db = await newCodexTaskDb();
  const { expectEqual, finish } = createChecker("codex-task-action");
  try {
    await checkParity(db, expectEqual);
    await checkReplay(db, expectEqual);
    await checkRefusals(db, expectEqual);
  } finally {
    await db.close();
  }
  finish();
}

/** The same step from the CRM dialog and through codex. */
async function checkParity(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await completeFromCrm(db);
  const crm = await effects(db);

  await seed(db);
  const answer = await completeFromCodex(db);
  const codex = await effects(db);

  expectEqual("parity: same effects", codex, crm);
  expectEqual("parity: one new note (no codex duplicate)", codex.notes, [
    {
      text: "Комментарий: Позвонить @Иван Петров\nВид: Первый",
      authorId: "user-ann",
      editedAt: null,
    },
    { text: OLD_NOTE.text, authorId: OLD_NOTE.authorId, editedAt: null },
  ]);
  expectEqual(
    "parity: mention and rich notify",
    codex.notifications.map((row) => [row.user_id, row.message]),
    [
      [
        AUTH.ivan,
        "Упоминание в «Лид»: Комментарий: Позвонить @Иван Петров\nВид: Первый",
      ],
      ["user-petr", "Готово"],
    ],
  );
  expectEqual("parity: rich actions run (Ч-3)", codex.richRuns, 1);
  expectEqual("parity: core actor is the token owner", codex.core, [
    {
      task: "t-1",
      outcome: "out-1",
      actor: AUTH.ann,
      notes: codex.notes,
    },
  ]);
  expectEqual("parity: form saved to the record", codex.fields, {
    "f-name": "Лид 1",
    ...FORM,
  });
  expectEqual("codex: answer", answer, {
    taskId: "lead-1",
    entityId: LEADS,
    pressed: "Готово",
  });
}

/** Same request id → saved answer, the core runs once. */
async function checkReplay(db: PGlite, expectEqual: Expect) {
  await seed(db);
  const first = await completeFromCodex(db);
  const again = await completeFromCodex(db);
  expectEqual("replay: saved answer", again, first);
  expectEqual("replay: core once", (await completeCalls(db)).length, 1);
  expectEqual("replay: one note", notes(await values(db, "lead-1")).length, 2);
  expectEqual(
    "replay: step is done",
    await errorOf(() =>
      completeFromCodex(db, "33333333-3333-4333-8333-333333333333"),
    ),
    "Это действие задачи уже недоступно. Обновите карточку задачи.",
  );
}

/** Codex checks before the core and core refusals roll everything back. */
async function checkRefusals(db: PGlite, expectEqual: Expect) {
  const untouched = async (label: string) => {
    expectEqual(
      `${label}: task open`,
      (await taskRow(db, "t-1"))?.status,
      "pending",
    );
    expectEqual(
      `${label}: core not called`,
      (await completeCalls(db)).length,
      0,
    );
    expectEqual(
      `${label}: record unchanged`,
      (await values(db, "lead-1"))["f-note"],
      "",
    );
    expectEqual(
      `${label}: request not saved`,
      await runJson<number>(
        db,
        "SELECT count(*)::int FROM private.codex_requests",
      ),
      0,
    );
  };

  await seed(db);
  expectEqual(
    "field: not asked by the button",
    await errorOf(() =>
      codexAction(db, {
        authUid: AUTH.ann,
        requestId: REQUEST,
        recordId: "lead-1",
        automationTaskId: "t-1",
        values: { "f-sum": "5" },
      }),
    ),
    "Поле f-sum не запрашивается этой кнопкой",
  );
  await untouched("field");

  await seed(db);
  expectEqual(
    "required: checked by the core",
    await errorOf(() =>
      codexAction(db, {
        authUid: AUTH.ann,
        requestId: REQUEST,
        recordId: "lead-1",
        automationTaskId: "t-1",
        values: { "f-note": "Только комментарий" },
      }),
    ),
    "Не заполнены обязательные поля: Причина",
  );
  await untouched("required");

  await seed(db);
  await db.query(
    "INSERT INTO public.test_codex_blockers (task_id, reason) VALUES ('t-1', 'загрузите файл результата')",
  );
  expectEqual(
    "blocker: codex step check",
    await errorOf(() => completeFromCodex(db)),
    "Действие пока недоступно: загрузите файл результата",
  );
  await untouched("blocker");

  await seed(db, {
    outcome: {
      fieldAccess: { commentFieldIds: ["f-note"] },
      actions: [{ id: "a-1", kind: "mystery" }],
    },
  });
  expectEqual(
    "unsupported: finish in the CRM",
    await errorOf(() =>
      codexAction(db, {
        authUid: AUTH.ann,
        requestId: REQUEST,
        recordId: "lead-1",
        automationTaskId: "t-1",
        values: { "f-note": "текст" },
      }),
    ),
    "Эту кнопку пока можно нажать только в CRM — завершите задачу там (mystery)",
  );
  await untouched("unsupported");
  expectEqual(
    "unsupported: no note",
    notes(await values(db, "lead-1")).length,
    1,
  );
}

await main();
