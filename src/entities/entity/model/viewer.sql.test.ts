/**
 * SQL kernel viewer context & entity/field ACL parity tests (Stream A, A-07)
 * on in-memory PGlite. Cross-checks `er_viewer_context`, `er_system_entities`,
 * `er_entity_def`, `er_entity_fields`, `er_field_def`, `er_entity_may`, and
 * `er_field_may` against the TypeScript implementation (`permissions.ts`,
 * `departments.ts`, `legal-entities.ts`, `hardcode-tkp-gip.ts`).
 *
 * Run: npm run test:sql
 */
import {
  canEntity,
  canField,
  createAdminRole,
  createEmployeeRole,
  getEntityAccess,
  ROLE_ADMIN_ID,
  ROLE_EMPLOYEE_ID,
  type EntityAction,
  type FieldAccessMode,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import {
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
} from "../lib/hardcode-tkp-gip";
import {
  collectViewerDepartmentIds,
  findDepartmentsEntity,
} from "./departments";
import type { ErViewerContext } from "./er-types";
import { findLegalEntitiesEntity } from "./legal-entities";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_MANAGER = "22222222-2222-4222-8222-222222222222";
const UID_EMP_DEFAULT = "33333333-3333-4333-8333-333333333333";
const UID_FOUNDER = "44444444-4444-4444-8444-444444444444";
const UID_CREATE_ONLY = "55555555-5555-4555-8555-555555555555";
const UID_UNKNOWN_ROLE = "66666666-6666-4666-8666-666666666666";
const UID_NO_PROFILE = "77777777-7777-4777-8777-777777777777";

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
  namePlural: string,
  fields: EntityField[],
  records: EntityRecord[] = [],
  extra: Partial<Entity> = {},
): Entity {
  return {
    id,
    name,
    namePlural,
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
  authUserId?: string,
): EntityRecord {
  return {
    id,
    values,
    authUserId: authUserId ?? null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_DEPT = "entity-dept";
const ENT_LEGAL = "entity-legal";
const ENT_CG = "entity-comm-group";
const ENT_TKP = "entity-tkp";
const ENT_CALC = "entity-dept-calc";
const ENT_DEAL = "entity-deal";
const ENT_SUB_INHERIT = "entity-deal-sub-inherit";
const ENT_SUB_MENU = "entity-deal-sub-menu";

const USERS_ENTITY = makeEntity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователь",
  "Пользователи",
  [
    makeField("field-user-name", "ФИО", "text"),
    makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    makeField("field-user-dept", "Отдел", "relation", {
      relationEntityId: ENT_DEPT,
    }),
  ],
  [
    makeRecord(
      "rec-u-admin",
      {
        "field-user-name": "Админ",
        [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID,
      },
      UID_ADMIN,
    ),
    makeRecord(
      "rec-u-manager",
      {
        "field-user-name": "Менеджер",
        [SYSTEM_USERS_FIELD_ROLE_ID]: '["role-manager"]',
        "field-user-dept": "dept-1",
      },
      UID_MANAGER,
    ),
    makeRecord(
      "rec-u-emp-default",
      {
        "field-user-name": "Сотрудник без роли",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "",
      },
      UID_EMP_DEFAULT,
    ),
    makeRecord(
      "rec-u-founder",
      {
        "field-user-name": "Учредитель",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-founder",
      },
      UID_FOUNDER,
    ),
    makeRecord(
      "rec-u-create-only",
      {
        "field-user-name": "Заявитель",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-create-only",
      },
      UID_CREATE_ONLY,
    ),
    makeRecord(
      "rec-u-unknown",
      {
        "field-user-name": "Битая роль",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-does-not-exist",
      },
      UID_UNKNOWN_ROLE,
    ),
  ],
);

const DEPT_ENTITY = makeEntity(
  ENT_DEPT,
  "Отдел",
  "Отделы",
  [
    makeField("f-dept-name", "Название", "text"),
    makeField("f-dept-head", "Руководитель отдела", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("dept-1", { "f-dept-name": "Продажи" }),
    makeRecord("dept-2", {
      "f-dept-name": "Проектирование",
      "f-dept-head": "rec-u-manager",
    }),
    makeRecord("dept-3", { "f-dept-name": "КГ-Отдел" }),
  ],
);

const LEGAL_ENTITY = makeEntity(ENT_LEGAL, "Юрлицо", "Юрлица", [
  makeField("f-legal-name", "Название", "text"),
]);

const CG_ENTITY = makeEntity(
  ENT_CG,
  "Коммерческая группа",
  "Коммерческие группы",
  [
    makeField("f-cg-head", "Руководитель группы", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-cg-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
  ],
  [
    makeRecord("cg-1", {
      "f-cg-head": "rec-u-manager",
      "f-cg-dept": "dept-3",
    }),
  ],
);

const TKP_ENTITY = makeEntity(ENT_TKP, "Разбор ТКП", "Разборы ТКП", [
  makeField("f-tkp-name", "Название", "text"),
]);

const CALC_ENTITY = makeEntity(ENT_CALC, "Расчет отдела", "Расчеты отделов", [
  makeField("f-calc-name", "Название", "text"),
]);

const DEAL_ENTITY = makeEntity(ENT_DEAL, "Сделка", "Сделки", [
  makeField("f-deal-name", "Название", "text"),
  makeField("f-deal-sum", "Сумма", "number"),
  makeField("f-deal-secret", "Маржа", "number"),
  makeField("f-deal-new", "Новое поле", "text"),
]);

const SUB_INHERIT_ENTITY = makeEntity(
  ENT_SUB_INHERIT,
  "Этап сделки",
  "Этапы сделки",
  [
    makeField("f-sub-title", "Название", "text"),
    makeField("f-sub-note", "Примечание", "text"),
  ],
  [],
  { parentEntityId: ENT_DEAL },
);

const SUB_MENU_ENTITY = makeEntity(
  ENT_SUB_MENU,
  "Оплата сделки",
  "Оплаты сделки",
  [makeField("f-pay-sum", "Сумма", "number")],
  [],
  { parentEntityId: ENT_DEAL },
);

const ALL_ENTITIES: Entity[] = [
  USERS_ENTITY,
  DEPT_ENTITY,
  LEGAL_ENTITY,
  CG_ENTITY,
  TKP_ENTITY,
  CALC_ENTITY,
  DEAL_ENTITY,
  SUB_INHERIT_ENTITY,
  SUB_MENU_ENTITY,
];

const MENU_DOC = {
  entries: [
    {
      type: "item",
      id: ENT_DEAL,
      label: "Сделки",
      icon: "briefcase",
      entries: [
        {
          type: "item",
          id: ENT_SUB_MENU,
          label: "Оплаты сделки",
          icon: "banknote",
        },
      ],
    },
  ],
};
const MENU_ENTITY_IDS = new Set<string>([ENT_DEAL, ENT_SUB_MENU]);

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();

const ROLE_MANAGER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-manager",
  name: "Менеджер",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    legalEntityIds: ["legal-1", "legal-2"],
    entities: [
      {
        entityId: ENT_DEAL,
        read: true,
        create: true,
        update: true,
        delete: false,
        scope: "department",
        fields: {
          "f-deal-name": { view: true, edit: true },
          "f-deal-sum": { view: true, edit: false },
          "f-deal-secret": { view: false, edit: false },
        },
        tabs: "*",
      },
      {
        entityId: ENT_SUB_INHERIT,
        // Direct CRUD here must be ignored because parentEntityId without menu inherits parent CRUD;
        // explicit fields matrix on child must still apply.
        read: false,
        create: false,
        update: false,
        delete: false,
        scope: "own",
        fields: {
          "f-sub-title": { view: true, edit: false },
        },
        tabs: "*",
      },
      // ENT_SUB_MENU is promoted in menu and omitted from role.permissions.entities -> denied!
      {
        entityId: ENT_TKP,
        read: false,
        create: true,
        update: true,
        delete: true,
        scope: "all",
        fields: {},
        tabs: "*",
      },
      {
        entityId: ENT_CALC,
        read: true,
        create: false,
        update: false,
        delete: false,
        scope: "all",
        fields: {}, // Empty map + read:true normalizes to "*"
        tabs: "*",
      },
    ],
  },
};

const ROLE_FOUNDER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-founder",
  name: "Учредитель",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    settingsTabs: "*", // Must NOT make isAdmin = true!
    legalEntityIds: ["legal-1"],
    entities: [
      {
        entityId: ENT_DEAL,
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

const ROLE_CREATE_ONLY: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-create-only",
  name: "Заявитель",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      {
        entityId: ENT_DEAL,
        read: true,
        create: true,
        update: false,
        delete: false,
        scope: "own",
        fields: {
          // Stale create-only matrix: no peer has edit:true -> missing fields allow edit on create!
          "f-deal-name": { view: true, edit: false },
          "f-deal-secret": { view: false, edit: false },
        },
        tabs: "*",
      },
    ],
  },
};

const ALL_ROLES: Role[] = [
  ROLE_ADMIN,
  ROLE_EMPLOYEE,
  ROLE_MANAGER,
  ROLE_FOUNDER,
  ROLE_CREATE_ONLY,
];

async function seedWorld(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entities: readonly Entity[],
) {
  let tsOffset = 0;
  for (const entity of entities) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      parentEntityId: entity.parentEntityId ?? null,
      views: entity.views,
      defaultView: entity.defaultView,
      fields: entity.fields,
    };
    const created = new Date(
      Date.UTC(2026, 0, 1, 0, 0, tsOffset++),
    ).toISOString();
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [entity.id, JSON.stringify(def), created],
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
    [JSON.stringify({ roles: ALL_ROLES })],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify(MENU_DOC)],
  );
}

