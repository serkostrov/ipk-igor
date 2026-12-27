/**
 * C-14 part 1 parity: `automation_task_in_viewer_queue` (SQL) against
 * `filterAutomationTasksForRole` (TS, inbox / task table) for every role × task
 * of one world, plus `automation_tasks_inbox_count` against the menu counter
 * rule of AutomationTasksHost.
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
  newPgLite,
  runJson,
  setTestAuthUid,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  getEntityValueContext,
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";

const MIGRATIONS = [
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140000_automation_tasks_queue_visibility.sql",
] as const;

// ---- world -----------------------------------------------------------------

const AUTH = {
  viewer: "11111111-1111-4111-8111-111111111111",
  member: "22222222-2222-4222-8222-222222222222",
  other: "33333333-3333-4333-8333-333333333333",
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

const ENT_DEPT = "ent-dept";
const ENT_LEGAL = "ent-legal";
const ENT_DEAL = "ent-deal";

const DEPARTMENTS = entity(
  ENT_DEPT,
  "Отдел",
  "Отделы",
  [
    field("f-dept-name", "Название", "text", { locked: true }),
    relation("f-dept-head", "Руководитель", SYSTEM_USERS_ENTITY_ID),
  ],
  [
    record("d-1", { "f-dept-name": "ПТО", "f-dept-head": "u-viewer" }),
    record("d-2", { "f-dept-name": "АР" }),
  ],
);

const LEGAL = entity(
  ENT_LEGAL,
  "Юрлицо",
  "Юрлица",
  [field("f-legal-name", "Название", "text", { locked: true })],
  [
    record("l-1", { "f-legal-name": "ЦИПК" }),
    record("l-2", { "f-legal-name": "Другое" }),
  ],
);

const DEALS = entity(
  ENT_DEAL,
  "Сделка",
  "Сделки",
  [
    field("f-deal-name", "Название", "text", { locked: true }),
    field("f-deal-status", "Статус", "text"),
    relation("f-deal-dept", "Отдел", ENT_DEPT),
    relation("f-deal-legal", "Юрлицо", ENT_LEGAL),
  ],
  [
    record("deal-1", {
      "f-deal-name": "Сделка ПТО",
      "f-deal-status": "new",
      "f-deal-dept": "d-1",
      "f-deal-legal": "l-1",
    }),
    record("deal-2", {
      "f-deal-name": "Сделка АР",
      "f-deal-status": "won",
      "f-deal-dept": "d-2",
      "f-deal-legal": "l-2",
    }),
  ],
);

function usersEntity(viewerRoleId: string): Entity {
  return entity(
    SYSTEM_USERS_ENTITY_ID,
    "Пользователь",
    "Пользователи",
    [
      field("f-user-name", "Имя", "text", { locked: true }),
      field(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
      relation("f-user-dept", "Отдел", ENT_DEPT),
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
      record(
        "u-member",
        { "f-user-name": "Коллега", "f-user-dept": "d-1" },
        AUTH.member,
      ),
      record(
        "u-other",
        { "f-user-name": "Чужой", "f-user-dept": "d-2" },
        AUTH.other,
      ),
    ],
  );
}

// ---- roles -------------------------------------------------------------------

function access(
  entityId: string,
  partial: Partial<EntityAccess> = {},
): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: true,
    scope: "all",
    fields: "*",
    tabs: "*",
    ...partial,
  };
}

const EMPLOYEE = createEmployeeRole();

function role(
  id: string,
  permissions: Partial<Role["permissions"]> & Record<string, unknown> = {},
): Role {
  return {
    ...EMPLOYEE,
    id,
    name: id,
    isSystem: false,
    permissions: {
      ...EMPLOYEE.permissions,
      canAccessAutomationTasks: true,
      entities: [
        access(ENT_DEAL),
        access(ENT_DEPT),
        access(ENT_LEGAL),
        access(SYSTEM_USERS_ENTITY_ID),
      ],
      ...permissions,
    } as Role["permissions"],
  };
}

const ROLES: Role[] = [
  createAdminRole(),
  role("role-no-access", { canAccessAutomationTasks: false }),
  role("role-all", { automationTasksScope: "all" }),
  role("role-own", { automationTasksScope: "own" }),
  role("role-department", { automationTasksScope: "department" }),
  role("role-department-deal-scope", {
    automationTasksScope: "department",
    entities: [
      access(ENT_DEAL, { scope: "department" }),
      access(ENT_DEPT),
      access(ENT_LEGAL),
      access(SYSTEM_USERS_ENTITY_ID),
    ],
  }),
  role("role-filter", {
    automationTasksScope: "filter",
    automationTasksScopeEntityId: ENT_DEAL,
    automationTasksScopeFilter: [
      {
        id: "c-1",
        fieldId: "f-deal-status",
        operator: "contains",
        value: "new",
      },
    ],
  }),
  role("role-filter-empty", {
    automationTasksScope: "filter",
    automationTasksScopeEntityId: ENT_DEAL,
    automationTasksScopeFilter: [],
  }),
  role("role-legal", { automationTasksScope: "all", legalEntityIds: ["l-1"] }),
  role("role-no-deal-read", {
    automationTasksScope: "all",
    entities: [
      access(ENT_DEAL, { read: false }),
      access(ENT_DEPT),
      access(ENT_LEGAL),
      access(SYSTEM_USERS_ENTITY_ID),
    ],
  }),
];

// ---- tasks -------------------------------------------------------------------

type Task = {
  id: string;
  assigneeUserId: string | null;
  entityId: string;
  recordId: string;
  status: "pending" | "returned" | "completed" | "cancelled";
  kind: "single" | "decision" | "autofill" | "actions";
};

const TASKS: Task[] = [
  {
    id: "t-own-record",
    assigneeUserId: "u-viewer",
    entityId: ENT_DEAL,
    recordId: "deal-2",
    status: "pending",
    kind: "single",
  },
  {
    id: "t-own-auth",
    assigneeUserId: AUTH.viewer,
    entityId: ENT_DEAL,
    recordId: "deal-2",
    status: "returned",
    kind: "decision",
  },
  {
    id: "t-member-deal-2",
    assigneeUserId: "u-member",
    entityId: ENT_DEAL,
    recordId: "deal-2",
    status: "pending",
    kind: "single",
  },
  {
    id: "t-other-deal-1",
    assigneeUserId: "u-other",
    entityId: ENT_DEAL,
    recordId: "deal-1",
    status: "pending",
    kind: "single",
  },
  {
    id: "t-other-deal-2",
    assigneeUserId: "u-other",
    entityId: ENT_DEAL,
    recordId: "deal-2",
    status: "completed",
    kind: "single",
  },
  {
    id: "t-nobody-deal-1",
    assigneeUserId: null,
    entityId: ENT_DEAL,
    recordId: "deal-1",
    status: "pending",
    kind: "single",
  },
  {
    id: "t-own-silent",
    assigneeUserId: "u-viewer",
    entityId: ENT_DEAL,
    recordId: "deal-1",
    status: "pending",
    kind: "autofill",
  },
  {
    id: "t-own-done",
    assigneeUserId: "u-viewer",
    entityId: ENT_DEAL,
    recordId: "deal-1",
    status: "completed",
    kind: "single",
  },
];

/**
 * Only the SQL side: the TS reference would fetch these through the network
 * (record not in the store / assignee given by auth id).
 */
