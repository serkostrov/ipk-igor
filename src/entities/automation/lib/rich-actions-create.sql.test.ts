/**
 * C-09 п.3, step 2a: createRecord in `automation_apply_rich_actions` (SQL)
 * against the browser branch of `executeAutomationActions`.
 *
 * The hardcode rules (entity detection by name, «Разбор ТКП» starts at
 * «Создано») are compared with the TS functions directly; record effects —
 * with expectations taken from `execute-actions.ts`: one record, several
 * records, parents from relations / linked tabs, `alsoLinkTrigger`, nested
 * creates, link back, write back to the parent, reuse of a linked record,
 * task-form drafts, one record per user, empty «Без названия» rows, `{{created}}`
 * in the next actions, permissions, rollback, unsupported cases.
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
import {
  applyTkpAnalysisCreateDefaults,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
} from "@/entities/entity/lib/hardcode-tkp-gip";
import type { Entity } from "@/entities/entity/model/types";
import {
  access,
  addTask as addTaskFor,
  apply,
  createChecker,
  entity,
  errorOf,
  newRichActionsDb,
  recordValues as values,
  seedWorld,
  USERS,
  viewer,
  type RecordSpec,
} from "../__sql_tests__/rich-actions-harness";

// ---- world --------------------------------------------------------------------

const LEADS = "entity-leads";
const TKP = "entity-tkp";
const STEPS = "entity-steps";
const PROTOCOLS = "entity-protocols";
const PAYMENTS = "entity-payments";
const ORDERS = "entity-orders";
const CATALOG = "entity-catalog";
const ITEMS = "entity-items";
const DEPT_CALC = "entity-dept-calc";

const STAGE_OPTIONS = [
  { id: "opt-created", name: "Создано" },
  { id: "opt-select", name: "Выбор отделов для расчёта" },
  { id: "opt-work", name: "В работе" },
];

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", locked: true },
  ]),
  entity(
    LEADS,
    "Лиды",
    [
      { id: "f-name", type: "text", locked: true },
      {
        id: "f-tkp",
        type: "relation",
        relationEntityId: TKP,
        relationMultiple: true,
      },
      { id: "f-link-back", type: "relation", relationEntityId: TKP },
      { id: "f-last", type: "relation", relationEntityId: TKP },
      {
        id: "f-pays",
        type: "relation",
        relationEntityId: PAYMENTS,
        relationMultiple: true,
      },
      {
        id: "f-prot",
        type: "relation",
        relationEntityId: PROTOCOLS,
        relationMultiple: true,
      },
      {
        id: "f-orders",
        type: "relation",
        relationEntityId: ORDERS,
        relationMultiple: true,
      },
      { id: "f-cat", type: "relation", relationEntityId: CATALOG },
    ],
    {
      tabs: [
        {
          id: "tab-lead-tkp",
          name: "ТКП",
          kind: "entity",
          linkedEntityId: TKP,
          parentLinkFieldId: "f-t-lead",
        },
      ],
    },
  ),
  entity(
    TKP,
    "Разбор ТКП",
    [
      { id: "f-t-name", type: "text", locked: true },
      { id: "f-t-lead", type: "relation", relationEntityId: LEADS },
      {
        id: "f-t-stage",
        type: "list",
        listOptions: STAGE_OPTIONS,
        defaultValue: { kind: "value", value: "opt-select" },
      },
    ],
    {
      namePlural: "Разборы ТКП",
      kanbanFieldId: "f-t-stage",
      tabs: [
        {
          id: "tab-steps",
          name: "Этапы",
          kind: "entity",
          linkedEntityId: STEPS,
          parentLinkFieldId: "f-s-tkp",
        },
      ],
    },
  ),
  entity(
    STEPS,
    "Этапы",
    [
      { id: "f-s-name", type: "text", locked: true },
      { id: "f-s-tkp", type: "relation", relationEntityId: TKP },
    ],
    { parentEntityId: TKP },
  ),
  entity(PROTOCOLS, "Протоколы запуска", [
    { id: "f-p-name", type: "text", locked: true },
    { id: "f-p-lead", type: "relation", relationEntityId: LEADS },
    {
      id: "f-p-tkp",
      type: "relation",
      relationEntityId: TKP,
      relationMultiple: true,
    },
  ]),
  entity(PAYMENTS, "Платежи", [
    { id: "f-pay-sum", type: "text" },
    { id: "f-pay-note", type: "text", showOnCreate: false },
    { id: "f-pay-lead", type: "relation", relationEntityId: LEADS },
    { id: "f-pay-frozen", name: "Заморожено", type: "boolean" },
  ]),
  entity(ORDERS, "Поручения", [
    { id: "f-o-name", type: "text", locked: true },
    {
      id: "f-o-users",
      type: "relation",
      relationEntityId: USERS,
      relationMultiple: true,
      relationSpawnPerUser: true,
    },
    { id: "f-o-lead", type: "relation", relationEntityId: LEADS },
  ]),
  entity(CATALOG, "Стадии", [
    { id: "f-cat-name", type: "text", locked: true },
    { id: "f-cat-order", type: "text" },
  ]),
  entity(ITEMS, "Позиции", [
    { id: "f-i-name", type: "text", locked: true },
    { id: "f-i-cat", type: "relation", relationEntityId: CATALOG },
  ]),
  entity(DEPT_CALC, "Расчёты отделов", [
    { id: "f-d-tkp", type: "relation", relationEntityId: TKP },
  ]),
];

const RECORDS: RecordSpec[] = [
  ["user-admin", USERS, { "f-u-name": "Админ" }],
  ["user-a", USERS, { "f-u-name": "Алексей" }],
  ["user-b", USERS, { "f-u-name": "Борис" }],
  ["lead-1", LEADS, { "f-name": "Лид 1", "f-tkp": "tkp-old" }],
  ["lead-2", LEADS, { "f-name": "Лид 2" }],
  [
    "tkp-old",
    TKP,
    { "f-t-name": "Старый", "f-t-lead": "lead-1", "f-t-stage": "opt-work" },
  ],
];

const SEED_IDS = RECORDS.map(([id]) => id);

/** Reads everything, creates and updates nothing — writes pass only from a task. */
const READER_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-reader",
  name: "Читатель",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: ENTITIES.map((item) =>
      access(item.id, { update: false, create: false, delete: false }),
    ),
  },
};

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

