/**
 * C-10 PR 1: `automation_complete_task` (SQL) against the browser pipeline
 * `completeAutomationTask` (`complete-task.ts`): required fields, «комм.»
 * notes and mentions, rich actions inside the transaction, the stage gateway,
 * clearing on return, the return-reason highlight, refusals for steps still in
 * the browser, idempotency of `p_request_id`.
 *
 * Normalizers are compared with the TS functions directly; record effects are
 * checked against expectations taken from `complete-task.ts`. The completion
 * core `complete_automation_task` is a test double (see the harness).
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import { createAdminRole } from "@/entities/access";
import { runJson } from "@/entities/entity/__sql_tests__/sql-test-utils";
import { isEntityRelationGroupsFilled } from "@/entities/entity/model/relation-groups";
import {
  completeCalls,
  complete,
  newCompleteTaskDb,
  resetCompletion,
} from "../__sql_tests__/complete-task-harness";
import {
  createChecker,
  entity,
  errorOf,
  recordValues as values,
  seedWorld,
  USERS,
  viewer,
  type FieldSpec,
  type RecordSpec,
} from "../__sql_tests__/rich-actions-harness";
import {
  normalizeAutomationOutcome,
  normalizeAutomationOutcomeFieldAccess,
  type AutomationStageTransition,
} from "../model/types";
import { resolveStageTransition } from "./resolve-stage-transition";

// ---- world -----------------------------------------------------------------

const LEADS = "entity-leads";
const CONTACTS = "entity-contacts";
const NOTES_KEY = "__tab_records__:tab-notes";

/** Field with settings the shared builder does not type. */
function field(spec: FieldSpec, extra: object = {}): FieldSpec {
  return { ...spec, ...extra } as FieldSpec;
}

const STAGES = [
  { id: "st-1", name: "Новая" },
  { id: "st-2", name: "В работе" },
  { id: "st-3", name: "Проверка" },
  { id: "st-back", name: "Доработка" },
];

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(CONTACTS, "Контакты", [
    { id: "f-c-name", type: "text", name: "Имя", locked: true },
  ]),
  entity(
    LEADS,
    "Лид",
    [
      { id: "f-name", type: "text", name: "Название", locked: true },
      { id: "f-note", type: "text", name: "Комментарий" },
      { id: "f-reason", type: "textarea", name: "Причина" },
      field({ id: "f-sum", type: "number", name: "Сумма" }, { decimals: 0 }),
      {
        id: "f-kind",
        type: "list",
        name: "Вид",
        listOptions: [
          { id: "opt-a", name: "Первый" },
          { id: "opt-b", name: "Второй" },
        ],
      },
      { id: "f-stage", type: "list", name: "Стадия", listOptions: STAGES },
      {
        id: "f-calc",
        type: "formula",
        name: "Расчёт",
        formula: { expression: "1", decimals: 0 },
      },
      { id: "f-flag", type: "boolean", name: "Флаг" },
      field(
        { id: "f-groups", type: "relationGroups", name: "Группы" },
        { relationGroups: { levels: [{}, {}] } },
      ),
      {
        id: "f-owner",
        type: "belonging",
        name: "Владелец",
        relationEntityId: CONTACTS,
      },
      {
        id: "f-contact",
        type: "relation",
        name: "Контакт",
        relationEntityId: CONTACTS,
      },
      { id: "f-deps", type: "dependencies", name: "Связи" },
    ],
    {
      tabs: [
        { id: "tab-files", name: "Файлы", kind: "files" },
        { id: "tab-notes", name: "Записи", kind: "records" },
      ],
    },
  ),
];

const AUTH = {
  ivan: "00000000-0000-4000-8000-000000000001",
  ann: "00000000-0000-4000-8000-000000000002",
  petr: "00000000-0000-4000-8000-000000000003",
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
  ["contact-1", CONTACTS, { "f-c-name": "ООО Ромашка" }],
  [
    "lead-1",
    LEADS,
    {
      "f-name": "Лид 1",
      "f-note": "",
      "f-stage": "st-2",
      "f-owner": "contact-1",
      [NOTES_KEY]: JSON.stringify([OLD_NOTE]),
    },
  ],
];

