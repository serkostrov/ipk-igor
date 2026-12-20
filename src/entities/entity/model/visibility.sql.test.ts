/**
 * SQL kernel record visibility (V1–V12) & mutation guard parity tests (Stream A, A-08)
 * on in-memory PGlite. Cross-checks `er_record_visible` and `er_record_may` against
 * the TypeScript reference (`permissions.ts`, `own-scope.ts`, `departments.ts`,
 * `legal-entities.ts`, `parent-visibility.ts`, `hardcode-tkp-gip.ts`,
 * `field-value.ts`, `project-task-edit-policy.ts`).
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  getEntityAccess,
  isAdminRole,
  ROLE_ADMIN_ID,
  roleLegalEntityIds,
  type EntityAccess,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import {
  isTkpAnalysisEntity,
  isTkpLeadChiefUser,
  isTkpLeadManagerUser,
  tkpRecordVisibleViaDeptCalculationScope,
} from "../lib/hardcode-tkp-gip";
import {
  collectViewerDepartmentIds,
  findDepartmentsEntity,
  recordMatchesDepartmentScope,
} from "./departments";
import type { ErViewerContext } from "./er-types";
import { getEntityValueContext, matchesEntityConditions } from "./field-value";
import {
  findLegalEntitiesEntity,
  recordMatchesLegalEntityScope,
} from "./legal-entities";
import { recordMatchesOwnScope } from "./own-scope";
import { recordMatchesParentVisibility } from "./parent-visibility";
import { viewerMayEditProjectTaskRecord } from "./project-task-edit-policy";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const VISIBILITY_MIGRATION = "20261218192001_er_30_visibility.sql";
const TASK_MEETINGS_MIGRATION = "20261220220000_task_meetings.sql";
const TASK_MEETING_GUARDS_MIGRATION = "20261221003000_task_meeting_guards.sql";
const TASK_MEETINGS_ENTITY_MIGRATION =
  "20261221020000_task_meetings_separate_entity.sql";

const UID_ADMIN = "11111111-1111-4111-8111-111111111111";
const UID_MANAGER = "22222222-2222-4222-8222-222222222222";
const UID_OWNER = "33333333-3333-4333-8333-333333333333";
const UID_FILTER = "44444444-4444-4444-8444-444444444444";
const UID_FOUNDER = "55555555-5555-4555-8555-555555555555";
const UID_STAR = "66666666-6666-4666-8666-666666666666";
const UID_NO_DEPT = "77777777-7777-4777-8777-777777777777";
const UID_NO_ROLE = "88888888-8888-4888-8888-888888888888";
const UID_GIP = "99999999-9999-4999-8999-999999999999";
const UID_NO_CALC_READ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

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
  extra: Partial<Pick<EntityRecord, "authUserId" | "createdBy">> = {},
): EntityRecord {
  return {
    id,
    values,
    authUserId: extra.authUserId ?? null,
    createdBy: extra.createdBy ?? null,
    createdAt: "2026-01-01T00:00:00.000Z",
    schemaVersion: 1,
  };
}

function accessRow(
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

async function seedWorld(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entities: readonly Entity[],
  roles: readonly Role[],
  menuDoc: Record<string, unknown>,
) {
  let tsOffset = 0;
  for (const entity of entities) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
      parentEntityId: entity.parentEntityId ?? null,
      systemKey: entity.systemKey ?? null,
      tableParentFieldId: entity.tableParentFieldId ?? null,
      tableNestedEntityId: entity.tableNestedEntityId ?? null,
      views: entity.views,
      defaultView: entity.defaultView,
      fields: entity.fields,
      tabs: entity.tabs,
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
        `INSERT INTO public.entity_records (id, entity_id, field_values, auth_user_id, created_by)
         VALUES ($1, $2, $3::jsonb, $4::uuid, $5)`,
        [
          rec.id,
          entity.id,
          JSON.stringify(rec.values),
          rec.authUserId ?? null,
          rec.createdBy ?? null,
        ],
      );
    }
  }

  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('roles', $1::jsonb)",
    [JSON.stringify({ roles })],
  );
  await db.query(
    "INSERT INTO public.app_documents (key, value) VALUES ('menu', $1::jsonb)",
    [JSON.stringify(menuDoc)],
  );
}

/**
 * Pure TS oracle mirroring `permissions.ts` (`canViewRecordForDataScope` +
 * `canViewRecordForLegalEntitiesAllowingOwn`) with explicit `entities` and
 * `menuEntityIds` (no global browser store).
 */
async function tsExpectedVisible(
  role: Role | null,
  entity: Entity,
  record: EntityRecord,
  ctx: {
    entities: readonly Entity[];
    menuEntityIds: ReadonlySet<string>;
    authUserId: string | null;
    currentUserRecordId: string | null;
  },
): Promise<boolean> {
  const valueContext = getEntityValueContext(
    ctx.entities,
    ctx.currentUserRecordId,
  );
  const viewerDepts = collectViewerDepartmentIds(ctx.entities, {
    authUserId: ctx.authUserId,
    currentUserRecordId: ctx.currentUserRecordId,
  });

  const canRead = (entityId: string): boolean => {
    if (!role) return false;
    if (isAdminRole(role)) return true;
    return Boolean(
      getEntityAccess(
        role.permissions,
        entityId,
        ctx.entities,
        ctx.menuEntityIds,
      )?.read,
    );
  };

  const scopeOf = (entityId: string) => {
    if (!role) return "own" as const;
    if (isAdminRole(role)) return "all" as const;
    return (
      getEntityAccess(
        role.permissions,
        entityId,
        ctx.entities,
        ctx.menuEntityIds,
      )?.scope ?? ("own" as const)
    );
  };

  const scopeFilterOf = (entityId: string) => {
    if (!role || isAdminRole(role)) return [];
    return (
      getEntityAccess(
        role.permissions,
        entityId,
        ctx.entities,
        ctx.menuEntityIds,
      )?.scopeFilter ?? []
    );
  };

  const matchesDirect = async (
    ent: Entity,
    rec: EntityRecord,
  ): Promise<boolean> => {
    if (!role) return false;
    if (isAdminRole(role)) return true;
    const scope = scopeOf(ent.id);
    if (scope === "all") return true;
    if (scope === "own") {
      return recordMatchesOwnScope(ent, rec, {
        authUserId: ctx.authUserId,
        currentUserRecordId: ctx.currentUserRecordId,
        entities: ctx.entities,
        valueContext,
      });
    }
    if (scope === "department") {
      return recordMatchesDepartmentScope(
        ent,
        rec,
        viewerDepts,
        findDepartmentsEntity(ctx.entities),
        ctx.entities,
        {
          authUserId: ctx.authUserId,
          currentUserRecordId: ctx.currentUserRecordId,
          valueContext,
        },
      );
    }
    if (scope === "filter") {
      const conds = scopeFilterOf(ent.id);
      if (conds.length === 0) return false;
      return matchesEntityConditions(valueContext, ent, rec, conds, null, {
        missingFieldFails: true,
        authUserId: ctx.authUserId,
      });
    }
    return true;
  };

  const dataScopeVisible = async (
    ent: Entity,
    rec: EntityRecord,
    depth: number,
    visiting: Set<string>,
  ): Promise<boolean> => {
    if (!role) return false;
    if (isAdminRole(role)) return true;
    if (!canRead(ent.id)) return false;
    if (await matchesDirect(ent, rec)) return true;

    const visitKey = `${ent.id}:${rec.id}`;
    const scope = scopeOf(ent.id);
    if (
      isTkpAnalysisEntity(ent) &&
      scope !== "filter" &&
      !visiting.has(visitKey)
    ) {
      visiting.add(visitKey);
      const viaDeptCalc = await tkpRecordVisibleViaDeptCalculationScope({
        tkpEntity: ent,
        tkpRecord: rec,
        entities: ctx.entities,
        isDeptCalcInScope: async (deptCalcEntity, child) => {
          if (!canRead(deptCalcEntity.id)) return false;
          return matchesDirect(deptCalcEntity, child);
        },
      });
      if (viaDeptCalc) return true;
      const viewerIds = [ctx.currentUserRecordId, ctx.authUserId].filter(
        (id): id is string => Boolean(id?.trim()),
      );
      for (const userId of viewerIds) {
        if (
          await isTkpLeadChiefUser({
            hostEntity: ent,
            hostValues: rec.values,
            entities: ctx.entities,
            userId,
          })
        ) {
          return true;
        }
        if (
          await isTkpLeadManagerUser({
            hostEntity: ent,
            hostValues: rec.values,
            entities: ctx.entities,
            userId,
          })
        ) {
          return true;
        }
      }
    }

    return recordMatchesParentVisibility(
      ent,
      rec,
      ctx.entities,
      (parentEnt, parentRec, nextDepth) =>
        dataScopeVisible(parentEnt, parentRec, nextDepth, visiting),
      depth,
      visiting,
    );
  };

  const dsOk = await dataScopeVisible(entity, record, 0, new Set<string>());
  if (!dsOk) return false;

  if (!role || isAdminRole(role)) return true;
  const allowedLegal = roleLegalEntityIds(role);
  if (allowedLegal.length === 0) return true;
  const legalOk = await recordMatchesLegalEntityScope(
    entity,
    record,
    allowedLegal,
    findLegalEntitiesEntity(ctx.entities),
    ctx.entities,
  );
  if (legalOk) return true;
  if (scopeOf(entity.id) !== "own") return false;
  return recordMatchesOwnScope(entity, record, {
    authUserId: ctx.authUserId,
    currentUserRecordId: ctx.currentUserRecordId,
    entities: ctx.entities,
    valueContext,
  });
}