const seed = (db: PGlite) => seedWorld(db, ENTITIES, RECORDS);

/** Task on «Лиды» (lead-1 unless `recordId` is given). */
const addTask = (
  db: PGlite,
  id: string,
  actions: unknown[],
  extra: Parameters<typeof addTaskFor>[4] = {},
) => addTaskFor(db, id, LEADS, actions, extra);

/** Records of `entityId` created by the test (not from the seed). */
async function created(
  db: PGlite,
  entityId: string,
): Promise<Array<{ id: string; values: Record<string, string> }>> {
  return (
    (await runJson<Array<{ id: string; values: Record<string, string> }>>(
      db,
      `SELECT jsonb_agg(jsonb_build_object('id', id, 'values', field_values) ORDER BY id)
       FROM public.entity_records
       WHERE entity_id = $1 AND NOT (id = ANY($2::text[]))`,
      [entityId, SEED_IDS],
    )) ?? []
  );
}

const { expectEqual, finish } = createChecker("rich-actions-create");

// ---- hardcode rules vs TS -------------------------------------------------------

const NAME_CASES: Array<[string, string]> = [
  ["Разбор ТКП", "Разборы ТКП"],
  ["разбор ткп", ""],
  ["Разборы ТКП по лиду", "x"],
  ["ТКП: разбор", "y"],
  ["Расчёты отделов", "Расчёты отделов"],
  ["Расчет отдела", ""],
  ["Расчёты отделов ТКП", "x"],
  ["Отдел: расчёт", "y"],
  ["Отделы", "Отделы"],
  ["Лиды", "Лиды"],
];