/** Stage gateway of the process: st-2 → st-3 when «Вид» = Первый, else st-back. */
const TRANSITIONS: AutomationStageTransition[] = [
  {
    id: "edge-1",
    fromOptionId: "st-2",
    elseOptionId: "st-back",
    branches: [
      {
        id: "br-1",
        label: "Если",
        toOptionId: "st-3",
        conditions: {
          version: 1,
          match: "all",
          rules: [
            {
              id: "r-1",
              fieldId: "f-kind",
              operator: "equals",
              value: "opt-a",
            },
          ],
        },
      },
    ],
  } as AutomationStageTransition,
];

const ANN = viewer("user-ann", AUTH.ann, createAdminRole(), true);

async function seed(
  db: PGlite,
  extraRecords: RecordSpec[] = [],
): Promise<void> {
  await seedWorld(db, ENTITIES, [...RECORDS, ...extraRecords]);
  await resetCompletion(db);
  for (const [id, auth] of [
    ["user-ivan", AUTH.ivan],
    ["user-ann", AUTH.ann],
    ["user-petr", AUTH.petr],
  ]) {
    await db.query(
      "UPDATE public.entity_records SET auth_user_id = $2::uuid WHERE id = $1",
      [id, auth],
    );
  }
  await db.query(
    `INSERT INTO public.automation_processes (id, entity_id, trigger_field_id) VALUES ('proc-1', $1, 'f-stage')`,
    [LEADS],
  );
  await db.query(
    `INSERT INTO public.automation_scenarios (id, process_id, is_default, stage_transitions)
     VALUES ('scn-1', 'proc-1', true, $1::jsonb)`,
    [JSON.stringify(TRANSITIONS)],
  );
}

type TaskSpec = {
  outcome: Record<string, unknown>;
  fieldAccess?: Record<string, unknown>;
  stage?: string;
  status?: string;
  kind?: string;
  createdAt?: string;
  processId?: string;
  highlightNote?: Record<string, unknown> | null;
  assignee?: string | null;
};

async function addTask(db: PGlite, id: string, spec: TaskSpec): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_tasks
       (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_field_id,
        trigger_option_id, assignee_user_id, status, config, created_at, highlight_note)
     VALUES ($1, $2, 'scn-1', 'tpl-' || $1, $3, 'lead-1', 'f-stage', $4, $5, $6, $7::jsonb,
             coalesce($8::timestamptz, now()), $9::jsonb)`,
    [
      id,
      spec.processId ?? "proc-1",
      LEADS,
      spec.stage ?? "st-2",
      spec.assignee === undefined ? "user-ann" : spec.assignee,
      spec.status ?? "pending",
      JSON.stringify({
        kind: spec.kind ?? "single",
        triggerOptionId: spec.stage ?? "st-2",
        ...(spec.fieldAccess ? { fieldAccess: spec.fieldAccess } : {}),
        outcomes: [
          { id: "out-other", label: "Другое", actions: [] },
          { id: "out-1", label: "Готово", actions: [], ...spec.outcome },
        ],
      }),
      spec.createdAt ?? null,
      spec.highlightNote ? JSON.stringify(spec.highlightNote) : null,
    ],
  );
}

async function addTemplate(
  db: PGlite,
  id: string,
  stage: string,
  fieldAccess: Record<string, unknown>,
  extra: { kind?: string; enabled?: boolean } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_task_templates (id, scenario_id, trigger_option_id, kind, enabled, field_access)
     VALUES ($1, 'scn-1', $2, $3, $4, $5::jsonb)`,
    [
      id,
      stage,
      extra.kind ?? "single",
      extra.enabled ?? true,
      JSON.stringify(fieldAccess),
    ],
  );
}

function notes(record: Record<string, string>): Array<Record<string, unknown>> {
  return JSON.parse(record[NOTES_KEY] ?? "[]") as Array<
    Record<string, unknown>
  >;
}

async function taskRow(db: PGlite, id: string) {
  return runJson<{
    status: string;
    highlight_note: Record<string, unknown> | null;
  }>(
    db,
    "SELECT jsonb_build_object('status', status, 'highlight_note', highlight_note) FROM public.automation_tasks WHERE id = $1",
    [id],
  );
}

