/**
 * C-14 part 2 parity: `automation_tasks_page` (SQL) against the client
 * pipeline of the task table — `filterAutomationTasksForRole`, silent kinds,
 * `taskRecordTitle`, `resolveTaskAssigneeName`, `resolveTaskLeadManagerName`,
 * filter options, effective filters, search and pagination of TaskTableView.
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  filterAutomationTasksForRole,
  type EntityAccess,
  type Role,
} from "@/entities/access";
import {
  isAutomationSilentTaskKind,
  type AutomationTask,
} from "@/entities/automation";
import { loadAutomationFunctions } from "@/entities/automation/__sql_tests__/automation-sql";
import {
  loadMigration,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  getEntityValueContext,
  isEntityNameField,
  resolveRelationRecordLabel,
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import {
  resolveTaskAssigneeName,
  resolveTaskLeadManagerName,
} from "./task-people";

const KERNEL_MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221140000_automation_tasks_queue_visibility.sql",
] as const;

const PAGE_MIGRATIONS = [
  "20261222190003_automation_tasks_page.sql",
  "20261223100003_automation_tasks_page_speed.sql",
] as const;

// ---- world -----------------------------------------------------------------

const AUTH = {
  viewer: "11111111-1111-4111-8111-111111111111",
  anna: "22222222-2222-4222-8222-222222222222",
} as const;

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
    ...extra,
  } as EntityField;
}

const relation = (id: string, name: string, target: string) =>
  field(id, name, "relation", { relationEntityId: target });

function record(
  id: string,
  values: Record<string, string>,
  authUserId: string | null = null,
): EntityRecord {
  return {
    id,
    values,
    authUserId,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  } as EntityRecord;
}

function entity(
  id: string,
  name: string,
  namePlural: string,
  fields: EntityField[],
  records: EntityRecord[],
  extra: Partial<Entity> = {},
): Entity {
  return {
    id,
    name,
    namePlural,
    parentEntityId: null,
    fields,
    records,
    ...extra,
  } as Entity;
}

const ENT_LEAD = "ent-lead";
const ENT_TKP = "ent-tkp";
const ENT_DEAL = "ent-deal";
const ENT_REQ = "ent-req";

const LEADS = entity(
  ENT_LEAD,
  "Лид",
  "Лиды",
  [
    field("f-lead-name", "Название", "text", { locked: true }),
    relation("f-lead-resp", "Ответственный", SYSTEM_USERS_ENTITY_ID),
    relation("f-lead-mgr", "Менеджер лида", SYSTEM_USERS_ENTITY_ID),
  ],
  [
    record("lead-1", {
      "f-lead-name": "Стройка",
      "f-lead-resp": "u-boris",
      "f-lead-mgr": "u-anna",
    }),
    // The best manager field is empty: no fallback to «Ответственный».
    record("lead-2", { "f-lead-name": "Ремонт", "f-lead-resp": "u-boris" }),
    record("lead-3", { "f-lead-name": "", "f-lead-mgr": '["u-boris"]' }),
  ],
);

// Owned sub-entity of «Лиды»: the parent link is the first relation to it.
const TKP = entity(
  ENT_TKP,
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    relation("f-tkp-deal", "Сделка", ENT_DEAL),
    // Not the parent link (belonging), but a «Лид» relation for the fallback.
    field("f-tkp-origin", "Исходный лид", "belonging", {
      relationEntityId: ENT_LEAD,
    }),
    relation("f-tkp-lead", "Лид", ENT_LEAD),
  ],
  [
    record("tkp-1", { "f-tkp-name": "ТКП 1", "f-tkp-lead": "lead-1" }),
    // Parent found without a manager: no fallback to «Исходный лид».
    record("tkp-2", {
      "f-tkp-name": "ТКП 2",
      "f-tkp-origin": "lead-1",
      "f-tkp-lead": "lead-2",
    }),
    record("tkp-3", { "f-tkp-name": "ТКП 3", "f-tkp-deal": "deal-1" }),
  ],
  { parentEntityId: ENT_LEAD },
);

const DEALS = entity(
  ENT_DEAL,
  "Сделка",
  "Сделки",
  [
    field("f-deal-name", "Название", "text", { locked: true }),
    // Scores as «менеджер лида» but does not target Users.
    relation("f-deal-legacy", "Менеджер лида (архив)", ENT_LEAD),
    relation("f-deal-mgr", "Менеджер", SYSTEM_USERS_ENTITY_ID),
    relation("f-deal-lead", "Лид", ENT_LEAD),
  ],
  [
    record("deal-1", {
      "f-deal-name": "Сделка А",
      "f-deal-legacy": "lead-2",
      "f-deal-mgr": "u-boris",
      "f-deal-lead": "lead-1",
    }),
    record("deal-2", { "f-deal-name": "Сделка Б", "f-deal-lead": "lead-1" }),
    record("deal-3", { "f-deal-name": "record-x1" }),
    record("deal-4", { "f-deal-name": "deal-4" }),
    record("deal-5", { "f-deal-name": "record-missing" }),
    record("deal-6", { "f-deal-name": '["deal-1","deal-2"]' }),
    record("deal-7", {
      "f-deal-name": "  Сделка В  ",
      "f-deal-lead": "lead-3",
    }),
    record("deal-8", { "f-deal-name": "record-x1, record-x2" }),
    record("record-x1", { "f-deal-name": "Сделка Г" }),
    record("record-x2", { "f-deal-name": "Сделка Д" }),
  ],
);

const REQUESTS = entity(
  ENT_REQ,
  "Заявка",
  "",
  [
    // The name field is not the first one.
    field("f-req-num", "Номер", "text"),
    field("f-req-name", "Название", "text", { locked: true }),
    relation("f-req-resp", "Ответственный", SYSTEM_USERS_ENTITY_ID),
  ],
  [
    record("req-1", {
      "f-req-name": "",
      "f-req-num": "15",
      "f-req-resp": "u-boris",
    }),
    record("req-2", { "f-req-name": "  ", "f-req-num": "" }),
    // A raw name with a template token is shown as is.
    record("req-3", { "f-req-name": "Счёт {{f-req-num}}", "f-req-num": "7" }),
  ],
  { nameTemplate: "Заявка №{{f-req-num}}" },
);

function usersEntity(viewerRoleId: string): Entity {
  return entity(
    SYSTEM_USERS_ENTITY_ID,
    "Пользователь",
    "Пользователи",
    [
      field("f-user-name", "Имя", "text", { locked: true }),
      field(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    ],
    [
      record(
        "u-viewer",
        {
          "f-user-name": "Зритель",
          [SYSTEM_USERS_FIELD_ROLE_ID]: viewerRoleId,
        },
        AUTH.viewer,
      ),
      record("u-anna", { "f-user-name": "Анна Петрова" }, AUTH.anna),
      record("u-boris", { "f-user-name": "Борис" }),
      record("u-blank", { "f-user-name": "" }),
    ],
  );
}

// ---- roles -------------------------------------------------------------------

function access(entityId: string): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: true,
    scope: "all",
    fields: "*",
    tabs: "*",
  };
}

const EMPLOYEE = createEmployeeRole();

const ROLES: Role[] = [
  createAdminRole(),
  {
    ...EMPLOYEE,
    id: "role-own",
    name: "role-own",
    isSystem: false,
    permissions: {
      ...EMPLOYEE.permissions,
      canAccessAutomationTasks: true,
      automationTasksScope: "own",
      entities: [
        ENT_LEAD,
        ENT_TKP,
        ENT_DEAL,
        ENT_REQ,
        SYSTEM_USERS_ENTITY_ID,
      ].map((id) => access(id)),
    } as Role["permissions"],
  },
];

// ---- tasks -------------------------------------------------------------------

type Seed = [
  id: string,
  entityId: string,
  recordId: string,
  assigneeUserId: string | null,
  status: AutomationTask["status"],
  kind: AutomationTask["config"]["kind"],
  name: string,
  description: string,
  stepOrder: number,
  minute: number,
];

const SEEDS: Seed[] = [
  [
    "t01",
    ENT_DEAL,
    "deal-1",
    "u-anna",
    "pending",
    "single",
    "Позвонить клиенту",
    "",
    1,
    1,
  ],
  [
    "t02",
    ENT_DEAL,
    "deal-2",
    "u-boris",
    "returned",
    "decision",
    "Согласовать договор",
    "Проверить сумму",
    2,
    2,
  ],
  [
    "t03",
    ENT_TKP,
    "tkp-1",
    null,
    "pending",
    "single",
    "Разобрать ТКП",
    "",
    1,
    3,
  ],
  [
    "t04",
    ENT_TKP,
    "tkp-2",
    "u-viewer",
    "pending",
    "single",
    "Ответить",
    "Анна просила",
    3,
    4,
  ],
  [
    "t05",
    ENT_LEAD,
    "lead-1",
    "u-anna",
    "completed",
    "single",
    "Квалификация",
    "",
    1,
    5,
  ],
  [
    "t06",
    ENT_LEAD,
    "lead-2",
    "",
    "returned",
    "single",
    "Первый контакт",
    "",
    1,
    6,
  ],
  [
    "t07",
    ENT_DEAL,
    "deal-3",
    "u-ghost",
    "pending",
    "single",
    "Проверка",
    "",
    1,
    7,
  ],
  [
    "t08",
    ENT_DEAL,
    "deal-4",
    AUTH.viewer,
    "pending",
    "single",
    "Мой по auth",
    "",
    4,
    8,
  ],
  [
    "t09",
    ENT_REQ,
    "req-1",
    "u-blank",
    "cancelled",
    "single",
    "Заявка",
    "",
    1,
    9,
  ],
  [
    "t10",
    ENT_REQ,
    "req-2",
    "u-anna",
    "pending",
    "single",
    "Оформить",
    "",
    2,
    10,
  ],
  [
    "t11",
    ENT_DEAL,
    "deal-5",
    "u-boris",
    "pending",
    "autofill",
    "Скрытая",
    "",
    1,
    11,
  ],
  [
    "t12",
    ENT_DEAL,
    "deal-1",
    "u-viewer",
    "pending",
    "actions",
    "Скрытая 2",
    "",
    1,
    12,
  ],
  [
    "t13",
    ENT_LEAD,
    "lead-3",
    "u-boris",
    "returned",
    "single",
    "Повтор",
    "",
    1,
    13,
  ],
  [
    "t14",
    ENT_TKP,
    "tkp-3",
    "u-anna",
    "completed",
    "single",
    "Закрыть",
    "",
    1,
    14,
  ],
  [
    "t15",
    ENT_DEAL,
    "deal-1",
    "u-boris",
    "pending",
    "single",
    "Второй звонок",
    "",
    1,
    1,
  ],
  [
    "t16",
    ENT_DEAL,
    "deal-5",
    "u-viewer",
    "pending",
    "single",
    "Без имени",
    "",
    1,
    16,
  ],
  [
    "t17",
    ENT_DEAL,
    "deal-6",
    "u-anna",
    "returned",
    "single",
    "Две сделки",
    "",
    1,
    17,
  ],
  [
    "t18",
    ENT_DEAL,
    "deal-7",
    AUTH.anna,
    "pending",
    "single",
    "Через лид",
    "",
    5,
    18,
  ],
  // Assignee is a record of another entity: no user name.
  [
    "t19",
    ENT_DEAL,
    "deal-2",
    "deal-1",
    "pending",
    "single",
    "Чужой id",
    "",
    1,
    19,
  ],
  ["t20", ENT_REQ, "req-3", "u-boris", "pending", "single", "Счёт", "", 1, 20],
  [
    "t21",
    ENT_DEAL,
    "deal-8",
    "u-anna",
    "returned",
    "single",
    "Две записи",
    "",
    1,
    21,
  ],
];

function minuteIso(minute: number) {
  return new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
}

const TASKS: AutomationTask[] = SEEDS.map(
  ([
    id,
    entityId,
    recordId,
    assigneeUserId,
    status,
    kind,
    name,
    description,
    stepOrder,
    minute,
  ]) =>
    ({
      id,
      entityId,
      recordId,
      assigneeUserId,
      status,
      name,
      description,
      stepOrder,
      config: { kind },
      createdAt: minuteIso(minute),
    }) as AutomationTask,
);

// ---- client reference ----------------------------------------------------------

const STATUS_LABELS: Record<AutomationTask["status"], string> = {
  pending: "Ожидает",
  returned: "На доработке",
  completed: "Завершена",
  cancelled: "Отменена",
};

/** TaskTableView `taskRecordTitle` (records are local here). */
function taskRecordTitle(entities: Entity[], task: AutomationTask) {
  const item = entities.find((entry) => entry.id === task.entityId);
  if (!item) return null;
  const row = item.records.find((entry) => entry.id === task.recordId);
  const nameField = item.fields.find((entry) => isEntityNameField(entry));
  const raw = nameField ? (row?.values[nameField.id] ?? "").trim() : "";
  if (raw && raw !== task.recordId && !raw.startsWith("record-")) return raw;
  if (raw && raw !== task.recordId && raw.startsWith("record-")) {
    const resolved = resolveRelationRecordLabel(item, raw)?.trim() ?? "";
    if (
      resolved &&
      resolved !== "Без названия" &&
      !resolved.startsWith("record-")
    ) {
      return resolved;
    }
  }
  const fromRelation = resolveRelationRecordLabel(item, task.recordId);
  if (
    fromRelation &&
    fromRelation !== "Без названия" &&
    fromRelation !== task.recordId &&
    !fromRelation.startsWith("record-")
  ) {
    return fromRelation;
  }
  return raw ? "Без названия" : null;
}

