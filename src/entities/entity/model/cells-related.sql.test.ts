/**
 * SQL kernel cells part 2 parity tests (Stream A, A-16) on in-memory PGlite.
 * Cross-checks `er_cell` and `er_record_cells` for `lookup`, `rollup`,
 * `timeHours`, and `relatedTimeHours` against TypeScript (`field-value.ts`,
 * `time-tracking.ts`, `parent-visibility.ts`).
 *
 * Run: npm run test:sql
 */
import {
  createAdminRole,
  createEmployeeRole,
  type EntityAccess,
  type Role,
} from "@/entities/access";
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import {
  getEntityValueContext,
  getRecordFieldFormulaValue,
  getRecordFieldIds,
  getRecordFieldNumber,
} from "./field-value";
import {
  invalidateAutomationTimeHours,
  setAutomationTimeHours,
} from "./automation-time-hours-store";
import type { ErCellValue, ErViewerContext } from "./er-types";
import type { Entity, EntityField, EntityRecord, EntityTab } from "./types";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
] as const;

const FIXED_TODAY = "2026-06-15";

const ADMIN_ROLE = createAdminRole();

function access(entityId: string, scope: EntityAccess["scope"]): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: false,
    scope,
    fields: "*",
  };
}

const DEPT_MANAGER_ROLE: Role = {
  ...createEmployeeRole(),
  id: "role-dept-manager",
  name: "Руководитель отдела",
  isSystem: false,
  permissions: {
    ...createEmployeeRole().permissions,
    entities: [
      access("entity-child", "department"),
      access("entity-parent", "all"),
      access("entity-work", "department"),
      access("entity-project", "all"),
    ],
  },
};

const ADMIN_VIEWER: ErViewerContext = {
  authUserId: null,
  profile: null,
  roleId: ADMIN_ROLE.id,
  isAdmin: true,
  role: ADMIN_ROLE,
  departmentIds: [],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: "entity-system-users",
    departments: "entity-depts",
    legalEntities: null,
    tkpAnalysis: null,
    deptCalculations: null,
    commercialGroups: [],
  },
};

const DEPT_A_VIEWER: ErViewerContext = {
  authUserId: "00000000-0000-4000-8000-0000000000a1",
  profile: {
    id: "user-a",
    entityId: "entity-system-users",
    values: { "f-u-name": "Алексей (Отдел А)", "f-u-dept": "dept-a" },
    cells: {},
    cellIds: {},
    cellErrors: {},
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    createdBy: null,
    authUserId: "00000000-0000-4000-8000-0000000000a1",
    schemaVersion: 1,
  },
  roleId: DEPT_MANAGER_ROLE.id,
  isAdmin: false,
  role: DEPT_MANAGER_ROLE,
  departmentIds: ["dept-a"],
  legalEntityIds: [],
  today: FIXED_TODAY,
  systemEntityIds: {
    users: "entity-system-users",
    departments: "entity-depts",
    legalEntities: null,
    tkpAnalysis: null,
    deptCalculations: null,
    commercialGroups: [],
  },
};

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
    kanbanGroupFilterIds: [],
    kanbanFilters: [],
    kanbanShowSummary: false,
    kanbanSummaryFieldIds: [],
    calendarFieldId: null,
    ganttStartFieldId: null,
    ganttEndFieldId: null,
    ganttGroupFieldId: null,
    ganttColorFieldId: null,
    ganttAssigneeFieldId: null,
    ganttStatusFieldId: null,
    ganttDependenciesFieldId: null,
    ganttSummaryFieldIds: [],
    ganttStageFieldId: null,
    tableCompactColumns: [],
    tableDefaultSortFieldId: null,
    tableDefaultSortDirection: "asc",
    tableShowFilters: true,
    tableFilters: [],
    tableFiltersByTab: {},
    tableViews: [],
    showOverviewTab: true,
    tabs: [{ id: "overview", name: "Обзор", kind: "fields" }],
    fieldGroups: [],
    fields,
    records,
    ...extra,
  } as Entity;
}

function makeTab(
  id: string,
  name: string,
  kind: EntityTab["kind"],
  extra: Partial<EntityTab> = {},
): EntityTab {
  return {
    id,
    name,
    locked: false,
    kind,
    linkedEntityId: null,
    parentLinkFieldId: null,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
    ...extra,
  };
}

function makeRecord(
  id: string,
  values: Record<string, string>,
  schemaVersion = 1,
): EntityRecord {
  return {
    id,
    createdAt: "2026-06-01T00:00:00Z",
    schemaVersion,
    authUserId: null,
    createdBy: null,
    values,
  };
}