async function checkHardcodeRules(db: PGlite): Promise<void> {
  for (const [name, namePlural] of NAME_CASES) {
    const def = { id: "entity-x", name, namePlural, fields: [], tabs: [] };
    const sql = await runJson<[boolean, boolean]>(
      db,
      `SELECT jsonb_build_array(public.tkp_is_analysis_def($1::jsonb), public.tkp_is_dept_calculations_def($1::jsonb))`,
      [JSON.stringify(def)],
    );
    expectEqual(`detect ${name} / ${namePlural}`, sql, [
      isTkpAnalysisEntity(def as unknown as Entity),
      isDeptCalculationsEntity(def as unknown as Entity),
    ]);
  }

  await seed(db);
  const tkp = ENTITIES.find((item) => item.id === TKP)!;
  const stageCases: Array<Record<string, string>> = [
    {},
    { "f-t-stage": "" },
    { "f-t-stage": "opt-select" },
    { "f-t-stage": "opt-work" },
    { "f-t-stage": "opt-unknown" },
    { "f-t-stage": '["opt-select","opt-work"]' },
    { "f-t-name": "x" },
  ];
  for (const input of stageCases) {
    expectEqual(
      `tkp defaults ${JSON.stringify(input)}`,
      await runJson<Record<string, string>>(
        db,
        "SELECT public.tkp_analysis_create_defaults($1, $2::jsonb)",
        [TKP, JSON.stringify(input)],
      ),
      applyTkpAnalysisCreateDefaults(tkp as unknown as Entity, input, [
        tkp as unknown as Entity,
      ]),
    );
  }
  expectEqual(
    "tkp defaults other entity",
    await runJson<Record<string, string>>(
      db,
      "SELECT public.tkp_analysis_create_defaults($1, '{}'::jsonb)",
      [LEADS],
    ),
    {},
  );
}

// ---- one record -------------------------------------------------------------------