type Query = {
  status?:
    "active" | "pending" | "returned" | "completed" | "cancelled" | "all";
  entityId?: string;
  recordId?: string;
  assigneeId?: string;
  search?: string;
  limit?: number;
  offset?: number;
};

type Option = { id: string; label: string };

type Page = {
  items: Array<{
    id: string;
    recordTitle: string | null;
    assigneeName: string | null;
    leadManager: string | null;
  }>;
  total: number;
  facets: {
    entities: Option[];
    records: Option[];
    assignees: Option[];
    hasNoAssignee: boolean;
  };
};

type Meta = { recordTitle: string | null; leadManager: string | null };

const byId = (a: Option, b: Option) => a.id.localeCompare(b.id);

/** TaskTableView: scope → options → effective filters → search → page. */
function expectedPage(
  scopedAll: AutomationTask[],
  meta: Map<string, Meta>,
  entities: Entity[],
  query: Query,
): Page {
  const status = query.status ?? "active";
  const scoped = scopedAll
    .filter((task) =>
      status === "active"
        ? task.status === "pending" || task.status === "returned"
        : status === "all" || task.status === status,
    )
    .sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    );
  const entityFilter = query.entityId ?? "";
  const recordFilter = query.recordId ?? "";
  const assigneeFilter = query.assigneeId ?? "";

  const entityIds = new Set(scoped.map((task) => task.entityId));
  const entityOptions = entities
    .filter((item) => entityIds.has(item.id))
    .map((item) => ({
      id: item.id,
      label: item.namePlural?.trim() || item.name,
    }));

  const records = new Map<string, string>();
  for (const task of scoped) {
    if (entityFilter && task.entityId !== entityFilter) continue;
    if (records.has(task.recordId)) continue;
    records.set(
      task.recordId,
      meta.get(task.id)?.recordTitle ?? "Без названия",
    );
  }
  const recordOptions = [...records].map(([id, label]) => ({ id, label }));

  const assignees = new Map<string, string>();
  let hasNone = false;
  for (const task of scoped) {
    if (!task.assigneeUserId) {
      hasNone = true;
      continue;
    }
    if (assignees.has(task.assigneeUserId)) continue;
    assignees.set(
      task.assigneeUserId,
      resolveTaskAssigneeName(entities, task) ?? "Без имени",
    );
  }
  const assigneeOptions = [...assignees].map(([id, label]) => ({ id, label }));

  const effEntity = entityOptions.some((item) => item.id === entityFilter)
    ? entityFilter
    : "";
  const effRecord = recordOptions.some((item) => item.id === recordFilter)
    ? recordFilter
    : "";
  const effAssignee =
    assigneeFilter === "__none__"
      ? hasNone
        ? "__none__"
        : ""
      : assigneeOptions.some((item) => item.id === assigneeFilter)
        ? assigneeFilter
        : "";

  const needle = (query.search ?? "").trim().toLocaleLowerCase("ru");
  const filtered = scoped.filter((task) => {
    if (effEntity && task.entityId !== effEntity) return false;
    if (effRecord && task.recordId !== effRecord) return false;
    if (effAssignee === "__none__") {
      if (task.assigneeUserId) return false;
    } else if (effAssignee && task.assigneeUserId !== effAssignee) {
      return false;
    }
    if (!needle) return true;
    const info = meta.get(task.id);
    const haystack = [
      task.name,
      task.description,
      entities.find((item) => item.id === task.entityId)?.name ?? "",
      info?.recordTitle ?? "",
      resolveTaskAssigneeName(entities, task) ?? "",
      info?.leadManager ?? "",
      STATUS_LABELS[task.status],
      String(task.stepOrder),
    ]
      .join(" ")
      .toLocaleLowerCase("ru");
    return haystack.includes(needle);
  });

  const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
  const offset = Math.max(query.offset ?? 0, 0);
  return {
    items: filtered.slice(offset, offset + limit).map((task) => ({
      id: task.id,
      recordTitle: meta.get(task.id)?.recordTitle ?? null,
      assigneeName: resolveTaskAssigneeName(entities, task),
      leadManager: meta.get(task.id)?.leadManager ?? null,
    })),
    total: filtered.length,
    facets: {
      entities: entityOptions.sort(byId),
      records: recordOptions.sort(byId),
      assignees: assigneeOptions.sort(byId),
      hasNoAssignee: hasNone,
    },
  };
}

