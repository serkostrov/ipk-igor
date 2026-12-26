/**
 * C-06: `tkp_validate` / `tkp_validate_rules` / `tkp_validate_task` on an
 * in-memory PGlite against the browser hooks before task completion:
 * `assert-gip-execution-duration.ts`, `assert-tkp-calc-deadline.ts`,
 * `assert-tkp-revision-files.ts`. The hooks read the store and the network,
 * so the reference repeats them with their pure helpers; the task-name
 * fallbacks of the task matchers read the store and are pinned by hand.
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  ROLE_ADMIN_ID,
} from "@/entities/access";
import {
  findTkpLeadRelationField,
  getEntityRelationTargetId,
  isTkpAnalysisEntity,
  isTkpGipFillingOptionId,
  parseEntityRelationIds,
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityTab,
} from "@/entities/entity";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import { extractIsoDate } from "@/shared/lib/business-days";
import { isTkpCommercialPriceOptionId } from "../model/commercial-stage";
import { readTkpGipExecutionDurationDays } from "../model/match-related";
import {
  findLeadCustomerDeadlineField,
  findTkpCalcDeadlineField,
  maxTkpCalcDeadlineIso,
} from "./assert-tkp-calc-deadline";
import {
  listTkpRevisionFiles,
  readTkpDocumentFileEntries,
} from "./revision-files";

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
  "20261225190001_tkp_validate.sql",
] as const;

// Not in the shared schema stub: only the columns the rule reads.
const REVISIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS public.tkp_price_revisions (
    id uuid PRIMARY KEY,
    entity_id text NOT NULL,
    record_id text NOT NULL,
    revision_number integer NOT NULL
  );
`;

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_EMPLOYEE = "22222222-2222-4222-8222-222222222222";

const MSG_DURATION =
  "Укажите «Общий срок выполнения работ» в блоке «Расчёт ГИПа» перед завершением задания";
const MSG_NO_REVISION =
  "Сохраните цену ТКП и загрузите файл к ревизии перед завершением задания";
const msgDeadline = (maxIso: string) =>
  `«Срок расчёта» не может быть позже ${maxIso} (срок ТКП заказчику минус 1 рабочий день)`;
const msgNoFiles = (revisionNumber: number) =>
  `Загрузите хотя бы один файл ТКП к ревизии #${revisionNumber} перед завершением задания`;

type Rule = "gip_execution_duration" | "calc_deadline" | "revision_files";
const RULES: readonly Rule[] = [
  "gip_execution_duration",
  "calc_deadline",
  "revision_files",
];

type Revision = {
  id: string;
  recordId: string;
  revisionNumber: number;
  /** Defaults to «Разбор ТКП». */
  entityId?: string;
};

type Task = {
  id: string;
  entityId: string;
  recordId: string;
  triggerOptionId: string;
  name: string;
};

type World = {
  name: string;
  entities: Entity[];
  tkp: Entity;
  revisions: Revision[];
  tasks: { task: Task; rules: Rule[] }[];
};

// ---- fixtures ---------------------------------------------------------------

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

function list(
  id: string,
  name: string,
  options: [string, string][],
): EntityField {
  return field(id, name, "list", {
    listOptions: options.map(([optionId, optionName]) => ({
      id: optionId,
      name: optionName,
      color: "slate",
    })),
  } as Partial<EntityField>);
}

function tab(id: string, name: string, kind: EntityTab["kind"]): EntityTab {
  return { id, name, kind } as EntityTab;
}

function entity(
  id: string,
  name: string,
  namePlural: string,
  fields: EntityField[],
  records: EntityRecord[],
  tabs: EntityTab[] = [],
): Entity {
  return {
    id,
    name,
    namePlural,
    parentEntityId: null,
    fields,
    tabs,
    records,
  } as Entity;
}

function record(id: string, values: Record<string, string>): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: "2026-06-01T10:00:00.000Z",
    schemaVersion: 1,
  };
}