async function checkSingle(db: PGlite): Promise<void> {
  // TKP under the lead: name from the mapping, link to the lead, stage
  // «Создано» over the entity default, write back into the lead's first
  // relation to TKP, link back, nested steps from drafts; `{{created}}` in
  // the next action is the TKP (nested ids do not count).
  await seed(db);
  await addTask(db, "t-single", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [{ targetFieldId: "f-t-name", source: "ТКП {{f-name}}" }],
      linkBackFieldId: "f-link-back",
      nestedCreates: [
        { id: "n1", entityId: STEPS, askFieldIds: ["f-s-name"] },
        { id: "n2", entityId: STEPS, askFieldIds: ["f-s-name"] },
      ],
    },
    { id: "a2", kind: "setRelation", fieldId: "f-last", value: "{{created}}" },
  ]);
  const single = await apply(db, ADMIN, "t-single", {
    "create:a1:nested:n1:__count__": "2",
    "create:a1:nested:n1:0:f-s-name": "Этап A",
    "create:a1:nested:n1:1:f-s-name": "Этап B",
    "create:a1:nested:n2:__count__": "0",
  });
  const [tkp] = await created(db, TKP);
  expectEqual("single tkp values", tkp?.values, {
    "f-t-name": "ТКП Лид 1",
    "f-t-lead": "lead-1",
    "f-t-stage": "opt-created",
  });
  const lead = await values(db, "lead-1");
  expectEqual("single write back", lead["f-tkp"], `tkp-old,${tkp?.id}`);
  expectEqual("single link back", lead["f-link-back"], tkp?.id);
  expectEqual("single values link back", single.values["f-link-back"], tkp?.id);
  expectEqual("single created next action", lead["f-last"], tkp?.id);
  const steps = await created(db, STEPS);
  expectEqual(
    "single nested",
    steps
      .map((step) => step.values)
      .sort((a, b) => a["f-s-name"]!.localeCompare(b["f-s-name"]!)),
    [
      { "f-s-name": "Этап A", "f-s-tkp": tkp?.id },
      { "f-s-name": "Этап B", "f-s-tkp": tkp?.id },
    ],
  );
  expectEqual("single log", single.logs[0], {
    kind: "createRecord",
    entityId: TKP,
    recordId: tkp?.id,
    nestedRecordIds: (single.logs[0]?.nestedRecordIds as string[]) ?? [],
  });
  expectEqual(
    "single log nested ids",
    [...((single.logs[0]?.nestedRecordIds as string[]) ?? [])].sort(),
    steps.map((step) => step.id).sort(),
  );
  expectEqual("single created ids", single.createdRecordIds, [tkp?.id]);

  // An explicit later stage stays; «Выбор отделов» is replaced.
  await seed(db);
  await addTask(db, "t-stage", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [
        { targetFieldId: "f-t-name", source: "Работа" },
        { targetFieldId: "f-t-stage", source: "opt-work" },
      ],
    },
    {
      id: "a2",
      kind: "createRecord",
      entityId: TKP,
      mappings: [
        { targetFieldId: "f-t-name", source: "Выбор" },
        { targetFieldId: "f-t-stage", source: "opt-select" },
      ],
    },
  ]);
  await apply(db, ADMIN, "t-stage");
  expectEqual(
    "stage kept / replaced",
    (await created(db, TKP))
      .map((item) => [item.values["f-t-name"], item.values["f-t-stage"]])
      .sort(),
    [
      ["Выбор", "opt-created"],
      ["Работа", "opt-work"],
    ],
  );

  // A named catalog row without a title is not created (no ghost).
  await seed(db);
  await addTask(db, "t-ghost", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: CATALOG,
      mappings: [{ targetFieldId: "f-cat-order", source: "1" }],
      linkBackFieldId: "f-link-back",
    },
  ]);
  const ghost = await apply(db, ADMIN, "t-ghost");
  expectEqual("ghost skipped", await created(db, CATALOG), []);
  expectEqual("ghost log", ghost.logs, [
    { kind: "createRecord", entityId: CATALOG, recordIds: [] },
  ]);
  expectEqual(
    "ghost no link back",
    (await values(db, "lead-1"))["f-link-back"],
    undefined,
  );

  // One record per selected user; `{{created}}` is the first.
  await seed(db);
  await addTask(db, "t-spawn", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: ORDERS,
      mappings: [
        { targetFieldId: "f-o-name", source: "Поручение" },
        { targetFieldId: "f-o-users", source: '["user-a","user-b"]' },
      ],
    },
  ]);
  const spawn = await apply(db, ADMIN, "t-spawn");
  const orders = await created(db, ORDERS);
  expectEqual(
    "spawn per user",
    orders.map((item) => item.values["f-o-users"]).sort(),
    ["user-a", "user-b"],
  );
  expectEqual(
    "spawn write back",
    (await values(db, "lead-1"))["f-orders"]?.split(",").sort(),
    orders.map((item) => item.id).sort(),
  );
  expectEqual("spawn created ids", spawn.createdRecordIds?.length, 1);

  // Silent step: the linked TKP is reused (mappings patched), no new row.
  await seed(db);
  await addTask(
    db,
    "t-silent",
    [
      {
        id: "a1",
        kind: "createRecord",
        entityId: TKP,
        mappings: [{ targetFieldId: "f-t-name", source: "Обновлён" }],
        linkBackFieldId: "f-link-back",
      },
    ],
    { kind: "autofill" },
  );
  const silent = await apply(db, ADMIN, "t-silent");
  expectEqual("silent reuse no new", await created(db, TKP), []);
  expectEqual(
    "silent reuse patched",
    (await values(db, "tkp-old"))["f-t-name"],
    "Обновлён",
  );
  expectEqual("silent reuse log", silent.logs[0], {
    kind: "createRecord",
    entityId: TKP,
    recordId: "tkp-old",
    nestedRecordIds: [],
    reused: true,
  });
  expectEqual(
    "silent link back",
    (await values(db, "lead-1"))["f-link-back"],
    "tkp-old",
  );
  // Interactive step with the same action creates a new row.
  await addTask(db, "t-interactive", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [{ targetFieldId: "f-t-name", source: "Новый" }],
    },
  ]);
  await apply(db, ADMIN, "t-interactive");
  expectEqual("interactive creates", (await created(db, TKP)).length, 1);
}