// ---- runners -----------------------------------------------------------------

type Db = Awaited<ReturnType<typeof newPgLite>>;

async function newDb(): Promise<Db> {
  const db = await newPgLite(KERNEL_MIGRATIONS);
  await loadAutomationFunctions(db, [
    [
      "automation_field_display_name_lower",
      "20261221130000_automation_resolve_assignees_parity.sql",
    ],
  ]);
  for (const fileName of PAGE_MIGRATIONS) {
    await db.exec(loadMigration(fileName));
  }
  return db;
}

async function seed(
  db: Db,
  entities: readonly Entity[],
  tasks: readonly Seed[],
) {
  let offset = 0;
  for (const item of entities) {
    const { records, ...definition } = item;
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        item.id,
        JSON.stringify(definition),
        new Date(Date.UTC(2026, 0, 1, 0, 0, offset++)).toISOString(),
      ],
    );
    for (const row of records) {
      await db.query(
        "INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id) VALUES ($1, $2, $3::jsonb, $4::uuid)",
        [row.id, item.id, JSON.stringify(row.values), row.authUserId ?? null],
      );
    }
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles: ROLES })],
  );
  for (const [
    id,
    entityId,
    recordId,
    assignee,
    status,
    kind,
    name,
    description,
    step,
    minute,
  ] of tasks) {
    await db.query(
      `INSERT INTO public.automation_tasks
         (id, process_id, scenario_id, template_id, entity_id, record_id,
          assignee_user_id, status, config, name, description, step_order, created_at)
       VALUES ($1, 'p', 's', 'tpl', $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::timestamptz)`,
      [
        id,
        entityId,
        recordId,
        assignee,
        status,
        JSON.stringify({ kind }),
        name,
        description,
        step,
        minuteIso(minute),
      ],
    );
  }
}

