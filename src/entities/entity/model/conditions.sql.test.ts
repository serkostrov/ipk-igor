/**
 * SQL kernel 25-operator condition evaluator parity tests (Stream A, A-10)
 * on in-memory PGlite. Cross-checks `er_condition_match` and
 * `er_condition_match_with_source` against TypeScript `matchesEntityConditions`.
 *
 * Run: npm run test:sql
 */
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import {
  ENTITY_CONDITION_OPERATOR_LABELS,
  type EntityCondition,
  type EntityConditionOperator,
} from "./condition";
import type { ErViewerContext } from "./er-types";
import {
  getEntityValueContext,
  matchesEntityConditions,
  type EntityConditionSource,
} from "./field-value";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
} from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const VIEWER_MIGRATION = "20261218172001_er_20_viewer.sql";
const VISIBILITY_MIGRATION = "20261218192001_er_30_visibility.sql";
const CELLS_MIGRATION = "20261221140001_er_50_cells.sql";
const CONDITIONS_MIGRATION = "20261221150001_er_40_conditions.sql";

const FIXED_TODAY = "2026-06-15";
const UID_VIEWER = "22222222-2222-4222-8222-222222222222";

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
    createdAt: "2026-01-01T00:00:00.000Z",
    schemaVersion: 1,
  };
}

const ENT_DEPT = "entity-dept";
const ENT_PARENT = "entity-parent";
const ENT_ITEM = "entity-item";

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
      "u-me",
      {
        "f-u-name": "Иван Петров",
        [SYSTEM_USERS_FIELD_ROLE_ID]: "role-manager",
        "f-u-dept": "dept-1",
      },
      UID_VIEWER,
    ),
    makeRecord("u-other", {
      "f-u-name": "Ольга Сидорова",
      [SYSTEM_USERS_FIELD_ROLE_ID]: "role-viewer",
      "f-u-dept": "dept-2",
    }),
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

const PARENT_ENTITY = makeEntity(
  ENT_PARENT,
  "Родитель",
  [
    makeField("f-p-name", "Название", "text", { locked: true }),
    makeField("f-p-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-p-status", "Статус родителя", "list", {
      listOptions: [
        { id: "ps-open", name: "В работе", color: "", parentOptionId: null },
        {
          id: "ps-done",
          name: "Готово",
          color: "",
          parentOptionId: null,
          final: true,
        },
        {
          id: "ps-bad",
          name: "Блокер",
          color: "",
          parentOptionId: null,
          problem: true,
        },
      ],
    }),
    makeField("f-p-flag", "Флаг родителя", "boolean"),
    makeField("f-p-due", "Срок родителя", "datetime"),
  ],
  [
    makeRecord("p-1", {
      "f-p-name": "Проект Север",
      "f-p-dept": "dept-1",
      "f-p-status": "ps-bad",
      "f-p-flag": "true",
      "f-p-due": "2026-06-15",
    }),
    makeRecord("p-empty", {
      "f-p-name": "Пустой проект",
      "f-p-dept": "",
      "f-p-status": "ps-open",
      "f-p-flag": "false",
      "f-p-due": "",
    }),
  ],
);

