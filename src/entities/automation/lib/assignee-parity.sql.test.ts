/**
 * C-11 step 2 parity: `automation_resolve_assignees` (SQL, task spawn) against
 * `resolveAssigneeUserIds` (TS, notifications) on one Lead → TKP → department
 * calculation world. TS reads records from `entity.records`, SQL from PGlite.
 *
 * Run: npm run test:sql
 */
import {
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  serializeEntityRelationGroups,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import {
  AUTOMATION_CONDITION_FUNCTIONS,
  loadAutomationFunctions,
  type AutomationSqlFunction,
} from "../__sql_tests__/automation-sql";
import type { AutomationAssigneeResolver } from "../model/assignee";
import { resolveAssigneeUserIds } from "./resolve-assignee";

const ASSIGNEE_FUNCTIONS: readonly AutomationSqlFunction[] = [
  ...AUTOMATION_CONDITION_FUNCTIONS,
  ["automation_relation_groups_ids_at_depth", "20260930000000_baseline.sql"],
  ["automation_bridge_record_ids", "20260930000000_baseline.sql"],
  [
    "automation_entity_field_def",
    "20261123170000_automation_lookup_condition_values.sql",
  ],
  [
    "automation_lookup_field_ids",
    "20261123170000_automation_lookup_condition_values.sql",
  ],
  [
    "automation_enrich_lookup_values",
    "20261123170000_automation_lookup_condition_values.sql",
  ],
  [
    "automation_record_looks_like_gip",
    "20261119120000_lead_tkp_parity_spawn_fixes.sql",
  ],
  [
    "automation_trigger_gip_user_ids",
    "20261119120000_lead_tkp_parity_spawn_fixes.sql",
  ],
  [
    "automation_field_display_name_lower",
    "20261221130000_automation_resolve_assignees_parity.sql",
  ],
  [
    "automation_resolve_assignees",
    "20261221130000_automation_resolve_assignees_parity.sql",
  ],
];

// ---- world -----------------------------------------------------------------

const ids = (...values: string[]) => JSON.stringify(values);

const ROLE_ENGINEER = "role-engineer";
const ROLE_GD = "role-general-director";
const ROLE_OBSERVER = "role-observer";
const AUTH = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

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

const users = (id: string, name: string, multiple = false) =>
  field(id, name, "relation", {
    relationEntityId: SYSTEM_USERS_ENTITY_ID,
    relationMultiple: multiple,
  });

const relation = (id: string, name: string, target: string, multiple = false) =>
  field(id, name, "relation", {
    relationEntityId: target,
    relationMultiple: multiple,
  });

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
    kanbanFieldId: null,
    fields,
    records,
  } as Entity;
}