const SQL_ONLY_TASKS: Array<Task & { expected: Record<string, boolean> }> = [
  {
    id: "t-missing-record",
    assigneeUserId: "u-other",
    entityId: ENT_DEAL,
    recordId: "deal-missing",
    status: "pending",
    kind: "single",
    expected: { "role-system-admin": false, "role-all": false },
  },
  {
    id: "t-member-by-auth",
    assigneeUserId: AUTH.member,
    entityId: ENT_DEAL,
    recordId: "deal-2",
    status: "pending",
    kind: "single",
    expected: { "role-department": true, "role-department-deal-scope": false },
  },
];

// ---- runners -----------------------------------------------------------------

type Db = Awaited<ReturnType<typeof newPgLite>>;

async function seed(db: Db, entities: readonly Entity[], roles: Role[]) {
  let offset = 0;
  for (const item of entities) {
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        item.id,
        JSON.stringify({
          id: item.id,
          name: item.name,
          namePlural: item.namePlural,
          parentEntityId: null,
          fields: item.fields,
        }),
        new Date(Date.UTC(2026, 0, 1, 0, 0, offset++)).toISOString(),
      ],
    );
    for (const row of item.records) {
      await db.query(
        "INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id) VALUES ($1, $2, $3::jsonb, $4::uuid)",
        [row.id, item.id, JSON.stringify(row.values), row.authUserId ?? null],
      );
    }
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles })],
  );
  for (const task of [...TASKS, ...SQL_ONLY_TASKS]) {
    await db.query(
      `INSERT INTO public.automation_tasks
         (id, process_id, scenario_id, template_id, entity_id, record_id, assignee_user_id, status, config)
       VALUES ($1, 'p', 's', 'tpl', $2, $3, $4, $5, $6::jsonb)`,
      [
        task.id,
        task.entityId,
        task.recordId,
        task.assigneeUserId,
        task.status,
        JSON.stringify({ kind: task.kind }),
      ],
    );
  }
}