const ITEM_ENTITY = makeEntity(
  ENT_ITEM,
  "Элемент",
  [
    makeField("f-name", "Название", "text", { locked: true }),
    makeField("f-text", "Описание", "text"),
    makeField("f-status", "Статус", "list", {
      listAllowOther: true,
      listOptions: [
        { id: "st-new", name: "Новая", color: "", parentOptionId: null },
        {
          id: "st-done",
          name: "Завершена",
          color: "",
          parentOptionId: null,
          final: true,
        },
        {
          id: "st-err",
          name: "Проблема",
          color: "",
          parentOptionId: null,
          problem: true,
        },
      ],
    }),
    makeField("f-shared-status", "Статус (shared)", "list", {
      listSourceFieldId: "f-p-status",
    }),
    makeField("f-owner", "Ответственный", "relation", {
      relationEntityId: SYSTEM_USERS_ENTITY_ID,
    }),
    makeField("f-dept", "Отдел", "relation", { relationEntityId: ENT_DEPT }),
    makeField("f-parent", "Родитель", "relation", {
      relationEntityId: ENT_PARENT,
    }),
    makeField("f-flag", "Активно", "boolean"),
    makeField("f-done-flag", "Выполнено", "boolean"),
    makeField("f-amount", "Сумма", "number"),
    makeField("f-double", "Удвоенная сумма", "formula", {
      formula: { expression: "{{f-amount}} * 2", decimals: 2 },
    }),
    makeField("f-days", "Срок (дни)", "daysCount"),
    makeField("f-due", "Дедлайн", "datetime", {
      deadline: {
        doneBooleanFieldId: "f-done-flag",
        doneListFieldId: "f-status",
        preliminaryFieldId: null,
      },
    }),
    makeField("f-period", "Период", "period"),
    makeField("f-lkp-status", "Статус из родителя", "lookup", {
      lookup: { relationFieldId: "f-parent", targetFieldId: "f-p-status" },
    }),
    makeField("f-lkp-flag", "Флаг из родителя", "lookup", {
      lookup: { relationFieldId: "f-parent", targetFieldId: "f-p-flag" },
    }),
    makeField("f-lkp-due", "Срок из родителя", "lookup", {
      lookup: { relationFieldId: "f-parent", targetFieldId: "f-p-due" },
    }),
  ],
  [
    makeRecord("item-overdue", {
      "f-name": "Карточка Альфа",
      "f-text": "Срочный договор №42",
      "f-status": "st-err",
      "f-shared-status": "ps-done",
      "f-owner": "u-me",
      "f-dept": "dept-1",
      "f-parent": "p-1",
      "f-flag": "true",
      "f-done-flag": "false",
      "f-amount": "100,002",
      "f-days": '{"days":10,"kind":"work"}',
      "f-due": "2026-06-10",
      "f-period": '{"start":"2026-06-01","end":"2026-06-30"}',
    }),
    makeRecord("item-overdue-but-done-bool", {
      "f-name": "Карточка Бета",
      "f-text": "",
      "f-status": "st-new",
      "f-shared-status": "",
      "f-owner": UID_VIEWER, // authUserId stored directly
      "f-dept": "dept-2",
      "f-parent": "p-empty",
      "f-flag": "false",
      "f-done-flag": "true", // suppresses overdue!
      "f-amount": "50",
      "f-days": "",
      "f-due": "2026-06-10",
      "f-period": "",
    }),
    makeRecord("item-overdue-but-done-list", {
      "f-name": "Карточка Гамма",
      "f-status": "st-done", // final status suppresses overdue & today!
      "f-owner": "u-other",
      "f-dept": "dept-2",
      "f-flag": "",
      "f-done-flag": "false",
      "f-amount": "",
      "f-due": "2026-06-15", // today, but final -> done!
    }),
    makeRecord("item-today", {
      "f-name": "Карточка Дельта",
      "f-status": "__other__:Свой вариант",
      "f-owner": "u-other",
      "f-dept": "dept-1",
      "f-flag": "",
      "f-done-flag": "false",
      "f-amount": "250",
      "f-due": "2026-06-15",
    }),
    makeRecord("item-future-soon", {
      "f-name": "Карточка Эпсилон",
      "f-status": "st-new",
      "f-owner": "",
      "f-dept": "",
      "f-due": "2026-06-18", // today + 3 days
    }),
    makeRecord("item-future-far", {
      "f-name": "Карточка Зета",
      "f-status": "st-new",
      "f-due": "2026-06-25", // today + 10 days
    }),
  ],
);

const ALL_ENTITIES = [USERS_ENTITY, DEPT_ENTITY, PARENT_ENTITY, ITEM_ENTITY];