async function notifications(db: PGlite) {
  const result = await db.query<{
    user_id: string;
    title: string;
    message: string;
    tab_id: string | null;
  }>(
    "SELECT user_id, title, message, tab_id FROM public.test_notifications ORDER BY n",
  );
  return result.rows;
}

// ---- checks ----------------------------------------------------------------

async function main() {
  const db = await newCompleteTaskDb();
  const { expectEqual, finish } = createChecker("complete-task");
  try {
    await checkNormalizers(db, expectEqual);
    await checkRequired(db, expectEqual);
    await checkComments(db, expectEqual);
    await checkRichActions(db, expectEqual);
    await checkGateway(db, expectEqual);
    await checkReturn(db, expectEqual);
    await checkUnsupported(db, expectEqual);
    await checkRequests(db, expectEqual);
  } finally {
    await db.close();
  }
  finish();
}

type Expect = (label: string, actual: unknown, expected: unknown) => void;

/** SQL normalizers against the TS ones on the same raw settings. */
async function checkNormalizers(db: PGlite, expectEqual: Expect) {
  const accessCases: unknown[] = [
    null,
    {},
    {
      requiredFieldIds: ["f-a", "", 7, "f-b"],
      visibleFieldIds: ["f-a", "f-r"],
      commentFieldIds: ["f-c"],
      reasonFieldId: " f-r ",
      relatedVisibleFields: [
        { relationFieldId: "f-rel", fieldId: "f-x" },
        { linkedTabId: "tab-1", fieldId: "f-y", id: "custom" },
        { fieldId: "f-z" },
      ],
      relatedCommentIds: ["related-f-rel-f-x", "missing"],
      relatedReasonId: "custom",
    },
    {
      required_field_ids: ["f-a"],
      visible_field_ids: ["f-v"],
      record_field_ids: ["f-rec"],
      related_fields: [{ relation_field_id: "f-rel", field_id: "f-x" }],
      related_reason_id: "related-f-rel-f-x",
      reasonFieldId: "f-not-visible",
    },
    {
      visibleFieldIds: ["f-v"],
      recordFieldIds: null,
      relatedVisibleFields: [],
    },
  ];
  for (const [index, raw] of accessCases.entries()) {
    const ts = normalizeAutomationOutcomeFieldAccess(raw);
    const sql = await runJson(
      db,
      "SELECT public.automation_complete_field_access($1::jsonb)",
      [JSON.stringify(raw)],
    );
    expectEqual(`field access #${index}`, sql, {
      requiredFieldIds: ts.requiredFieldIds,
      visibleFieldIds: ts.visibleFieldIds,
      commentFieldIds: ts.commentFieldIds,
      recordFieldIds: ts.recordFieldIds,
      relatedAskIds: ts.relatedVisibleFields.map((item) => item.id),
      relatedCommentIds: ts.relatedCommentIds,
      reasonFieldId: ts.reasonFieldId,
      relatedReasonId: ts.relatedReasonId,
    });
  }

  const outcomeCases: Record<string, unknown>[] = [
    {},
    { isReturn: true },
    { isReturn: "true", keepFilledData: "false" },
    { is_return: 1, keep_filled_data: 0 },
    { isReturn: false, keepFilledData: false },
    { fieldAccess: { visibleFieldIds: ["f-r"], reasonFieldId: "f-r" } },
    {
      isReturn: null,
      fieldAccess: { visibleFieldIds: ["f-r"], reasonFieldId: "f-r" },
      keepFilledData: "yes",
    },
  ];
  for (const [index, raw] of outcomeCases.entries()) {
    const ts = normalizeAutomationOutcome({ id: "o", label: "x", ...raw })!;
    const sql = await runJson(
      db,
      "SELECT public.automation_complete_outcome_flags($1::jsonb, public.automation_complete_field_access($1::jsonb -> 'fieldAccess'))",
      [JSON.stringify(raw)],
    );
    expectEqual(`outcome flags #${index}`, sql, {
      isReturn: ts.isReturn,
      keepFilledData: ts.keepFilledData,
    });
  }

  const groups: Array<[string, number]> = [
    ["", 2],
    ["[]", 2],
    ["not json", 2],
    [JSON.stringify([{ id: "a", children: [] }]), 2],
    [JSON.stringify([{ id: "a", children: [{ id: "b" }] }]), 2],
    [JSON.stringify([{ id: "a", children: [{ id: "b" }] }, { id: "c" }]), 2],
    [JSON.stringify([{ id: "a" }]), 1],
    [JSON.stringify([{ id: "a", children: [{ id: "b" }] }]), 3],
    [JSON.stringify([{ itemId: "a", nestedIds: ["b"] }]), 2],
    [JSON.stringify([{ itemId: "a", nestedIds: [] }]), 2],
    [JSON.stringify([{ foo: 1 }]), 2],
  ];
  for (const [value, levels] of groups) {
    expectEqual(
      `groups filled ${value} / ${levels}`,
      await runJson(
        db,
        "SELECT public.automation_complete_groups_filled($1, $2)",
        [value, levels],
      ),
      isEntityRelationGroupsFilled(value, "full", levels),
    );
  }

  // Stage gateway: same transitions through the SQL scenario and TS.
  await seed(db);
  const moves: Array<[string, string, Record<string, string>]> = [
    ["st-2", "st-3", { "f-kind": "opt-a" }],
    ["st-2", "st-3", { "f-kind": "opt-b" }],
    ["st-2", "st-back", { "f-kind": "opt-a" }],
    ["st-2", "st-back", {}],
    ["st-2", "st-1", {}],
    ["st-1", "st-3", {}],
    ["st-2", "st-2", {}],
  ];
  for (const [from, to, vals] of moves) {
    const ts = resolveStageTransition({
      transitions: TRANSITIONS,
      fromOptionId: from,
      toOptionId: to,
      values: vals,
    });
    const sql = await runJson<{
      kind: string;
      optionId: string;
      message?: string;
    }>(
      db,
      "SELECT public.automation_complete_stage_resolution($1, 'f-stage', $2, $3, $4::jsonb, '{}'::jsonb)",
      [LEADS, from, to, JSON.stringify(vals)],
    );
    expectEqual(`stage ${from}→${to} ${JSON.stringify(vals)}`, sql, {
      kind: ts.kind,
      optionId: ts.kind === "block" ? "" : ts.optionId,
      ...(ts.kind === "block" ? { message: ts.message } : {}),
    });
  }
  // No else: a failed branch blocks with the TS message.
  const blocking: AutomationStageTransition[] = [
    { ...TRANSITIONS[0]!, elseOptionId: "" },
  ];
  await db.query(
    "UPDATE public.automation_scenarios SET stage_transitions = $1::jsonb",
    [JSON.stringify(blocking)],
  );
  const tsBlock = resolveStageTransition({
    transitions: blocking,
    fromOptionId: "st-2",
    toOptionId: "st-3",
    values: { "f-kind": "opt-b" },
  });
  expectEqual(
    "stage block",
    await runJson(
      db,
      "SELECT public.automation_complete_stage_resolution($1, 'f-stage', 'st-2', 'st-3', '{\"f-kind\":\"opt-b\"}'::jsonb, '{}'::jsonb)",
      [LEADS],
    ),
    {
      kind: tsBlock.kind,
      optionId: "",
      message: tsBlock.kind === "block" ? tsBlock.message : "",
    },
  );
  // Legacy flat edge { toOptionId, conditions } is read like the trigger.
  await db.query(
    "UPDATE public.automation_scenarios SET stage_transitions = $1::jsonb",
    [
      JSON.stringify([
        {
          fromOptionId: "st-2",
          toOptionId: "st-3",
          elseOptionId: "st-back",
          conditions: TRANSITIONS[0]!.branches[0]!.conditions,
        },
      ]),
    ],
  );
  expectEqual(
    "stage legacy edge",
    await runJson(
      db,
      "SELECT public.automation_complete_stage_resolution($1, 'f-stage', 'st-2', 'st-3', '{\"f-kind\":\"opt-b\"}'::jsonb, '{}'::jsonb)",
      [LEADS],
    ),
    { kind: "redirect", optionId: "st-back" },
  );
}