const files = (entries: unknown) => JSON.stringify(entries);
const folder = (id: string, name: string, parentId: string | null = null) => ({
  id,
  name,
  kind: "folder",
  parentId,
  createdAt: "2026-06-01T10:00:00.000Z",
});
const file = (
  id: string,
  parentId: string | null,
  priceHistoryId: string | null,
  extra: Record<string, unknown> = {},
) => ({
  id,
  name: `${id}.pdf`,
  kind: "file",
  parentId,
  createdAt: "2026-06-01T10:00:00.000Z",
  priceHistoryId,
  ...extra,
});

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
    record("u-employee", {
      "f-user-name": "Сотрудник",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-employee",
    }),
  ],
);
USERS.records[0]!.authUserId = UID_ADMIN;
USERS.records[1]!.authUserId = UID_EMPLOYEE;

const LEADS = entity(
  "ent-lead",
  "Лид",
  "Лиды",
  [
    field("f-lead-name", "Название", "text", { locked: true }),
    // Wrong type, then a datetime without «заказчик» / «ткп».
    field("f-lead-deadline-text", "Срок ТКП заказчику (текст)", "text"),
    field("f-lead-pay", "Срок оплаты", "datetime"),
    field("f-lead-deadline", "Срок  ТКП заказчику", "datetime"),
    field("f-lead-deadline-2", "Срок ТКП (второй)", "datetime"),
  ],
  [
    // Wed → Tue.
    record("lead-wed", {
      "f-lead-deadline": "2026-12-23T18:00",
      "f-lead-deadline-text": "2020-01-01",
      "f-lead-pay": "2020-01-01",
      "f-lead-deadline-2": "2020-01-01",
    }),
    // Mon → previous Fri; dotted UI value.
    record("lead-mon", { "f-lead-deadline": "28.12.2026" }),
    // Sun → Fri.
    record("lead-sun", { "f-lead-deadline": "2026-12-27" }),
    // The day rolls over as in the browser: 02-30 → Mon 03-02 → Fri 02-27.
    record("lead-roll", { "f-lead-deadline": "2026-02-30" }),
    record("lead-empty", { "f-lead-deadline": "" }),
    record("lead-bad", { "f-lead-deadline": "скоро" }),
  ],
);

