/**
 * C-12: `automation_change_record_stage` (SQL) against the browser pipeline
 * `applyRecordListChange` (`apply-record-list-change.ts`): same value, prep and
 * blocking tasks of the current stage, the stage gateway (block, redirect,
 * bypass after finished prep, folder rules never bypassed), the draft applied
 * before the gateway, the stage-leave triggers, refusals and `p_request_id`.
 *
 * The stage-leave triggers are the production ones; task spawning is a test
 * double (see the harness). Gateway parity with `resolveStageTransition` is
 * covered by `complete-task.sql.test.ts`.
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  createAdminRole,
  createEmployeeRole,
  type Role,
} from "@/entities/access";
import { runJson } from "@/entities/entity/__sql_tests__/sql-test-utils";
import type { AutomationStageTransition } from "@/entities/automation";
import { resetCompletion } from "@/entities/automation/__sql_tests__/complete-task-harness";
import {
  access,
  createChecker,
  entity,
  errorOf,
  recordValues as values,
  seedWorld,
  USERS,
  viewer,
  type RecordSpec,
} from "@/entities/automation/__sql_tests__/rich-actions-harness";
import {
  newStageChangeDb,
  resetStageChange,
} from "@/entities/automation/__sql_tests__/stage-change-harness";
import type { ChangeRecordStageResult } from "./stage-change-command";

// ---- world -----------------------------------------------------------------

const LEADS = "entity-leads";

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(LEADS, "Лид", [
    { id: "f-name", type: "text", name: "Название", locked: true },
    { id: "f-note", type: "text", name: "Комментарий" },
    {
      id: "f-kind",
      type: "list",
      name: "Вид",
      listOptions: [
        { id: "opt-a", name: "Первый" },
        { id: "opt-b", name: "Второй" },
      ],
    },
    {
      id: "f-stage",
      type: "list",
      name: "Стадия",
      listOptions: [
        { id: "st-1", name: "Новая" },
        { id: "st-2", name: "В работе" },
        { id: "st-3", name: "Проверка" },
        { id: "st-back", name: "Доработка" },
      ],
    },
  ]),
];

const RECORDS: RecordSpec[] = [
  ["user-ann", USERS, { "f-u-name": "Анна" }],
  ["lead-1", LEADS, { "f-name": "Лид 1", "f-stage": "st-1", "f-kind": "" }],
];

const folderRule = {
  id: "r-folder",
  fieldId: "tab-files",
  operator: "folderHasFiles",
  value: "Письма",
};
const kindRule = {
  id: "r-kind",
  fieldId: "f-kind",
  operator: "equals",
  value: "opt-a",
};

/** st-2 → st-3 when «Вид» = Первый, else st-back. */
function gateway(
  extra: { elseOptionId?: string; rule?: object } = {},
): AutomationStageTransition[] {
  return [
    {
      id: "edge-1",
      fromOptionId: "st-2",
      elseOptionId: extra.elseOptionId ?? "st-back",
      branches: [
        {
          id: "br-1",
          label: "Если",
          toOptionId: "st-3",
          conditions: {
            version: 1,
            match: "all",
            rules: [extra.rule ?? kindRule],
          },
        },
      ],
    } as AutomationStageTransition,
  ];
}

const ANN = viewer(
  "user-ann",
  "00000000-0000-4000-8000-000000000002",
  createAdminRole(),
  true,
);

/** Reads leads, updates nothing. */
const READER_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-reader",
  name: "Читатель",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: [LEADS, USERS].map((id) =>
      access(id, { update: false, create: false, delete: false }),
    ),
  },
};
const READER = viewer(
  "user-ann",
  "00000000-0000-4000-8000-000000000002",
  READER_ROLE,
  false,
);

type TemplateSpec = {
  id: string;
  stage: string;
  name: string;
  phase?: "onEnter" | "beforeEnter";
  blocking?: boolean;
};

const TEMPLATES: TemplateSpec[] = [
  { id: "tpl-work", stage: "st-2", name: "Работа" },
  { id: "tpl-check", stage: "st-3", name: "Проверка" },
  { id: "tpl-back", stage: "st-back", name: "Доработка" },
];