async function tsExpectedMay(
  role: Role | null,
  entity: Entity,
  record: EntityRecord,
  action: "update" | "delete",
  ctx: {
    entities: readonly Entity[];
    menuEntityIds: ReadonlySet<string>;
    authUserId: string | null;
    currentUserRecordId: string | null;
  },
): Promise<boolean> {
  if (!role) return false;
  const admin = isAdminRole(role);
  const access = admin
    ? null
    : getEntityAccess(
        role.permissions,
        entity.id,
        ctx.entities,
        ctx.menuEntityIds,
      );
  if (!admin && !(access?.read && access[action])) return false;
  const visible = await tsExpectedVisible(role, entity, record, ctx);
  if (!visible) return false;
  return viewerMayEditProjectTaskRecord(entity, record, {
    authUserId: ctx.authUserId,
    currentUserRecordId: ctx.currentUserRecordId,
    isAdmin: admin,
  });
}

async function sqlVisible(
  db: Awaited<ReturnType<typeof newPgLite>>,
  viewer: ErViewerContext,
  recordId: string,
): Promise<boolean> {
  return runJson<boolean>(
    db,
    `SELECT public.er_record_visible($1::jsonb, r)
     FROM public.entity_records r
     WHERE r.id = $2`,
    [JSON.stringify(viewer), recordId],
  );
}

async function sqlMay(
  db: Awaited<ReturnType<typeof newPgLite>>,
  viewer: ErViewerContext,
  recordId: string,
  action: "update" | "delete",
): Promise<boolean> {
  return runJson<boolean>(
    db,
    `SELECT public.er_record_may($1::jsonb, r, $3)
     FROM public.entity_records r
     WHERE r.id = $2`,
    [JSON.stringify(viewer), recordId, action],
  );
}

// =========================================================================
// World 1: full schema exercising V1–V12, sub-entities, TKP, cycles, Tasks
// =========================================================================

const ENT_DEPT = "entity-dept";
const ENT_LEGAL = "entity-legal";
const ENT_CG = "entity-comm-group";
const ENT_LEAD = "entity-lead";
const ENT_TKP = "entity-tkp";
const ENT_CALC = "entity-dept-calc";
const ENT_DEAL = "entity-deal";
const ENT_SUB_INHERIT = "entity-deal-sub-inherit";
const ENT_SUB_MENU = "entity-deal-sub-menu";
const ENT_OWN_TEST = "entity-own-test";
const ENT_BRIDGE = "entity-bridge";
const ENT_DEPT_FALLBACK = "entity-dept-fallback";
const ENT_NO_DEPT_PATH = "entity-notes";
const ENT_FILTER = "entity-filter-test";
const ENT_PARENT = "entity-project";
const ENT_CHILD_BELONG = "entity-child-belong";
const ENT_CHILD_CASCADE = "entity-child-cascade";
const ENT_CHILD_TABLE_PARENT = "entity-child-tparent";
const ENT_CHILD_NESTED = "entity-child-nested";
const ENT_CHILD_PLAIN_REF = "entity-child-plain-ref";
const ENT_CHILD_CAT_OWNER = "entity-child-cat-owner";
const ENT_CYCLE_A = "entity-cycle-a";
const ENT_CYCLE_B = "entity-cycle-b";
const ENT_TASKS = "entity-tasks";

const LEGAL_CIPK = "le-cipk";
const LEGAL_AI = "le-ai";

const USERS_ENTITY = makeEntity(
  SYSTEM_USERS_ENTITY_ID,
  "Пользователь",
  "Пользователи",
  [
    makeField("f-u-name", "ФИО", "text", { locked: true }),
    makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
    makeField("f-u-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-u-le", "Юрлицо", "relation", { relationEntityId: ENT_LEGAL }),
  ],
  [
    makeRecord(
      "u-admin",
      { "f-u-name": "Админ", [SYSTEM_USERS_FIELD_ROLE_ID]: ROLE_ADMIN_ID },
      { authUserId: UID_ADMIN },
    ),
    makeRecord(
      "u-manager",
      {
        "f-u-name": "Менеджер",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
        "f-u-dept": "dept-1",
      },
      { authUserId: UID_MANAGER },
    ),
    makeRecord(
      "u-owner",
      {
        "f-u-name": "Сотрудник Own",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-owner",
        "f-u-dept": "dept-1",
      },
      { authUserId: UID_OWNER },
    ),
    makeRecord(
      "u-filter",
      {
        "f-u-name": "Аналитик Filter",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-filter",
        "f-u-dept": "dept-2",
      },
      { authUserId: UID_FILTER },
    ),
    makeRecord(
      "u-founder",
      {
        "f-u-name": "Учредитель",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-founder",
      },
      { authUserId: UID_FOUNDER },
    ),
    makeRecord(
      "u-star",
      {
        "f-u-name": "Звёздочка",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-star",
      },
      { authUserId: UID_STAR },
    ),
    makeRecord(
      "u-no-dept",
      {
        "f-u-name": "Без отдела",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
      },
      { authUserId: UID_NO_DEPT },
    ),
    makeRecord(
      "u-no-role",
      {
        "f-u-name": "Битая роль",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-missing",
      },
      { authUserId: UID_NO_ROLE },
    ),
    makeRecord(
      "u-gip",
      {
        "f-u-name": "Главный инженер",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-owner",
        "f-u-dept": "dept-2",
      },
      { authUserId: UID_GIP },
    ),
    makeRecord(
      "u-no-calc-read",
      {
        "f-u-name": "Без доступа к расчетам",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-no-calc-read",
        "f-u-dept": "dept-1",
      },
      { authUserId: UID_NO_CALC_READ },
    ),
    makeRecord("u-other", {
      "f-u-name": "Чужой",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-owner",
      "f-u-dept": "dept-99",
      "f-u-le": LEGAL_AI,
    }),
  ],
);

const DEPT_ENTITY = makeEntity(
  ENT_DEPT,
  "Отдел",
  "Отделы",
  [
    makeField("f-dept-name", "Название", "text", { locked: true }),
    makeField("f-dept-head", "Руководитель отдела", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("dept-1", { "f-dept-name": "Продажи" }),
    makeRecord("dept-2", {
      "f-dept-name": "Проектирование",
      "f-dept-head": "u-manager",
    }),
    makeRecord("dept-3", { "f-dept-name": "КГ-Отдел" }),
    makeRecord("dept-99", { "f-dept-name": "Чужой отдел" }),
  ],
);

const LEGAL_ENTITY = makeEntity(
  ENT_LEGAL,
  "Юрлицо",
  "Юрлица",
  [makeField("f-le-name", "Название", "text", { locked: true })],
  [
    makeRecord(LEGAL_CIPK, { "f-le-name": "ИПК" }),
    makeRecord(LEGAL_AI, { "f-le-name": "АИ" }),
  ],
  { systemKey: "legal_entities" },
);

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
    makeRecord("cg-1", { "f-cg-head": "u-manager", "f-cg-dept": "dept-3" }),
    makeRecord("cg-other", { "f-cg-head": "u-other", "f-cg-dept": "dept-99" }),
  ],
);