const TKP_A = entity(
  "ent-tkp",
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    field("f-tkp-calc-text", "Срок расчёта (черновик)", "text"),
    field("f-tkp-due", "Срок сдачи", "datetime"),
    field("f-tkp-calc", " Срок Расчёта ", "datetime"),
    field("f-tkp-calc-2", "Срок расчета (второй)", "datetime"),
    field("f-tkp-lead", "Лид", "relation", { relationEntityId: "ent-lead" }),
    field(
      "f-tkp-duration-text",
      "Общий срок выполнения работ, комментарий",
      "text",
    ),
    field("f-tkp-duration", "Общий срок выполнения работ (дней)", "number"),
    list("f-tkp-status", "Статус", [
      ["opt-price", "Цена ТКП"],
      ["opt-depts", "На заполнении отделами"],
      ["opt-blank", "  "],
    ]),
    list("f-tkp-stage", "Этап процесса", [
      ["opt-gip", "На заполнении ГИПа"],
      ["opt-stage-price", "Цена согласована"],
    ]),
    // «Статусы» is not a status list for the price stage.
    list("f-tkp-statuses", "Статусы", [["opt-statuses-price", "Цена"]]),
    list("f-tkp-status-2", "Статус документа", [["opt-doc-price", "Цена ок"]]),
  ],
  [
    record("tkp-ok", {
      "f-tkp-calc": "2026-12-22",
      "f-tkp-due": "2030-01-01",
      // The lead deadline key on a TKP record: read only from a lead.
      "f-lead-deadline": "2020-01-01",
      "f-tkp-lead": "lead-wed",
      "f-tkp-duration": "5",
    }),
    record("tkp-late", {
      "f-tkp-calc": "2026-12-23T09:00",
      "f-tkp-calc-text": "2020-01-01",
      "f-tkp-lead": "lead-wed",
      "f-tkp-duration": "0",
    }),
    record("tkp-mon", {
      "f-tkp-calc": "26.12.2026 10:00",
      "f-tkp-lead": '["lead-mon"]',
      "f-tkp-duration": "1,5",
    }),
    record("tkp-mon-ok", {
      "f-tkp-calc": "25.12.2026",
      "f-tkp-lead": "lead-mon",
      "f-tkp-duration": "-1",
    }),
    record("tkp-sun", {
      "f-tkp-calc": "2026-12-26",
      "f-tkp-lead": "lead-sun",
      "f-tkp-duration": " 2 ",
    }),
    record("tkp-roll", {
      "f-tkp-calc": "2026-02-28",
      "f-tkp-lead": "lead-roll",
      "f-tkp-duration": "abc",
    }),
    // Only the first lead id is read.
    record("tkp-two-leads", {
      "f-tkp-calc": "2030-01-01",
      "f-tkp-lead": "lead-gone, lead-wed",
      "f-tkp-duration": "0x10",
    }),
    record("tkp-no-calc", {
      "f-tkp-calc-2": "2030-01-01",
      "f-tkp-lead": "lead-wed",
      "f-tkp-duration": "1e3",
    }),
    record("tkp-bad-calc", {
      "f-tkp-calc": "завтра",
      "f-tkp-lead": "lead-wed",
      "f-tkp-duration": "Infinity",
    }),
    record("tkp-no-lead", { "f-tkp-calc": "2030-01-01", "f-tkp-duration": "" }),
    // A TKP id in the lead field: not a lead record.
    record("tkp-lead-is-tkp", {
      "f-tkp-calc": "2030-01-01",
      "f-tkp-lead": "tkp-ok",
      "f-tkp-duration": "1,5,3",
    }),
    record("tkp-lead-empty", {
      "f-tkp-calc": "2030-01-01",
      "f-tkp-lead": "lead-empty",
      "f-tkp-duration": ".5",
    }),
    record("tkp-dup", { "f-tkp-calc": "2030-01-01" }),
    record("tkp-lead-bad", {
      "f-tkp-calc": "2030-01-01",
      "f-tkp-lead": "lead-bad",
    }),
  ],
  [
    tab("tab-legacy", "Документы ТКП", "files"),
    tab("tab-records", "Файлы", "records"),
    tab("tab-files", " Файлы ", "files"),
  ],
);

// Revision ids (uuid, as the table stores them).
const REV = {
  ok1: "00000000-0000-4000-8000-000000000001",
  ok2: "00000000-0000-4000-8000-000000000002",
  late: "00000000-0000-4000-8000-000000000003",
  mon: "00000000-0000-4000-8000-000000000004",
  monOk: "00000000-0000-4000-8000-000000000005",
  sun: "00000000-0000-4000-8000-000000000006",
  roll: "00000000-0000-4000-8000-000000000007",
  twoLeads: "00000000-0000-4000-8000-000000000008",
  noCalc: "00000000-0000-4000-8000-000000000009",
  badCalc: "00000000-0000-4000-8000-00000000000a",
  cycle: "00000000-0000-4000-8000-00000000000b",
  lateOld: "00000000-0000-4000-8000-00000000000c",
  otherEntity: "00000000-0000-4000-8000-00000000000d",
  dup: "00000000-0000-4000-8000-00000000000e",
} as const;

