/**
 * C-10 PR 2: related-record fields in `automation_complete_task` against the
 * browser pipeline (`complete-task.ts`, `ask-related.ts`,
 * `clear-destination-ask-fields.ts`): related «комм.» notes, the return
 * reason from a related field, clearing related fields on return, the
 * related-record lookup (forward relation / linked-entity tab) and refusals
 * for steps still in the browser.
 *
 * The row normalizer is compared with the TS one; the record lookup and
 * record effects are checked against expectations taken from the TS code
 * (its record queries need the network). The completion core
 * `complete_automation_task` is a test double (see the harness).
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import { createAdminRole } from "@/entities/access";
import { runJson } from "@/entities/entity/__sql_tests__/sql-test-utils";
import { serializeEntityRelationIds } from "@/entities/entity/model/field";
import {
  addTask,
  addTemplate,
  completeCalls,
  complete,
  newCompleteTaskDb,
  notifications,
  resetCompletion,
  taskRow,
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
import { normalizeAskRelatedFields } from "../model/types";

// ---- world -----------------------------------------------------------------

const LEADS = "entity-leads";
const CONTACTS = "entity-contacts";
const ITEMS = "entity-items";
const PLAIN = "entity-plain";
const DEPT = "entity-dept";
const LEAD_NOTES = "__tab_records__:tab-notes";
const CONTACT_NOTES = "__tab_records__:tab-c-notes";
const ITEM_NOTES = "__tab_records__:tab-i-notes";

function field(spec: FieldSpec, extra: object = {}): FieldSpec {
  return { ...spec, ...extra } as FieldSpec;
}

const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(
    CONTACTS,
    "Контакты",
    [
      { id: "f-c-name", type: "text", name: "Имя", locked: true },
      { id: "f-c-note", type: "text", name: "Заметка" },
      { id: "f-c-reason", type: "textarea", name: "Причина" },
      field({ id: "f-c-sum", type: "number", name: "Сумма" }, { decimals: 0 }),
      // Same id as the lead's reason field: kept on clearing, as in TS.
      { id: "f-reason", type: "text", name: "Своя причина" },
      {
        id: "f-c-owner",
        type: "belonging",
        name: "Ответственный",
        relationEntityId: USERS,
      },
      {
        id: "f-c-lead",
        type: "relation",
        name: "Лид",
        relationEntityId: LEADS,
      },
      field(
        { id: "f-c-groups", type: "relationGroups", name: "Группы" },
        { relationGroups: { levels: [{}, {}] } },
      ),
    ],
    { tabs: [{ id: "tab-c-notes", name: "Записи", kind: "records" }] },
  ),
  entity(
    ITEMS,
    "Пункты",
    [
      { id: "f-i-name", type: "text", name: "Пункт", locked: true },
      { id: "f-i-note", type: "text", name: "Описание" },
      {
        id: "f-i-lead",
        type: "belonging",
        name: "Лид",
        relationEntityId: LEADS,
      },
    ],
    { tabs: [{ id: "tab-i-notes", name: "Записи", kind: "records" }] },
  ),
  entity(PLAIN, "Справочник", [
    { id: "f-p-name", type: "text", name: "Имя", locked: true },
    { id: "f-p-note", type: "text", name: "Заметка" },
  ]),
  entity(
    DEPT,
    "Расчёты отделов",
    [
      { id: "f-d-name", type: "text", name: "Отдел", locked: true },
      { id: "f-d-note", type: "text", name: "Заметка" },
    ],
    { tabs: [{ id: "tab-d-notes", name: "Записи", kind: "records" }] },
  ),
  entity(
    LEADS,
    "Лид",
    [
      { id: "f-name", type: "text", name: "Название", locked: true },
      { id: "f-note", type: "text", name: "Комментарий" },
      { id: "f-reason", type: "textarea", name: "Причина" },
      {
        id: "f-stage",
        type: "list",
        name: "Стадия",
        listOptions: [
          { id: "st-2", name: "В работе" },
          { id: "st-back", name: "Доработка" },
        ],
      },
      {
        id: "f-contact",
        type: "relation",
        name: "Контакты",
        relationEntityId: CONTACTS,
        relationMultiple: true,
      },
      {
        id: "f-plain",
        type: "relation",
        name: "Справка",
        relationEntityId: PLAIN,
      },
      {
        id: "f-dept",
        type: "relation",
        name: "Отделы",
        relationEntityId: DEPT,
      },
    ],
    {
      tabs: [
        {
          id: "tab-items",
          name: "Пункты",
          kind: "entity",
          linkedEntityId: ITEMS,
          parentLinkFieldId: "f-i-lead",
        },
        { id: "tab-plain", name: "Справка", kind: "records" },
        { id: "tab-notes", name: "Записи", kind: "records" },
      ],
    },
  ),
];

const AUTH = {
  ivan: "00000000-0000-4000-8000-000000000001",
  ann: "00000000-0000-4000-8000-000000000002",
};

const RECORDS: RecordSpec[] = [
  ["user-ivan", USERS, { "f-u-name": "Иван Петров" }],
  ["user-ann", USERS, { "f-u-name": "Анна" }],
  [
    "contact-1",
    CONTACTS,
    {
      "f-c-name": "Ромашка",
      "f-c-note": "старое",
      "f-c-reason": "",
      "f-reason": "моя",
      "f-c-owner": "user-ann",
    },
  ],
  ["contact-2", CONTACTS, { "f-c-name": "Лютик", "f-c-note": "старое" }],
  // Linked back only (parent←child), not in the lead's forward relation.
  [
    "contact-3",
    CONTACTS,
    { "f-c-name": "Василёк", "f-c-note": "старое", "f-c-lead": "lead-1" },
  ],
  [
    "item-1",
    ITEMS,
    { "f-i-name": "Первый", "f-i-note": "старое", "f-i-lead": "lead-1" },
  ],
  [
    "item-2",
    ITEMS,
    { "f-i-name": "Второй", "f-i-note": "старое", "f-i-lead": "lead-1" },
  ],
  [
    "item-x",
    ITEMS,
    { "f-i-name": "Чужой", "f-i-note": "старое", "f-i-lead": "lead-2" },
  ],
  ["plain-1", PLAIN, { "f-p-name": "Запись" }],
  ["dept-1", DEPT, { "f-d-name": "КБ" }],
  [
    "lead-1",
    LEADS,
    {
      "f-name": "Лид 1",
      "f-stage": "st-2",
      "f-contact": serializeEntityRelationIds(["contact-1", "contact-2"]),
      "f-plain": serializeEntityRelationIds(["plain-1"]),
      "f-dept": serializeEntityRelationIds(["dept-1"]),
    },
  ],
  ["lead-2", LEADS, { "f-name": "Лид 2", "f-stage": "st-2" }],
];

const ANN = viewer("user-ann", AUTH.ann, createAdminRole(), true);

const CONTACT_NOTE = { relationFieldId: "f-contact", fieldId: "f-c-note" };
const CONTACT_SUM = { relationFieldId: "f-contact", fieldId: "f-c-sum" };
const CONTACT_REASON = { relationFieldId: "f-contact", fieldId: "f-c-reason" };
const ITEM_NOTE = { linkedTabId: "tab-items", fieldId: "f-i-note" };
const PLAIN_NOTE = { relationFieldId: "f-plain", fieldId: "f-p-note" };
const DEPT_NOTE = { relationFieldId: "f-dept", fieldId: "f-d-note" };

const TO_BACK = [
  { id: "a-1", kind: "setField", fieldId: "f-stage", value: "st-back" },
];

async function seed(db: PGlite): Promise<void> {
  await seedWorld(db, ENTITIES, RECORDS);
  await resetCompletion(db);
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
    `INSERT INTO public.automation_processes (id, entity_id, trigger_field_id) VALUES ('proc-1', $1, 'f-stage')`,
    [LEADS],
  );
  await db.query(
    `INSERT INTO public.automation_scenarios (id, process_id, is_default) VALUES ('scn-1', 'proc-1', true)`,
  );
}

/** Form key of a related ask value (relatedAskValueKey). */
function key(scope: string, recordId: string, fieldId: string): string {
  return `related:${scope}:${recordId}:${fieldId}`;
}