const BRIDGE_ENTITY = makeEntity(
  ENT_BRIDGE,
  "Бридж",
  "Бриджи",
  [
    makeField("f-br-owner", "Ответственный", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-br-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
  ],
  [
    makeRecord("br-mine", { "f-br-owner": "u-owner", "f-br-dept": "dept-1" }),
    makeRecord("br-other", { "f-br-owner": "u-other", "f-br-dept": "dept-99" }),
  ],
);

const OWN_TEST_ENTITY = makeEntity(
  ENT_OWN_TEST,
  "Тест Own",
  "Тесты Own",
  [
    makeField("f-own-assignee", "Исполнитель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-own-observer-off", "Наблюдатель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
      ownScope: false,
    }),
    makeField("f-own-same-lkp-off", "Имя наблюдателя (off)", "lookup", {
      lookup: {
        relationFieldId: "f-own-observer-off",
        targetFieldId: "f-u-name",
      },
    }),
    makeField("f-own-same-lkp-on", "Имя наблюдателя (on)", "lookup", {
      ownScope: true,
      lookup: {
        relationFieldId: "f-own-observer-off",
        targetFieldId: "f-u-name",
      },
    }),
    makeField("f-own-bridge", "Бридж", "relation", {
      relationEntityId: ENT_BRIDGE,
    }),
    makeField("f-own-via-bridge-name", "ФИО ответственного бриджа", "lookup", {
      lookup: {
        relationFieldId: "f-own-bridge",
        viaFieldId: "f-br-owner",
        targetFieldId: "f-u-name",
      },
    }),
    makeField("f-own-via-bridge-rel-off", "Ссылка на отв (off)", "lookup", {
      lookup: {
        relationFieldId: "f-own-bridge",
        targetFieldId: "f-br-owner",
      },
    }),
    makeField("f-own-via-bridge-rel-on", "Ссылка на отв (on)", "lookup", {
      ownScope: true,
      lookup: {
        relationFieldId: "f-own-bridge",
        targetFieldId: "f-br-owner",
      },
    }),
    makeField("f-own-le", "Юрлицо", "relation", {
      relationEntityId: ENT_LEGAL,
    }),
  ],
  [
    makeRecord("own-direct", {
      "f-own-assignee": "u-owner",
      "f-own-le": LEGAL_CIPK,
    }),
    makeRecord("own-direct-foreign-le", {
      "f-own-assignee": "u-owner",
      "f-own-le": LEGAL_AI, // V12 own bypass!
    }),
    makeRecord("own-observer-excluded", {
      "f-own-observer-off": "u-owner",
      "f-own-le": LEGAL_CIPK,
    }),
    makeRecord("own-via-bridge", {
      "f-own-bridge": "br-mine",
      "f-own-le": LEGAL_CIPK,
    }),
    makeRecord(
      "own-created-by",
      { "f-own-le": LEGAL_CIPK },
      { createdBy: UID_OWNER },
    ),
    makeRecord("own-foreign", {
      "f-own-assignee": "u-other",
      "f-own-bridge": "br-other",
      "f-own-le": LEGAL_CIPK,
    }),
  ],
);

// Separate entity specifically to test same-entity lookup ownScope=true vs default
const ENT_OWN_SAME_LKP_OFF = "entity-own-lkp-off";
const OWN_SAME_LKP_OFF_ENTITY = makeEntity(
  ENT_OWN_SAME_LKP_OFF,
  "Тест Own SameLkp Off",
  "Тесты Own SameLkp Off",
  [
    makeField("f-sl-obs", "Наблюдатель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
      ownScope: false,
    }),
    makeField("f-sl-lkp", "ФИО наблюдателя", "lookup", {
      // ownScope undefined -> same-entity user display lookup must NOT participate
      lookup: { relationFieldId: "f-sl-obs", targetFieldId: "f-u-name" },
    }),
  ],
  [makeRecord("sl-off-1", { "f-sl-obs": "u-owner" })],
);