async function seedEntities(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entities: readonly Entity[],
): Promise<void> {
  for (const entity of entities) {
    const def = { ...entity, records: [] };
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version)
       VALUES ($1, $2::jsonb, 1)
       ON CONFLICT (id) DO UPDATE SET definition = EXCLUDED.definition`,
      [entity.id, JSON.stringify(def)],
    );
    for (const rec of entity.records) {
      await db.query(
        `INSERT INTO public.entity_records (id, entity_id, field_values, schema_version)
         VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (id) DO UPDATE SET field_values = EXCLUDED.field_values`,
        [rec.id, entity.id, JSON.stringify(rec.values), rec.schemaVersion ?? 1],
      );
    }
  }
}

async function sqlCell(
  db: Awaited<ReturnType<typeof newPgLite>>,
  recordId: string,
  fieldId: string,
  viewer: ErViewerContext = ADMIN_VIEWER,
): Promise<ErCellValue> {
  return runJson<ErCellValue>(
    db,
    `SELECT public.er_cell($1::jsonb, r, $2)
     FROM public.entity_records r
     WHERE r.id = $3`,
    [JSON.stringify(viewer), fieldId, recordId],
  );
}

async function sqlBundle(
  db: Awaited<ReturnType<typeof newPgLite>>,
  recordId: string,
  viewer: ErViewerContext = ADMIN_VIEWER,
  fieldIds: string[] | null = null,
): Promise<{
  cells: Record<string, ErCellValue>;
  cellIds: Record<string, string[]>;
  cellErrors: Record<string, string>;
}> {
  return runJson(
    db,
    `SELECT public.er_record_cells($1::jsonb, r, $2::text[])
     FROM public.entity_records r
     WHERE r.id = $3`,
    [JSON.stringify(viewer), fieldIds, recordId],
  );
}

function tsCellValue(
  ctx: ReturnType<typeof getEntityValueContext>,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): ErCellValue {
  if (
    field.type === "rollup" ||
    field.type === "timeHours" ||
    field.type === "relatedTimeHours"
  ) {
    return getRecordFieldNumber(ctx, entity, record, field);
  }
  return getRecordFieldFormulaValue(ctx, entity, record, field);
}

async function main() {
  const db = await newPgLite(MIGRATIONS);

  try {
    // ------------------------------------------------------------------
    // Shared fixtures: Users, Departments, Catalog, Groups, Child, Parent
    // ------------------------------------------------------------------

    const usersEntity = makeEntity(
      "entity-system-users",
      "Пользователи",
      [
        makeField("f-u-name", "ФИО", "text", { locked: true }),
        makeField("f-u-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
      ],
      [
        makeRecord("user-a", { "f-u-name": "Алексей", "f-u-dept": "dept-a" }),
        makeRecord("user-b", { "f-u-name": "Борис", "f-u-dept": "dept-b" }),
      ],
    );

    const deptsEntity = makeEntity(
      "entity-depts",
      "Отделы",
      [makeField("f-d-name", "Название", "text", { locked: true })],
      [
        makeRecord("dept-a", { "f-d-name": "Отдел А" }),
        makeRecord("dept-b", { "f-d-name": "Отдел Б" }),
      ],
    );

    const catalogEntity = makeEntity(
      "entity-catalog",
      "Прайс",
      [
        makeField("f-cat-name", "Название", "text", { locked: true }),
        makeField("f-cat-price", "Цена", "number"),
        makeField("f-cat-tag", "Тег", "list", {
          listOptions: [
            {
              id: "tag-a",
              name: "Обычный",
              color: "#3b82f6",
              parentOptionId: null,
            },
            {
              id: "tag-vip",
              name: "VIP",
              color: "#10b981",
              parentOptionId: null,
            },
          ],
        }),
        makeField("f-cat-owner", "Ответственный", "relation", {
          relationEntityId: "entity-system-users",
        }),
      ],
      [
        makeRecord("cat-1", {
          "f-cat-name": "Позиция 1",
          "f-cat-price": "120.5",
          "f-cat-tag": "tag-vip",
          "f-cat-owner": "user-a",
        }),
        makeRecord("cat-2", {
          "f-cat-name": "Позиция 2",
          "f-cat-price": "79.5",
          "f-cat-tag": "tag-a",
          "f-cat-owner": "user-b",
        }),
        makeRecord("cat-null", {
          "f-cat-name": "Пустая цена",
          "f-cat-price": "",
        }),
      ],
    );

    const supplierEntity = makeEntity(
      "entity-supplier",
      "Поставщики",
      [
        makeField("f-sup-name", "Название", "text", { locked: true }),
        makeField("f-sup-item", "Основная позиция", "relation", {
          relationEntityId: "entity-catalog",
        }),
        makeField("f-sup-items", "Позиции", "relation", {
          relationEntityId: "entity-catalog",
          relationMultiple: true,
        }),
        makeField("f-sup-rg", "Дерево позиций", "relationGroups", {
          relationGroups: {
            levels: [
              {
                id: "lvl-0",
                source: {
                  kind: "entity",
                  entityId: "entity-depts",
                  limitFieldId: null,
                },
                displayFieldIds: [],
                defaultIds: [],
                layout: "column",
              },
              {
                id: "lvl-1",
                source: {
                  kind: "entity",
                  entityId: "entity-catalog",
                  limitFieldId: null,
                },
                displayFieldIds: [],
                defaultIds: [],
                layout: "column",
              },
            ],
          },
        }),
      ],
      [
        makeRecord("sup-1", {
          "f-sup-name": "Поставщик 1",
          "f-sup-item": "cat-1",
          "f-sup-items": JSON.stringify(["cat-1", "cat-2"]),
          "f-sup-rg": JSON.stringify([
            {
              id: "dept-a",
              children: [{ id: "cat-1" }, { id: "cat-2" }],
            },
          ]),
        }),
        makeRecord("sup-null", {
          "f-sup-name": "Поставщик пустой",
          "f-sup-item": "cat-null",
          "f-sup-items": JSON.stringify(["cat-null"]),
        }),
      ],
    );

    const childEntity = makeEntity(
      "entity-child",
      "Строки заказа",
      [
        makeField("f-ch-name", "Название", "text", { locked: true }),
        makeField("f-ch-parent", "Заказ", "relation", {
          relationEntityId: "entity-parent",
        }),
        makeField("f-ch-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
        makeField("f-ch-cat", "Позиции прайса", "relation", {
          relationEntityId: "entity-catalog",
          relationMultiple: true,
        }),
        makeField("f-ch-sup", "Поставщик", "relation", {
          relationEntityId: "entity-supplier",
        }),
        makeField("f-ch-rg", "Группа", "relationGroups", {
          relationGroups: {
            levels: [
              {
                id: "lvl-0",
                source: {
                  kind: "entity",
                  entityId: "entity-depts",
                  limitFieldId: null,
                },
                displayFieldIds: [],
                defaultIds: [],
                layout: "column",
              },
              {
                id: "lvl-1",
                source: {
                  kind: "entity",
                  entityId: "entity-catalog",
                  limitFieldId: null,
                },
                displayFieldIds: [],
                defaultIds: [],
                layout: "column",
              },
            ],
          },
        }),
        makeField("f-ch-qty", "Количество", "number"),
        makeField("f-ch-status", "Статус", "list", {
          listOptions: [
            {
              id: "st-new",
              name: "Новая",
              color: "#94a3b8",
              parentOptionId: null,
            },
            {
              id: "st-work",
              name: "В работе",
              color: "#3b82f6",
              parentOptionId: null,
            },
            {
              id: "st-done",
              name: "Готово",
              color: "#10b981",
              parentOptionId: null,
              final: true,
            },
          ],
        }),
        // 1. Direct numeric lookup (sums multiple linked prices)
        makeField("f-ch-lkp-price", "Цена (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-ch-cat",
            targetFieldId: "f-cat-price",
          },
        }),
        // 2. Direct non-numeric lookup (first list label + cellIds)
        makeField("f-ch-lkp-tag", "Тег (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-ch-cat",
            targetFieldId: "f-cat-tag",
          },
        }),
        // 3. Direct lookup of relation to users (label + cellIds)
        makeField("f-ch-lkp-owner", "Ответственный (lookup)", "lookup", {
          lookup: {
            relationFieldId: "f-ch-cat",
            targetFieldId: "f-cat-owner",
          },
        }),
        // 4. Lookup with viaFieldId (2-hop: child -> supplier -> catalog.price)
        makeField("f-ch-lkp-via-price", "Цена через поставщика", "lookup", {
          lookup: {
            relationFieldId: "f-ch-sup",
            viaFieldId: "f-sup-items",
            targetFieldId: "f-cat-price",
          },
        }),
        // 5. Lookup with viaFieldId (2-hop non-numeric: child -> supplier -> catalog.name)
        makeField("f-ch-lkp-via-name", "Позиция через поставщика", "lookup", {
          lookup: {
            relationFieldId: "f-ch-sup",
            viaFieldId: "f-sup-item",
            targetFieldId: "f-cat-name",
          },
        }),
        // 6. Lookup with relationGroups bridge (leaf depth = 1 -> catalog.price)
        makeField("f-ch-lkp-rg-price", "Цена из дерева", "lookup", {
          lookup: {
            relationFieldId: "f-ch-rg",
            relationGroupsDepth: 1,
            targetFieldId: "f-cat-price",
          },
        }),
        // 7. Lookup with viaFieldId pointing to relationGroups (child -> supplier.rg[depth=0] -> dept.name)
        makeField("f-ch-lkp-via-rg", "Отдел из дерева поставщика", "lookup", {
          lookup: {
            relationFieldId: "f-ch-sup",
            viaFieldId: "f-sup-rg",
            viaRelationGroupsDepth: 0,
            targetFieldId: "f-d-name",
          },
        }),
        // 8. Formula depending on lookup: qty * lkp-price (chain: lookup -> formula -> rollup)
        makeField("f-ch-line-total", "Сумма строки", "formula", {
          formula: {
            expression: "{{f-ch-qty}} * {{f-ch-lkp-price}}",
            decimals: 2,
          },
        }),
        // 9. Lookup with stored fallback when link is empty
        makeField("f-ch-lkp-fallback", "Цена (фолбэк)", "lookup", {
          lookup: {
            relationFieldId: "f-ch-cat",
            targetFieldId: "f-cat-price",
          },
        }),
      ],
      [
        // Parent 1: 3 children (2 in dept-a, 1 in dept-b)
        makeRecord("ch-1", {
          "f-ch-name": "Строка 1 (А, Готово)",
          "f-ch-parent": "par-1",
          "f-ch-dept": "dept-a",
          "f-ch-cat": JSON.stringify(["cat-1", "cat-2"]), // price sum = 200
          "f-ch-sup": "sup-1",
          "f-ch-rg": JSON.stringify([
            { id: "dept-a", children: [{ id: "cat-1" }, { id: "cat-2" }] },
          ]),
          "f-ch-qty": "2", // line-total = 400
          "f-ch-status": "st-done",
        }),
        makeRecord("ch-2", {
          "f-ch-name": "Строка 2 (А, В работе)",
          "f-ch-parent": "par-1",
          "f-ch-dept": "dept-a",
          "f-ch-cat": "cat-1", // price = 120.5
          "f-ch-sup": "sup-null",
          "f-ch-qty": "3", // line-total = 361.5
          "f-ch-status": "st-work",
        }),
        makeRecord("ch-3", {
          "f-ch-name": "Строка 3 (Б, Готово)",
          "f-ch-parent": "par-1",
          "f-ch-dept": "dept-b",
          "f-ch-cat": "cat-2", // price = 79.5
          "f-ch-qty": "4", // line-total = 318
          "f-ch-status": "st-done",
        }),
        // Parent 2: children with blank prices (for empty sum=0 vs avg/min/max=null)
        makeRecord("ch-blank", {
          "f-ch-name": "Строка пустая",
          "f-ch-parent": "par-blank",
          "f-ch-dept": "dept-a",
          "f-ch-cat": "cat-null",
          "f-ch-qty": "1",
          "f-ch-status": "st-new",
        }),
        // Standalone record with stored lookup fallback and no link
        makeRecord("ch-fallback", {
          "f-ch-name": "Фолбэк",
          "f-ch-lkp-fallback": "555.25",
        }),
      ],
    );

    const parentEntity = makeEntity(
      "entity-parent",
      "Заказы",
      [
        makeField("f-p-name", "Название", "text", { locked: true }),
        makeField("f-p-count", "Кол-во строк", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "count",
            valueFieldId: null,
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-sum", "Сумма строк", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "sum",
            valueFieldId: "f-ch-line-total",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-avg", "Средняя сумма", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "avg",
            valueFieldId: "f-ch-line-total",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-min", "Мин сумма", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "min",
            valueFieldId: "f-ch-line-total",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-max", "Макс сумма", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "max",
            valueFieldId: "f-ch-line-total",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-count-final", "Завершено", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "countFinal",
            valueFieldId: "f-ch-status",
            conditions: [],
            decimals: 2,
          },
        }),
        makeField("f-p-pct-final", "% завершения", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "percentFinal",
            valueFieldId: "f-ch-status",
            conditions: [],
            decimals: 2,
          },
        }),
        // Rollup with condition on status in [st-done]
        makeField("f-p-sum-done", "Сумма готовых", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "sum",
            valueFieldId: "f-ch-line-total",
            decimals: 2,
            conditions: [
              {
                id: "c-done",
                fieldId: "f-ch-status",
                operator: "in",
                values: ["st-done"],
              },
            ],
          },
        }),
        // Rollup with condition on computed formula field (> 350)
        makeField("f-p-count-big", "Крупные строки", "rollup", {
          rollup: {
            sourceEntityId: "entity-child",
            linkFieldId: "f-ch-parent",
            aggregation: "count",
            valueFieldId: null,
            decimals: 2,
            conditions: [
              {
                id: "c-big",
                fieldId: "f-ch-line-total",
                operator: "gt",
                value: "350",
              },
            ],
          },
        }),
        // Formula on top of rollup (full chain: lookup -> formula -> rollup -> formula)
        makeField("f-p-with-vat", "Итого с НДС 20%", "formula", {
          formula: { expression: "ROUND({{f-p-sum}} * 1.2, 2)", decimals: 2 },
        }),
      ],
      [
        makeRecord("par-1", { "f-p-name": "Заказ 1" }),
        makeRecord("par-blank", { "f-p-name": "Заказ с пустыми ценами" }),
        makeRecord("par-empty", { "f-p-name": "Заказ без строк" }),
      ],
    );

    // ------------------------------------------------------------------
    // Time-tracking fixtures: journal, automation sessions, relatedTimeHours
    // ------------------------------------------------------------------

    const sessionEntity = makeEntity(
      "entity-sessions",
      "Сессия",
      [
        makeField("f-s-work", "Задача", "relation", {
          relationEntityId: "entity-work",
        }),
        makeField("f-s-emp", "Сотрудник", "relation", {
          relationEntityId: "entity-system-users",
        }),
        makeField("f-s-start", "Начало", "datetime"),
        makeField("f-s-end", "Конец", "datetime"),
        makeField("f-s-hours", "Часы", "number"),
      ],
      [
        makeRecord("ses-1", {
          "f-s-work": "work-1",
          "f-s-emp": "user-a",
          "f-s-start": "2026-06-10T09:00",
          "f-s-end": "2026-06-10T10:30",
          "f-s-hours": "1.5",
        }),
        makeRecord("ses-2", {
          "f-s-work": "work-1",
          "f-s-emp": "user-a",
          "f-s-start": "2026-06-10T11:00",
          "f-s-end": "2026-06-10T13:15",
          "f-s-hours": "2.25",
        }),
        // Active timer session (empty end & hours) — must be skipped
        makeRecord("ses-running", {
          "f-s-work": "work-1",
          "f-s-emp": "user-a",
          "f-s-start": "2026-06-15T10:00",
          "f-s-end": "",
          "f-s-hours": "",
        }),
        makeRecord("ses-b", {
          "f-s-work": "work-b",
          "f-s-emp": "user-b",
          "f-s-start": "2026-06-11T09:00",
          "f-s-end": "2026-06-11T14:00",
          "f-s-hours": "5.126",
        }),
      ],
    );

    const workEntity = makeEntity(
      "entity-work",
      "Задачи с учётом времени",
      [
        makeField("f-w-name", "Название", "text", { locked: true }),
        makeField("f-w-proj", "Проект", "relation", {
          relationEntityId: "entity-project",
        }),
        makeField("f-w-dept", "Отдел", "relation", {
          relationEntityId: "entity-depts",
        }),
        makeField("f-w-hours", "Трудозатраты", "timeHours"),
      ],
      [
        makeRecord("work-1", {
          "f-w-name": "Задача 1 (Отдел А)",
          "f-w-proj": "proj-1",
          "f-w-dept": "dept-a",
        }),
        makeRecord("work-zero", {
          "f-w-name": "Задача без сессий (Отдел А)",
          "f-w-proj": "proj-1",
          "f-w-dept": "dept-a",
        }),
        makeRecord("work-b", {
          "f-w-name": "Задача Б (Отдел Б)",
          "f-w-proj": "proj-1",
          "f-w-dept": "dept-b",
        }),
      ],
      {
        timeTracking: {
          entryEntityId: "entity-sessions",
          linkFieldId: "f-s-work",
          employeeFieldId: "f-s-emp",
          startFieldId: "f-s-start",
          endFieldId: "f-s-end",
          hoursFieldId: "f-s-hours",
          methodFieldId: null,
          timerOptionId: null,
          manualOptionId: null,
          commentFieldId: null,
          statusFieldId: null,
          statusOptionIds: [],
          dailyLimitHours: 0,
          context: [],
        },
      },
    );

    // Entity WITHOUT timeTracking (uses automation_task_time_sessions fallback or manual)
    const dealNoTrackingEntity = makeEntity(
      "entity-deal-no-tt",
      "Сделки без журнала",
      [
        makeField("f-dn-name", "Название", "text", { locked: true }),
        makeField("f-dn-hours", "Часы (auto)", "timeHours"),
        makeField("f-dn-hours-manual", "Часы (manual)", "timeHours", {
          allowManualInput: true,
        }),
      ],
      [
        makeRecord("dn-with-auto", {
          "f-dn-name": "Есть сессии автоматизации",
        }),
        makeRecord("dn-none", {
          "f-dn-name": "Нет сессий",
          "f-dn-hours-manual": "4.5",
        }),
      ],
    );

    const projectEntity = makeEntity(
      "entity-project",
      "Проекты",
      [
        makeField("f-pr-name", "Название", "text", { locked: true }),
        makeField("f-pr-works", "Связанные задачи", "relation", {
          relationEntityId: "entity-work",
          relationMultiple: true,
        }),
        makeField("f-pr-deals", "Связанные сделки", "relation", {
          relationEntityId: "entity-deal-no-tt",
          relationMultiple: true,
        }),
        makeField("f-pr-rth-rel", "Часы по связи", "relatedTimeHours", {
          relatedTimeHours: {
            source: "relation",
            relationFieldId: "f-pr-works",
          },
        }),
        makeField(
          "f-pr-rth-no-tt",
          "Часы по сущности без учёта",
          "relatedTimeHours",
          {
            relatedTimeHours: {
              source: "relation",
              relationFieldId: "f-pr-deals",
            },
          },
        ),
        makeField("f-pr-rth-tab", "Часы по вкладке", "relatedTimeHours", {
          relatedTimeHours: {
            source: "tab",
            tabId: "tab-works",
          },
        }),
      ],
      [
        makeRecord("proj-1", {
          "f-pr-name": "Проект 1",
          "f-pr-works": JSON.stringify(["work-1", "work-b"]),
          "f-pr-deals": "dn-with-auto",
        }),
        makeRecord("proj-empty", {
          "f-pr-name": "Пустой проект",
          "f-pr-works": "",
          "f-pr-deals": "",
        }),
      ],
      {
        tabs: [
          makeTab("overview", "Обзор", "fields", { locked: true }),
          makeTab("tab-works", "Задачи", "entity", {
            linkedEntityId: "entity-work",
            parentLinkFieldId: "f-w-proj",
          }),
        ],
      },
    );

    // Cycle-guard fixture (circular lookup + formula)
    const cycleEntity = makeEntity(
      "entity-cycle",
      "Цикл",
      [
        makeField("f-cy-name", "Название", "text", { locked: true }),
        makeField("f-cy-next", "Следующая", "relation", {
          relationEntityId: "entity-cycle",
        }),
        makeField("f-cy-lkp", "Циклический lookup", "lookup", {
          lookup: {
            relationFieldId: "f-cy-next",
            targetFieldId: "f-cy-formula",
          },
        }),
        makeField("f-cy-formula", "Циклическая формула", "formula", {
          formula: { expression: "{{f-cy-lkp}} + 1", decimals: 2 },
        }),
      ],
      [
        makeRecord("cy-1", { "f-cy-name": "A", "f-cy-next": "cy-2" }),
        makeRecord("cy-2", { "f-cy-name": "B", "f-cy-next": "cy-1" }),
      ],
    );

    const allEntities = [
      usersEntity,
      deptsEntity,
      catalogEntity,
      supplierEntity,
      childEntity,
      parentEntity,
      sessionEntity,
      workEntity,
      dealNoTrackingEntity,
      projectEntity,
      cycleEntity,
    ];

    await seedEntities(db, allEntities);

    // Seed automation_tasks & automation_task_time_sessions for dn-with-auto
    await db.query(
      `INSERT INTO public.automation_tasks (id, process_id, scenario_id, template_id, entity_id, record_id, name)
       VALUES ('at-1', 'p1', 's1', 't1', 'entity-deal-no-tt', 'dn-with-auto', 'Проверка')`,
    );
    await db.query(
      `INSERT INTO public.automation_task_time_sessions (id, task_id, user_id, started_at, ended_at, seconds)
       VALUES
         ('ats-1', 'at-1', 'user-a', '2026-06-10T09:00:00Z', '2026-06-10T10:30:00Z', 5400),
         ('ats-2', 'at-1', 'user-a', '2026-06-10T11:00:00Z', '2026-06-10T11:45:00Z', 2700),
         ('ats-open', 'at-1', 'user-a', '2026-06-15T09:00:00Z', NULL, 9999)`,
    );

    // Mirror closed automation hours into TS cache for parity check
    invalidateAutomationTimeHours();
    setAutomationTimeHours(
      "entity-deal-no-tt",
      new Map([["dn-with-auto", (5400 + 2700) / 3600]]),
    );

    const tsCtxAdmin = getEntityValueContext(allEntities, null);

    // ------------------------------------------------------------------
    // 1. Lookup parity: direct, multi-numeric sum, non-numeric, viaFieldId,
    //    relationGroups, cellIds, stored fallback
    // ------------------------------------------------------------------

    const ch1 = childEntity.records.find((r) => r.id === "ch-1")!;
    const ch2 = childEntity.records.find((r) => r.id === "ch-2")!;
    const chBlank = childEntity.records.find((r) => r.id === "ch-blank")!;
    const chFallback = childEntity.records.find((r) => r.id === "ch-fallback")!;

    for (const fieldId of [
      "f-ch-lkp-price",
      "f-ch-lkp-tag",
      "f-ch-lkp-owner",
      "f-ch-lkp-via-price",
      "f-ch-lkp-via-name",
      "f-ch-lkp-rg-price",
      "f-ch-lkp-via-rg",
      "f-ch-line-total",
    ]) {
      const field = childEntity.fields.find((f) => f.id === fieldId)!;
      assertJsonEqual(
        await sqlCell(db, "ch-1", fieldId),
        tsCellValue(tsCtxAdmin, childEntity, ch1, field),
        `lookup parity ch-1.${fieldId}`,
      );
    }

    // Explicit value assertions for clarity
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-price"),
      200,
      "multi-link numeric lookup sums 120.5 + 79.5",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-tag"),
      "VIP",
      "non-numeric lookup returns first cell label",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-owner"),
      "Алексей",
      "relation lookup returns first user label",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-via-price"),
      200,
      "2-hop viaFieldId numeric lookup sum",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-via-name"),
      "Позиция 1",
      "2-hop viaFieldId text lookup",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-rg-price"),
      200,
      "relationGroups bridge lookup sum",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-lkp-via-rg"),
      "Отдел А",
      "viaFieldId relationGroups depth=0 lookup",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-1", "f-ch-line-total"),
      400,
      "formula referencing lookup: 2 * 200",
    );

    // All-null numeric lookup -> null (both direct and viaFieldId)
    assertJsonEqual(
      await sqlCell(db, "ch-blank", "f-ch-lkp-price"),
      tsCellValue(
        tsCtxAdmin,
        childEntity,
        chBlank,
        childEntity.fields.find((f) => f.id === "f-ch-lkp-price")!,
      ),
      "all-null numeric lookup parity",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-blank", "f-ch-lkp-price"),
      null,
      "all-null numeric lookup = null",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-2", "f-ch-lkp-via-price"),
      tsCellValue(
        tsCtxAdmin,
        childEntity,
        ch2,
        childEntity.fields.find((f) => f.id === "f-ch-lkp-via-price")!,
      ),
      "all-null viaFieldId numeric lookup parity",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-2", "f-ch-lkp-via-price"),
      null,
      "all-null viaFieldId numeric lookup = null",
    );

    // Stored fallback on lookup when link is empty
    assertJsonEqual(
      await sqlCell(db, "ch-fallback", "f-ch-lkp-fallback"),
      tsCellValue(
        tsCtxAdmin,
        childEntity,
        chFallback,
        childEntity.fields.find((f) => f.id === "f-ch-lkp-fallback")!,
      ),
      "stored fallback on lookup parity",
    );
    assertJsonEqual(
      await sqlCell(db, "ch-fallback", "f-ch-lkp-fallback"),
      555.25,
      "stored fallback = 555.25",
    );

    // cellIds on er_record_cells for lookup fields
    const ch1Bundle = await sqlBundle(db, "ch-1");
    assertJsonEqual(
      ch1Bundle.cellIds["f-ch-lkp-tag"],
      getRecordFieldIds(
        tsCtxAdmin,
        childEntity,
        ch1,
        childEntity.fields.find((f) => f.id === "f-ch-lkp-tag")!,
      ),
      "cellIds parity for list lookup",
    );
    assertJsonEqual(
      ch1Bundle.cellIds["f-ch-lkp-owner"],
      getRecordFieldIds(
        tsCtxAdmin,
        childEntity,
        ch1,
        childEntity.fields.find((f) => f.id === "f-ch-lkp-owner")!,
      ),
      "cellIds parity for users relation lookup",
    );
    assertJsonEqual(
      Object.values(ch1Bundle.cellErrors).includes("not_implemented"),
      false,
      "no not_implemented errors in er_record_cells",
    );

    // ------------------------------------------------------------------
    // 2. Rollup parity & chain lookup -> formula -> rollup -> formula
    // ------------------------------------------------------------------

    const par1 = parentEntity.records.find((r) => r.id === "par-1")!;
    const parBlank = parentEntity.records.find((r) => r.id === "par-blank")!;
    const parEmpty = parentEntity.records.find((r) => r.id === "par-empty")!;

    const rollupFields = [
      "f-p-count",
      "f-p-sum",
      "f-p-avg",
      "f-p-min",
      "f-p-max",
      "f-p-count-final",
      "f-p-pct-final",
      "f-p-sum-done",
      "f-p-count-big",
      "f-p-with-vat",
    ];

    for (const rec of [par1, parBlank, parEmpty]) {
      for (const fid of rollupFields) {
        const field = parentEntity.fields.find((f) => f.id === fid)!;
        assertJsonEqual(
          await sqlCell(db, rec.id, fid),
          tsCellValue(tsCtxAdmin, parentEntity, rec, field),
          `rollup parity ${rec.id}.${fid}`,
        );
      }
    }

    // Explicit edge-case checks from spec A-16:
    // par-1 children: ch-1 (400, done), ch-2 (361.5, work), ch-3 (318, done)
    assertJsonEqual(await sqlCell(db, "par-1", "f-p-count"), 3, "par-1 count");
    assertJsonEqual(await sqlCell(db, "par-1", "f-p-sum"), 1079.5, "par-1 sum");
    assertJsonEqual(await sqlCell(db, "par-1", "f-p-min"), 318, "par-1 min");
    assertJsonEqual(await sqlCell(db, "par-1", "f-p-max"), 400, "par-1 max");
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-count-final"),
      2,
      "par-1 countFinal",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-sum-done"),
      718,
      "par-1 sum with status=done condition (400 + 318)",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-count-big"),
      2,
      "par-1 count with computed formula condition >= 350",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-with-vat"),
      1295.4,
      "chain lookup -> formula -> rollup -> formula",
    );

    // Empty / all-blank rollup edge cases:
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-sum"),
      0,
      "empty rollup sum = 0",
    );
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-avg"),
      null,
      "empty rollup avg = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-min"),
      null,
      "empty rollup min = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-max"),
      null,
      "empty rollup max = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-pct-final"),
      null,
      "empty rollup percentFinal = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-empty", "f-p-count-final"),
      0,
      "empty rollup countFinal = 0",
    );
    assertJsonEqual(
      await sqlCell(db, "par-blank", "f-p-sum"),
      0,
      "all-blank children rollup sum = 0",
    );
    assertJsonEqual(
      await sqlCell(db, "par-blank", "f-p-avg"),
      null,
      "all-blank children rollup avg = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-blank", "f-p-min"),
      null,
      "all-blank children rollup min = null",
    );
    assertJsonEqual(
      await sqlCell(db, "par-blank", "f-p-max"),
      null,
      "all-blank children rollup max = null",
    );

    // ------------------------------------------------------------------
    // 3. Rollup visibility filtering (department scope)
    //    DEPT_A_VIEWER sees only ch-1 (400, done) & ch-2 (361.5, work),
    //    NOT ch-3 (318, done, dept-b).
    // ------------------------------------------------------------------

    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-count", DEPT_A_VIEWER),
      2,
      "rollup visibility: dept-a sees 2 children instead of 3",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-sum", DEPT_A_VIEWER),
      761.5,
      "rollup visibility: dept-a sum = 400 + 361.5",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-min", DEPT_A_VIEWER),
      361.5,
      "rollup visibility: dept-a min excludes dept-b child (318)",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-count-final", DEPT_A_VIEWER),
      1,
      "rollup visibility: dept-a countFinal = 1",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-pct-final", DEPT_A_VIEWER),
      50,
      "rollup visibility: dept-a percentFinal = 50%",
    );
    assertJsonEqual(
      await sqlCell(db, "par-1", "f-p-sum-done", DEPT_A_VIEWER),
      400,
      "rollup visibility + condition: dept-a sum-done = 400",
    );

    // ------------------------------------------------------------------
    // 4. timeHours parity (journal + running timer skipped + automation fallback)
    // ------------------------------------------------------------------

    const work1 = workEntity.records.find((r) => r.id === "work-1")!;
    const workZero = workEntity.records.find((r) => r.id === "work-zero")!;
    const dnWithAuto = dealNoTrackingEntity.records.find(
      (r) => r.id === "dn-with-auto",
    )!;
    const dnNone = dealNoTrackingEntity.records.find(
      (r) => r.id === "dn-none",
    )!;

    assertJsonEqual(
      await sqlCell(db, "work-1", "f-w-hours"),
      tsCellValue(
        tsCtxAdmin,
        workEntity,
        work1,
        workEntity.fields.find((f) => f.id === "f-w-hours")!,
      ),
      "timeHours journal parity work-1",
    );
    assertJsonEqual(
      await sqlCell(db, "work-1", "f-w-hours"),
      3.75,
      "timeHours sums 1.5 + 2.25, skips running timer",
    );

    assertJsonEqual(
      await sqlCell(db, "work-zero", "f-w-hours"),
      tsCellValue(
        tsCtxAdmin,
        workEntity,
        workZero,
        workEntity.fields.find((f) => f.id === "f-w-hours")!,
      ),
      "timeHours configured with 0 entries parity",
    );
    assertJsonEqual(
      await sqlCell(db, "work-zero", "f-w-hours"),
      0,
      "timeHours configured with no sessions = 0",
    );

    assertJsonEqual(
      await sqlCell(db, "dn-with-auto", "f-dn-hours"),
      tsCellValue(
        tsCtxAdmin,
        dealNoTrackingEntity,
        dnWithAuto,
        dealNoTrackingEntity.fields.find((f) => f.id === "f-dn-hours")!,
      ),
      "timeHours automation fallback parity",
    );
    assertJsonEqual(
      await sqlCell(db, "dn-with-auto", "f-dn-hours"),
      2.25,
      "timeHours automation fallback = (5400 + 2700) / 3600 = 2.25 (open session ignored)",
    );

    assertJsonEqual(
      await sqlCell(db, "dn-none", "f-dn-hours"),
      tsCellValue(
        tsCtxAdmin,
        dealNoTrackingEntity,
        dnNone,
        dealNoTrackingEntity.fields.find((f) => f.id === "f-dn-hours")!,
      ),
      "timeHours no tracking & no sessions parity",
    );
    assertJsonEqual(
      await sqlCell(db, "dn-none", "f-dn-hours"),
      null,
      "timeHours no tracking & no sessions = null",
    );
    assertJsonEqual(
      await sqlCell(db, "dn-none", "f-dn-hours-manual"),
      4.5,
      "timeHours manual fallback when allowManualInput=true",
    );

    // ------------------------------------------------------------------
    // 5. relatedTimeHours parity (source: relation & source: tab + visibility)
    // ------------------------------------------------------------------

    const proj1 = projectEntity.records.find((r) => r.id === "proj-1")!;
    const projEmpty = projectEntity.records.find((r) => r.id === "proj-empty")!;

    for (const rec of [proj1, projEmpty]) {
      for (const fid of ["f-pr-rth-rel", "f-pr-rth-no-tt", "f-pr-rth-tab"]) {
        const field = projectEntity.fields.find((f) => f.id === fid)!;
        assertJsonEqual(
          await sqlCell(db, rec.id, fid),
          tsCellValue(tsCtxAdmin, projectEntity, rec, field),
          `relatedTimeHours parity ${rec.id}.${fid}`,
        );
      }
    }

    // 3.75 + 5.126 -> rounded per record (3.75 + 5.13 = 8.88)
    assertJsonEqual(
      await sqlCell(db, "proj-1", "f-pr-rth-rel"),
      8.88,
      "relatedTimeHours (relation) sums & rounds to 2 decimals",
    );
    assertJsonEqual(
      await sqlCell(db, "proj-1", "f-pr-rth-tab"),
      8.88,
      "relatedTimeHours (tab) sums & rounds to 2 decimals",
    );
    assertJsonEqual(
      await sqlCell(db, "proj-1", "f-pr-rth-no-tt"),
      null,
      "relatedTimeHours target without timeTracking = null",
    );
    assertJsonEqual(
      await sqlCell(db, "proj-empty", "f-pr-rth-rel"),
      0,
      "relatedTimeHours empty relation = 0",
    );
    assertJsonEqual(
      await sqlCell(db, "proj-empty", "f-pr-rth-tab"),
      0,
      "relatedTimeHours empty tab = 0",
    );

    // Visibility on relatedTimeHours (tab): dept-a sees only work-1 (3.75) & work-zero (0), not work-b (5.13)
    assertJsonEqual(
      await sqlCell(db, "proj-1", "f-pr-rth-tab", DEPT_A_VIEWER),
      3.75,
      "relatedTimeHours (tab) respects department visibility",
    );

    // ------------------------------------------------------------------
    // 6. er_record_cells bundle & cycle guard
    // ------------------------------------------------------------------

    const par1Bundle = await sqlBundle(db, "par-1");
    assertJsonEqual(
      par1Bundle.cells["f-p-sum"],
      1079.5,
      "bundle par-1 rollup sum",
    );
    assertJsonEqual(
      par1Bundle.cells["f-p-with-vat"],
      1295.4,
      "bundle par-1 formula over rollup",
    );
    assertJsonEqual(par1Bundle.cellErrors, {}, "bundle par-1 has no errors");

    const proj1Bundle = await sqlBundle(db, "proj-1");
    assertJsonEqual(
      proj1Bundle.cells["f-pr-rth-rel"],
      8.88,
      "bundle proj-1 relatedTimeHours",
    );
    assertJsonEqual(proj1Bundle.cellErrors, {}, "bundle proj-1 has no errors");

    // Circular lookup -> formula -> lookup terminates safely in SQL and returns null
    assertJsonEqual(
      await sqlCell(db, "cy-1", "f-cy-lkp"),
      null,
      "cycle guard on circular lookup = null",
    );
    assertJsonEqual(
      await sqlCell(db, "cy-1", "f-cy-formula"),
      null,
      "cycle guard on circular formula = null",
    );

    console.log("OK: cells-related.sql.test.ts passed");
  } finally {
    invalidateAutomationTimeHours();
    await db.close();
  }
}

await main();