function notes(
  record: Record<string, string>,
  tabKey: string,
): Array<Record<string, unknown>> {
  return JSON.parse(record[tabKey] ?? "[]") as Array<Record<string, unknown>>;
}

function target(ask: object, formValues: Record<string, string> = {}) {
  return (db: PGlite) =>
    runJson<{ entityId: string; scopeKey: string; recordIds: string[] } | null>(
      db,
      `SELECT public.automation_complete_related_target($1, 'lead-1',
         (SELECT field_values FROM public.entity_records WHERE id = 'lead-1') || $2::jsonb,
         (public.automation_complete_related_asks(jsonb_build_array($3::jsonb))) -> 0)`,
      [LEADS, JSON.stringify(formValues), JSON.stringify(ask)],
    );
}

// ---- checks ----------------------------------------------------------------

type Expect = (label: string, actual: unknown, expected: unknown) => void;

async function main() {
  const db = await newCompleteTaskDb();
  const { expectEqual, finish } = createChecker("complete-task-related");
  try {
    await checkAsks(db, expectEqual);
    await checkTargets(db, expectEqual);
    await checkComments(db, expectEqual);
    await checkReason(db, expectEqual);
    await checkClear(db, expectEqual);
    await checkUnsupported(db, expectEqual);
  } finally {
    await db.close();
  }
  finish();
}