async function seed(
  db: PGlite,
  options: {
    stage?: string;
    transitions?: AutomationStageTransition[];
    templates?: TemplateSpec[];
  } = {},
): Promise<void> {
  await seedWorld(db, ENTITIES, RECORDS);
  await resetCompletion(db);
  await resetStageChange(db);
  await db.query(
    `UPDATE public.entity_records
     SET field_values = field_values || jsonb_build_object('f-stage', $1::text)
     WHERE id = 'lead-1'`,
    [options.stage ?? "st-1"],
  );
  await db.query(
    `INSERT INTO public.automation_processes (id, entity_id, trigger_field_id) VALUES ('proc-1', $1, 'f-stage')`,
    [LEADS],
  );
  await db.query(
    `INSERT INTO public.automation_scenarios (id, process_id, is_default, stage_transitions)
     VALUES ('scn-1', 'proc-1', true, $1::jsonb)`,
    [JSON.stringify(options.transitions ?? [])],
  );
  for (const [index, item] of [
    ...TEMPLATES,
    ...(options.templates ?? []),
  ].entries()) {
    await db.query(
      `INSERT INTO public.automation_task_templates
         (id, scenario_id, trigger_option_id, step_order, name, launch_phase, is_blocking)
       VALUES ($1, 'scn-1', $2, $3, $4, $5, $6)`,
      [
        item.id,
        item.stage,
        index,
        item.name,
        item.phase ?? "onEnter",
        item.blocking ?? false,
      ],
    );
  }
}