const FILES_A: Record<string, Record<string, string>> = {
  // Latest revision #2 has a file under «ТКП»; #1 too.
  "tkp-ok": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "ТКП"),
      file("f1", "d-tkp", REV.ok1),
      file("f2", "d-tkp", REV.ok2),
    ]),
  },
  // Only the older revision has a file.
  "tkp-late": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "ТКП"),
      file("f1", "d-tkp", REV.ok1),
    ]),
  },
  // Bound file outside the «ТКП» folder that exists.
  "tkp-mon": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "Документы ткп"),
      folder("d-other", "Прочее"),
      file("f1", "d-other", REV.mon),
      file("f2", null, REV.mon),
    ]),
  },
  // Nested folder under «ТКП»; id padded with spaces; a legacy tab.
  "tkp-mon-ok": {
    "__tab_files__:tab-legacy": files([
      folder("d-tkp", "ТКП"),
      folder("d-sub", "Версия 1", "d-tkp"),
      file("f1", " d-sub ", ` ${REV.monOk} `),
    ]),
  },
  // No «ТКП» folder: a bound file anywhere counts.
  "tkp-sun": {
    "__tab_files__:tab-files": files([
      folder("d-other", "Прочее"),
      file("f1", "d-other", REV.sun),
    ]),
  },
  // The preferred tab wins a shared id: `d-1` is «Прочее», not «ТКП».
  "tkp-roll": {
    "__tab_files__:tab-legacy": files([
      folder("d-1", "ТКП"),
      file("f1", "d-1", REV.roll),
    ]),
    "__tab_files__:tab-files": files([
      folder("d-1", "Прочее"),
      folder("d-tkp", "ТКП"),
    ]),
  },
  // Invalid entries are dropped; broken JSON is ignored.
  "tkp-two-leads": {
    "__tab_files__:tab-files": files([
      { id: "f0", name: "x.pdf", kind: "file", priceHistoryId: REV.twoLeads },
      {
        id: "f1",
        name: " ",
        kind: "file",
        createdAt: "x",
        priceHistoryId: REV.twoLeads,
      },
      {
        id: "f2",
        name: "x.pdf",
        kind: "doc",
        createdAt: "x",
        priceHistoryId: REV.twoLeads,
      },
      [1, 2],
      "f3",
    ]),
    "__tab_files__:tab-legacy": "[{oops",
  },
  // Parent is a file, not a folder.
  "tkp-no-calc": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "ТКП"),
      file("f0", "d-tkp", null),
      file("f1", "f0", REV.noCalc),
    ]),
  },
  // A folder under «ТКП» bound through the parent of the parent; the file
  // is counted once even with two such files.
  "tkp-bad-calc": {
    "__tab_files__:tab-files": files([
      folder("d-a", "Архив"),
      folder("d-tkp", "Файлы ТКП", "d-a"),
      folder("d-b", "Пакет", "d-tkp"),
      file("f1", "d-b", REV.badCalc),
      file("f2", "d-gone", REV.badCalc),
    ]),
  },
  // The same file id in two tabs: the preferred tab's unbound entry wins.
  "tkp-dup": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "ТКП"),
      file("f1", "d-tkp", null),
    ]),
    "__tab_files__:tab-legacy": files([file("f1", "d-tkp", REV.dup)]),
  },
  // Folders in a cycle: the browser walk never ends; SQL counts no file.
  "tkp-lead-bad": {
    "__tab_files__:tab-files": files([
      folder("d-tkp", "ТКП"),
      folder("d-x", "X", "d-y"),
      folder("d-y", "Y", "d-x"),
      file("f1", "d-x", REV.cycle),
    ]),
  },
};
for (const row of TKP_A.records) Object.assign(row.values, FILES_A[row.id]);