const USERS = entity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователь",
  "Пользователи",
  [
    field("f-user-name", "Имя", "text", { locked: true }),
    field(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    users("f-user-head", "Руководитель"),
  ],
  [
    record(
      "u-1",
      { "f-user-name": "Анна", [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_GD },
      AUTH(1),
    ),
    record(
      "u-2",
      {
        "f-user-name": "Борис",
        [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ENGINEER,
        "f-user-head": "u-1",
      },
      AUTH(2),
    ),
    record(
      "u-3",
      { "f-user-name": "Вера", [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ENGINEER },
      AUTH(3),
    ),
    record("u-4", { "f-user-name": "Глеб" }, AUTH(4)),
    record(
      "u-5",
      {
        "f-user-name": "Дина",
        [SYSTEM_USERS_FIELD_ROLE_ID]: ids(ROLE_OBSERVER),
      },
      AUTH(5),
    ),
  ],
);

const DEPARTMENTS = entity(
  "ent-dept",
  "Отдел",
  "Отделы",
  [
    field("f-dept-name", "Название", "text", { locked: true }),
    field("f-dept-code", "Код", "text"),
    users("f-dept-head", "Руководитель"),
  ],
  [
    record("d-pto", { "f-dept-name": "ПТО", "f-dept-head": "u-2" }),
    record("d-ar", { "f-dept-name": "АР", "f-dept-head": "u-3" }),
    record("d-empty", { "f-dept-name": "Без руководителя" }),
    record("d-gip", {
      "f-dept-name": "ГИП",
      "f-dept-code": "gip",
      "f-dept-head": "u-5",
    }),
  ],
);

const STAGES = entity(
  "ent-stage",
  "Этап",
  "Этапы",
  [
    field("f-stage-name", "Название", "text", { locked: true }),
    users("f-stage-manager", "Менеджер этапа"),
  ],
  [record("s-1", { "f-stage-name": "Стадия П", "f-stage-manager": "u-3" })],
);

const LEADS = entity(
  "ent-lead",
  "Лид",
  "Лиды",
  [
    field("f-lead-name", "Название", "text", { locked: true }),
    users("f-lead-gip", "ГИП"),
    users("f-lead-head", "Руководитель"),
  ],
  [
    record("lead-1", {
      "f-lead-name": "Лид 1",
      "f-lead-gip": "u-4",
      "f-lead-head": "u-1",
    }),
  ],
);

const TKP = entity(
  "ent-tkp",
  "Разбор ТКП",
  "Разборы ТКП",
  [
    field("f-tkp-name", "Название", "text", { locked: true }),
    field("f-tkp-kind", "Тип", "text"),
    relation("f-tkp-lead", "Лид", "ent-lead"),
    users("f-tkp-manager", "Менеджер", true),
    users("f-tkp-watchers", "Наблюдатели", true),
    relation("f-tkp-dept", "Ответственный отдел", "ent-dept"),
    relation("f-tkp-depts", "Отделы", "ent-dept", true),
  ],
  [
    record("tkp-1", {
      "f-tkp-name": "ТКП 1",
      "f-tkp-kind": "срочно",
      "f-tkp-lead": "lead-1",
      "f-tkp-manager": ids("u-3", "u-2"),
      "f-tkp-watchers": ids("u-2", "u-3", "u-2"),
      "f-tkp-dept": "d-pto",
      "f-tkp-depts": ids("d-pto", "d-empty", "d-ar"),
    }),
    record("tkp-gip", {
      "f-tkp-name": "ТКП 2",
      "f-tkp-lead": "lead-1",
      "f-tkp-dept": "d-gip",
      "f-tkp-depts": ids("d-pto", "d-gip"),
    }),
  ],
);

const pairs = (stageId: string, departmentId: string) =>
  serializeEntityRelationGroups([
    { id: stageId, children: [{ id: departmentId, children: [] }] },
  ]);

const CALC = entity(
  "ent-calc",
  "Расчет отдела",
  "Расчеты отдела",
  [
    field("f-calc-name", "Название", "text", { locked: true }),
    field("f-calc-groups", "Стадия/отделы", "relationGroups", {
      relationGroups: {
        levels: [
          {
            id: "lv-stage",
            source: {
              kind: "entity",
              entityId: "ent-stage",
              limitFieldId: null,
            },
            displayFieldIds: [],
            defaultIds: [],
            layout: "column",
          },
          {
            id: "lv-dept",
            source: {
              kind: "entity",
              entityId: "ent-dept",
              limitFieldId: null,
            },
            displayFieldIds: [],
            defaultIds: [],
            layout: "column",
          },
        ],
      },
    } as Partial<EntityField>),
    users("f-calc-head", "Руководитель"),
    relation("f-calc-tkp", "Разбор ТКП", "ent-tkp"),
  ],
  [
    record("calc-pto", {
      "f-calc-groups": pairs("s-1", "d-pto"),
      "f-calc-head": "u-2",
      "f-calc-tkp": "tkp-1",
    }),
    record("calc-ar", {
      "f-calc-groups": pairs("s-1", "d-ar"),
      "f-calc-tkp": "tkp-1",
    }),
    record("calc-gip", {
      "f-calc-groups": pairs("s-1", "d-gip"),
      "f-calc-head": "u-5",
      "f-calc-tkp": "tkp-1",
    }),
  ],
);

const ENTITIES = [USERS, DEPARTMENTS, STAGES, LEADS, TKP, CALC];

// ---- cases -------------------------------------------------------------------

type Case = {
  id: string;
  resolver: AutomationAssigneeResolver;
  recordId?: string;
  /** Overrides of the stored trigger values (draft). */
  values?: Record<string, string>;
  /** Actor: users record id for TS, its auth id for SQL. */
  actor?: string;
};

const linkedCalc = {
  tabId: "tab-calc",
  entityId: "ent-calc",
  parentFieldId: "f-calc-tkp",
};

const CASES: Case[] = [
  { id: "none", resolver: { type: "none" } },
  {
    id: "fixed-users",
    resolver: { type: "fixedUsers", userIds: ["u-1", "u-2"] },
  },
  { id: "field-first", resolver: { type: "field", fieldId: "f-tkp-manager" } },
  {
    id: "field-empty",
    resolver: { type: "field", fieldId: "f-tkp-name-missing" },
  },
  {
    id: "fan-out-field",
    resolver: { type: "relationFieldFanOut", fieldId: "f-tkp-watchers" },
  },
  {
    id: "related-one-hop",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-dept",
      fieldId: "f-dept-head",
    },
  },
  {
    id: "related-first-of-many",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-depts",
      fieldId: "f-dept-head",
    },
  },
  {
    id: "related-fan-out",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-depts",
      fieldId: "f-dept-head",
      fanOut: true,
    },
  },
  {
    id: "related-to-users-record",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-manager",
      fieldId: "f-dept-head",
      fanOut: true,
    },
  },
  {
    id: "related-gip-department",
    recordId: "tkp-gip",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-dept",
      fieldId: "f-dept-head",
    },
  },
  {
    id: "related-fan-out-with-gip",
    recordId: "tkp-gip",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-tkp-depts",
      fieldId: "f-dept-head",
      fanOut: true,
    },
  },
  {
    id: "linked-child-fan-out",
    resolver: {
      type: "relatedField",
      relationFieldId: "",
      linkedChild: linkedCalc,
      fieldId: "f-calc-head",
      fanOut: true,
    },
  },
  {
    id: "linked-child-first",
    resolver: {
      type: "relatedField",
      relationFieldId: "",
      linkedChild: linkedCalc,
      fieldId: "f-calc-head",
    },
  },
  {
    id: "linked-child-to-department",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-calc-groups",
      linkedChild: linkedCalc,
      fieldId: "f-dept-head",
      fanOut: true,
    },
  },
  {
    id: "linked-child-to-stage-manager",
    resolver: {
      type: "relatedField",
      relationFieldId: "f-calc-groups",
      relationGroupsDepths: [0],
      linkedChild: linkedCalc,
      fieldId: "f-dept-head",
      fanOut: true,
    },
  },
  { id: "role", resolver: { type: "role", roleId: ROLE_ENGINEER } },
  {
    id: "role-stored-as-list",
    resolver: { type: "role", roleId: ROLE_OBSERVER },
  },
  { id: "role-general-director", resolver: { type: "role", roleId: ROLE_GD } },
  {
    id: "record-creator",
    values: { __createdByUserId: "u-3" },
    actor: "u-2",
    resolver: { type: "recordCreator" },
  },
  {
    id: "record-creator-fallback",
    actor: "u-2",
    resolver: { type: "recordCreator" },
  },
  { id: "current-user", actor: "u-2", resolver: { type: "currentUser" } },
  {
    id: "conditional-branch",
    resolver: {
      type: "conditional",
      branches: [
        {
          id: "b-1",
          label: "Срочно",
          conditions: {
            version: 1,
            match: "all",
            rules: [
              {
                id: "r-1",
                kind: "rule",
                fieldId: "f-tkp-kind",
                operator: "equals",
                value: "срочно",
              },
            ],
          },
          resolver: { type: "fixedUsers", userIds: ["u-5"] },
        },
      ],
      elseResolver: { type: "fixedUsers", userIds: ["u-1"] },
    },
  },
  {
    id: "conditional-else",
    recordId: "tkp-gip",
    resolver: {
      type: "conditional",
      branches: [
        {
          id: "b-1",
          label: "Срочно",
          conditions: {
            version: 1,
            match: "all",
            rules: [
              {
                id: "r-1",
                kind: "rule",
                fieldId: "f-tkp-kind",
                operator: "equals",
                value: "срочно",
              },
            ],
          },
          resolver: { type: "fixedUsers", userIds: ["u-5"] },
        },
      ],
      elseResolver: { type: "fixedUsers", userIds: ["u-1"] },
    },
  },
];