type SqlPage = Omit<Page, "items"> & {
  items: Array<Omit<Page["items"][number], "id"> & { task: { id: string } }>;
};

async function sqlPage(db: Db, query: Query): Promise<Page> {
  const page = await runJson<SqlPage>(
    db,
    "SELECT public.automation_tasks_page($1::jsonb)",
    [JSON.stringify(query)],
  );
  return {
    items: page.items.map(
      ({ task, recordTitle, assigneeName, leadManager }) => ({
        id: task.id,
        recordTitle,
        assigneeName,
        leadManager,
      }),
    ),
    total: page.total,
    facets: {
      entities: [...page.facets.entities].sort(byId),
      records: [...page.facets.records].sort(byId),
      assignees: [...page.facets.assignees].sort(byId),
      hasNoAssignee: page.facets.hasNoAssignee,
    },
  };
}

function queries(): Query[] {
  const list: Query[] = [{}];
  const searches = [
    "",
    "анна",
    "  ОЖИДАЕТ ",
    "сделка",
    "заявка №15",
    "2",
    "zzz",
  ];
  for (const status of [
    "pending",
    "returned",
    "completed",
    "cancelled",
  ] as const) {
    for (const search of searches) list.push({ status, search });
  }
  for (const status of ["active", "all"] as const) {
    for (const entityId of [undefined, ENT_DEAL, ENT_REQ, "ent-unknown"]) {
      for (const recordId of [undefined, "deal-1", "lead-2"]) {
        for (const assigneeId of [
          undefined,
          "__none__",
          "u-anna",
          "u-ghost",
          "u-unknown",
        ]) {
          for (const search of searches) {
            list.push({ status, entityId, recordId, assigneeId, search });
          }
        }
      }
    }
  }
  for (const offset of [0, 3, 6, 9, 15]) {
    list.push({ status: "all", limit: 3, offset });
  }
  list.push(
    { status: "all", limit: 0 },
    { status: "all", limit: 9999, offset: -5 },
  );
  return list;
}