const VIEWER_WITH_PROFILE: ErViewerContext = {
  authUserId: UID_VIEWER,
  profile: {
    id: "u-me",
    entityId: SYSTEM_USERS_ENTITY_ID,
    values: USERS_ENTITY.records[0]!.values,
    cells: {},
    cellIds: {},
    cellErrors: {},
    schemaVersion: 1,
    createdAt: null,
    updatedAt: null,
    createdBy: null,
    authUserId: UID_VIEWER,
  },
  roleId: "role-manager",
  isAdmin: false,
  role: null,
  departmentIds: ["dept-1"],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: SYSTEM_USERS_ENTITY_ID,
    departments: ENT_DEPT,
    legalEntities: null,
    tkpAnalysis: null,
    deptCalculations: null,
    commercialGroups: [],
  },
};

const VIEWER_NO_PROFILE: ErViewerContext = {
  ...VIEWER_WITH_PROFILE,
  authUserId: null,
  profile: null,
};

async function seedDb(db: Awaited<ReturnType<typeof newPgLite>>) {
  for (const entity of ALL_ENTITIES) {
    const def = {
      id: entity.id,
      name: entity.name,
      namePlural: entity.namePlural,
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
}

type CaseDef = {
  label: string;
  entity?: Entity;
  recordId: string;
  conditions: EntityCondition[];
  viewer?: ErViewerContext;
  source?: { entity: Entity; recordId: string } | null;
  missingFieldFails?: boolean;
  expected: boolean;
};

async function main() {
  const db = await newPgLite([
    FORMULA_MIGRATION,
    VIEWER_MIGRATION,
    VISIBILITY_MIGRATION,
    CELLS_MIGRATION,
    CONDITIONS_MIGRATION,
  ]);

  try {
    await seedDb(db);

    const c = (
      fieldId: string,
      operator: EntityConditionOperator,
      extra: Partial<Pick<EntityCondition, "value" | "values">> = {},
    ): EntityCondition => ({
      id: `c-${fieldId}-${operator}`,
      fieldId,
      operator,
      ...extra,
    });

    const cases: CaseDef[] = [
      // 1-2. empty / notEmpty
      {
        label: "empty: blank text -> true",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-text", "empty")],
        expected: true,
      },
      {
        label: "empty: filled text -> false",
        recordId: "item-overdue",
        conditions: [c("f-text", "empty")],
        expected: false,
      },
      {
        label: "empty: blank boolean '' -> true",
        recordId: "item-today",
        conditions: [c("f-flag", "empty")],
        expected: true,
      },
      {
        label: "empty: boolean 'false' is NOT empty -> false",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-flag", "empty")],
        expected: false,
      },
      {
        label: "empty: blank period -> true",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-period", "empty")],
        expected: true,
      },
      {
        label: "notEmpty: filled formula cell -> true",
        recordId: "item-overdue",
        conditions: [c("f-double", "notEmpty")],
        expected: true,
      },
      {
        label: "notEmpty: blank formula cell -> false",
        recordId: "item-overdue-but-done-list",
        conditions: [c("f-double", "notEmpty")],
        expected: false,
      },

      // 3-4. in / notIn
      {
        label: "in: list option match -> true",
        recordId: "item-overdue",
        conditions: [c("f-status", "in", { values: ["st-err", "st-new"] })],
        expected: true,
      },
      {
        label: "in: __other__:custom matches __other__ -> true",
        recordId: "item-today",
        conditions: [c("f-status", "in", { values: ["__other__"] })],
        expected: true,
      },
      {
        label: "in: locked title field compares record.id -> true",
        recordId: "item-overdue",
        conditions: [c("f-name", "in", { values: ["item-overdue"] })],
        expected: true,
      },
      {
        label: "notIn: list option mismatch -> true",
        recordId: "item-overdue",
        conditions: [c("f-status", "notIn", { values: ["st-new"] })],
        expected: true,
      },
      {
        label: "notIn: list option hit -> false",
        recordId: "item-overdue",
        conditions: [c("f-status", "notIn", { values: ["st-err"] })],
        expected: false,
      },

      // 5-7. final / notFinal / problem (direct + shared listSourceFieldId + lookup)
      {
        label: "final: final list option -> true",
        recordId: "item-overdue-but-done-list",
        conditions: [c("f-status", "final")],
        expected: true,
      },
      {
        label: "final: shared listSourceFieldId final option -> true",
        recordId: "item-overdue",
        conditions: [c("f-shared-status", "final")],
        expected: true,
      },
      {
        label: "final: non-final list option -> false",
        recordId: "item-overdue",
        conditions: [c("f-status", "final")],
        expected: false,
      },
      {
        label: "notFinal: non-final list option -> true",
        recordId: "item-overdue",
        conditions: [c("f-status", "notFinal")],
        expected: true,
      },
      {
        label: "notFinal: final list option -> false",
        recordId: "item-overdue-but-done-list",
        conditions: [c("f-status", "notFinal")],
        expected: false,
      },
      {
        label: "problem: problem list option -> true",
        recordId: "item-overdue",
        conditions: [c("f-status", "problem")],
        expected: true,
      },
      {
        label: "problem: lookup -> parent problem option -> true",
        recordId: "item-overdue",
        conditions: [c("f-lkp-status", "problem")],
        expected: true,
      },
      {
        label: "problem: non-problem option -> false",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-status", "problem")],
        expected: false,
      },

      // 8. isCurrentUser
      {
        label: "isCurrentUser: matches profile.id -> true",
        recordId: "item-overdue",
        conditions: [c("f-owner", "isCurrentUser")],
        expected: true,
      },
      {
        label: "isCurrentUser: matches authUserId -> true",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-owner", "isCurrentUser")],
        expected: true,
      },
      {
        label: "isCurrentUser: other user -> false",
        recordId: "item-today",
        conditions: [c("f-owner", "isCurrentUser")],
        expected: false,
      },

      // 9-10. equalsCurrentUserField / notEqualsCurrentUserField
      {
        label: "equalsCurrentUserField: dept-1 == viewer.dept -> true",
        recordId: "item-overdue",
        conditions: [
          c("f-dept", "equalsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: true,
      },
      {
        label: "equalsCurrentUserField: dept-2 != viewer.dept -> false",
        recordId: "item-overdue-but-done-bool",
        conditions: [
          c("f-dept", "equalsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: false,
      },
      {
        label: "equalsCurrentUserField: no viewer profile -> false",
        recordId: "item-overdue",
        viewer: VIEWER_NO_PROFILE,
        conditions: [
          c("f-dept", "equalsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: false,
      },
      {
        label: "notEqualsCurrentUserField: dept-2 != viewer.dept -> true",
        recordId: "item-overdue-but-done-bool",
        conditions: [
          c("f-dept", "notEqualsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: true,
      },
      {
        label: "notEqualsCurrentUserField: dept-1 == viewer.dept -> false",
        recordId: "item-overdue",
        conditions: [
          c("f-dept", "notEqualsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: false,
      },
      {
        label:
          "notEqualsCurrentUserField: no viewer profile stays open -> true",
        recordId: "item-overdue",
        viewer: VIEWER_NO_PROFILE,
        conditions: [
          c("f-dept", "notEqualsCurrentUserField", { value: "f-u-dept" }),
        ],
        expected: true,
      },

      // 11-12. userRoleIn / userRoleNotIn
      {
        label: "userRoleIn: u-me has role-manager -> true",
        recordId: "item-overdue",
        conditions: [c("f-owner", "userRoleIn", { values: ["role-manager"] })],
        expected: true,
      },
      {
        label: "userRoleIn: u-other has role-viewer, not manager -> false",
        recordId: "item-today",
        conditions: [c("f-owner", "userRoleIn", { values: ["role-manager"] })],
        expected: false,
      },
      {
        label: "userRoleNotIn: u-other not in [role-manager] -> true",
        recordId: "item-today",
        conditions: [
          c("f-owner", "userRoleNotIn", { values: ["role-manager"] }),
        ],
        expected: true,
      },
      {
        label: "userRoleNotIn: u-me in [role-manager] -> false",
        recordId: "item-overdue",
        conditions: [
          c("f-owner", "userRoleNotIn", { values: ["role-manager"] }),
        ],
        expected: false,
      },
      {
        label:
          "userRoleNotIn: empty wanted with missingFieldFails=false -> true",
        recordId: "item-overdue",
        conditions: [c("f-owner", "userRoleNotIn", { values: [] })],
        expected: true,
      },

      // 13. equalsRecordField
      {
        label: "equalsRecordField: without source -> true",
        recordId: "item-overdue",
        source: null,
        conditions: [c("f-dept", "equalsRecordField", { value: "f-p-dept" })],
        expected: true,
      },
      {
        label: "equalsRecordField: source field empty -> true",
        recordId: "item-overdue",
        source: { entity: PARENT_ENTITY, recordId: "p-empty" },
        conditions: [c("f-dept", "equalsRecordField", { value: "f-p-dept" })],
        expected: true,
      },
      {
        label: "equalsRecordField: source dept-1 matches item dept-1 -> true",
        recordId: "item-overdue",
        source: { entity: PARENT_ENTITY, recordId: "p-1" },
        conditions: [c("f-dept", "equalsRecordField", { value: "f-p-dept" })],
        expected: true,
      },
      {
        label:
          "equalsRecordField: source dept-1 mismatches item dept-2 -> false",
        recordId: "item-overdue-but-done-bool",
        source: { entity: PARENT_ENTITY, recordId: "p-1" },
        conditions: [c("f-dept", "equalsRecordField", { value: "f-p-dept" })],
        expected: false,
      },

      // 14-15. true / false
      {
        label: "true: boolean 'true' -> true",
        recordId: "item-overdue",
        conditions: [c("f-flag", "true")],
        expected: true,
      },
      {
        label: "true: lookup -> parent 'true' -> true",
        recordId: "item-overdue",
        conditions: [c("f-lkp-flag", "true")],
        expected: true,
      },
      {
        label: "true: boolean 'false' -> false",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-flag", "true")],
        expected: false,
      },
      {
        label: "false: boolean 'false' -> true",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-flag", "false")],
        expected: true,
      },
      {
        label: "false: blank boolean '' -> true",
        recordId: "item-today",
        conditions: [c("f-flag", "false")],
        expected: true,
      },
      {
        label: "false: boolean 'true' -> false",
        recordId: "item-overdue",
        conditions: [c("f-flag", "false")],
        expected: false,
      },

      // 16-18. gt / lt / eq (number, formula, daysCount, 0.005 tolerance)
      {
        label: "gt: 250 > 200 -> true",
        recordId: "item-today",
        conditions: [c("f-amount", "gt", { value: "200" })],
        expected: true,
      },
      {
        label: "gt: formula 100.002*2=200.004 > 200 -> true",
        recordId: "item-overdue",
        conditions: [c("f-double", "gt", { value: "200" })],
        expected: true,
      },
      {
        label: "lt: daysCount 10 < 15 -> true",
        recordId: "item-overdue",
        conditions: [c("f-days", "lt", { value: "15" })],
        expected: true,
      },
      {
        label: "lt: 250 < 200 -> false",
        recordId: "item-today",
        conditions: [c("f-amount", "lt", { value: "200" })],
        expected: false,
      },
      {
        label: "eq: 100.002 ~= 100 within 0.005 tolerance -> true",
        recordId: "item-overdue",
        conditions: [c("f-amount", "eq", { value: "100" })],
        expected: true,
      },
      {
        label: "eq: 100.002 != 101 -> false",
        recordId: "item-overdue",
        conditions: [c("f-amount", "eq", { value: "101" })],
        expected: false,
      },

      // 19-20. overdue / today (with deadline done suppression!)
      {
        label: "overdue: past date & not done -> true",
        recordId: "item-overdue",
        conditions: [c("f-due", "overdue")],
        expected: true,
      },
      {
        label: "overdue: past date BUT doneBooleanFieldId='true' -> false",
        recordId: "item-overdue-but-done-bool",
        conditions: [c("f-due", "overdue")],
        expected: false,
      },
      {
        label: "today: today date & not done -> true",
        recordId: "item-today",
        conditions: [c("f-due", "today")],
        expected: true,
      },
      {
        label: "today: lookup -> parent today date -> true",
        recordId: "item-overdue",
        conditions: [c("f-lkp-due", "today")],
        expected: true,
      },
      {
        label: "today: today date BUT doneListFieldId is final -> false",
        recordId: "item-overdue-but-done-list",
        conditions: [c("f-due", "today")],
        expected: false,
      },

      // 21-23. on / before / after
      {
        label: "on: exact ISO match -> true",
        recordId: "item-today",
        conditions: [c("f-due", "on", { value: "2026-06-15" })],
        expected: true,
      },
      {
        label: "on: mismatch -> false",
        recordId: "item-today",
        conditions: [c("f-due", "on", { value: "2026-06-16" })],
        expected: false,
      },
      {
        label: "before: 2026-06-10 < 2026-06-15 -> true",
        recordId: "item-overdue",
        conditions: [c("f-due", "before", { value: "2026-06-15" })],
        expected: true,
      },
      {
        label: "before: 2026-06-15 < 2026-06-15 -> false",
        recordId: "item-today",
        conditions: [c("f-due", "before", { value: "2026-06-15" })],
        expected: false,
      },
      {
        label: "after: 2026-06-18 > 2026-06-15 -> true",
        recordId: "item-future-soon",
        conditions: [c("f-due", "after", { value: "2026-06-15" })],
        expected: true,
      },
      {
        label: "after: 2026-06-10 > 2026-06-15 -> false",
        recordId: "item-overdue",
        conditions: [c("f-due", "after", { value: "2026-06-15" })],
        expected: false,
      },

      // 24. withinDays
      {
        label: "withinDays: 2026-06-18 within 5 days of 2026-06-15 -> true",
        recordId: "item-future-soon",
        conditions: [c("f-due", "withinDays", { value: "5" })],
        expected: true,
      },
      {
        label: "withinDays: 2026-06-15 within 0 days -> true",
        recordId: "item-today",
        conditions: [c("f-due", "withinDays", { value: "0" })],
        expected: true,
      },
      {
        label: "withinDays: 2026-06-10 (past) -> false",
        recordId: "item-overdue",
        conditions: [c("f-due", "withinDays", { value: "5" })],
        expected: false,
      },
      {
        label: "withinDays: 2026-06-25 (> +5 days) -> false",
        recordId: "item-future-far",
        conditions: [c("f-due", "withinDays", { value: "5" })],
        expected: false,
      },

      // 25. contains
      {
        label: "contains: case-insensitive Russian text -> true",
        recordId: "item-overdue",
        conditions: [c("f-text", "contains", { value: "ДОГОВОР" })],
        expected: true,
      },
      {
        label: "contains: list display option name -> true",
        recordId: "item-overdue",
        conditions: [c("f-status", "contains", { value: "проб" })],
        expected: true,
      },
      {
        label: "contains: relation target label -> true",
        recordId: "item-overdue",
        conditions: [c("f-dept", "contains", { value: "проект" })],
        expected: true,
      },
      {
        label: "contains: mismatch -> false",
        recordId: "item-overdue",
        conditions: [c("f-text", "contains", { value: "тендер" })],
        expected: false,
      },
      {
        label: "contains: empty needle with missingFieldFails=false -> true",
        recordId: "item-overdue",
        conditions: [c("f-text", "contains", { value: "" })],
        missingFieldFails: false,
        expected: true,
      },

      // missingFieldFails: both modes (false vs true)
      {
        label: "missingFieldFails=false: unknown field passes -> true",
        recordId: "item-overdue",
        conditions: [c("f-does-not-exist", "notEmpty")],
        missingFieldFails: false,
        expected: true,
      },
      {
        label: "missingFieldFails=true: unknown field fails -> false",
        recordId: "item-overdue",
        conditions: [c("f-does-not-exist", "notEmpty")],
        missingFieldFails: true,
        expected: false,
      },
      {
        label: "missingFieldFails=true: empty 'in' operand fails -> false",
        recordId: "item-overdue",
        conditions: [c("f-status", "in", { values: [] })],
        missingFieldFails: true,
        expected: false,
      },
      {
        label:
          "missingFieldFails=true: empty 'contains' operand fails -> false",
        recordId: "item-overdue",
        conditions: [c("f-text", "contains", { value: "" })],
        missingFieldFails: true,
        expected: false,
      },
      {
        label:
          "missingFieldFails=true: empty 'equalsRecordField' operand fails -> false",
        recordId: "item-overdue",
        conditions: [c("f-dept", "equalsRecordField", { value: "" })],
        missingFieldFails: true,
        expected: false,
      },
    ];

    // Assert every single one of the 25 operators is exercised in `cases`.
    const coveredOps = new Set<EntityConditionOperator>();
    for (const tc of cases) {
      for (const cond of tc.conditions) coveredOps.add(cond.operator);
    }
    const allOps = Object.keys(
      ENTITY_CONDITION_OPERATOR_LABELS,
    ) as EntityConditionOperator[];
    assertJsonEqual(
      [...coveredOps].sort(),
      [...allOps].sort(),
      "All 25 EntityConditionOperator variants covered",
    );

    for (const tc of cases) {
      const entity = tc.entity ?? ITEM_ENTITY;
      const record = entity.records.find((r) => r.id === tc.recordId);
      if (!record) throw new Error(`Missing record ${tc.recordId}`);
      const viewer = tc.viewer ?? VIEWER_WITH_PROFILE;
      const missingFieldFails = tc.missingFieldFails ?? false;

      const tsCtx = {
        ...getEntityValueContext(ALL_ENTITIES, viewer.profile?.id ?? null),
        today: viewer.today,
      };
      const tsSource: EntityConditionSource | null = tc.source
        ? {
            entity: tc.source.entity,
            record: tc.source.entity.records.find(
              (r) => r.id === tc.source!.recordId,
            )!,
          }
        : null;

      const tsRes = matchesEntityConditions(
        tsCtx,
        entity,
        record,
        tc.conditions,
        tsSource,
        {
          missingFieldFails,
          authUserId: viewer.authUserId,
        },
      );
      assertJsonEqual(tsRes, tc.expected, `[TS expectation] ${tc.label}`);

      const sqlRes = tc.source
        ? await runJson<boolean>(
            db,
            `SELECT public.er_condition_match_with_source(
               $1::jsonb,
               public.er_record_values_jsonb($2::jsonb, r, NULL),
               $2::jsonb,
               r.entity_id,
               r.id,
               $3,
               s.entity_id,
               public.er_record_values_jsonb($2::jsonb, s, NULL)
             )
             FROM public.entity_records r, public.entity_records s
             WHERE r.id = $4 AND s.id = $5`,
            [
              JSON.stringify(tc.conditions),
              JSON.stringify(viewer),
              missingFieldFails,
              tc.recordId,
              tc.source.recordId,
            ],
          )
        : await runJson<boolean>(
            db,
            `SELECT public.er_condition_match(
               $1::jsonb,
               public.er_record_values_jsonb($2::jsonb, r, NULL),
               $2::jsonb,
               r.entity_id,
               r.id,
               $3
             )
             FROM public.entity_records r
             WHERE r.id = $4`,
            [
              JSON.stringify(tc.conditions),
              JSON.stringify(viewer),
              missingFieldFails,
              tc.recordId,
            ],
          );

      assertJsonEqual(sqlRes, tsRes, `[SQL=TS parity] ${tc.label}`);
    }

    console.log(
      `conditions.sql.test.ts: ok (${cases.length} cases across all ${allOps.length} operators)`,
    );
  } finally {
    await db.close();
  }
}

await main();
