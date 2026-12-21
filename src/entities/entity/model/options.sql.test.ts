/**
 * SQL kernel relation picker RPC (`er_record_options`) parity tests (Stream A, A-13)
 * on in-memory PGlite. Cross-checks against TypeScript `getRelationFieldOptions`
 * (`field-value.ts:2836-2938`) and covers all spec requirements from `04-stream-A.md` A-13:
 *   - search beyond first page (201st record found out of 210)
 *   - selected ids outside search page -> `selected`; invisible/deleted -> `missingSelectedIds`
 *   - exact parsed id matching in `in` conditions (`opt-1` does not match `opt-10`, N8)
 *   - `relationFilter.matches` (filled vs empty source)
 *   - `relationFilter.conditions`: `equalsRecordField` (PROD cases: stage & employee),
 *     `equalsCurrentUserField`, `notEqualsCurrentUserField`
 *   - nested parent cascade (`parentEntityId` sub-entity + sibling relation on form)
 *   - `belonging` cycle prevention (self, child, grandchild excluded; sibling allowed)
 *   - documented improvement D-7: `nameTemplate` expanded in picker labels
 *   - validation (`limit > 100` -> `er_bad_request`) & `read = false` gate
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  ROLE_ADMIN_ID,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import type { ErOptionsResult } from "./er-types";
import { getEntityValueContext, getRelationFieldOptions } from "./field-value";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const INFRA_MIGRATION = "20261221162001_er_00_infra.sql";
const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const VISIBILITY_MIGRATION = "20261218192001_er_30_visibility.sql";
const CELLS_MIGRATION = "20261221140001_er_50_cells.sql";
const CONDITIONS_MIGRATION = "20261221150001_er_40_conditions.sql";
const LABELS_MIGRATION = "20261221161001_er_60_labels.sql";
const READ_RPC_MIGRATION = "20261221163001_er_70_read_rpc.sql";
const OPTIONS_MIGRATION = "20261221164001_er_70b_options.sql";

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_MANAGER = "22222222-2222-4222-8222-222222222222";
const UID_NO_READ = "33333333-3333-4333-8333-333333333333";

function makeField(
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
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: true,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    tableWidthPercent: null,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: false,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 1,
    rowSpan: 1,
    ...extra,
  } as EntityField;
}

function makeEntity(
  id: string,
  name: string,
  fields: EntityField[],
  records: EntityRecord[] = [],
  extra: Partial<Entity> = {},
): Entity {
  return {
    id,
    name,
    namePlural: name,
    description: "",
    nameTemplate: "",
    parentEntityId: null,
    systemKey: null,
    locked: false,
    views: ["table"],
    defaultView: "table",
    headerFieldId: null,
    kanbanFieldId: null,
    kanbanCardFieldIds: null,
    kanbanShowFilters: true,
    kanbanSumFieldId: null,
    tableMassSelection: false,
    tableParentFieldId: null,
    tableSubgroupFieldId: null,
    tableNestedEntityId: null,
    recordColumns: 2,
    recordsDisplay: "table",
    fields,
    fieldGroups: [],
    tabs: [],
    records,
    timeTracking: null,
    timeline: null,
    pageLayout: null,
    publishedVersion: 1,
    createUpload: null,
    ...extra,
  } as Entity;
}

function makeRecord(
  id: string,
  values: Record<string, string>,
  authUserId: string | null = null,
): EntityRecord {
  return {
    id,
    values,
    authUserId,
    createdBy: null,
    createdAt: "2026-06-01T10:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_DEPT = "entity-dept";
const ENT_LEGAL = "entity-legal";
const ENT_WALLET = "entity-wallet"; // sub-entity of ENT_LEGAL (nested parent test)
const ENT_STAGE = "entity-stage";
const ENT_TASK = "entity-task"; // form host entity
const ENT_BIG = "entity-big"; // 210 records for 201st search test
const ENT_TREE = "entity-tree"; // belonging cycle test
const ENT_TEMPLATED = "entity-templated"; // D-7 nameTemplate picker test

const USERS_ENTITY = makeEntity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователи",
  [
    makeField("f-u-name", "ФИО", "text", { locked: true }),
    makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    makeField("f-u-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
  ],
  [
    makeRecord(
      "u-admin",
      {
        "f-u-name": "Админ",
        [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID,
        "f-u-dept": "dept-1",
      },
      UID_ADMIN,
    ),
    makeRecord(
      "u-mgr",
      {
        "f-u-name": "Иван Менеджер",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
        "f-u-dept": "dept-1",
      },
      UID_MANAGER,
    ),
    makeRecord("u-emp-dept1", {
      "f-u-name": "Сотрудник Отдела 1",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
      "f-u-dept": "dept-1",
    }),
    makeRecord("u-emp-dept2", {
      "f-u-name": "Сотрудник Отдела 2",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
      "f-u-dept": "dept-2",
    }),
    makeRecord(
      "u-no-read",
      {
        "f-u-name": "Гость",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-no-read",
      },
      UID_NO_READ,
    ),
  ],
);

const DEPT_ENTITY = makeEntity(
  ENT_DEPT,
  "Отделы",
  [makeField("f-d-name", "Название", "text", { locked: true })],
  [
    makeRecord("dept-1", { "f-d-name": "Проектирование" }),
    makeRecord("dept-2", { "f-d-name": "Продажи" }),
  ],
);

const LEGAL_ENTITY = makeEntity(
  ENT_LEGAL,
  "Юрлицо",
  [makeField("f-le-name", "Название", "text", { locked: true })],
  [
    makeRecord("le-1", { "f-le-name": "ИПК" }),
    makeRecord("le-2", { "f-le-name": "АИ" }),
  ],
  { systemKey: "legal_entities" },
);

const WALLET_ENTITY = makeEntity(
  ENT_WALLET,
  "Кошельки",
  [
    makeField("f-w-name", "Название", "text", { locked: true }),
    makeField("f-w-le", "Юрлицо", "relation", { relationEntityId: ENT_LEGAL }),
  ],
  [
    makeRecord("w-ipk-1", { "f-w-name": "Счёт ИПК 1", "f-w-le": "le-1" }),
    makeRecord("w-ipk-2", { "f-w-name": "Счёт ИПК 2", "f-w-le": "le-1" }),
    makeRecord("w-ai-1", { "f-w-name": "Счёт АИ 1", "f-w-le": "le-2" }),
  ],
  { parentEntityId: ENT_LEGAL },
);

const STAGE_ENTITY = makeEntity(
  ENT_STAGE,
  "Этапы",
  [
    makeField("f-st-name", "Название", "text", { locked: true }),
    makeField("f-st-code", "Код", "list", {
      listOptions: [
        { id: "opt-1", name: "Этап 1", color: "", parentOptionId: null },
        { id: "opt-10", name: "Этап 10", color: "", parentOptionId: null },
      ],
    }),
    makeField("f-st-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-st-owner", "Сотрудник", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("st-a", {
      "f-st-name": "Этап А",
      "f-st-code": "opt-1",
      "f-st-dept": "dept-1",
      "f-st-owner": "u-mgr",
    }),
    makeRecord("st-b", {
      "f-st-name": "Этап Б",
      "f-st-code": "opt-10",
      "f-st-dept": "dept-1",
      "f-st-owner": "u-emp-dept1",
    }),
    makeRecord("st-c", {
      "f-st-name": "Этап В",
      "f-st-code": "opt-1",
      "f-st-dept": "dept-2",
      "f-st-owner": "u-emp-dept2",
    }),
  ],
);

const TASK_ENTITY = makeEntity(
  ENT_TASK,
  "Форма задачи",
  [
    makeField("f-t-name", "Название", "text", { locked: true }),
    makeField("f-t-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-t-emp", "Сотрудник источника", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-t-le", "Юрлицо", "relation", { relationEntityId: ENT_LEGAL }),
    makeField("f-t-wallet", "Кошелёк", "relation", {
      relationEntityId: ENT_WALLET,
    }),
    makeField("f-t-stage-match", "Этап (matches)", "relation", {
      relationEntityId: ENT_STAGE,
      relationFilter: {
        matches: [{ targetFieldId: "f-st-dept", sourceFieldId: "f-t-dept" }],
        conditions: [],
      },
    }),
    makeField("f-t-stage-eqrec", "Этап (equalsRecordField)", "relation", {
      relationEntityId: ENT_STAGE,
      relationFilter: {
        matches: [],
        conditions: [
          {
            id: "c-eq-dept",
            fieldId: "f-st-dept",
            operator: "equalsRecordField",
            value: "f-t-dept",
          },
          {
            id: "c-eq-emp",
            fieldId: "f-st-owner",
            operator: "equalsRecordField",
            value: "f-t-emp",
          },
        ],
      },
    }),
    makeField("f-t-assignee-same", "Исполнитель своего отдела", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
      relationFilter: {
        matches: [],
        conditions: [
          {
            id: "c-cur-dept",
            fieldId: "f-u-dept",
            operator: "equalsCurrentUserField",
            value: "f-u-dept",
          },
        ],
      },
    }),
    makeField("f-t-assignee-other", "Исполнитель чужого отдела", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
      relationFilter: {
        matches: [],
        conditions: [
          {
            id: "c-not-cur-dept",
            fieldId: "f-u-dept",
            operator: "notEqualsCurrentUserField",
            value: "f-u-dept",
          },
        ],
      },
    }),
  ],
  [makeRecord("task-1", { "f-t-name": "Тестовая задача" })],
);

// 210 records (201st record has a unique name; rec-hidden belongs to dept-2 so manager cannot see it)
const BIG_RECORDS: EntityRecord[] = Array.from({ length: 210 }, (_, idx) => {
  const n = idx + 1;
  const id = `big-${String(n).padStart(3, "0")}`;
  return makeRecord(id, {
    "f-big-name":
      n === 201
        ? "Заказ 201 Уникальный"
        : `Каталог ${String(n).padStart(3, "0")}`,
    "f-big-dept": n === 210 ? "dept-2" : "dept-1",
  });
});
const BIG_ENTITY = makeEntity(
  ENT_BIG,
  "Большой справочник",
  [
    makeField("f-big-name", "Название", "text", { locked: true }),
    makeField("f-big-dept", "Отдел", "relation", {
      relationEntityId: ENT_DEPT,
    }),
  ],
  BIG_RECORDS,
);

// Belonging hierarchy: node-root <- node-child <- node-grandchild; node-sibling (independent)
const TREE_ENTITY = makeEntity(
  ENT_TREE,
  "Узлы",
  [
    makeField("f-tr-name", "Название", "text", { locked: true }),
    makeField("f-tr-parent", "Родитель", "belonging", {
      relationEntityId: ENT_TREE,
    }),
  ],
  [
    makeRecord("node-root", { "f-tr-name": "Корень", "f-tr-parent": "" }),
    makeRecord("node-child", {
      "f-tr-name": "Дочка",
      "f-tr-parent": "node-root",
    }),
    makeRecord("node-grandchild", {
      "f-tr-name": "Внучка",
      "f-tr-parent": "node-child",
    }),
    makeRecord("node-sibling", { "f-tr-name": "Сосед", "f-tr-parent": "" }),
  ],
);

// D-7: entity with nameTemplate
const TEMPLATED_ENTITY = makeEntity(
  ENT_TEMPLATED,
  "Шаблонные",
  [
    makeField("f-tm-name", "Название", "text", { locked: true }),
    makeField("f-tm-code", "Код", "text"),
    makeField("f-tm-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
  ],
  [
    makeRecord("tm-1", {
      "f-tm-name": "",
      "f-tm-code": "Д-07",
      "f-tm-dept": "dept-1",
    }),
  ],
  { nameTemplate: "{{f-tm-code}} · {{f-tm-dept}}" },
);

const ALL_ENTITIES = [
  USERS_ENTITY,
  DEPT_ENTITY,
  LEGAL_ENTITY,
  WALLET_ENTITY,
  STAGE_ENTITY,
  TASK_ENTITY,
  BIG_ENTITY,
  TREE_ENTITY,
  TEMPLATED_ENTITY,
];

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();

const ROLE_MANAGER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-manager",
  name: "Менеджер",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_BIG,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "department", // sees dept-1 (big-001..big-209), NOT big-210 (dept-2)!
        fields: "*",
        tabs: "*",
      },
      {
        entityId: SYSTEM_USERS_ENTITY_ID,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
      {
        entityId: ENT_STAGE,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
      {
        entityId: ENT_LEGAL,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
      {
        entityId: ENT_TREE,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
    ],
  },
};

const ROLE_NO_READ: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-no-read",
  name: "Без чтения",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_BIG,
        read: false,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: "*",
        tabs: "*",
      },
    ],
  },
};

async function seedDb(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const entity of ALL_ENTITIES) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      parentEntityId: entity.parentEntityId ?? null,
      systemKey: entity.systemKey ?? null,
      nameTemplate: entity.nameTemplate ?? "",
      fields: entity.fields,
    };
    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [entity.id, JSON.stringify(def)],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id)
         VALUES ($1, $2, $3::jsonb, $4::uuid)`,
        [rec.id, entity.id, JSON.stringify(rec.values), rec.authUserId ?? null],
      );
    }
  }
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [
      JSON.stringify({
        roles: [ROLE_ADMIN, ROLE_EMPLOYEE, ROLE_MANAGER, ROLE_NO_READ],
      }),
    ],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify({ entries: [] })],
  );
}

async function callOptions(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entityId: string,
  query: Record<string, unknown> = {},
): Promise<ErOptionsResult> {
  return runJson<ErOptionsResult>(
    db,
    "SELECT public.er_record_options($1, $2::jsonb)",
    [entityId, JSON.stringify(query)],
  );
}

async function main() {
  const db = await newPgLite([
    INFRA_MIGRATION,
    FORMULA_MIGRATION,
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    CELLS_MIGRATION,
    CONDITIONS_MIGRATION,
    LABELS_MIGRATION,
    READ_RPC_MIGRATION,
    OPTIONS_MIGRATION,
  ]);

  try {
    await seedDb(db);
    await setTestAuthUid(db, UID_MANAGER);
    const tsCtxMgr = getEntityValueContext(ALL_ENTITIES, "u-mgr");

    // 1. Search beyond first page: 201st record found; default limit=20; big-210 hidden by dept scope!
    const page1 = await callOptions(db, ENT_BIG, {});
    assertJsonEqual(page1.items.length, 20, "default limit is 20");
    assertJsonEqual(
      page1.total,
      209,
      "manager sees 209 dept-1 records (big-210 hidden)",
    );

    const search201 = await callOptions(db, ENT_BIG, {
      search: "уникальный",
      selectedIds: ["big-005", "big-210", "big-deleted"],
    });
    assertJsonEqual(
      search201.items.map((i) => i.id),
      ["big-201"],
      "201st record found beyond first page by search",
    );
    assertJsonEqual(search201.total, 1, "total matches search count");
    // big-005 is outside search page -> still returned in `selected`!
    // big-210 (invisible to manager) and big-deleted -> in `missingSelectedIds`!
    assertJsonEqual(
      search201.selected.map((i) => i.id),
      ["big-005"],
      "accessible selectedId outside search page returned in selected",
    );
    assertJsonEqual(
      [...search201.missingSelectedIds].sort(),
      ["big-210", "big-deleted"],
      "invisible and deleted selectedIds reported in missingSelectedIds",
    );

    // 2. excludeIds excludes candidates from items & total.
    const excl = await callOptions(db, ENT_BIG, {
      search: "уникальный",
      excludeIds: ["big-201"],
    });
    assertJsonEqual(excl.items, [], "excludeIds hides big-201");
    assertJsonEqual(excl.total, 0, "excludeIds reduces total");

    // 3. N8: `in` condition compares parsed ids (`opt-1` must NOT match `opt-10`!).
    const n8Res = await callOptions(db, ENT_STAGE, {
      relationFilter: {
        matches: [],
        conditions: [
          {
            id: "c-n8",
            fieldId: "f-st-code",
            operator: "in",
            values: ["opt-1"],
          },
        ],
      },
    });
    assertJsonEqual(
      n8Res.items.map((i) => i.id).sort(),
      ["st-a", "st-c"],
      "N8: opt-1 does not match opt-10 (st-b excluded)",
    );

    // 4. relationFilter.matches (filled vs empty source) — parity with TS getRelationFieldOptions.
    const matchField = TASK_ENTITY.fields.find(
      (f) => f.id === "f-t-stage-match",
    )!;
    for (const [label, formValues] of [
      ["matches filled dept-1", { "f-t-dept": "dept-1" }],
      ["matches empty source -> no constraint", { "f-t-dept": "" }],
    ] as const) {
      const tsIds = getRelationFieldOptions(
        tsCtxMgr,
        TASK_ENTITY,
        formValues,
        matchField,
      )
        .map((o) => o.id)
        .sort();
      const sqlRes = await callOptions(db, ENT_STAGE, {
        relationFilter: matchField.relationFilter,
        form: { values: formValues, recordId: "task-1" },
      });
      assertJsonEqual(
        sqlRes.items.map((o) => o.id).sort(),
        tsIds,
        `relationFilter.matches parity (${label})`,
      );
    }

    // 5. PROD relationFilter.conditions: `equalsRecordField` (stage & employee).
    const eqRecField = TASK_ENTITY.fields.find(
      (f) => f.id === "f-t-stage-eqrec",
    )!;
    for (const [label, formValues] of [
      ["dept-1 + u-mgr -> st-a", { "f-t-dept": "dept-1", "f-t-emp": "u-mgr" }],
      [
        "dept-1 + empty emp -> st-a, st-b",
        { "f-t-dept": "dept-1", "f-t-emp": "" },
      ],
      [
        "dept-2 + u-emp-dept2 -> st-c",
        { "f-t-dept": "dept-2", "f-t-emp": "u-emp-dept2" },
      ],
    ] as const) {
      const tsIds = getRelationFieldOptions(
        tsCtxMgr,
        TASK_ENTITY,
        formValues,
        eqRecField,
      )
        .map((o) => o.id)
        .sort();
      const sqlRes = await callOptions(db, ENT_STAGE, {
        relationFilter: eqRecField.relationFilter,
        form: { values: formValues, recordId: null },
      });
      assertJsonEqual(
        sqlRes.items.map((o) => o.id).sort(),
        tsIds,
        `equalsRecordField parity (${label})`,
      );
    }

    // 6. PROD relationFilter.conditions: `equalsCurrentUserField` & `notEqualsCurrentUserField` on Users.
    for (const fid of ["f-t-assignee-same", "f-t-assignee-other"] as const) {
      const fld = TASK_ENTITY.fields.find((f) => f.id === fid)!;
      const tsIds = getRelationFieldOptions(tsCtxMgr, TASK_ENTITY, {}, fld)
        .map((o) => o.id)
        .sort();
      const sqlRes = await callOptions(db, SYSTEM_USERS_ENTITY_ID, {
        relationFilter: fld.relationFilter,
        form: { values: {}, recordId: null },
      });
      assertJsonEqual(
        sqlRes.items.map((o) => o.id).sort(),
        tsIds,
        `currentUserField condition parity (${fid})`,
      );
    }

    // 7. Nested parent cascade (Юрлицо -> Кошельки): parity with TS getRelationFieldOptions.
    const walletField = TASK_ENTITY.fields.find((f) => f.id === "f-t-wallet")!;
    for (const [label, formValues] of [
      ["le-1 selected -> only ИПК wallets", { "f-t-le": "le-1" }],
      ["le-2 selected -> only АИ wallet", { "f-t-le": "le-2" }],
      ["no legal entity selected -> empty", { "f-t-le": "" }],
    ] as const) {
      const tsIds = getRelationFieldOptions(
        tsCtxMgr,
        TASK_ENTITY,
        formValues,
        walletField,
      )
        .map((o) => o.id)
        .sort();
      const sqlRes = await callOptions(db, ENT_WALLET, {
        form: { values: formValues, recordId: "task-1" },
      });
      assertJsonEqual(
        sqlRes.items.map((o) => o.id).sort(),
        tsIds,
        `nested parent cascade parity (${label})`,
      );
    }

    // 8. Belonging cycle prevention: editing `node-root` excludes self, child, and grandchild.
    const parentField = TREE_ENTITY.fields.find((f) => f.id === "f-tr-parent")!;
    const tsTreeIds = getRelationFieldOptions(
      tsCtxMgr,
      TREE_ENTITY,
      {},
      parentField,
      "node-root",
    )
      .map((o) => o.id)
      .sort();
    const sqlTreeRes = await callOptions(db, ENT_TREE, {
      form: { values: {}, recordId: "node-root" },
    });
    assertJsonEqual(
      tsTreeIds,
      ["node-sibling"],
      "TS belonging cycle excludes root/child/grandchild",
    );
    assertJsonEqual(
      sqlTreeRes.items.map((o) => o.id).sort(),
      tsTreeIds,
      "SQL belonging cycle prevention matches TS",
    );

    // 9. Documented improvement D-7: `nameTemplate` is expanded in picker label.
    await setTestAuthUid(db, UID_ADMIN);
    const tmplRes = await callOptions(db, ENT_TEMPLATED, {});
    assertJsonEqual(
      tmplRes.items[0]?.label,
      "Д-07 · Проектирование",
      "D-7: er_record_options expands nameTemplate in label",
    );

    // 10. Validation (`limit > 100` -> `er_bad_request`) & `read = false` gate.
    let badDetail = "";
    try {
      await callOptions(db, ENT_BIG, { limit: 101 });
    } catch (err: unknown) {
      badDetail = (err as { detail?: string })?.detail ?? "";
    }
    assertJsonEqual(
      badDetail,
      "er_bad_request",
      "limit > 100 raises er_bad_request",
    );

    await setTestAuthUid(db, UID_NO_READ);
    const denied = await callOptions(db, ENT_BIG, { selectedIds: ["big-001"] });
    assertJsonEqual(denied.items, [], "no-read items empty");
    assertJsonEqual(denied.total, 0, "no-read total 0");
    assertJsonEqual(denied.selected, [], "no-read selected empty");
    assertJsonEqual(
      denied.missingSelectedIds,
      ["big-001"],
      "no-read reports selectedId missing",
    );

    console.log("options.sql.test.ts: ok");
  } finally {
    await db.close();
  }
}

await main();