async function main() {
  const failures: string[] = [];
  const fail = (label: string, expected: unknown, actual: unknown) => {
    const e = JSON.stringify(expected);
    const a = JSON.stringify(actual);
    if (e !== a) failures.push(`${label}\n  expected ${e}\n  actual   ${a}`);
  };

  for (const roleItem of ROLES) {
    const entities = [usersEntity(roleItem.id), LEADS, TKP, DEALS, REQUESTS];
    const db = await newDb();
    try {
      await seed(db, entities, SEEDS);
      await setTestAuthUid(db, AUTH.viewer);

      // Labels of every record against the client resolvers.
      for (const item of entities) {
        for (const row of item.records) {
          const task = {
            entityId: item.id,
            recordId: row.id,
          } as AutomationTask;
          const [title, manager] = await runJson<
            [string | null, string | null]
          >(
            db,
            `SELECT jsonb_build_array(
               public.automation_task_record_title($1, $2),
               public.automation_task_lead_manager($1, $2))`,
            [item.id, row.id],
          );
          fail(
            `${roleItem.id} title ${row.id}`,
            taskRecordTitle(entities, task),
            title,
          );
          fail(
            `${roleItem.id} lead manager ${row.id}`,
            await resolveTaskLeadManagerName(entities, item, row),
            manager,
          );
        }
      }

      const scoped = (
        await filterAutomationTasksForRole(roleItem, TASKS, {
          authUserId: AUTH.viewer,
          userRecordId: "u-viewer",
          entities,
          valueContext: getEntityValueContext(entities, "u-viewer"),
        })
      ).filter((task) => !isAutomationSilentTaskKind(task.config.kind));
      const meta = new Map<string, Meta>();
      for (const task of scoped) {
        const item = entities.find((entry) => entry.id === task.entityId);
        const row = item?.records.find((entry) => entry.id === task.recordId);
        meta.set(task.id, {
          recordTitle: taskRecordTitle(entities, task),
          leadManager: await resolveTaskLeadManagerName(entities, item, row),
        });
      }

      for (const query of queries()) {
        fail(
          `${roleItem.id} page ${JSON.stringify(query)}`,
          expectedPage(scoped, meta, entities, query),
          await sqlPage(db, query),
        );
      }
    } finally {
      await db.close();
    }
  }

  // Signed out: an empty page.
  {
    const db = await newDb();
    try {
      await seed(
        db,
        [usersEntity("role-system-admin"), LEADS, TKP, DEALS, REQUESTS],
        SEEDS,
      );
      await setTestAuthUid(db, null);
      const page = await sqlPage(db, { status: "all" });
      fail(
        "signed out",
        { total: 0, items: 0 },
        { total: page.total, items: page.items.length },
      );
    } finally {
      await db.close();
    }
  }

  // More tasks than the old client window of 500: totals and pages stay exact.
  {
    const many: Seed[] = Array.from({ length: 620 }, (_, index) => [
      `m${String(index).padStart(3, "0")}`,
      ENT_DEAL,
      "deal-1",
      "u-anna",
      "pending",
      "single",
      `Задача ${index}`,
      "",
      1,
      index % 50,
    ]);
    const db = await newDb();
    try {
      await seed(
        db,
        [usersEntity("role-system-admin"), LEADS, TKP, DEALS, REQUESTS],
        many,
      );
      await setTestAuthUid(db, AUTH.viewer);
      const ordered = [...many]
        .sort((a, b) => b[9] - a[9] || a[0].localeCompare(b[0]))
        .map((seedItem) => seedItem[0]);
      const first = await sqlPage(db, { limit: 9999 });
      fail("many: total", 620, first.total);
      fail(
        "many: first 500",
        ordered.slice(0, 500),
        first.items.map((item) => item.id),
      );
      const last = await sqlPage(db, { limit: 10, offset: 615 });
      fail(
        "many: tail",
        ordered.slice(615),
        last.items.map((item) => item.id),
      );
      const found = await sqlPage(db, { search: "задача 61", limit: 500 });
      fail("many: search total", 11, found.total);
    } finally {
      await db.close();
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `tasks page parity: ${failures.length} difference(s)\n${failures.slice(0, 20).join("\n")}`,
    );
  }
  console.log("tasks-page.sql.test: ok");
}

await main();