const REVISIONS_A: Revision[] = [
  { id: REV.ok1, recordId: "tkp-ok", revisionNumber: 1 },
  { id: REV.ok2, recordId: "tkp-ok", revisionNumber: 2 },
  { id: REV.lateOld, recordId: "tkp-late", revisionNumber: 1 },
  { id: REV.late, recordId: "tkp-late", revisionNumber: 2 },
  { id: REV.mon, recordId: "tkp-mon", revisionNumber: 1 },
  { id: REV.monOk, recordId: "tkp-mon-ok", revisionNumber: 3 },
  { id: REV.sun, recordId: "tkp-sun", revisionNumber: 1 },
  { id: REV.roll, recordId: "tkp-roll", revisionNumber: 1 },
  { id: REV.twoLeads, recordId: "tkp-two-leads", revisionNumber: 1 },
  { id: REV.noCalc, recordId: "tkp-no-calc", revisionNumber: 1 },
  { id: REV.badCalc, recordId: "tkp-bad-calc", revisionNumber: 4 },
  { id: REV.cycle, recordId: "tkp-lead-bad", revisionNumber: 1 },
  { id: REV.dup, recordId: "tkp-dup", revisionNumber: 1 },
  // Another entity's revision for the same record id is not read.
  {
    id: REV.otherEntity,
    recordId: "tkp-no-lead",
    revisionNumber: 1,
    entityId: "ent-other",
  },
];

function task(
  id: string,
  triggerOptionId: string,
  name: string,
  entityId = "ent-tkp",
  recordId = "tkp-ok",
): Task {
  return { id, entityId, recordId, triggerOptionId, name };
}

const ALL: Rule[] = [
  "gip_execution_duration",
  "calc_deadline",
  "revision_files",
];
const GIP: Rule[] = ["gip_execution_duration", "calc_deadline"];
const PRICE: Rule[] = ["calc_deadline", "revision_files"];
const BASE: Rule[] = ["calc_deadline"];

const TASKS_A: World["tasks"] = [
  // Stage options: the option name decides, the task name is not read.
  { task: task("t-opt-gip", "opt-gip", "Сформировать ТКП"), rules: ALL },
  { task: task("t-opt-gip-csv", "opt-gip, opt-price", "Что-то"), rules: GIP },
  {
    task: task("t-opt-depts", "opt-depts", "Заполнить разбор ТКП ГИПа"),
    rules: BASE,
  },
  { task: task("t-opt-price", " opt-price ", "Задание"), rules: PRICE },
  { task: task("t-opt-doc-price", "opt-doc-price", "Задание"), rules: PRICE },
  // «Цена» on a non-status list: the name fallback still applies.
  {
    task: task("t-opt-stage-price", "opt-stage-price", "Задание"),
    rules: BASE,
  },
  {
    task: task("t-opt-statuses", "opt-statuses-price", "Сформировать ТКП"),
    rules: PRICE,
  },
  // A blank option name falls back to the option id.
  { task: task("t-opt-blank", "opt-blank", "Задание"), rules: BASE },
  // Unknown option ids are read as stage names.
  { task: task("t-raw-gip", "Заполнение ГИП", "Задание"), rules: GIP },
  { task: task("t-raw-price", "цена", "Задание"), rules: PRICE },
  // No stage option: the task name.
  { task: task("t-name-gip", "", "Заполнить разбор ТКП ГИПа"), rules: GIP },
  { task: task("t-name-gip-2", "", "  гип: разбор  "), rules: GIP },
  {
    task: task("t-name-gip-move", "", "Переход на заполнение ГИПа"),
    rules: BASE,
  },
  {
    task: task("t-name-price", "", "Сформировать  ТКП заказчику"),
    rules: PRICE,
  },
  {
    task: task("t-name-price-move", "", "Переход: сформировать ТКП"),
    rules: BASE,
  },
  { task: task("t-name-none", "", ""), rules: BASE },
  // Not «Разбор ТКП».
  {
    task: task("t-lead", "opt-gip", "Сформировать ТКП", "ent-lead", "lead-wed"),
    rules: [],
  },
];

const WORLD_A: World = {
  name: "A",
  entities: [USERS, LEADS, TKP_A],
  tkp: TKP_A,
  revisions: REVISIONS_A,
  tasks: TASKS_A,
};