const DEAL_ENTITY = makeEntity(
  ENT_DEAL,
  "Сделка",
  "Сделки",
  [
    makeField("f-deal-name", "Название", "text", { locked: true }),
    makeField("f-deal-dept", "Отдел", "relation", {
      relationEntityId: ENT_DEPT,
    }),
    makeField("f-deal-cg", "Группа", "relation", { relationEntityId: ENT_CG }),
    makeField("f-deal-bridge", "Бридж", "relation", {
      relationEntityId: ENT_BRIDGE,
    }),
    makeField("f-deal-dept-lkp", "Отдел из бриджа", "lookup", {
      lookup: { relationFieldId: "f-deal-bridge", targetFieldId: "f-br-dept" },
    }),
    makeField("f-deal-le", "Юрлицо", "relation", {
      relationEntityId: ENT_LEGAL,
    }),
    makeField("f-deal-user", "Менеджер", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("deal-dept1-cipk", {
      "f-deal-name": "Моя сделка",
      "f-deal-dept": "dept-1",
      "f-deal-le": LEGAL_CIPK,
    }),
    makeRecord("deal-dept1-ai", {
      "f-deal-name": "Чужое ЮЛ",
      "f-deal-dept": "dept-1",
      "f-deal-le": LEGAL_AI,
    }),
    makeRecord("deal-dept1-nole", {
      "f-deal-name": "Черновик без ЮЛ",
      "f-deal-dept": "dept-1",
      "f-deal-le": "",
    }),
    makeRecord("deal-dept99-cipk", {
      "f-deal-name": "Чужой отдел",
      "f-deal-dept": "dept-99",
      "f-deal-le": LEGAL_CIPK,
    }),
    makeRecord("deal-orphan", {
      "f-deal-name": "Сирота без отдела",
      "f-deal-dept": "",
      "f-deal-le": LEGAL_CIPK,
    }),
    makeRecord("deal-via-cg", {
      "f-deal-name": "Через КГ",
      "f-deal-cg": "cg-1",
      "f-deal-le": LEGAL_CIPK,
    }),
    makeRecord("deal-via-lkp", {
      "f-deal-name": "Через lookup отдела",
      "f-deal-bridge": "br-mine",
      "f-deal-le": LEGAL_CIPK,
    }),
  ],
);

const SUB_INHERIT_ENTITY = makeEntity(
  ENT_SUB_INHERIT,
  "Этап сделки",
  "Этапы сделки",
  [
    makeField("f-si-name", "Название", "text", { locked: true }),
    makeField("f-si-deal", "Сделка", "relation", {
      relationEntityId: ENT_DEAL,
    }),
  ],
  [
    makeRecord("si-ok", {
      "f-si-name": "Этап 1",
      "f-si-deal": "deal-dept1-cipk",
    }),
    makeRecord("si-bad", {
      "f-si-name": "Этап 2",
      "f-si-deal": "deal-dept99-cipk",
    }),
  ],
  { parentEntityId: ENT_DEAL },
);

const SUB_MENU_ENTITY = makeEntity(
  ENT_SUB_MENU,
  "Оплата сделки",
  "Оплаты сделки",
  [
    makeField("f-sm-name", "Название", "text", { locked: true }),
    makeField("f-sm-deal", "Сделка", "relation", {
      relationEntityId: ENT_DEAL,
    }),
  ],
  [
    makeRecord("sm-1", {
      "f-sm-name": "Оплата 1",
      "f-sm-deal": "deal-dept1-cipk",
    }),
  ],
  { parentEntityId: ENT_DEAL },
);

// Entity with NO structural dept binding -> uses responsible-user fallback
const DEPT_FALLBACK_ENTITY = makeEntity(
  ENT_DEPT_FALLBACK,
  "Заявка",
  "Заявки",
  [
    makeField("f-fb-mgr", "Менеджер", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("fb-mine", { "f-fb-mgr": "u-owner" }), // u-owner is in dept-1 (manager's dept)
    makeRecord("fb-other", { "f-fb-mgr": "u-other" }), // dept-99
  ],
);

// Entity with NO path to departments or legal entities (only Users link)
const NO_DEPT_PATH_ENTITY = makeEntity(
  ENT_NO_DEPT_PATH,
  "Заметка",
  "Заметки",
  [
    makeField("f-note-text", "Текст", "text"),
    makeField("f-note-author", "Автор", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("note-1", {
      "f-note-text": "Привет",
      "f-note-author": "u-other",
    }),
  ],
);

// Entity for V8 scope: "filter"
const FILTER_ENTITY = makeEntity(
  ENT_FILTER,
  "Фильтруемая",
  "Фильтруемые",
  [
    makeField("f-flt-name", "Название", "text", { locked: true }),
    makeField("f-flt-status", "Статус", "list", {
      listOptions: [
        { id: "st-open", name: "Открыта", color: "", parentOptionId: null },
        {
          id: "st-done",
          name: "Закрыта",
          color: "",
          parentOptionId: null,
          final: true,
        },
      ],
    }),
    makeField("f-flt-dept", "Отдел", "relation", {
      relationEntityId: ENT_DEPT,
    }),
    makeField("f-flt-flag", "Активно", "boolean"),
    makeField("f-flt-amount", "Сумма", "number"),
    makeField("f-flt-tags", "Теги", "list", { listMultiple: true }),
  ],
  [
    makeRecord("flt-pass", {
      "f-flt-name": "Проект Альфа",
      "f-flt-status": "st-open",
      "f-flt-dept": "dept-2",
      "f-flt-flag": "true",
      "f-flt-amount": "1500",
      "f-flt-tags": "[]",
    }),
    makeRecord("flt-fail-status", {
      "f-flt-name": "Проект Альфа",
      "f-flt-status": "st-done",
      "f-flt-dept": "dept-2",
      "f-flt-flag": "true",
      "f-flt-amount": "1500",
      "f-flt-tags": "[]",
    }),
    makeRecord("flt-fail-dept", {
      "f-flt-name": "Проект Альфа",
      "f-flt-status": "st-open",
      "f-flt-dept": "dept-1",
      "f-flt-flag": "true",
      "f-flt-amount": "1500",
      "f-flt-tags": "[]",
    }),
    makeRecord("flt-fail-amount", {
      "f-flt-name": "Проект Альфа",
      "f-flt-status": "st-open",
      "f-flt-dept": "dept-2",
      "f-flt-flag": "true",
      "f-flt-amount": "500",
      "f-flt-tags": "[]",
    }),
    makeRecord("flt-fail-empty-tags", {
      "f-flt-name": "Проект Альфа",
      "f-flt-status": "st-open",
      "f-flt-dept": "dept-2",
      "f-flt-flag": "true",
      "f-flt-amount": "1500",
      "f-flt-tags": '["tag-1"]',
    }),
  ],
);

// V9 & V10: Lead -> TKP Analysis <-> Dept Calculations
const LEAD_ENTITY = makeEntity(
  ENT_LEAD,
  "Лид",
  "Лиды",
  [
    makeField("f-lead-name", "Название", "text", { locked: true }),
    makeField("f-lead-gip", "Главный инженер", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-lead-mgr", "Менеджер", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("lead-gip", { "f-lead-name": "Лид ГИП", "f-lead-gip": "u-gip" }),
    makeRecord("lead-mgr", {
      "f-lead-name": "Лид Менеджер",
      "f-lead-mgr": "u-owner",
    }),
    makeRecord("lead-other", {
      "f-lead-name": "Чужой лид",
      "f-lead-gip": "u-other",
      "f-lead-mgr": "u-other",
    }),
  ],
);

const TKP_ENTITY = makeEntity(
  ENT_TKP,
  "Разбор ТКП",
  "Разборы ТКП",
  [
    makeField("f-tkp-name", "Название", "text", { locked: true }),
    makeField("f-tkp-owner", "Ответственный", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-tkp-lead", "Лид", "relation", { relationEntityId: ENT_LEAD }),
  ],
  [
    makeRecord("tkp-via-calc", {
      "f-tkp-name": "ТКП через расчёт",
      "f-tkp-owner": "u-other",
      "f-tkp-lead": "lead-other",
    }),
    makeRecord("tkp-via-gip", {
      "f-tkp-name": "ТКП через ГИП",
      "f-tkp-owner": "u-other",
      "f-tkp-lead": "lead-gip",
    }),
    makeRecord("tkp-via-mgr", {
      "f-tkp-name": "ТКП через Менеджера",
      "f-tkp-owner": "u-other",
      "f-tkp-lead": "lead-mgr",
    }),
    makeRecord("tkp-foreign", {
      "f-tkp-name": "Чужое ТКП",
      "f-tkp-owner": "u-other",
      "f-tkp-lead": "lead-other",
    }),
  ],
);

const CALC_ENTITY = makeEntity(
  ENT_CALC,
  "Расчет отдела",
  "Расчеты отделов",
  [
    makeField("f-calc-name", "Название", "text", { locked: true }),
    makeField("f-calc-tkp", "Разбор ТКП", "relation", {
      relationEntityId: ENT_TKP,
    }),
    makeField("f-calc-dept", "Отдел", "relation", {
      relationEntityId: ENT_DEPT,
    }),
    makeField("f-calc-exec", "Исполнитель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("calc-1", {
      "f-calc-name": "Расчёт 1",
      "f-calc-tkp": "tkp-via-calc",
      "f-calc-dept": "dept-1",
      "f-calc-exec": "u-owner",
    }),
    makeRecord("calc-foreign", {
      "f-calc-name": "Чужой расчёт",
      "f-calc-tkp": "tkp-foreign",
      "f-calc-dept": "dept-99",
      "f-calc-exec": "u-other",
    }),
  ],
);

// V11: parent visibility inheritance (including parent passing data-scope but failing V12 legal gate!)
const PARENT_ENTITY = makeEntity(
  ENT_PARENT,
  "Проект",
  "Проекты",
  [
    makeField("f-pr-name", "Название", "text", { locked: true }),
    makeField("f-pr-owner", "Руководитель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-pr-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-pr-le", "Юрлицо", "relation", { relationEntityId: ENT_LEGAL }),
  ],
  [
    makeRecord("pr-mine-cipk", {
      "f-pr-name": "Мой проект ИПК",
      "f-pr-owner": "u-owner",
      "f-pr-dept": "dept-1",
      "f-pr-le": LEGAL_CIPK,
    }),
    // Passes data-scope for u-manager (dept-1), FAILS V12 legal gate (LEGAL_AI)!
    makeRecord("pr-dept1-foreign-le", {
      "f-pr-name": "Проект dept-1 чужое ЮЛ",
      "f-pr-owner": "u-other",
      "f-pr-dept": "dept-1",
      "f-pr-le": LEGAL_AI,
    }),
    makeRecord("pr-foreign", {
      "f-pr-name": "Чужой проект",
      "f-pr-owner": "u-other",
      "f-pr-dept": "dept-99",
      "f-pr-le": LEGAL_CIPK,
    }),
  ],
  { tableNestedEntityId: ENT_CHILD_NESTED },
);

const CHILD_BELONG_ENTITY = makeEntity(
  ENT_CHILD_BELONG,
  "Подэлемент Belonging",
  "Подэлементы Belonging",
  [
    makeField("f-cb-parent", "Проект", "belonging", {
      relationEntityId: ENT_PARENT,
    }),
    makeField("f-cb-le", "Юрлицо", "relation", { relationEntityId: ENT_LEGAL }),
  ],
  [
    makeRecord("cb-from-visible-parent", {
      "f-cb-parent": "pr-mine-cipk",
      "f-cb-le": LEGAL_CIPK,
    }),
    // Parent fails V12 legal gate (LEGAL_AI) but passes data-scope (dept-1);
    // child itself has LEGAL_CIPK -> MUST BE VISIBLE via V11 (data-scope-only recursion)!
    makeRecord("cb-from-foreign-le-parent", {
      "f-cb-parent": "pr-dept1-foreign-le",
      "f-cb-le": LEGAL_CIPK,
    }),
    makeRecord("cb-from-hidden-parent", {
      "f-cb-parent": "pr-foreign",
      "f-cb-le": LEGAL_CIPK,
    }),
  ],
);

const CHILD_CASCADE_ENTITY = makeEntity(
  ENT_CHILD_CASCADE,
  "Подэлемент Cascade",
  "Подэлементы Cascade",
  [
    makeField("f-cc-parent", "Проект", "relation", {
      relationEntityId: ENT_PARENT,
      relationCascadeDelete: true,
    }),
  ],
  [
    makeRecord("cc-ok", { "f-cc-parent": "pr-mine-cipk" }),
    makeRecord("cc-bad", { "f-cc-parent": "pr-foreign" }),
  ],
);

const CHILD_TABLE_PARENT_ENTITY = makeEntity(
  ENT_CHILD_TABLE_PARENT,
  "Подэлемент TableParent",
  "Подэлементы TableParent",
  [
    makeField("f-ct-parent", "Проект", "relation", {
      relationEntityId: ENT_PARENT,
    }),
  ],
  [
    makeRecord("ct-ok", { "f-ct-parent": "pr-mine-cipk" }),
    makeRecord("ct-bad", { "f-ct-parent": "pr-foreign" }),
  ],
  { tableParentFieldId: "f-ct-parent" },
);

const CHILD_NESTED_ENTITY = makeEntity(
  ENT_CHILD_NESTED,
  "Вложенная строка",
  "Вложенные строки",
  [
    makeField("f-cn-parent", "Проект", "relation", {
      relationEntityId: ENT_PARENT,
    }),
  ],
  [
    makeRecord("cn-ok", { "f-cn-parent": "pr-mine-cipk" }),
    makeRecord("cn-bad", { "f-cn-parent": "pr-foreign" }),
  ],
);

const CHILD_PLAIN_REF_ENTITY = makeEntity(
  ENT_CHILD_PLAIN_REF,
  "Обычная ссылка",
  "Обычные ссылки",
  [
    // Plain relation (not belonging, not cascade, not tableParent, not parentEntityId, not nested)
    makeField("f-cp-parent", "Проект", "relation", {
      relationEntityId: ENT_PARENT,
    }),
  ],
  [makeRecord("cp-no-inherit", { "f-cp-parent": "pr-mine-cipk" })],
);

const CHILD_CAT_OWNER_ENTITY = makeEntity(
  ENT_CHILD_CAT_OWNER,
  "Запись справочника",
  "Записи справочника",
  [
    // Belonging to a catalog (Departments) must NOT grant parent visibility inheritance
    makeField("f-cco-dept", "Отдел", "belonging", {
      relationEntityId: ENT_DEPT,
    }),
  ],
  [makeRecord("cco-no-inherit", { "f-cco-dept": "dept-1" })],
);

const CYCLE_A_ENTITY = makeEntity(
  ENT_CYCLE_A,
  "Цикл А",
  "Циклы А",
  [
    makeField("f-ca-b", "Цикл Б", "belonging", {
      relationEntityId: ENT_CYCLE_B,
    }),
  ],
  [makeRecord("cyc-a-1", { "f-ca-b": "cyc-b-1" })],
);

const CYCLE_B_ENTITY = makeEntity(
  ENT_CYCLE_B,
  "Цикл Б",
  "Циклы Б",
  [
    makeField("f-cb-a", "Цикл А", "belonging", {
      relationEntityId: ENT_CYCLE_A,
    }),
  ],
  [makeRecord("cyc-b-1", { "f-cb-a": "cyc-a-1" })],
);

// Tasks entity for er_record_may setter-only edit policy
const TASKS_ENTITY = makeEntity(
  ENT_TASKS,
  "Задача",
  "Задачи",
  [
    makeField("f-t-name", "Название", "text", { locked: true }),
    makeField("f-t-setter", "Постановщик", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-t-assignee", "Исполнитель", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
  ],
  [
    makeRecord("task-setter-owner", {
      "f-t-name": "Моя поставленная",
      "f-t-setter": "u-owner",
      "f-t-assignee": "u-other",
    }),
    makeRecord("task-setter-other", {
      "f-t-name": "Чужая поставленная",
      "f-t-setter": "u-other",
      "f-t-assignee": "u-owner",
    }),
    makeRecord(
      "task-empty-setter-my-creator",
      { "f-t-name": "Без постановщика, моя", "f-t-assignee": "u-owner" },
      { createdBy: UID_OWNER },
    ),
    makeRecord(
      "task-empty-setter-other-creator",
      { "f-t-name": "Без постановщика, чужая", "f-t-assignee": "u-owner" },
      { createdBy: "other-auth-uid" },
    ),
  ],
);

const WORLD1_ENTITIES: Entity[] = [
  USERS_ENTITY,
  DEPT_ENTITY,
  LEGAL_ENTITY,
  CG_ENTITY,
  BRIDGE_ENTITY,
  OWN_TEST_ENTITY,
  OWN_SAME_LKP_OFF_ENTITY,
  DEAL_ENTITY,
  SUB_INHERIT_ENTITY,
  SUB_MENU_ENTITY,
  DEPT_FALLBACK_ENTITY,
  NO_DEPT_PATH_ENTITY,
  FILTER_ENTITY,
  LEAD_ENTITY,
  TKP_ENTITY,
  CALC_ENTITY,
  PARENT_ENTITY,
  CHILD_BELONG_ENTITY,
  CHILD_CASCADE_ENTITY,
  CHILD_TABLE_PARENT_ENTITY,
  CHILD_NESTED_ENTITY,
  CHILD_PLAIN_REF_ENTITY,
  CHILD_CAT_OWNER_ENTITY,
  CYCLE_A_ENTITY,
  CYCLE_B_ENTITY,
  TASKS_ENTITY,
];

const WORLD1_MENU = {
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
const WORLD1_MENU_IDS = new Set<string>([ENT_DEAL, ENT_SUB_MENU]);

const ROLE_ADMIN = createAdminRole();
const ROLE_EMPLOYEE = createEmployeeRole();

const ROLE_MANAGER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-manager",
  name: "Руководитель отдела",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    legalEntityIds: [LEGAL_CIPK],
    entities: [
      accessRow(ENT_DEAL, { scope: "department" }),
      // Unpromoted sub-entity with stale read:false row must still inherit parent read/department!
      accessRow(ENT_SUB_INHERIT, { read: false, scope: "own" }),
      // Menu-promoted ENT_SUB_MENU omitted -> denied!
      accessRow(ENT_DEPT_FALLBACK, { scope: "department" }),
      accessRow(ENT_NO_DEPT_PATH, { scope: "department" }),
      accessRow(ENT_TKP, { scope: "own" }),
      accessRow(ENT_CALC, { scope: "department" }),
      accessRow(ENT_PARENT, { scope: "department" }),
      accessRow(ENT_CHILD_BELONG, { scope: "own" }),
      accessRow(ENT_TASKS, { scope: "all", update: true, delete: false }),
    ],
  },
};

const ROLE_OWNER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-owner",
  name: "Сотрудник Own",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    legalEntityIds: [LEGAL_CIPK],
    entities: [
      accessRow(SYSTEM_USERS_ENTITY_ID, { scope: "own" }),
      accessRow(ENT_OWN_TEST, { scope: "own" }),
      accessRow(ENT_OWN_SAME_LKP_OFF, { scope: "own" }),
      accessRow(ENT_NO_DEPT_PATH, { scope: "all" }),
      accessRow(ENT_DEPT, { scope: "all" }),
      accessRow(ENT_TKP, { scope: "own" }),
      accessRow(ENT_CALC, { scope: "own" }),
      accessRow(ENT_PARENT, { scope: "own" }),
      accessRow(ENT_CHILD_BELONG, { scope: "own" }),
      accessRow(ENT_CHILD_CASCADE, { scope: "own" }),
      accessRow(ENT_CHILD_TABLE_PARENT, { scope: "own" }),
      accessRow(ENT_CHILD_NESTED, { scope: "own" }),
      accessRow(ENT_CHILD_PLAIN_REF, { scope: "own" }),
      accessRow(ENT_CHILD_CAT_OWNER, { scope: "own" }),
      accessRow(ENT_CYCLE_A, { scope: "own" }),
      accessRow(ENT_CYCLE_B, { scope: "own" }),
      accessRow(ENT_TASKS, { scope: "all", update: true, delete: true }),
      // Explicit read:false with scope:all -> V3 must deny!
      accessRow(ENT_DEAL, { read: false, scope: "all" }),
    ],
  },
};

const ROLE_FILTER: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-filter",
  name: "Роль с фильтром",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      accessRow(ENT_FILTER, {
        scope: "filter",
        scopeFilter: [
          {
            id: "c1",
            fieldId: "f-flt-status",
            operator: "in",
            values: ["st-open"],
          },
          {
            id: "c2",
            fieldId: "f-flt-dept",
            operator: "equalsCurrentUserField",
            value: "f-u-dept",
          },
          { id: "c3", fieldId: "f-flt-flag", operator: "true" },
          { id: "c4", fieldId: "f-flt-amount", operator: "gt", value: "1000" },
          {
            id: "c5",
            fieldId: "f-flt-name",
            operator: "contains",
            value: "альфа",
          },
          { id: "c6", fieldId: "f-flt-tags", operator: "empty" },
        ],
      }),
      // Empty scopeFilter -> must hide everything!
      accessRow(ENT_DEAL, { scope: "filter", scopeFilter: [] }),
      // Missing field in scopeFilter (missingFieldFails=true) -> must hide everything!
      accessRow(ENT_NO_DEPT_PATH, {
        scope: "filter",
        scopeFilter: [
          { id: "c7", fieldId: "f-nonexistent", operator: "notEmpty" },
        ],
      }),
      // TKP with scope=filter must NOT open via V9/V10 hops even when calc is readable!
      accessRow(ENT_TKP, {
        scope: "filter",
        scopeFilter: [
          {
            id: "c8",
            fieldId: "f-tkp-name",
            operator: "contains",
            value: "НЕМАТЧИТСЯ",
          },
        ],
      }),
      accessRow(ENT_CALC, { scope: "all" }),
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
    settingsTabs: "*", // Must NOT grant admin bypass!
    legalEntityIds: [LEGAL_CIPK],
    entities: [accessRow(ENT_DEAL, { scope: "all" })],
  },
};