async function sqlQueue(db: Db, taskIds: string[]): Promise<string[]> {
  return runJson<string[]>(
    db,
    `SELECT coalesce(jsonb_agg(t.id ORDER BY t.id), '[]'::jsonb)
     FROM public.automation_tasks t
     WHERE t.id = ANY($1::text[])
       AND public.automation_task_in_viewer_queue(public.er_viewer_context(), t)`,
    [taskIds],
  );
}

async function tsQueue(roleItem: Role, entities: Entity[]): Promise<string[]> {
  const visible = await filterAutomationTasksForRole(roleItem, TASKS, {
    authUserId: AUTH.viewer,
    userRecordId: "u-viewer",
    entities,
    valueContext: getEntityValueContext(entities, "u-viewer"),
  });
  return visible.map((task) => task.id).sort();
}

/** AutomationTasksHost counter: interactive pending / returned, assigned to me. */
function expectedInboxCount(): number {
  const mine = new Set([AUTH.viewer, "u-viewer"]);
  return [...TASKS, ...SQL_ONLY_TASKS].filter(
    (task) =>
      (task.status === "pending" || task.status === "returned") &&
      task.kind !== "autofill" &&
      task.kind !== "actions" &&
      task.assigneeUserId != null &&
      mine.has(task.assigneeUserId),
  ).length;
}

async function main() {
  const failures: string[] = [];
  for (const roleItem of ROLES) {
    const entities = [usersEntity(roleItem.id), DEPARTMENTS, LEGAL, DEALS];
    const db = await newPgLite(MIGRATIONS);
    try {
      await seed(db, entities, ROLES);
      await setTestAuthUid(db, AUTH.viewer);

      const sql = await sqlQueue(
        db,
        TASKS.map((task) => task.id),
      );
      const ts = await tsQueue(roleItem, entities);
      if (JSON.stringify(sql) !== JSON.stringify(ts)) {
        failures.push(
          `${roleItem.id}: ts ${JSON.stringify(ts)} sql ${JSON.stringify(sql)}`,
        );
      }

      for (const task of SQL_ONLY_TASKS) {
        const expected = task.expected[roleItem.id];
        if (expected == null) continue;
        const actual = (await sqlQueue(db, [task.id])).length > 0;
        if (actual !== expected) {
          failures.push(
            `${roleItem.id} / ${task.id}: expected ${expected}, sql ${actual}`,
          );
        }
      }

      const count = await runJson<number>(
        db,
        "SELECT to_jsonb(public.automation_tasks_inbox_count())",
      );
      if (count !== expectedInboxCount()) {
        failures.push(
          `${roleItem.id}: inbox count ${count}, expected ${expectedInboxCount()}`,
        );
      }
    } finally {
      await db.close();
    }
  }

  // Signed out: no counter.
  const db = await newPgLite(MIGRATIONS);
  try {
    await seed(db, [usersEntity("role-all"), DEPARTMENTS, LEGAL, DEALS], ROLES);
    await setTestAuthUid(db, null);
    const count = await runJson<number>(
      db,
      "SELECT to_jsonb(public.automation_tasks_inbox_count())",
    );
    if (count !== 0) failures.push(`signed out: inbox count ${count}`);
  } finally {
    await db.close();
  }

  if (failures.length > 0) {
    throw new Error(
      `tasks queue parity: ${failures.length} difference(s)\n${failures.join("\n")}`,
    );
  }
  console.log(`tasks-queue.sql.test: ok (${ROLES.length} roles)`);
}

await main();