// ---- several records --------------------------------------------------------------

async function checkMultiple(db: PGlite): Promise<void> {
  // Drafts: one row per draft with the ask values; link back = all rows.
  await seed(db);
  await addTask(db, "t-multi", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: PAYMENTS,
      multiple: true,
      askFieldIds: ["f-pay-sum"],
      mappings: [{ targetFieldId: "f-pay-note", source: "из {{f-name}}" }],
      linkBackFieldId: "f-pays",
    },
  ]);
  const multi = await apply(db, ADMIN, "t-multi", {
    "create:a1:nested:__multi__:__count__": "2",
    "create:a1:nested:__multi__:0:f-pay-sum": "100",
    "create:a1:nested:__multi__:1:f-pay-sum": "200",
    "create:a1:nested:__multi__:1:f-pay-note": "не из формы",
  });
  const ids = (multi.logs[0]?.recordIds as string[]) ?? [];
  const rows = await Promise.all(ids.map((id) => values(db, id)));
  expectEqual("multi rows", rows, [
    { "f-pay-sum": "100", "f-pay-note": "из Лид 1", "f-pay-lead": "lead-1" },
    { "f-pay-sum": "200", "f-pay-note": "из Лид 1", "f-pay-lead": "lead-1" },
  ]);
  expectEqual(
    "multi link back",
    (await values(db, "lead-1"))["f-pays"],
    ids.join(","),
  );
  expectEqual("multi log", multi.logs[0], {
    kind: "createRecord",
    entityId: PAYMENTS,
    multiple: true,
    recordIds: ids,
  });

  // No drafts, mappings fill a field → one row; an open linked row is reused.
  await seed(db);
  const mapped = [
    {
      id: "a1",
      kind: "createRecord",
      entityId: PAYMENTS,
      multiple: true,
      mappings: [{ targetFieldId: "f-pay-sum", source: "50" }],
    },
  ];
  await addTask(db, "t-multi-auto", mapped);
  await apply(db, ADMIN, "t-multi-auto");
  const auto = await created(db, PAYMENTS);
  expectEqual(
    "multi autofill one row",
    auto.map((item) => item.values["f-pay-sum"]),
    ["50"],
  );
  await addTask(db, "t-multi-reuse", mapped);
  const reuse = await apply(db, ADMIN, "t-multi-reuse");
  expectEqual("multi reuse no new", (await created(db, PAYMENTS)).length, 1);
  expectEqual("multi reuse log", reuse.logs[0]?.recordIds, [auto[0]?.id]);
  // A frozen linked row is not reused.
  await db.query(
    `UPDATE public.entity_records
     SET field_values = field_values || '{"f-pay-frozen":"true"}'::jsonb
     WHERE id = $1`,
    [auto[0]?.id],
  );
  await addTask(db, "t-multi-frozen", mapped);
  await apply(db, ADMIN, "t-multi-frozen");
  expectEqual("multi frozen new row", (await created(db, PAYMENTS)).length, 2);

  // No drafts, no mappings → nothing.
  await seed(db);
  await addTask(db, "t-multi-none", [
    { id: "a1", kind: "createRecord", entityId: PAYMENTS, multiple: true },
  ]);
  expectEqual("multi none log", (await apply(db, ADMIN, "t-multi-none")).logs, [
    {
      kind: "createRecord",
      entityId: PAYMENTS,
      multiple: true,
      recordIds: [],
    },
  ]);

  // Entity create form: fields shown on create, minus the parent link;
  // drafts for other fields are ignored; Files tab uploads are kept.
  await seed(db);
  await addTask(db, "t-form", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: PAYMENTS,
      useEntityCreateForm: true,
      mappings: [{ targetFieldId: "f-pay-note", source: "игнор" }],
    },
  ]);
  const form = await apply(db, ADMIN, "t-form", {
    "create:a1:nested:__multi__:__count__": "1",
    "create:a1:nested:__multi__:0:f-pay-sum": "300",
    "create:a1:nested:__multi__:0:f-pay-note": "скрыто",
    "create:a1:nested:__multi__:0:f-pay-lead": "lead-2",
    "create:a1:nested:__multi__:0:__tab_files__:tab-files": "[]",
  });
  const formId = (form.logs[0]?.recordIds as string[])?.[0] ?? "";
  expectEqual("form row", await values(db, formId), {
    "f-pay-sum": "300",
    "f-pay-lead": "lead-1",
    "__tab_files__:tab-files": "[]",
  });
}