const ROLE_STAR: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-star",
  name: "Не-админ со звёздочкой",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    legalEntityIds: [LEGAL_CIPK],
    entities: "*", // All entities with scope: "all", but still NOT admin (respects V12 legal gate)!
  },
};

const ROLE_NO_CALC_READ: Role = {
  ...ROLE_EMPLOYEE,
  id: "role-no-calc-read",
  name: "ТКП без чтения расчётов",
  isSystem: false,
  permissions: {
    ...ROLE_EMPLOYEE.permissions,
    entities: [
      accessRow(ENT_TKP, { scope: "own" }),
      accessRow(ENT_CALC, { read: false, scope: "all" }),
    ],
  },
};

const WORLD1_ROLES: Role[] = [
  ROLE_ADMIN,
  ROLE_EMPLOYEE,
  ROLE_MANAGER,
  ROLE_OWNER,
  ROLE_FILTER,
  ROLE_FOUNDER,
  ROLE_STAR,
  ROLE_NO_CALC_READ,
];

async function verifyWorld1() {
  const db = await newPgLite([
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    TASK_MEETINGS_MIGRATION,
    TASK_MEETING_GUARDS_MIGRATION,
    TASK_MEETINGS_ENTITY_MIGRATION,
  ]);
  try {
    await seedWorld(db, WORLD1_ENTITIES, WORLD1_ROLES, WORLD1_MENU);

    const getViewer = async (uid: string | null) => {
      await setTestAuthUid(db, uid);
      return runJson<ErViewerContext>(db, "SELECT public.er_viewer_context()");
    };

    const checkVisible = async (
      label: string,
      uid: string | null,
      role: Role | null,
      entity: Entity,
      recordId: string,
      expectedBool: boolean,
    ) => {
      const viewer = await getViewer(uid);
      const record = entity.records.find((r) => r.id === recordId);
      if (!record) throw new Error(`Missing fixture record ${recordId}`);
      const sqlRes = await sqlVisible(db, viewer, recordId);
      const tsRes = await tsExpectedVisible(role, entity, record, {
        entities: WORLD1_ENTITIES,
        menuEntityIds: WORLD1_MENU_IDS,
        authUserId: viewer.authUserId,
        currentUserRecordId: viewer.profile?.id ?? null,
      });
      assertJsonEqual(tsRes, expectedBool, `[TS expectation] ${label}`);
      assertJsonEqual(sqlRes, tsRes, `[SQL=TS parity] ${label}`);
    };

    // --- V1: no role vs role ---
    await checkVisible(
      "V1: anon no role -> false",
      null,
      null,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      false,
    );
    await checkVisible(
      "V1: broken role -> false",
      UID_NO_ROLE,
      null,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      false,
    );
    await checkVisible(
      "V1: valid role proceeds",
      UID_ADMIN,
      ROLE_ADMIN,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      true,
    );

    // --- V2: admin bypass vs founder settingsTabs:"*" ---
    await checkVisible(
      "V2: admin sees foreign legal entity",
      UID_ADMIN,
      ROLE_ADMIN,
      DEAL_ENTITY,
      "deal-dept1-ai",
      true,
    );
    await checkVisible(
      "V2: admin sees menu-promoted sub-entity",
      UID_ADMIN,
      ROLE_ADMIN,
      SUB_MENU_ENTITY,
      "sm-1",
      true,
    );
    await checkVisible(
      "V2: founder settingsTabs:'*' NOT admin (unlisted entity hidden)",
      UID_FOUNDER,
      ROLE_FOUNDER,
      TKP_ENTITY,
      "tkp-via-calc",
      false,
    );
    await checkVisible(
      "V2: founder respects legalEntityIds",
      UID_FOUNDER,
      ROLE_FOUNDER,
      DEAL_ENTITY,
      "deal-dept1-ai",
      false,
    );
    await checkVisible(
      "V2: founder sees allowed entity + legal",
      UID_FOUNDER,
      ROLE_FOUNDER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      true,
    );

    // --- V3: read=false hides even when scope=all ---
    await checkVisible(
      "V3: read:false with scope:all -> false",
      UID_OWNER,
      ROLE_OWNER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      false,
    );
    await checkVisible(
      "V3: read:true proceeds",
      UID_OWNER,
      ROLE_OWNER,
      NO_DEPT_PATH_ENTITY,
      "note-1",
      true,
    );

    // --- V4: unpromoted sub-entity inherits parent, menu-promoted independent, entities:"*" ---
    await checkVisible(
      "V4: unpromoted sub-entity inherits parent read+scope (pass)",
      UID_MANAGER,
      ROLE_MANAGER,
      SUB_INHERIT_ENTITY,
      "si-ok",
      true,
    );
    await checkVisible(
      "V4: unpromoted sub-entity inherits parent scope (fail dept)",
      UID_MANAGER,
      ROLE_MANAGER,
      SUB_INHERIT_ENTITY,
      "si-bad",
      false,
    );
    await checkVisible(
      "V4: menu-promoted sub-entity omitted from role -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      SUB_MENU_ENTITY,
      "sm-1",
      false,
    );
    await checkVisible(
      "V4: non-admin entities:'*' sees allowed legal entity",
      UID_STAR,
      ROLE_STAR,
      SUB_MENU_ENTITY,
      "sm-1",
      true,
    );
    await checkVisible(
      "V4: non-admin entities:'*' still obeys V12 legal gate",
      UID_STAR,
      ROLE_STAR,
      DEAL_ENTITY,
      "deal-dept1-ai",
      false,
    );

    // --- V5: scope=all ---
    await checkVisible(
      "V5: scope=all positive",
      UID_OWNER,
      ROLE_OWNER,
      NO_DEPT_PATH_ENTITY,
      "note-1",
      true,
    );

    // --- V6: scope=own ---
    await checkVisible(
      "V6: own direct Users relation -> true",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-direct",
      true,
    );
    await checkVisible(
      "V6: same-entity user display lookup WITH ownScope:true -> true",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-observer-excluded",
      true,
    );
    await checkVisible(
      "V6: ownScope:false + same-entity user display lookup WITHOUT ownScope:true -> false",
      UID_OWNER,
      ROLE_OWNER,
      OWN_SAME_LKP_OFF_ENTITY,
      "sl-off-1",
      false,
    );
    await checkVisible(
      "V6: own via bridge lookup -> true",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-via-bridge",
      true,
    );
    await checkVisible(
      "V6: own via created_by -> true",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-created-by",
      true,
    );
    await checkVisible(
      "V6: own profile record (auth_user_id / id) -> true",
      UID_OWNER,
      ROLE_OWNER,
      USERS_ENTITY,
      "u-owner",
      true,
    );
    await checkVisible(
      "V6: other user profile under own scope -> false",
      UID_OWNER,
      ROLE_OWNER,
      USERS_ENTITY,
      "u-other",
      false,
    );
    await checkVisible(
      "V6: own foreign record -> false",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-foreign",
      false,
    );

    // --- V7: scope=department ---
    await checkVisible(
      "V7: dept direct match -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      true,
    );
    await checkVisible(
      "V7: dept mismatch -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept99-cipk",
      false,
    );
    await checkVisible(
      "V7: dept orphan empty -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-orphan",
      false,
    );
    await checkVisible(
      "V7: dept via commercial group -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-via-cg",
      true,
    );
    await checkVisible(
      "V7: dept via lookup -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-via-lkp",
      true,
    );
    await checkVisible(
      "V7: dept responsible-user fallback match -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEPT_FALLBACK_ENTITY,
      "fb-mine",
      true,
    );
    await checkVisible(
      "V7: dept responsible-user fallback foreign -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      DEPT_FALLBACK_ENTITY,
      "fb-other",
      false,
    );
    await checkVisible(
      "V7: entity without path to departments -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      NO_DEPT_PATH_ENTITY,
      "note-1",
      false,
    );
    await checkVisible(
      "V7: viewer with no departments -> false",
      UID_NO_DEPT,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      false,
    );

    // --- V8: scope=filter ---
    await checkVisible(
      "V8: scopeFilter all conditions match -> true",
      UID_FILTER,
      ROLE_FILTER,
      FILTER_ENTITY,
      "flt-pass",
      true,
    );
    await checkVisible(
      "V8: scopeFilter in mismatch -> false",
      UID_FILTER,
      ROLE_FILTER,
      FILTER_ENTITY,
      "flt-fail-status",
      false,
    );
    await checkVisible(
      "V8: scopeFilter equalsCurrentUserField mismatch -> false",
      UID_FILTER,
      ROLE_FILTER,
      FILTER_ENTITY,
      "flt-fail-dept",
      false,
    );
    await checkVisible(
      "V8: scopeFilter gt mismatch -> false",
      UID_FILTER,
      ROLE_FILTER,
      FILTER_ENTITY,
      "flt-fail-amount",
      false,
    );
    await checkVisible(
      "V8: scopeFilter empty fails on non-empty list -> false",
      UID_FILTER,
      ROLE_FILTER,
      FILTER_ENTITY,
      "flt-fail-empty-tags",
      false,
    );
    await checkVisible(
      "V8: empty scopeFilter [] -> false",
      UID_FILTER,
      ROLE_FILTER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      false,
    );
    await checkVisible(
      "V8: missing field in scopeFilter (missingFieldFails=true) -> false",
      UID_FILTER,
      ROLE_FILTER,
      NO_DEPT_PATH_ENTITY,
      "note-1",
      false,
    );

    // --- V9: TKP via Расчёты отделов ---
    await checkVisible(
      "V9: TKP visible via dept calc in manager dept scope -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      TKP_ENTITY,
      "tkp-via-calc",
      true,
    );
    await checkVisible(
      "V9: TKP visible via dept calc in owner own scope -> true",
      UID_OWNER,
      ROLE_OWNER,
      TKP_ENTITY,
      "tkp-via-calc",
      true,
    );
    await checkVisible(
      "V9: TKP hidden when no read on dept calc -> false",
      UID_NO_CALC_READ,
      ROLE_NO_CALC_READ,
      TKP_ENTITY,
      "tkp-via-calc",
      false,
    );
    await checkVisible(
      "V9: TKP hidden when TKP scope=filter -> false",
      UID_FILTER,
      ROLE_FILTER,
      TKP_ENTITY,
      "tkp-via-calc",
      false,
    );
    await checkVisible(
      "V9: TKP foreign stays hidden -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      TKP_ENTITY,
      "tkp-foreign",
      false,
    );

    // --- V10: TKP via Lead Главный инженер / Менеджер ---
    await checkVisible(
      "V10: TKP visible to Lead Главный инженер -> true",
      UID_GIP,
      ROLE_OWNER,
      TKP_ENTITY,
      "tkp-via-gip",
      true,
    );
    await checkVisible(
      "V10: TKP visible to Lead Менеджер -> true",
      UID_OWNER,
      ROLE_OWNER,
      TKP_ENTITY,
      "tkp-via-mgr",
      true,
    );
    await checkVisible(
      "V10: TKP hidden to non-GIP/non-manager -> false",
      UID_GIP,
      ROLE_OWNER,
      TKP_ENTITY,
      "tkp-via-mgr",
      false,
    );
    await checkVisible(
      "V10: TKP Lead hop blocked when scope=filter -> false",
      UID_FILTER,
      ROLE_FILTER,
      TKP_ENTITY,
      "tkp-via-gip",
      false,
    );

    // --- V11: Parent visibility inheritance ---
    await checkVisible(
      "V11: belonging child inherits visible parent -> true",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_BELONG_ENTITY,
      "cb-from-visible-parent",
      true,
    );
    await checkVisible(
      "V11: belonging child hidden when parent hidden -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_BELONG_ENTITY,
      "cb-from-hidden-parent",
      false,
    );
    await checkVisible(
      "V11: parent fails V12 legal gate (LEGAL_AI) but passes data-scope (dept-1) -> child with LEGAL_CIPK IS visible",
      UID_MANAGER,
      ROLE_MANAGER,
      CHILD_BELONG_ENTITY,
      "cb-from-foreign-le-parent",
      true,
    );
    await checkVisible(
      "V11: cascade delete relation inherits parent -> true",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_CASCADE_ENTITY,
      "cc-ok",
      true,
    );
    await checkVisible(
      "V11: cascade delete relation hidden parent -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_CASCADE_ENTITY,
      "cc-bad",
      false,
    );
    await checkVisible(
      "V11: tableParentFieldId inherits parent -> true",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_TABLE_PARENT_ENTITY,
      "ct-ok",
      true,
    );
    await checkVisible(
      "V11: tableParentFieldId hidden parent -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_TABLE_PARENT_ENTITY,
      "ct-bad",
      false,
    );
    await checkVisible(
      "V11: tableNestedEntityId inherits parent -> true",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_NESTED_ENTITY,
      "cn-ok",
      true,
    );
    await checkVisible(
      "V11: tableNestedEntityId hidden parent -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_NESTED_ENTITY,
      "cn-bad",
      false,
    );
    await checkVisible(
      "V11: plain non-ownership relation does NOT inherit -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_PLAIN_REF_ENTITY,
      "cp-no-inherit",
      false,
    );
    await checkVisible(
      "V11: catalog parent (Departments) does NOT inherit -> false",
      UID_OWNER,
      ROLE_OWNER,
      CHILD_CAT_OWNER_ENTITY,
      "cco-no-inherit",
      false,
    );
    await checkVisible(
      "V11: cycle A <-> B terminates cleanly -> false",
      UID_OWNER,
      ROLE_OWNER,
      CYCLE_A_ENTITY,
      "cyc-a-1",
      false,
    );

    // --- V12: Legal entity gate ---
    await checkVisible(
      "V12: matching legal entity -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      true,
    );
    await checkVisible(
      "V12: foreign legal entity (scope=department) -> false",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-ai",
      false,
    );
    await checkVisible(
      "V12: empty legal entity (draft) -> true",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-nole",
      true,
    );
    await checkVisible(
      "V12: entity without path to legal entities (hop via Users blocked) -> true",
      UID_OWNER,
      ROLE_OWNER,
      NO_DEPT_PATH_ENTITY,
      "note-1",
      true,
    );
    await checkVisible(
      "V12: scope=own personal match bypasses foreign legal entity -> true",
      UID_OWNER,
      ROLE_OWNER,
      OWN_TEST_ENTITY,
      "own-direct-foreign-le",
      true,
    );

    // --- er_record_may: update / delete + «Задачи» setter policy ---
    const checkMay = async (
      label: string,
      uid: string,
      role: Role,
      entity: Entity,
      recordId: string,
      action: "update" | "delete",
      expectedBool: boolean,
    ) => {
      const viewer = await getViewer(uid);
      const record = entity.records.find((r) => r.id === recordId)!;
      const sqlRes = await sqlMay(db, viewer, recordId, action);
      const tsRes = await tsExpectedMay(role, entity, record, action, {
        entities: WORLD1_ENTITIES,
        menuEntityIds: WORLD1_MENU_IDS,
        authUserId: viewer.authUserId,
        currentUserRecordId: viewer.profile?.id ?? null,
      });
      assertJsonEqual(tsRes, expectedBool, `[TS may] ${label}`);
      assertJsonEqual(sqlRes, tsRes, `[SQL=TS may] ${label}`);
    };

    await checkMay(
      "er_record_may: admin bypasses Tasks setter policy (update)",
      UID_ADMIN,
      ROLE_ADMIN,
      TASKS_ENTITY,
      "task-setter-other",
      "update",
      true,
    );
    await checkMay(
      "er_record_may: admin bypasses Tasks setter policy (delete)",
      UID_ADMIN,
      ROLE_ADMIN,
      TASKS_ENTITY,
      "task-setter-other",
      "delete",
      true,
    );
    await checkMay(
      "er_record_may: Tasks setter may update",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-setter-owner",
      "update",
      true,
    );
    await checkMay(
      "er_record_may: Tasks setter may delete",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-setter-owner",
      "delete",
      true,
    );
    await checkMay(
      "er_record_may: Tasks non-setter (assignee) denied update",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-setter-other",
      "update",
      false,
    );
    await checkMay(
      "er_record_may: Tasks non-setter denied delete",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-setter-other",
      "delete",
      false,
    );
    await checkMay(
      "er_record_may: Tasks empty setter -> creator allowed",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-empty-setter-my-creator",
      "update",
      true,
    );
    await checkMay(
      "er_record_may: Tasks empty setter -> non-creator denied",
      UID_OWNER,
      ROLE_OWNER,
      TASKS_ENTITY,
      "task-empty-setter-other-creator",
      "update",
      false,
    );
    await checkMay(
      "er_record_may: role without delete denied even on visible record",
      UID_MANAGER,
      ROLE_MANAGER,
      TASKS_ENTITY,
      "task-setter-owner",
      "delete",
      false,
    );
    await checkMay(
      "er_record_may: invisible record denied update",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept99-cipk",
      "update",
      false,
    );
    await checkMay(
      "er_record_may: visible record with update allowed",
      UID_MANAGER,
      ROLE_MANAGER,
      DEAL_ENTITY,
      "deal-dept1-cipk",
      "update",
      true,
    );
  } finally {
    await db.close();
  }
}