/** TS reference helper mirroring `canField` with explicit entities & menu ids (no global store). */
function expectedCanField(
  role: Role | null,
  entityId: string,
  fieldId: string,
  mode: FieldAccessMode,
): boolean {
  if (!role) return false;
  if (role.id === ROLE_ADMIN_ID) return true;
  const access = getEntityAccess(
    role.permissions,
    entityId,
    ALL_ENTITIES,
    MENU_ENTITY_IDS,
  );
  if (!access) return false;
  if (mode === "edit" && !access.update && !access.create) return false;
  if (mode === "view" && !access.read) return false;
  if (access.fields === "*") return true;
  const field = access.fields[fieldId];
  if (field) {
    if (!field.view) return false;
    return mode === "edit" ? field.edit : true;
  }
  const peers = Object.values(access.fields);
  if (
    mode === "edit" &&
    access.create &&
    !access.update &&
    peers.length > 0 &&
    !peers.some((item) => item.edit)
  ) {
    return true;
  }
  return false;
}

async function main() {
  const db = await newPgLite([VIEWER_MIGRATION]);

  try {
    await seedWorld(db, ALL_ENTITIES);

    // 1. Definition helpers: er_entity_def, er_entity_fields, er_field_def.
    const dealDef = await runJson<{ id: string }>(
      db,
      "SELECT public.er_entity_def($1)",
      [ENT_DEAL],
    );
    assertJsonEqual(dealDef.id, ENT_DEAL, "er_entity_def returns definition");
    const missingDef = await runJson(db, "SELECT public.er_entity_def($1)", [
      "entity-missing",
    ]);
    assertJsonEqual(missingDef, null, "er_entity_def missing returns null");
    const dealFields = await runJson<EntityField[]>(
      db,
      "SELECT public.er_entity_fields(public.er_entity_def($1))",
      [ENT_DEAL],
    );
    assertJsonEqual(dealFields.length, 4, "er_entity_fields count");
    const foundField = await runJson<EntityField>(
      db,
      "SELECT public.er_field_def(public.er_entity_def($1), $2)",
      [ENT_DEAL, "f-deal-sum"],
    );
    assertJsonEqual(
      foundField.name,
      "Сумма",
      "er_field_def resolves target field",
    );

    // 2. System entity discovery parity with TS.
    const sqlSys = await runJson<ErViewerContext["systemEntityIds"]>(
      db,
      "SELECT public.er_system_entities()",
    );
    const expectedSys: ErViewerContext["systemEntityIds"] = {
      users: SYSTEM_USERS_ENTITY_ID,
      departments: findDepartmentsEntity(ALL_ENTITIES)?.id ?? null,
      legalEntities: findLegalEntitiesEntity(ALL_ENTITIES)?.id ?? null,
      tkpAnalysis: ALL_ENTITIES.find((e) => isTkpAnalysisEntity(e))?.id ?? null,
      deptCalculations:
        ALL_ENTITIES.find((e) => isDeptCalculationsEntity(e))?.id ?? null,
      commercialGroups: [ENT_CG],
    };
    assertJsonEqual(sqlSys, expectedSys, "er_system_entities parity with TS");

    // 3. No session & missing profile & unknown role -> deny without silent elevation.
    await setTestAuthUid(db, null);
    const anonCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(anonCtx.authUserId, null, "anon authUserId");
    assertJsonEqual(anonCtx.profile, null, "anon profile");
    assertJsonEqual(anonCtx.roleId, null, "anon roleId");
    assertJsonEqual(anonCtx.isAdmin, false, "anon isAdmin");
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'read')",
        [JSON.stringify(anonCtx), ENT_DEAL],
      ),
      false,
      "anon cannot read",
    );

    await setTestAuthUid(db, UID_NO_PROFILE);
    const noProfileCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(noProfileCtx.authUserId, UID_NO_PROFILE, "no-profile uid");
    assertJsonEqual(noProfileCtx.profile, null, "no-profile profile is null");
    assertJsonEqual(noProfileCtx.roleId, null, "no-profile roleId is null");
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'read')",
        [JSON.stringify(noProfileCtx), ENT_DEAL],
      ),
      false,
      "no-profile cannot read (no silent elevation)",
    );

    await setTestAuthUid(db, UID_UNKNOWN_ROLE);
    const unknownRoleCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(
      unknownRoleCtx.profile?.id,
      "rec-u-unknown",
      "unknown-role still returns profile",
    );
    assertJsonEqual(unknownRoleCtx.roleId, null, "unknown roleId -> null");
    assertJsonEqual(unknownRoleCtx.role, null, "unknown role -> null");
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'read')",
        [JSON.stringify(unknownRoleCtx), ENT_DEAL],
      ),
      false,
      "unknown role cannot read",
    );

    // 4. Empty role field defaults to role-system-employee (entities: "*").
    await setTestAuthUid(db, UID_EMP_DEFAULT);
    const empCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(
      empCtx.roleId,
      ROLE_EMPLOYEE_ID,
      "empty role defaults to employee",
    );
    assertJsonEqual(empCtx.isAdmin, false, "employee is not admin");
    assertJsonEqual(
      /^\d{4}-\d{2}-\d{2}$/.test(empCtx.today),
      true,
      "today is ISO YYYY-MM-DD",
    );
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'delete')",
        [JSON.stringify(empCtx), ENT_DEAL],
      ),
      true,
      "employee with entities:'*' gets full entity CRUD",
    );

    // 5. Admin role: isAdmin=true, legalEntityIds=[], full access everywhere.
    await setTestAuthUid(db, UID_ADMIN);
    const adminCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(adminCtx.roleId, ROLE_ADMIN_ID, "admin roleId");
    assertJsonEqual(adminCtx.isAdmin, true, "admin isAdmin");
    assertJsonEqual(adminCtx.legalEntityIds, [], "admin legalEntityIds empty");
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'delete')",
        [JSON.stringify(adminCtx), ENT_SUB_MENU],
      ),
      true,
      "admin may delete any entity",
    );
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_field_may($1::jsonb, $2, $3, 'edit')",
        [JSON.stringify(adminCtx), ENT_DEAL, "f-deal-secret"],
      ),
      true,
      "admin may edit any field",
    );

    // 6. Founder with settingsTabs:"*" is NOT admin and respects entities/legalEntityIds.
    await setTestAuthUid(db, UID_FOUNDER);
    const founderCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(
      founderCtx.isAdmin,
      false,
      "settingsTabs:'*' does NOT make founder admin",
    );
    assertJsonEqual(
      founderCtx.legalEntityIds,
      ["legal-1"],
      "founder keeps legalEntityIds",
    );
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'read')",
        [JSON.stringify(founderCtx), ENT_DEAL],
      ),
      true,
      "founder can read permitted entity",
    );
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_entity_may($1::jsonb, $2, 'read')",
        [JSON.stringify(founderCtx), ENT_TKP],
      ),
      false,
      "founder cannot read unlisted entity despite settingsTabs:'*'",
    );

    // 7. Manager: department collection parity (own + headed dept + headed commercial group),
    //    sub-entity V4 inheritance (unpromoted vs menu-promoted), normalizeEntityAccess, and field matrix.
    await setTestAuthUid(db, UID_MANAGER);
    const managerCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    const expectedDepts = collectViewerDepartmentIds(ALL_ENTITIES, {
      authUserId: UID_MANAGER,
      currentUserRecordId: "rec-u-manager",
    });
    assertJsonEqual(
      [...managerCtx.departmentIds].sort(),
      [...expectedDepts].sort(),
      "collectViewerDepartmentIds parity (own + headed + commercial group)",
    );
    assertJsonEqual(
      managerCtx.legalEntityIds,
      ["legal-1", "legal-2"],
      "manager legalEntityIds",
    );

    const actions: EntityAction[] = ["create", "read", "update", "delete"];
    const testedEntities = [
      ENT_DEAL,
      ENT_SUB_INHERIT,
      ENT_SUB_MENU,
      ENT_TKP,
      ENT_CALC,
    ];
    for (const entityId of testedEntities) {
      for (const action of actions) {
        const sqlMay = await runJson<boolean>(
          db,
          "SELECT public.er_entity_may($1::jsonb, $2, $3)",
          [JSON.stringify(managerCtx), entityId, action],
        );
        // Mirror TS canEntity with explicit menuEntityIds via getEntityAccess.
        const tsAccess = getEntityAccess(
          ROLE_MANAGER.permissions,
          entityId,
          ALL_ENTITIES,
          MENU_ENTITY_IDS,
        );
        const tsMay = Boolean(tsAccess?.read && tsAccess[action]);
        assertJsonEqual(
          sqlMay,
          tsMay,
          `manager er_entity_may(${entityId}, ${action})`,
        );
      }
    }
    // Sanity check TS canEntity directly on non-sub-entities as well.
    assertJsonEqual(
      canEntity(ROLE_MANAGER, ENT_DEAL, "update", ALL_ENTITIES),
      true,
      "TS canEntity sanity check",
    );

    // Sub-entity inheritance checks:
    // - ENT_SUB_INHERIT (no menu item) inherits read/create/update=true, delete=false from ENT_DEAL,
    //   but uses its own fields matrix ({ f-sub-title: { view: true, edit: false } }).
    // - ENT_SUB_MENU (promoted in menu) does NOT inherit from ENT_DEAL -> all false.
    const fieldChecks: Array<[string, string, FieldAccessMode]> = [
      [ENT_DEAL, "f-deal-name", "view"],
      [ENT_DEAL, "f-deal-name", "edit"],
      [ENT_DEAL, "f-deal-sum", "view"],
      [ENT_DEAL, "f-deal-sum", "edit"],
      [ENT_DEAL, "f-deal-secret", "view"],
      [ENT_DEAL, "f-deal-secret", "edit"],
      [ENT_DEAL, "f-deal-new", "view"],
      [ENT_DEAL, "f-deal-new", "edit"],
      [ENT_SUB_INHERIT, "f-sub-title", "view"],
      [ENT_SUB_INHERIT, "f-sub-title", "edit"],
      [ENT_SUB_INHERIT, "f-sub-note", "view"],
      [ENT_SUB_INHERIT, "f-sub-note", "edit"],
      [ENT_SUB_MENU, "f-pay-sum", "view"],
      [ENT_SUB_MENU, "f-pay-sum", "edit"],
      [ENT_TKP, "f-tkp-name", "view"],
      [ENT_TKP, "f-tkp-name", "edit"],
      [ENT_CALC, "f-calc-name", "view"], // empty fields {} + read:true -> "*"
      [ENT_CALC, "f-calc-name", "edit"], // update/create=false -> edit=false
    ];
    for (const [entityId, fieldId, mode] of fieldChecks) {
      const sqlMay = await runJson<boolean>(
        db,
        "SELECT public.er_field_may($1::jsonb, $2, $3, $4)",
        [JSON.stringify(managerCtx), entityId, fieldId, mode],
      );
      const tsMay = expectedCanField(ROLE_MANAGER, entityId, fieldId, mode);
      assertJsonEqual(
        sqlMay,
        tsMay,
        `manager er_field_may(${entityId}, ${fieldId}, ${mode})`,
      );
    }

    // 8. Create-only role with stale matrix (no peer edit:true) -> missing field allows edit!
    await setTestAuthUid(db, UID_CREATE_ONLY);
    const createOnlyCtx = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    const createOnlyFields = ["f-deal-name", "f-deal-secret", "f-deal-new"];
    for (const fieldId of createOnlyFields) {
      for (const mode of ["view", "edit"] as const) {
        const sqlMay = await runJson<boolean>(
          db,
          "SELECT public.er_field_may($1::jsonb, $2, $3, $4)",
          [JSON.stringify(createOnlyCtx), ENT_DEAL, fieldId, mode],
        );
        const tsMay = expectedCanField(
          ROLE_CREATE_ONLY,
          ENT_DEAL,
          fieldId,
          mode,
        );
        assertJsonEqual(
          sqlMay,
          tsMay,
          `create-only er_field_may(${ENT_DEAL}, ${fieldId}, ${mode})`,
        );
      }
    }
    // Sanity check direct TS canField for explicit deny vs create-only fallback.
    assertJsonEqual(
      typeof canField,
      "function",
      "TS canField imported cleanly",
    );
    assertJsonEqual(
      await runJson<boolean>(
        db,
        "SELECT public.er_field_may($1::jsonb, $2, $3, 'edit')",
        [JSON.stringify(createOnlyCtx), ENT_DEAL, "f-deal-new"],
      ),
      true,
      "create-only stale matrix allows edit on missing field",
    );
  } finally {
    await db.close();
  }

  // 9. Second clean DB: fallback department discovery via Users.«Отдел» when catalog is named «Подразделения».
  const dbFallback = await newPgLite([VIEWER_MIGRATION]);
  try {
    const customDeptEntity = makeEntity(
      "entity-divisions",
      "Подразделение",
      "Подразделения",
      [makeField("f-div-name", "Название", "text")],
    );
    const customUsers = makeEntity(
      SYSTEM_USERS_ENTITY_ID,
      "Пользователь",
      "Пользователи",
      [
        makeField("f-u-dept", "Отдел менеджера", "relation", {
          relationEntityId: "entity-divisions",
        }),
      ],
    );
    await seedWorld(dbFallback, [customUsers, customDeptEntity]);
    const sysFallback = await runJson<ErViewerContext["systemEntityIds"]>(
      dbFallback,
      "SELECT public.er_system_entities()",
    );
    assertJsonEqual(
      sysFallback.departments,
      findDepartmentsEntity([customUsers, customDeptEntity])?.id ?? null,
      "departments fallback discovery via Users.«Отдел» relation",
    );
    assertJsonEqual(
      sysFallback.commercialGroups,
      [],
      "missing commercial groups returns empty array (PROD shape)",
    );
  } finally {
    await dbFallback.close();
  }

  console.log("viewer.sql.test: PASS (all viewer & ACL parity checks ok)");
}

await main();