/** Template + outcome + «Обязательные поля», same skips and text as the TS check. */
async function checkRequired(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTask(db, "t-req", {
    fieldAccess: { requiredFieldIds: ["f-note", " f-sum "] },
    outcome: {
      fieldAccess: {
        requiredFieldIds: ["f-note", "f-groups", "f-calc", "f-flag", "f-gone"],
      },
      actions: [
        { id: "a-1", kind: "requireFields", fieldIds: ["f-kind", "f-note"] },
        { id: "a-2", kind: "requireFields", fieldIds: ["f-reason"] },
      ],
    },
  });
  expectEqual(
    "required: labels in order, computed / boolean / missing skipped",
    await errorOf(() => complete(db, ANN, "t-req")),
    "Не заполнены обязательные поля: Комментарий, Сумма, Группы, Вид",
  );
  expectEqual(
    "required: nothing completed",
    (await taskRow(db, "t-req"))?.status,
    "pending",
  );
  expectEqual(
    "required: half-filled groups still missing",
    await errorOf(() =>
      complete(db, ANN, "t-req", {
        "f-note": "есть",
        "f-sum": "5",
        "f-kind": "opt-a",
        "f-groups": JSON.stringify([{ id: "g", children: [] }]),
      }),
    ),
    "Не заполнены обязательные поля: Группы",
  );
  await complete(db, ANN, "t-req", {
    "f-note": "есть",
    "f-sum": "5",
    "f-kind": "opt-a",
    "f-groups": JSON.stringify([{ id: "g", children: [{ id: "h" }] }]),
  });
  expectEqual(
    "required: form values complete the task",
    (await taskRow(db, "t-req"))?.status,
    "completed",
  );
}