/** Row normalizer against normalizeAskRelatedFields. */
async function checkAsks(db: PGlite, expectEqual: Expect) {
  const cases: unknown[] = [
    null,
    "x",
    [],
    [
      { relationFieldId: " f-rel ", fieldId: " f-x " },
      { relation_field_id: "f-rel", field_id: "f-y", id: " custom " },
      { linkedTabId: "tab-1", relationFieldId: "f-rel", fieldId: "f-z" },
      { linked_tab_id: "tab-2", field_id: "f-z" },
      { relationFieldId: "f-rel", fieldId: "f-x" },
      { fieldId: "f-lonely" },
      { relationFieldId: "f-rel" },
      "bad",
      { relationFieldId: 5, fieldId: "f-num" },
    ],
  ];
  for (const [index, raw] of cases.entries()) {
    expectEqual(
      `related asks #${index}`,
      await runJson(
        db,
        "SELECT public.automation_complete_related_asks($1::jsonb)",
        [JSON.stringify(raw)],
      ),
      normalizeAskRelatedFields(raw).map((item) => ({
        id: item.id,
        relationFieldId: item.relationFieldId,
        linkedTabId: item.linkedTabId ?? null,
        fieldId: item.fieldId,
      })),
    );
  }
}

/** resolveAskRelatedTarget: forward relation / linked tab + back links. */
async function checkTargets(db: PGlite, expectEqual: Expect) {
  await seed(db);
  expectEqual(
    "target: relation + linked back",
    await target(CONTACT_NOTE)(db),
    {
      entityId: CONTACTS,
      scopeKey: "f-contact",
      recordIds: ["contact-1", "contact-2", "contact-3"],
    },
  );
  expectEqual(
    "target: form relation value wins",
    await target(CONTACT_NOTE, {
      "f-contact": serializeEntityRelationIds(["contact-2"]),
    })(db),
    {
      entityId: CONTACTS,
      scopeKey: "f-contact",
      recordIds: ["contact-2", "contact-3"],
    },
  );
  expectEqual("target: linked tab children", await target(ITEM_NOTE)(db), {
    entityId: ITEMS,
    scopeKey: "tab:tab-items",
    recordIds: ["item-1", "item-2"],
  });
  expectEqual(
    "target: records tab is not a linked tab",
    await target({ linkedTabId: "tab-plain", fieldId: "f-p-note" })(db),
    null,
  );
  expectEqual(
    "target: unknown tab",
    await target({ linkedTabId: "tab-gone", fieldId: "f-x" })(db),
    null,
  );
  expectEqual(
    "target: unknown relation",
    await target({ relationFieldId: "f-gone", fieldId: "f-x" })(db),
    null,
  );
  expectEqual(
    "target: non-relation field",
    await target({ relationFieldId: "f-note", fieldId: "f-x" })(db),
    null,
  );
}