// ---- parents from relations -------------------------------------------------------

async function checkRelated(db: PGlite): Promise<void> {
  // Under each related parent (forward relation + rows linking the trigger);
  // drafts are keyed by the parent id.
  await seed(db);
  await addTask(db, "t-under", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: STEPS,
      parentFromRelated: [{ relationFieldId: "f-tkp" }],
      askFieldIds: ["f-s-name"],
    },
  ]);
  const under = await apply(db, ADMIN, "t-under", {
    "create:a1:nested:under_tkp-old:__count__": "1",
    "create:a1:nested:under_tkp-old:0:f-s-name": "Шаг",
  });
  const [step] = await created(db, STEPS);
  expectEqual("under parent row", step?.values, {
    "f-s-name": "Шаг",
    "f-s-tkp": "tkp-old",
  });
  expectEqual("under parent log", under.logs[0], {
    kind: "createRecord",
    entityId: STEPS,
    multiple: true,
    parentFromRelated: true,
    recordIds: [step?.id],
  });
  // No draft, no ask → the linked step is reused.
  await addTask(db, "t-under-reuse", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: STEPS,
      parentFromRelated: [{ relationFieldId: "f-tkp" }],
      mappings: [{ targetFieldId: "f-s-name", source: "Авто" }],
    },
  ]);
  const underReuse = await apply(db, ADMIN, "t-under-reuse");
  expectEqual("under reuse", underReuse.logs[0]?.recordIds, [step?.id]);
  expectEqual("under reuse no new", (await created(db, STEPS)).length, 1);
  // No parents → the browser's error.
  await addTask(
    db,
    "t-under-none",
    [
      {
        id: "a1",
        kind: "createRecord",
        entityId: STEPS,
        parentFromRelated: [{ relationFieldId: "f-tkp" }],
        mappings: [{ targetFieldId: "f-s-name", source: "x" }],
      },
    ],
    { recordId: "lead-2" },
  );
  expectEqual(
    "under no parents",
    await errorOf(() => apply(db, ADMIN, "t-under-none")),
    "Не удалось определить связанные записи-родители для создания",
  );

  // `alsoLinkTrigger` (TEST «Протокол запуска»): one row linked to the lead
  // and to every TKP of the lead's tab — including the TKP created by the
  // previous action; write back into the lead.
  await seed(db);
  const protocolActions = [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [{ targetFieldId: "f-t-name", source: "Новый" }],
    },
    {
      id: "a2",
      kind: "createRecord",
      entityId: PROTOCOLS,
      multiple: true,
      parentFromRelated: [{ linkedTabId: "tab-lead-tkp" }],
      alsoLinkTrigger: true,
      mappings: [{ targetFieldId: "f-p-name", source: "Протокол {{f-name}}" }],
    },
  ];
  await addTask(db, "t-protocol", protocolActions);
  const protocol = await apply(db, ADMIN, "t-protocol");
  const [newTkp] = await created(db, TKP);
  const [prot] = await created(db, PROTOCOLS);
  expectEqual("protocol row", prot?.values, {
    "f-p-name": "Протокол Лид 1",
    "f-p-lead": "lead-1",
    "f-p-tkp": `tkp-old,${newTkp?.id}`,
  });
  expectEqual(
    "protocol write back",
    (await values(db, "lead-1"))["f-prot"],
    prot?.id,
  );
  expectEqual("protocol created ids", protocol.createdRecordIds, [
    newTkp?.id,
    prot?.id,
  ]);
  // A parent created earlier in the outcome counts even when the trigger
  // does not link it (the catalog row has no relation to the lead).
  await seed(db);
  await addTask(db, "t-created-parent", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: CATALOG,
      mappings: [{ targetFieldId: "f-cat-name", source: "Каталог" }],
    },
    {
      id: "a2",
      kind: "createRecord",
      entityId: ITEMS,
      parentFromRelated: [{ relationFieldId: "f-cat" }],
      mappings: [{ targetFieldId: "f-i-name", source: "Позиция" }],
    },
  ]);
  await apply(db, ADMIN, "t-created-parent");
  const [catalog] = await created(db, CATALOG);
  expectEqual(
    "created parent row",
    (await created(db, ITEMS)).map((item) => item.values),
    [{ "f-i-name": "Позиция", "f-i-cat": catalog?.id }],
  );

  // Again: the protocol linked to the lead is reused and relinked.
  await seed(db);
  await addTask(db, "t-protocol", protocolActions);
  await apply(db, ADMIN, "t-protocol");
  await addTask(db, "t-protocol-2", protocolActions);
  await apply(db, ADMIN, "t-protocol-2");
  const tkps = (await created(db, TKP)).map((item) => item.id);
  const protocols = await created(db, PROTOCOLS);
  expectEqual("protocol reuse no new", protocols.length, 1);
  expectEqual(
    "protocol reuse links",
    protocols[0]?.values["f-p-tkp"]?.split(",").sort(),
    ["tkp-old", ...tkps].sort(),
  );
}