/** «комм.» note on the first «Записи» tab with upcoming setField values. */
async function checkComments(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTask(db, "t-comm", {
    outcome: {
      fieldAccess: {
        commentFieldIds: [
          "f-note",
          "f-sum",
          "f-kind",
          "f-contact",
          "f-flag",
          "f-empty",
        ],
      },
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-kind", value: "opt-b" },
      ],
    },
  });
  await complete(db, ANN, "t-comm", {
    "f-note": "Нужен звонок @Иван Петров, срочно",
    "f-sum": "1500",
    "f-contact": "contact-1",
    "f-flag": "true",
  });
  const lead = await values(db, "lead-1");
  const entries = notes(lead);
  expectEqual("comment: prepended, old note kept", entries.length, 2);
  expectEqual("comment: old note second", entries[1], OLD_NOTE);
  expectEqual(
    "comment: text lines, setField value, formatted values",
    entries[0]?.text,
    [
      "Комментарий: Нужен звонок @Иван Петров, срочно",
      "Сумма: 1 500",
      "Вид: Второй",
      "Контакт: ООО Ромашка",
      "Флаг: Да",
    ].join("\n"),
  );
  expectEqual(
    "comment: author is the viewer",
    entries[0]?.authorId,
    "user-ann",
  );
  expectEqual("comment: editedAt null", entries[0]?.editedAt, null);
  expectEqual(
    "comment: core sees the note",
    notes((await completeCalls(db))[0]?.record_values ?? {}).length,
    2,
  );
  expectEqual("comment: mention notification", await notifications(db), [
    {
      user_id: AUTH.ivan,
      title: "Вас упомянули",
      message:
        "Упоминание в «Лид»: Комментарий: Нужен звонок @Иван Петров, срочно\nСумма: 1 500\nВид: Второй\nКонтакт: ООО Ромашка\nФлаг: Да",
      tab_id: "tab-notes",
    },
  ]);

  // Author and «@» inside a word are not mentions; no comment fields → no note.
  await seed(db);
  await addTask(db, "t-self", {
    outcome: { fieldAccess: { commentFieldIds: ["f-note"] } },
  });
  await complete(db, ANN, "t-self", { "f-note": "@Анна и mail@Иван Петров" });
  expectEqual(
    "mention: author and in-word skipped",
    await notifications(db),
    [],
  );
  await addTask(db, "t-none", {
    outcome: { fieldAccess: { commentFieldIds: ["f-reason"] } },
  });
  await complete(db, ANN, "t-none");
  expectEqual(
    "comment: empty field → no note",
    notes(await values(db, "lead-1")).length,
    2,
  );
}