/** One note per related record, lines in ask order, mentions. */
async function checkComments(db: PGlite, expectEqual: Expect) {
  await seed(db);
  const asks = [CONTACT_NOTE, CONTACT_SUM, ITEM_NOTE, PLAIN_NOTE];
  await addTask(db, "t-comm", {
    outcome: {
      fieldAccess: {
        relatedVisibleFields: asks,
        relatedCommentIds: [
          "related-f-contact-f-c-note",
          "related-f-contact-f-c-sum",
          "related-tab-tab-items-f-i-note",
          "related-f-plain-f-p-note",
        ],
      },
    },
  });
  await complete(db, ANN, "t-comm", {
    [key("f-contact", "contact-1", "f-c-note")]: "Звонок @Иван Петров",
    [key("f-contact", "contact-1", "f-c-sum")]: "1500",
    [key("f-contact", "contact-2", "f-c-note")]: "  ",
    [key("tab:tab-items", "item-2", "f-i-note")]: "Пункт",
    [key("f-plain", "plain-1", "f-p-note")]: "без вкладки",
  });
  const contact1 = notes(await values(db, "contact-1"), CONTACT_NOTES);
  expectEqual("comments: one note on the contact", contact1.length, 1);
  expectEqual(
    "comments: lines of the record",
    contact1[0]?.text,
    "Заметка: Звонок @Иван Петров\nСумма: 1 500",
  );
  expectEqual("comments: author", contact1[0]?.authorId, "user-ann");
  expectEqual(
    "comments: blank value skipped",
    notes(await values(db, "contact-2"), CONTACT_NOTES).length,
    0,
  );
  expectEqual(
    "comments: linked tab child",
    notes(await values(db, "item-2"), ITEM_NOTES).map((note) => note.text),
    ["Описание: Пункт"],
  );
  expectEqual(
    "comments: other child untouched",
    notes(await values(db, "item-1"), ITEM_NOTES).length,
    0,
  );
  expectEqual(
    "comments: entity without «Записи» skipped",
    Object.keys(await values(db, "plain-1")).some((name) =>
      name.startsWith("__tab_records__"),
    ),
    false,
  );
  expectEqual(
    "comments: record values unchanged",
    (await values(db, "contact-1"))["f-c-note"],
    "старое",
  );
  expectEqual(
    "comments: task record has no note",
    notes(await values(db, "lead-1"), LEAD_NOTES).length,
    0,
  );
  expectEqual("comments: mention", await notifications(db), [
    {
      user_id: AUTH.ivan,
      title: "Вас упомянули",
      message:
        "Упоминание в «Контакты»: Заметка: Звонок @Иван Петров\nСумма: 1 500",
      tab_id: "tab-c-notes",
    },
  ]);
}

/** Return reason from a related text field → highlight on the new task. */
async function checkReason(db: PGlite, expectEqual: Expect) {
  const reasonOutcome = {
    isReturn: true,
    fieldAccess: {
      relatedVisibleFields: [CONTACT_REASON],
      relatedReasonId: "related-f-contact-f-c-reason",
    },
    actions: TO_BACK,
  };
  const note = (text: string, sourceTaskId: string) => ({
    kind: "return_reason",
    title: "Причина возврата",
    text,
    fieldLabel: "Причина",
    sourceTaskId,
  });

  // Form value of the first record with text (contact-1 is empty).
  await seed(db);
  await addTask(db, "t-ret", { outcome: reasonOutcome });
  await addTask(db, "t-new", { outcome: {}, stage: "st-back" });
  await complete(db, ANN, "t-ret", {
    [key("f-contact", "contact-2", "f-c-reason")]: " Нет данных ",
  });
  expectEqual(
    "reason: from the form",
    (await taskRow(db, "t-new"))?.highlight_note,
    note("Нет данных", "t-ret"),
  );

  // No form value → the related record's own value.
  await seed(db);
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || '{"f-c-reason":"Из записи"}'::jsonb WHERE id = 'contact-1'`,
  );
  await addTask(db, "t-ret", { outcome: reasonOutcome });
  await addTask(db, "t-new", { outcome: {}, stage: "st-back" });
  await complete(db, ANN, "t-ret");
  expectEqual(
    "reason: from the related record",
    (await taskRow(db, "t-new"))?.highlight_note,
    note("Из записи", "t-ret"),
  );

  // Reason configured on the template (its rows), plain return button.
  await seed(db);
  await addTask(db, "t-ret", {
    fieldAccess: {
      relatedVisibleFields: [CONTACT_REASON],
      relatedReasonId: "related-f-contact-f-c-reason",
    },
    outcome: { isReturn: true, actions: TO_BACK },
  });
  await addTask(db, "t-new", { outcome: {}, stage: "st-back" });
  await complete(db, ANN, "t-ret", {
    [key("f-contact", "contact-1", "f-c-reason")]: "Из шаблона",
  });
  expectEqual(
    "reason: template rows",
    (await taskRow(db, "t-new"))?.highlight_note,
    note("Из шаблона", "t-ret"),
  );

  // Non-text related field is not a reason.
  await seed(db);
  await addTask(db, "t-ret", {
    outcome: {
      isReturn: true,
      fieldAccess: {
        relatedVisibleFields: [CONTACT_SUM],
        relatedReasonId: "related-f-contact-f-c-sum",
      },
      actions: TO_BACK,
    },
  });
  await addTask(db, "t-new", { outcome: {}, stage: "st-back" });
  await complete(db, ANN, "t-ret", {
    [key("f-contact", "contact-1", "f-c-sum")]: "5",
  });
  expectEqual(
    "reason: number field ignored",
    (await taskRow(db, "t-new"))?.highlight_note,
    null,
  );
}

/** Return without filled data: related fields of the destination templates. */
async function checkClear(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTemplate(db, "tpl-back", "st-back", {
    visibleFieldIds: ["f-note"],
    relatedVisibleFields: [
      CONTACT_NOTE,
      ITEM_NOTE,
      { relationFieldId: "f-contact", fieldId: "f-c-owner" },
      { relationFieldId: "f-contact", fieldId: "f-reason" },
    ],
  });
  await addTemplate(
    db,
    "tpl-silent",
    "st-back",
    {
      relatedVisibleFields: [
        { relationFieldId: "f-contact", fieldId: "f-c-name" },
      ],
    },
    { kind: "autofill" },
  );
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || '{"f-note":"заполнено"}'::jsonb WHERE id = 'lead-1'`,
  );
  await addTask(db, "t-clear", {
    outcome: {
      isReturn: true,
      keepFilledData: false,
      fieldAccess: { visibleFieldIds: ["f-reason"], reasonFieldId: "f-reason" },
      actions: TO_BACK,
    },
  });
  await complete(db, ANN, "t-clear", { "f-reason": "Переделать" });
  const contact1 = await values(db, "contact-1");
  expectEqual(
    "clear: related fields of all linked records",
    await Promise.all(
      ["contact-1", "contact-2", "contact-3", "item-1", "item-2"].map(
        async (id) => {
          const row = await values(db, id);
          return row["f-c-note"] ?? row["f-i-note"];
        },
      ),
    ),
    ["", "", "", "", ""],
  );
  expectEqual(
    "clear: belonging, preserved id and silent template kept",
    {
      owner: contact1["f-c-owner"],
      reason: contact1["f-reason"],
      name: contact1["f-c-name"],
    },
    { owner: "user-ann", reason: "моя", name: "Ромашка" },
  );
  expectEqual(
    "clear: other parent's child untouched",
    (await values(db, "item-x"))["f-i-note"],
    "старое",
  );
  expectEqual(
    "clear: host field cleared before the core",
    (await completeCalls(db))[0]?.record_values["f-note"],
    "",
  );

  // keepFilledData (default) keeps related values.
  await seed(db);
  await addTemplate(db, "tpl-back", "st-back", {
    relatedVisibleFields: [CONTACT_NOTE],
  });
  await addTask(db, "t-keep", {
    outcome: { isReturn: true, actions: TO_BACK },
  });
  await complete(db, ANN, "t-keep");
  expectEqual(
    "clear: kept without keepFilledData false",
    (await values(db, "contact-1"))["f-c-note"],
    "старое",
  );
}