// ---- errors, permissions, unsupported -----------------------------------------------

async function checkErrors(db: PGlite): Promise<void> {
  // A later failure rolls back the created rows.
  await seed(db);
  await addTask(db, "t-rollback", [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [{ targetFieldId: "f-t-name", source: "Откат" }],
    },
    { id: "a2", kind: "createRecord", entityId: " ", mappings: [] },
  ]);
  expectEqual(
    "rollback error",
    await errorOf(() => apply(db, ADMIN, "t-rollback")),
    "Не выбрана сущность для создания записи",
  );
  expectEqual("rollback no rows", await created(db, TKP), []);

  // The assignee creates through the task without create rights; a viewer
  // without a task gets the browser's message.
  await seed(db);
  const create = [
    {
      id: "a1",
      kind: "createRecord",
      entityId: TKP,
      mappings: [{ targetFieldId: "f-t-name", source: "Из задания" }],
    },
  ];
  await addTask(db, "t-perm", create);
  await apply(db, ASSIGNEE, "t-perm");
  expectEqual(
    "assignee creates through task",
    (await created(db, TKP)).map((item) => item.values["f-t-name"]),
    ["Из задания"],
  );
  await addTask(db, "t-perm-2", create, { assignee: "user-a" });
  expectEqual(
    "stranger without task",
    await errorOf(() => apply(db, STRANGER, "t-perm-2")),
    "Недостаточно прав для создания записи",
  );

  // «Расчёты отделов» and tab copies stay in the browser.
  await seed(db);
  await addTask(db, "t-unsupported", [
    { id: "a1", kind: "createRecord", entityId: DEPT_CALC, mappings: [] },
    {
      id: "a2",
      kind: "createRecord",
      entityId: TKP,
      mappings: [],
      nestedCreates: [{ id: "n1", entityId: DEPT_CALC, askFieldIds: [] }],
    },
    { id: "a3", kind: "createRecord", entityId: TKP, copyRecordsTabs: true },
  ]);
  expectEqual(
    "unsupported",
    await errorOf(() => apply(db, ADMIN, "t-unsupported")),
    "AUTOMATION_RICH_UNSUPPORTED: createRecord (копирование вкладок), createRecord (расчёты отделов)",
  );
  expectEqual("unsupported nothing created", await created(db, TKP), []);
}

async function main(): Promise<void> {
  const db = await newRichActionsDb();
  try {
    await checkHardcodeRules(db);
    await checkSingle(db);
    await checkMultiple(db);
    await checkRelated(db);
    await checkErrors(db);
  } finally {
    await db.close();
  }
  finish();
}

await main();