/** Rich actions run inside the command, before the completion core. */
async function checkRichActions(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTask(db, "t-rich", {
    outcome: {
      actions: [
        { id: "a-0", kind: "setField", fieldId: "f-kind", value: "opt-a" },
        {
          id: "a-1",
          kind: "notify",
          recipient: { ids: ["user-petr"] },
          message: "Готово",
        },
      ],
    },
  });
  await complete(db, ANN, "t-rich");
  expectEqual(
    "rich: notification sent",
    (await notifications(db)).map((row) => row.user_id),
    ["user-petr"],
  );
  expectEqual(
    "rich: journal row",
    await runJson(
      db,
      "SELECT count(*)::int FROM public.automation_runs WHERE cause = 'richActions' AND task_id = 't-rich'",
    ),
    1,
  );
  expectEqual("rich: then the core", (await completeCalls(db)).length, 1);

  // Only setField / requireFields → no rich step.
  await addTask(db, "t-plain", {
    outcome: {
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-kind", value: "opt-a" },
      ],
    },
  });
  await complete(db, ANN, "t-plain");
  expectEqual(
    "rich: skipped without rich actions",
    await runJson(
      db,
      "SELECT count(*)::int FROM public.automation_runs WHERE task_id = 't-plain'",
    ),
    0,
  );

  // Unsupported rich action → the note is rolled back, the task stays open.
  await seed(db);
  await addTask(db, "t-copy", {
    outcome: {
      fieldAccess: { commentFieldIds: ["f-note"] },
      actions: [{ id: "a-1", kind: "mystery" }],
    },
  });
  expectEqual(
    "rich: unsupported refused",
    await errorOf(() => complete(db, ANN, "t-copy", { "f-note": "текст" })),
    "AUTOMATION_RICH_UNSUPPORTED: mystery",
  );
  expectEqual(
    "rich: rollback keeps notes",
    notes(await values(db, "lead-1")).length,
    1,
  );
  expectEqual("rich: core not called", (await completeCalls(db)).length, 0);
  expectEqual(
    "rich: task open",
    (await taskRow(db, "t-copy"))?.status,
    "pending",
  );
}

/** Gateway on the outcome stage: redirect target and block before the core. */
async function checkGateway(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await db.query(
    "UPDATE public.automation_scenarios SET stage_transitions = $1::jsonb",
    [JSON.stringify([{ ...TRANSITIONS[0]!, elseOptionId: "" }])],
  );
  await addTask(db, "t-gate", {
    outcome: {
      fieldAccess: { commentFieldIds: ["f-note"] },
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-3" },
      ],
    },
  });
  expectEqual(
    "gate: block message",
    await errorOf(() =>
      complete(db, ANN, "t-gate", { "f-kind": "opt-b", "f-note": "x" }),
    ),
    "Условия перехода на эту стадию не выполнены",
  );
  expectEqual(
    "gate: block rolls the note back",
    notes(await values(db, "lead-1")).length,
    1,
  );
  await complete(db, ANN, "t-gate", { "f-kind": "opt-a" });
  expectEqual(
    "gate: allowed move completes",
    (await taskRow(db, "t-gate"))?.status,
    "completed",
  );
}