/** «Расчёты отделов» and group fields stay in the browser (rolled back). */
async function checkUnsupported(db: PGlite, expectEqual: Expect) {
  await seed(db);
  await addTask(db, "t-dept", {
    outcome: {
      fieldAccess: {
        commentFieldIds: ["f-note"],
        relatedVisibleFields: [DEPT_NOTE],
        relatedCommentIds: ["related-f-dept-f-d-note"],
      },
    },
  });
  expectEqual(
    "unsupported: dept calc comment",
    await errorOf(() => complete(db, ANN, "t-dept", { "f-note": "x" })),
    "AUTOMATION_COMPLETE_UNSUPPORTED: поля связанных «Расчётов отделов»",
  );
  expectEqual(
    "unsupported: host note rolled back",
    notes(await values(db, "lead-1"), LEAD_NOTES).length,
    0,
  );

  await addTemplate(db, "tpl-dept", "st-back", {
    relatedVisibleFields: [DEPT_NOTE],
  });
  await addTask(db, "t-dept-clear", {
    outcome: { isReturn: true, keepFilledData: false, actions: TO_BACK },
  });
  expectEqual(
    "unsupported: dept calc clearing",
    await errorOf(() => complete(db, ANN, "t-dept-clear")),
    "AUTOMATION_COMPLETE_UNSUPPORTED: поля связанных «Расчётов отделов»",
  );

  await addTask(db, "t-groups", {
    outcome: {
      fieldAccess: {
        relatedVisibleFields: [
          { relationFieldId: "f-contact", fieldId: "f-c-groups" },
        ],
        relatedCommentIds: ["related-f-contact-f-c-groups"],
      },
    },
  });
  expectEqual(
    "unsupported: related groups comment",
    await errorOf(() => complete(db, ANN, "t-groups")),
    "AUTOMATION_COMPLETE_UNSUPPORTED: комментарий из поля групп или зависимостей",
  );
  expectEqual(
    "unsupported: core not called",
    (await completeCalls(db)).length,
    0,
  );
}

await main();