// ---- runners -----------------------------------------------------------------

const authOf = (userId: string) =>
  USERS.records.find((item) => item.id === userId)?.authUserId ?? null;

function triggerValues(item: Case): Record<string, string> {
  const recordId = item.recordId ?? "tkp-1";
  const stored = TKP.records.find((row) => row.id === recordId)?.values ?? {};
  return { ...stored, ...item.values };
}

async function runTs(item: Case): Promise<string[] | string> {
  try {
    return await resolveAssigneeUserIds(item.resolver, {
      values: triggerValues(item),
      previousValues: triggerValues(item),
      actorUserId: item.actor ?? null,
      entities: ENTITIES,
      triggerEntityId: TKP.id,
      triggerRecordId: item.recordId ?? "tkp-1",
    });
  } catch (error) {
    return `error: ${(error as Error).message}`;
  }
}

async function runSql(
  db: Awaited<ReturnType<typeof newPgLite>>,
  item: Case,
): Promise<string[] | string> {
  try {
    return await runJson<string[]>(
      db,
      "SELECT to_jsonb(public.automation_resolve_assignees($1::jsonb, $2::jsonb, $3, $4))",
      [
        JSON.stringify(item.resolver),
        JSON.stringify(triggerValues(item)),
        item.actor ? authOf(item.actor) : null,
        item.recordId ?? "tkp-1",
      ],
    );
  } catch (error) {
    return `error: ${(error as Error).message}`;
  }
}

async function seed(db: Awaited<ReturnType<typeof newPgLite>>) {
  let offset = 0;
  for (const item of ENTITIES) {
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        item.id,
        JSON.stringify({
          id: item.id,
          name: item.name,
          namePlural: item.namePlural,
          parentEntityId: item.parentEntityId,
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
}

async function main() {
  const db = await newPgLite();
  const failures: string[] = [];
  try {
    await seed(db);
    await loadAutomationFunctions(db, ASSIGNEE_FUNCTIONS);
    for (const item of CASES) {
      const ts = await runTs(item);
      const sql = await runSql(db, item);
      if (JSON.stringify(ts) !== JSON.stringify(sql)) {
        failures.push(
          `${item.id}: ts ${JSON.stringify(ts)} sql ${JSON.stringify(sql)}`,
        );
      }
    }
  } finally {
    await db.close();
  }
  if (failures.length > 0) {
    throw new Error(
      `assignee parity: ${failures.length} case(s) differ\n${failures.join("\n")}`,
    );
  }
  console.log(`assignee-parity.sql.test: ok (${CASES.length} cases)`);
}

await main();