// Duration field by its group; no lead field, no files tab.
const TKP_B = entity(
  "ent-tkp",
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    field("f-tkp-calc", "Срок расчёта", "datetime"),
    field("f-tkp-days", "", "daysCount", { group: "Срок выполнения ГИПа" }),
  ],
  [
    record("tkp-b1", {
      "f-tkp-calc": "2030-01-01",
      "f-tkp-days": "3",
      __tkp_gip_execution_duration_days__: "",
    }),
    record("tkp-b2", {
      "f-tkp-days": "",
      __tkp_gip_execution_duration_days__: "4",
    }),
    // The field wins over the soft key even without a value.
    record("tkp-b3", { __tkp_gip_execution_duration_days__: "4" }),
  ],
  [tab("tab-records", "Файлы", "records")],
);

const WORLD_B: World = {
  name: "B",
  entities: [USERS, LEADS, TKP_B],
  tkp: TKP_B,
  revisions: [
    { id: REV.ok1, recordId: "tkp-b1", revisionNumber: 7 },
    { id: REV.ok2, recordId: "tkp-b2", revisionNumber: 1 },
  ],
  tasks: [
    // No list fields: only the raw option id is read.
    {
      task: task("t-b-raw", "гип заполн", "", "ent-tkp", "tkp-b1"),
      rules: GIP,
    },
    {
      task: task(
        "t-b-opt",
        "opt-gip",
        "Заполнить разбор ГИП",
        "ent-tkp",
        "tkp-b1",
      ),
      rules: BASE,
    },
  ],
};

// No duration field: the soft key is read.
const TKP_C = entity(
  "ent-tkp",
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    field("f-tkp-duration", "Общий срок выполнения работ", "text"),
  ],
  [
    record("tkp-c1", {
      "f-tkp-duration": "5",
      __tkp_gip_execution_duration_days__: "2,5",
    }),
    record("tkp-c2", {
      "f-tkp-duration": "5",
      __tkp_gip_execution_duration_days__: "0",
    }),
    record("tkp-c3", { "f-tkp-duration": "5" }),
  ],
);

const WORLD_C: World = {
  name: "C",
  entities: [USERS, LEADS, TKP_C],
  tkp: TKP_C,
  revisions: [],
  tasks: [],
};

const ROLE_ADMIN = createAdminRole();
const EMPLOYEE_BASE = createEmployeeRole();
// Sees only the tasks assigned to them.
const ROLE_EMPLOYEE = {
  ...EMPLOYEE_BASE,
  id: "role-employee",
  isSystem: false,
  permissions: { ...EMPLOYEE_BASE.permissions, automationTasksScope: "own" },
};

// ---- reference: the browser hooks with their pure helpers -------------------

function referenceError(
  world: World,
  recordId: string,
  rule: Rule,
): string | null {
  const entity = world.tkp;
  const row = entity.records.find((item) => item.id === recordId);
  if (!row || !isTkpAnalysisEntity(entity)) return null;
  const values = row.values;

  if (rule === "gip_execution_duration") {
    return readTkpGipExecutionDurationDays(values, entity) == null
      ? MSG_DURATION
      : null;
  }

  if (rule === "calc_deadline") {
    const calcField = findTkpCalcDeadlineField(entity);
    if (!calcField) return null;
    const calcDate = extractIsoDate(values[calcField.id] ?? "");
    if (!calcDate) return null;
    const leadField = findTkpLeadRelationField(entity, world.entities);
    const leadEntityId = leadField
      ? getEntityRelationTargetId(leadField)
      : null;
    const leadId = leadField
      ? parseEntityRelationIds(values[leadField.id] ?? "")[0]
      : null;
    if (!leadField || !leadEntityId || !leadId) return null;
    const leadEntity = world.entities.find((item) => item.id === leadEntityId);
    if (!leadEntity) return null;
    const deadlineField = findLeadCustomerDeadlineField(leadEntity);
    if (!deadlineField) return null;
    const leadRow = leadEntity.records.find((item) => item.id === leadId);
    if (!leadRow) return null;
    const maxIso = maxTkpCalcDeadlineIso(
      leadRow.values[deadlineField.id] ?? "",
    );
    if (!maxIso) return null;
    return calcDate > maxIso ? msgDeadline(maxIso) : null;
  }

  const latest = world.revisions
    .filter(
      (item) =>
        item.recordId === recordId &&
        (item.entityId ?? entity.id) === entity.id,
    )
    .sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
  if (!latest) return MSG_NO_REVISION;
  const entries = readTkpDocumentFileEntries({ entity, record: row });
  return listTkpRevisionFiles(entries, latest.id).length === 0
    ? msgNoFiles(latest.revisionNumber)
    : null;
}