/** Task on `lead-1` (stored on `stage`, like the spawner does). */
async function addTask(
  db: PGlite,
  id: string,
  spec: {
    stage: string;
    template?: string;
    field?: string;
    status?: string;
    blocking?: boolean;
    phase?: string;
    name?: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_tasks
       (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_field_id,
        trigger_option_id, assignee_user_id, status, is_blocking, name, config)
     VALUES ($1, 'proc-1', 'scn-1', $2, $3, 'lead-1', $4, $5, 'user-ann', $6, $7, $8, $9::jsonb)`,
    [
      id,
      spec.template ?? `tpl-${id}`,
      LEADS,
      spec.field ?? "f-stage",
      spec.stage,
      spec.status ?? "pending",
      spec.blocking ?? false,
      spec.name ?? id,
      JSON.stringify({
        kind: "decision",
        launchPhase: spec.phase ?? "onEnter",
        triggerOptionId: spec.stage,
      }),
    ],
  );
}

function change(
  db: PGlite,
  next: string,
  draft: Record<string, string> = {},
  options: { who?: typeof ANN; field?: string } = {},
): Promise<ChangeRecordStageResult> {
  return runJson<ChangeRecordStageResult>(
    db,
    `SELECT public.automation_change_record_stage_for($1::jsonb, $2, 'lead-1', $3, $4, $5::jsonb)`,
    [
      JSON.stringify(options.who ?? ANN),
      LEADS,
      options.field ?? "f-stage",
      next,
      JSON.stringify(draft),
    ],
  );
}

/** Answer without the record view (checked separately). */
function brief(result: ChangeRecordStageResult) {
  const rest: Partial<ChangeRecordStageResult> = { ...result };
  delete rest.record;
  return rest;
}

async function stage(db: PGlite): Promise<string> {
  return (await values(db, "lead-1"))["f-stage"] ?? "";
}

async function taskIds(db: PGlite): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    "SELECT id FROM public.automation_tasks WHERE record_id = 'lead-1' ORDER BY id",
  );
  return rows.rows.map((row) => row.id);
}

const OK = {
  status: "ok",
  stageFieldId: "f-stage",
  prepTaskIds: [],
  blockedBy: [],
  error: null,
};

// ---- checks ----------------------------------------------------------------

type Expect = (label: string, actual: unknown, expected: unknown) => void;

async function main() {
  const db = await newStageChangeDb();
  const { expectEqual, finish } = createChecker("stage-change-command");
  try {
    await checkFreeMove(db, expectEqual);
    await checkBlocking(db, expectEqual);
    await checkPrep(db, expectEqual);
    await checkGateway(db, expectEqual);
    await checkRefusals(db, expectEqual);
    await checkRequests(db, expectEqual);
  } finally {
    await db.close();
  }
  finish();
}

/** Move outside the gateway: draft + stage, spawned tasks, same value. */
async function checkFreeMove(db: PGlite, expectEqual: Expect) {
  await seed(db, { transitions: gateway() });
  const moved = await change(db, "st-2", {
    "f-note": "черновик",
    "f-stage": "st-back",
  });
  expectEqual("free: answer", brief(moved), {
    ...OK,
    stageOptionId: "st-2",
    spawnedTaskIds: ["task-tpl-work-0"],
  });
  expectEqual("free: record view after the write", moved.record?.values, {
    "f-name": "Лид 1",
    "f-kind": "",
    "f-note": "черновик",
    "f-stage": "st-2",
  });
  expectEqual("free: draft cannot set the stage", await stage(db), "st-2");

  const same = await change(db, "st-2", { "f-note": "другое" });
  expectEqual("same: answer", brief(same), {
    ...OK,
    stageOptionId: "st-2",
    spawnedTaskIds: [],
  });
  expectEqual(
    "same: nothing written",
    (await values(db, "lead-1"))["f-note"],
    "черновик",
  );
  expectEqual("same: no tasks", await taskIds(db), ["task-tpl-work-0"]);
}

/** Blocking tasks of the current stage stop the move before the write. */
async function checkBlocking(db: PGlite, expectEqual: Expect) {
  await seed(db, { stage: "st-2" });
  await addTask(db, "t-block", {
    stage: "st-2",
    blocking: true,
    name: "Согласовать",
  });
  await addTask(db, "t-other", { stage: "st-1", blocking: true });
  const blocked = await change(db, "st-3");
  expectEqual("blocking: answer", brief(blocked), {
    status: "blocked",
    stageFieldId: "f-stage",
    stageOptionId: "st-2",
    spawnedTaskIds: [],
    prepTaskIds: [],
    blockedBy: [
      {
        taskId: "t-block",
        taskName: "Согласовать",
        assigneeUserIds: ["user-ann"],
      },
    ],
    error: { code: "automation_blocked", message: "Сначала выполните задачи" },
  });
  expectEqual("blocking: stage kept", await stage(db), "st-2");

  // Blocking task on another field: the stage-leave trigger refuses.
  await seed(db, { stage: "st-2" });
  await addTask(db, "t-foreign", {
    stage: "st-2",
    field: "f-other",
    blocking: true,
    name: "Чужое поле",
  });
  const trigger = await change(db, "st-3");
  expectEqual(
    "trigger: refusal",
    [trigger.status, trigger.error],
    [
      "blocked",
      { code: "automation_blocked", message: "Сначала выполните: Чужое поле" },
    ],
  );
  expectEqual("trigger: rolled back", await stage(db), "st-2");
  expectEqual("trigger: no spawn", await taskIds(db), ["t-foreign"]);
}

/** Prep (beforeEnter) of the destination: created, kept, then the move. */
async function checkPrep(db: PGlite, expectEqual: Expect) {
  const prep: TemplateSpec = {
    id: "tpl-prep",
    stage: "st-3",
    name: "Подготовка",
    phase: "beforeEnter",
    blocking: true,
  };
  await seed(db, { stage: "st-2", transitions: gateway(), templates: [prep] });
  const first = await change(db, "st-3");
  expectEqual(
    "prep: created and blocks",
    [first.status, first.prepTaskIds, first.error?.code],
    ["blocked", ["task-tpl-prep-0"], "automation_blocked"],
  );
  expectEqual(
    "prep: stored on the current stage and kept",
    await runJson(
      db,
      "SELECT jsonb_build_object('stage', trigger_option_id, 'status', status) FROM public.automation_tasks WHERE id = 'task-tpl-prep-0'",
    ),
    { stage: "st-2", status: "pending" },
  );
  const again = await change(db, "st-3");
  expectEqual("prep: pending prep found again", again.prepTaskIds, [
    "task-tpl-prep-0",
  ]);

  await db.exec(
    "UPDATE public.automation_tasks SET status = 'completed' WHERE id = 'task-tpl-prep-0'",
  );
  const moved = await change(db, "st-3");
  expectEqual("prep done: gateway redirects to else", brief(moved), {
    ...OK,
    stageOptionId: "st-back",
    spawnedTaskIds: ["task-tpl-back-1"],
  });
}

/** Gateway: draft before the gate, block, bypass after prep, folder rules. */
async function checkGateway(db: PGlite, expectEqual: Expect) {
  await seed(db, { stage: "st-2", transitions: gateway() });
  const allowed = await change(db, "st-3", { "f-kind": "opt-a" });
  expectEqual("gate: draft decides the branch", brief(allowed), {
    ...OK,
    stageOptionId: "st-3",
    spawnedTaskIds: ["task-tpl-check-0"],
  });

  await seed(db, { stage: "st-2", transitions: gateway({ elseOptionId: "" }) });
  const byDraft = await change(db, "st-3", { "f-kind": "opt-a" });
  expectEqual(
    "gate: draft opens a gate without else",
    [byDraft.status, byDraft.stageOptionId],
    ["ok", "st-3"],
  );

  await seed(db, { stage: "st-2", transitions: gateway({ elseOptionId: "" }) });
  const blocked = await change(db, "st-3");
  expectEqual("gate: block", brief(blocked), {
    status: "blocked",
    stageFieldId: "f-stage",
    stageOptionId: "st-2",
    spawnedTaskIds: [],
    prepTaskIds: [],
    blockedBy: [],
    error: {
      code: "automation_order",
      message: "Условия перехода на эту стадию не выполнены",
    },
  });
  expectEqual("gate: nothing written", await stage(db), "st-2");

  // Finished prep → the write goes on; the gateway trigger still refuses.
  const prep: TemplateSpec = {
    id: "tpl-prep",
    stage: "st-3",
    name: "Подготовка",
    phase: "beforeEnter",
    blocking: true,
  };
  await seed(db, {
    stage: "st-2",
    transitions: gateway({ elseOptionId: "" }),
    templates: [prep],
  });
  await addTask(db, "t-prep", {
    stage: "st-2",
    template: "tpl-prep",
    status: "completed",
    phase: "beforeEnter",
    blocking: true,
  });
  const bypass = await change(db, "st-3");
  expectEqual("bypass: trigger decides", bypass.error, {
    code: "automation_blocked",
    message: "Условия перехода на эту стадию не выполнены",
  });
  expectEqual("bypass: rolled back", await stage(db), "st-2");

  // Folder rules are never bypassed: refused before the write.
  await seed(db, {
    stage: "st-2",
    transitions: gateway({ elseOptionId: "", rule: folderRule }),
    templates: [prep],
  });
  await addTask(db, "t-prep", {
    stage: "st-2",
    template: "tpl-prep",
    status: "completed",
    phase: "beforeEnter",
    blocking: true,
  });
  const folder = await change(db, "st-3");
  expectEqual("folder: refused", folder.error, {
    code: "automation_order",
    message: "В папке нет файлов — переход по этой ветке недоступен",
  });
}

/** Rights and bad requests. */
async function checkRefusals(db: PGlite, expectEqual: Expect) {
  await seed(db);
  const denied = await change(db, "st-2", {}, { who: READER });
  expectEqual(
    "forbidden: refusal",
    [denied.status, denied.error?.code],
    ["blocked", "forbidden"],
  );
  expectEqual("forbidden: stage kept", await stage(db), "st-1");
  expectEqual("forbidden: no tasks", await taskIds(db), []);
  expectEqual(
    "not a stage field",
    await errorOf(() => change(db, "opt-a", {}, { field: "f-kind" })),
    "Поле f-kind не является этапом процесса",
  );
}

/** `p_request_id`: success replayed, refusals re-run. */
async function checkRequests(db: PGlite, expectEqual: Expect) {
  await seed(db, { stage: "st-2" });
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.er_viewer_context() RETURNS jsonb
    LANGUAGE sql STABLE AS $$ SELECT '${JSON.stringify(ANN).replace(/'/g, "''")}'::jsonb $$;
  `);
  await addTask(db, "t-block", { stage: "st-2", blocking: true });
  const call = (requestId: string, next = "st-3") =>
    runJson<ChangeRecordStageResult>(
      db,
      `SELECT public.automation_change_record_stage($1, 'lead-1', 'f-stage', $2, '{}'::jsonb, $3::uuid)`,
      [LEADS, next, requestId],
    );
  const requestId = "44444444-4444-4444-8444-444444444444";
  expectEqual("request: blocked", (await call(requestId)).status, "blocked");
  await db.exec(
    "UPDATE public.automation_tasks SET status = 'completed' WHERE id = 't-block'",
  );
  const moved = await call(requestId);
  expectEqual(
    "request: refusal not saved, re-run",
    [moved.status, moved.stageOptionId],
    ["ok", "st-3"],
  );
  expectEqual("request: replay", await call(requestId), moved);
  expectEqual("request: no second spawn", await taskIds(db), [
    "t-block",
    "task-tpl-check-1",
  ]);
  expectEqual(
    "request: id reused for another change",
    await errorOf(() => call(requestId, "st-back")),
    "Request id is already used for another stage change",
  );
  expectEqual(
    "request: id required",
    await errorOf(() =>
      runJson(
        db,
        `SELECT public.automation_change_record_stage($1, 'lead-1', 'f-stage', 'st-1', '{}'::jsonb, null)`,
        [LEADS],
      ),
    ),
    "p_request_id is required",
  );
}

await main();