// =========================================================================
// World 2: PROD-shape schema (singular names, NO «Коммерческая группа»)
// =========================================================================

async function verifyProdShapeWithoutCommercialGroup() {
  const db = await newPgLite([
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    TASK_MEETINGS_MIGRATION,
    TASK_MEETING_GUARDS_MIGRATION,
    TASK_MEETINGS_ENTITY_MIGRATION,
  ]);
  try {
    const P_DEPT = "prod-ent-dept";
    const P_LEGAL = "prod-ent-legal";
    const P_TKP = "prod-ent-tkp";
    const P_CALC = "prod-ent-calc";
    const P_DEAL = "prod-ent-deal";

    const pUsers = makeEntity(
      SYSTEM_USERS_ENTITY_ID,
      "Пользователь",
      "Пользователь",
      [
        makeField("pf-u-name", "ФИО", "text", { locked: true }),
        makeField(SYSTEM_USERS_FIELD_ROLE_ID, "Роль", "list"),
        makeField("pf-u-dept", "Отдел", "relation", {
          relationEntityId: P_DEPT,
        }),
      ],
      [
        makeRecord(
          "pu-1",
          {
            "pf-u-name": "Нач отдела",
            [SYSTEM_USERS_FIELD_ROLE_ID]: "prod-role-head",
            "pf-u-dept": "pdept-1",
          },
          { authUserId: UID_MANAGER },
        ),
      ],
    );
    const pDept = makeEntity(
      P_DEPT,
      "Отдел",
      "Отдел",
      [makeField("pf-d-name", "Название", "text", { locked: true })],
      [
        makeRecord("pdept-1", { "pf-d-name": "Отдел 1" }),
        makeRecord("pdept-2", { "pf-d-name": "Отдел 2" }),
      ],
    );
    const pLegal = makeEntity(
      P_LEGAL,
      "Юрлицо",
      "Юрлицо",
      [makeField("pf-l-name", "Название", "text", { locked: true })],
      [
        makeRecord("ple-1", { "pf-l-name": "ЮЛ 1" }),
        makeRecord("ple-2", { "pf-l-name": "ЮЛ 2" }),
      ],
    );
    const pTkp = makeEntity(
      P_TKP,
      "Разбор ТКП",
      "Разбор ТКП",
      [makeField("pf-t-name", "Название", "text", { locked: true })],
      [
        makeRecord("ptkp-1", { "pf-t-name": "ТКП 1" }),
        makeRecord("ptkp-2", { "pf-t-name": "ТКП 2" }),
      ],
    );
    const pCalc = makeEntity(
      P_CALC,
      "Расчет отдела",
      "Расчет отдела",
      [
        makeField("pf-c-tkp", "Разбор ТКП", "relation", {
          relationEntityId: P_TKP,
        }),
        makeField("pf-c-dept", "Отдел", "relation", {
          relationEntityId: P_DEPT,
        }),
      ],
      [
        makeRecord("pcalc-1", { "pf-c-tkp": "ptkp-1", "pf-c-dept": "pdept-1" }),
        makeRecord("pcalc-2", { "pf-c-tkp": "ptkp-2", "pf-c-dept": "pdept-2" }),
      ],
    );
    const pDeal = makeEntity(
      P_DEAL,
      "Сделка",
      "Сделки",
      [
        makeField("pf-dl-dept", "Отдел", "relation", {
          relationEntityId: P_DEPT,
        }),
        makeField("pf-dl-le", "Юрлицо", "relation", {
          relationEntityId: P_LEGAL,
        }),
      ],
      [
        makeRecord("pdeal-ok", {
          "pf-dl-dept": "pdept-1",
          "pf-dl-le": "ple-1",
        }),
        makeRecord("pdeal-bad-le", {
          "pf-dl-dept": "pdept-1",
          "pf-dl-le": "ple-2",
        }),
        makeRecord("pdeal-bad-dept", {
          "pf-dl-dept": "pdept-2",
          "pf-dl-le": "ple-1",
        }),
      ],
    );

    const prodEntities = [pUsers, pDept, pLegal, pTkp, pCalc, pDeal];
    const prodRole: Role = {
      ...ROLE_EMPLOYEE,
      id: "prod-role-head",
      name: "Нач отдела PROD",
      isSystem: false,
      permissions: {
        ...ROLE_EMPLOYEE.permissions,
        legalEntityIds: ["ple-1"],
        entities: [
          accessRow(P_DEAL, { scope: "department" }),
          accessRow(P_TKP, { scope: "own" }),
          accessRow(P_CALC, { scope: "department" }),
        ],
      },
    };

    await seedWorld(db, prodEntities, [ROLE_ADMIN, ROLE_EMPLOYEE, prodRole], {
      entries: [],
    });
    await setTestAuthUid(db, UID_MANAGER);
    const viewer = await runJson<ErViewerContext>(
      db,
      "SELECT public.er_viewer_context()",
    );
    assertJsonEqual(
      viewer.systemEntityIds.commercialGroups,
      [],
      "PROD shape has empty commercialGroups",
    );

    const cases: Array<[Entity, string, boolean]> = [
      [pDeal, "pdeal-ok", true],
      [pDeal, "pdeal-bad-le", false],
      [pDeal, "pdeal-bad-dept", false],
      [pTkp, "ptkp-1", true],
      [pTkp, "ptkp-2", false],
    ];
    for (const [ent, recId, expected] of cases) {
      const rec = ent.records.find((r) => r.id === recId)!;
      const sqlRes = await sqlVisible(db, viewer, recId);
      const tsRes = await tsExpectedVisible(prodRole, ent, rec, {
        entities: prodEntities,
        menuEntityIds: new Set(),
        authUserId: viewer.authUserId,
        currentUserRecordId: viewer.profile?.id ?? null,
      });
      assertJsonEqual(tsRes, expected, `[PROD TS] ${recId}`);
      assertJsonEqual(sqlRes, tsRes, `[PROD SQL=TS] ${recId}`);
    }
  } finally {
    await db.close();
  }
}

async function main() {
  await verifyWorld1();
  await verifyProdShapeWithoutCommercialGroup();
  console.log("visibility.sql.test.ts: ok");
}

await main();