// The stage-option branch of the task matchers is a pure browser helper:
// for the GIP task it decides alone, for «Сформировать ТКП» a match is final
// and a miss falls back to the task name (pinned in `rules`).
function checkOptionRules(world: World, item: Task, rules: Rule[]) {
  const optionId = item.triggerOptionId.trim();
  if (!optionId || item.entityId !== world.tkp.id) return;
  assertJsonEqual(
    rules.includes("gip_execution_duration"),
    isTkpGipFillingOptionId(world.tkp, optionId, world.entities),
    `${world.name}: browser GIP option of ${item.id}`,
  );
  if (isTkpCommercialPriceOptionId(world.tkp, optionId, world.entities)) {
    assertJsonEqual(
      rules.includes("revision_files"),
      true,
      `${world.name}: browser price option of ${item.id}`,
    );
  }
}

// ---- database ---------------------------------------------------------------

type Db = Awaited<ReturnType<typeof newPgLite>>;

async function seed(db: Db, world: World) {
  await db.exec(REVISIONS_TABLE);
  for (const item of world.entities) {
    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [
        item.id,
        JSON.stringify({
          id: item.id,
          name: item.name,
          namePlural: item.namePlural,
          fields: item.fields,
          tabs: item.tabs,
        }),
      ],
    );
    for (const row of item.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id)
         VALUES ($1, $2, $3::jsonb, $4::uuid)`,
        [row.id, item.id, JSON.stringify(row.values), row.authUserId ?? null],
      );
    }
  }
  for (const item of world.revisions) {
    await db.query(
      `INSERT INTO public.tkp_price_revisions (id, entity_id, record_id, revision_number)
       VALUES ($1::uuid, $2, $3, $4)`,
      [
        item.id,
        item.entityId ?? world.tkp.id,
        item.recordId,
        item.revisionNumber,
      ],
    );
  }
  for (const { task: item } of world.tasks) {
    await db.query(
      `INSERT INTO public.automation_tasks
         (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_option_id, name)
       VALUES ($1, 'p', 's', 'tpl', $2, $3, $4, $5)`,
      [item.id, item.entityId, item.recordId, item.triggerOptionId, item.name],
    );
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles: [ROLE_ADMIN, ROLE_EMPLOYEE] })],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify({ entries: [] })],
  );
}

const sqlError = (db: Db, recordId: string, rule: Rule) =>
  runJson<string | null>(db, "SELECT public.tkp_validate($1, $2)", [
    recordId,
    rule,
  ]);

const sqlRules = (db: Db, taskId: string) =>
  runJson<Rule[]>(
    db,
    `SELECT to_jsonb(public.tkp_validate_rules(t))
     FROM public.automation_tasks t WHERE t.id = $1`,
    [taskId],
  );

async function sqlFails(db: Db, sql: string, params: unknown[], code: string) {
  try {
    await db.query(sql, params);
  } catch (error) {
    if ((error as { code?: string }).code === code) return;
    throw error;
  }
  throw new Error(`expected ${code}: ${sql}`);
}

// Records whose browser walk does not end (folder cycle): pinned by hand.
const SQL_ONLY: Record<string, Partial<Record<Rule, string | null>>> = {
  "tkp-lead-bad": { revision_files: msgNoFiles(1) },
};

async function checkWorld(world: World) {
  const db = await newPgLite(MIGRATIONS);
  try {
    await seed(db, world);
    await setTestAuthUid(db, UID_ADMIN);

    for (const row of world.tkp.records) {
      for (const rule of RULES) {
        const pinned = SQL_ONLY[row.id];
        const expected =
          pinned && rule in pinned
            ? pinned[rule]!
            : referenceError(world, row.id, rule);
        assertJsonEqual(
          await sqlError(db, row.id, rule),
          expected,
          `${world.name}: ${rule} on ${row.id}`,
        );
      }
    }

    for (const { task: item, rules } of world.tasks) {
      assertJsonEqual(
        await sqlRules(db, item.id),
        rules,
        `${world.name}: rules of ${item.id}`,
      );
      checkOptionRules(world, item, rules);
    }

    // Not a «Разбор ТКП» record, or no record: nothing applies.
    for (const rule of RULES) {
      assertJsonEqual(
        await sqlError(db, "lead-wed", rule),
        null,
        `${world.name}: lead ${rule}`,
      );
      assertJsonEqual(
        await sqlError(db, "tkp-missing", rule),
        null,
        `${world.name}: missing ${rule}`,
      );
    }
    await sqlFails(
      db,
      "SELECT public.tkp_validate('tkp-ok', 'volumes')",
      [],
      "22023",
    );
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

async function main() {
  // The pinned reference itself.
  assertJsonEqual(
    RULES.map((rule) => referenceError(WORLD_A, "tkp-late", rule)),
    [MSG_DURATION, msgDeadline("2026-12-22"), msgNoFiles(2)],
    "reference: tkp-late",
  );
  assertJsonEqual(
    ["tkp-mon", "tkp-sun", "tkp-roll"].map((id) =>
      referenceError(WORLD_A, id, "calc_deadline"),
    ),
    [
      msgDeadline("2026-12-25"),
      msgDeadline("2026-12-25"),
      msgDeadline("2026-02-27"),
    ],
    "reference: business days",
  );
  assertJsonEqual(
    ["tkp-ok", "tkp-mon-ok", "tkp-sun", "tkp-bad-calc"].map((id) =>
      referenceError(WORLD_A, id, "revision_files"),
    ),
    [null, null, null, null],
    "reference: bound files",
  );

  const db = await checkWorld(WORLD_A);
  try {
    const validateTask = (taskId: string) =>
      runJson(db, "SELECT public.tkp_validate_task($1)", [taskId]);

    // tkp-ok passes every rule; the first failing rule is reported.
    assertJsonEqual(
      await validateTask("t-opt-gip"),
      { ok: true, rule: null, error: null },
      "task: all rules pass",
    );
    await db.query(
      "UPDATE public.automation_tasks SET record_id = 'tkp-late' WHERE id IN ('t-opt-gip', 't-opt-price')",
    );
    assertJsonEqual(
      await validateTask("t-opt-gip"),
      { ok: false, rule: "gip_execution_duration", error: MSG_DURATION },
      "task: first failing rule",
    );
    assertJsonEqual(
      await validateTask("t-opt-price"),
      { ok: false, rule: "calc_deadline", error: msgDeadline("2026-12-22") },
      "task: calc deadline before files",
    );

    await sqlFails(
      db,
      "SELECT public.tkp_validate_task('t-gone')",
      [],
      "P0002",
    );
    // Unassigned tasks are not in an employee's queue.
    await setTestAuthUid(db, UID_EMPLOYEE);
    await sqlFails(
      db,
      "SELECT public.tkp_validate_task('t-opt-gip')",
      [],
      "P0002",
    );
    await setTestAuthUid(db, null);
    await sqlFails(
      db,
      "SELECT public.tkp_validate_task('t-opt-gip')",
      [],
      "P0002",
    );
  } finally {
    await db.close();
  }

  for (const world of [WORLD_B, WORLD_C]) {
    await (await checkWorld(world)).close();
  }

  console.log("tkp-validate.sql.test: ok");
}

await main();