/** Return outcomes: clearing the destination stage and the reason highlight. */
async function checkReturn(db: PGlite, expectEqual: Expect) {
  await seed(db, []);
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || $1::jsonb WHERE id = 'lead-1'`,
    [
      JSON.stringify({
        "f-note": "заполнено",
        "f-sum": "10",
        "f-kind": "opt-a",
        "f-contact": "contact-1",
      }),
    ],
  );
  // Destination «Доработка» (redirect from st-3 when «Вид» ≠ Первый).
  await addTemplate(db, "tpl-back", "st-back", {
    visibleFieldIds: ["f-note", "f-owner"],
    requiredFieldIds: ["f-sum"],
    commentFieldIds: ["f-reason"],
    recordFieldIds: ["f-kind"],
  });
  await addTemplate(
    db,
    "tpl-back-silent",
    "st-back",
    { visibleFieldIds: ["f-contact"] },
    { kind: "autofill" },
  );
  await addTemplate(
    db,
    "tpl-back-off",
    "st-back",
    { visibleFieldIds: ["f-contact"] },
    { enabled: false },
  );
  await addTemplate(db, "tpl-other", "st-3", {
    visibleFieldIds: ["f-contact"],
  });
  const returnOutcome = {
    label: "Вернуть",
    isReturn: true,
    keepFilledData: false,
    fieldAccess: { visibleFieldIds: ["f-reason"], reasonFieldId: "f-reason" },
    actions: [
      { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-3" },
    ],
  };
  await addTask(db, "t-ret", { outcome: returnOutcome });
  // Tasks the completion is about to «spawn»: new one on the destination,
  // an old one, one on another stage, one of another process.
  await addTask(db, "t-new", {
    outcome: {},
    stage: "st-back",
    kind: "decision",
  });
  await addTask(db, "t-old", {
    outcome: {},
    stage: "st-back",
    createdAt: "2026-01-01T00:00:00Z",
  });
  await addTask(db, "t-elsewhere", { outcome: {}, stage: "st-3" });
  await addTask(db, "t-foreign", {
    outcome: {},
    stage: "st-back",
    processId: "proc-2",
  });
  // The fill dialog saves its values onto the record before completing.
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || '{"f-kind":"opt-b","f-reason":"Нет расчёта"}'::jsonb WHERE id = 'lead-1'`,
  );
  await complete(db, ANN, "t-ret", { "f-reason": "Нет расчёта" });
  const seen = (await completeCalls(db))[0]?.record_values ?? {};
  expectEqual(
    "return: destination fields cleared before the core",
    {
      note: seen["f-note"],
      sum: seen["f-sum"],
      kind: seen["f-kind"],
    },
    { note: "", sum: "", kind: "" },
  );
  expectEqual(
    "return: belonging, reason and other templates kept",
    {
      owner: seen["f-owner"],
      reason: seen["f-reason"],
      contact: seen["f-contact"],
    },
    { owner: "contact-1", reason: "Нет расчёта", contact: "contact-1" },
  );
  const note = {
    kind: "return_reason",
    title: "Причина возврата",
    text: "Нет расчёта",
    fieldLabel: "Причина",
    sourceTaskId: "t-ret",
  };
  expectEqual(
    "return: highlight on the new destination task",
    (await taskRow(db, "t-new"))?.highlight_note,
    note,
  );
  expectEqual(
    "return: old task untouched",
    (await taskRow(db, "t-old"))?.highlight_note,
    null,
  );
  expectEqual(
    "return: other stage untouched",
    (await taskRow(db, "t-elsewhere"))?.highlight_note,
    null,
  );
  expectEqual(
    "return: other process untouched",
    (await taskRow(db, "t-foreign"))?.highlight_note,
    null,
  );

  // keepFilledData (default) keeps values; legacy reason = single required text.
  await seed(db);
  await addTemplate(db, "tpl-back", "st-back", { visibleFieldIds: ["f-note"] });
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || '{"f-note":"заполнено","f-kind":"opt-b"}'::jsonb WHERE id = 'lead-1'`,
  );
  await addTask(db, "t-keep", {
    outcome: {
      isReturn: true,
      fieldAccess: { requiredFieldIds: ["f-reason"] },
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-3" },
      ],
    },
  });
  await addTask(db, "t-new2", { outcome: {}, stage: "st-back" });
  await complete(db, ANN, "t-keep", { "f-reason": "Ещё раз" });
  expectEqual(
    "return: data kept",
    (await completeCalls(db))[0]?.record_values["f-note"],
    "заполнено",
  );
  expectEqual(
    "return: legacy reason field",
    (await taskRow(db, "t-new2"))?.highlight_note?.text,
    "Ещё раз",
  );

  // Forwarded highlight: a returned task passes its banner to the next step.
  await seed(db);
  await addTask(db, "t-fwd", {
    outcome: {},
    highlightNote: { ...note, text: "Старая причина" },
  });
  await addTask(db, "t-next", { outcome: {}, stage: "st-2" });
  await complete(db, ANN, "t-fwd");
  expectEqual(
    "return: forwarded highlight",
    (await taskRow(db, "t-next"))?.highlight_note?.text,
    "Старая причина",
  );
}

/** Outcomes the browser still completes itself are refused (rolled back). */
async function checkUnsupported(db: PGlite, expectEqual: Expect) {
  await seed(db);
  const related = [{ relationFieldId: "f-contact", fieldId: "f-c-name" }];
  await addTask(db, "t-u1", {
    outcome: {
      fieldAccess: {
        relatedVisibleFields: related,
        relatedCommentIds: ["related-f-contact-f-c-name"],
      },
    },
  });
  expectEqual(
    "unsupported: related comments",
    await errorOf(() => complete(db, ANN, "t-u1")),
    "AUTOMATION_COMPLETE_UNSUPPORTED: комментарии связанных записей",
  );
  await addTask(db, "t-u2", {
    outcome: {
      isReturn: true,
      fieldAccess: {
        relatedVisibleFields: related,
        relatedReasonId: "related-f-contact-f-c-name",
      },
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-1" },
      ],
    },
  });
  expectEqual(
    "unsupported: related reason",
    await errorOf(() => complete(db, ANN, "t-u2")),
    "AUTOMATION_COMPLETE_UNSUPPORTED: причина возврата из связанной записи",
  );
  await addTask(db, "t-u3", {
    outcome: { fieldAccess: { commentFieldIds: ["f-deps"] } },
  });
  expectEqual(
    "unsupported: dependencies comment",
    await errorOf(() => complete(db, ANN, "t-u3")),
    "AUTOMATION_COMPLETE_UNSUPPORTED: комментарий из поля групп или зависимостей",
  );
  await addTemplate(db, "tpl-rel", "st-1", { relatedVisibleFields: related });
  await addTask(db, "t-u4", {
    outcome: {
      isReturn: true,
      keepFilledData: false,
      fieldAccess: { commentFieldIds: ["f-note"] },
      actions: [
        { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-1" },
      ],
    },
  });
  expectEqual(
    "unsupported: clearing related fields",
    await errorOf(() => complete(db, ANN, "t-u4", { "f-note": "x" })),
    "AUTOMATION_COMPLETE_UNSUPPORTED: очистка полей связанных записей",
  );
  expectEqual(
    "unsupported: note rolled back",
    notes(await values(db, "lead-1")).length,
    1,
  );
  expectEqual(
    "unsupported: core not called",
    (await completeCalls(db)).length,
    0,
  );
}

/** Status errors and `p_request_id` replay through the RPC entry point. */
async function checkRequests(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTask(db, "t-done", { outcome: {}, status: "completed" });
  expectEqual(
    "status: not pending",
    await errorOf(() => complete(db, ANN, "t-done")),
    "Task is not pending",
  );
  expectEqual(
    "status: unknown task",
    await errorOf(() => complete(db, ANN, "t-missing")),
    "Задача не найдена",
  );

  // Session viewer of the RPC wrapper.
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.er_viewer_context() RETURNS jsonb
    LANGUAGE sql STABLE AS $$ SELECT '${JSON.stringify(ANN).replace(/'/g, "''")}'::jsonb $$;
  `);
  await addTask(db, "t-rpc", { outcome: {} });
  const call = (requestId: string, taskId = "t-rpc") =>
    runJson<{ taskId: string; runId: string }>(
      db,
      "SELECT public.automation_complete_task($1, 'out-1', '{}'::jsonb, $2::uuid, null)",
      [taskId, requestId],
    );
  const requestId = "11111111-1111-4111-8111-111111111111";
  const first = await call(requestId);
  const again = await call(requestId);
  expectEqual("request: replay returns the first answer", again, first);
  expectEqual("request: core called once", (await completeCalls(db)).length, 1);
  await addTask(db, "t-rpc2", { outcome: {} });
  expectEqual(
    "request: id reused for another task",
    await errorOf(() => call(requestId, "t-rpc2")),
    "Request id is already used for another task",
  );
  expectEqual(
    "request: id required",
    await errorOf(() =>
      runJson(
        db,
        "SELECT public.automation_complete_task('t-rpc2', 'out-1', '{}'::jsonb, null, null)",
      ),
    ),
    "p_request_id is required",
  );
}

await main();
