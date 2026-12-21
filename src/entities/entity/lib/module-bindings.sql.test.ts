/**
 * C-08 parity: `tkp_resolve_bindings()` / `deptcalc_resolve_bindings()` on an
 * in-memory PGlite against the client finders in `hardcode-tkp-gip.ts`, on the
 * same entity definitions.
 *
 * Run: npm run test:sql
 */
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";
import { findDepartmentsEntity } from "../model/departments";
import { SYSTEM_USERS_ENTITY_ID } from "../model/system-entities";
import type { Entity, EntityField } from "../model/types";
import {
  findDeptCalculationParentLinkFields,
  findDeptCalculationsGroupsField,
  findDeptCalculationUserFields,
  findTkpAnalysisStageField,
  findTkpGipUserField,
  findTkpLeadRelationField,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
} from "./hardcode-tkp-gip";

const MIGRATIONS = [
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221120000_module_bindings_tkp_deptcalc.sql",
] as const;

type TkpBindings = {
  entityId: string | null;
  stageFieldId: string | null;
  gipUserFieldId: string | null;
  leadFieldId: string | null;
};

type DeptCalcBindings = {
  entityId: string | null;
  tkpEntityId: string | null;
  departmentsEntityId: string | null;
  groupsFieldId: string | null;
  managerFieldId: string | null;
  performerFieldId: string | null;
  parentLinkFieldIds: string[];
};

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

function relation(
  id: string,
  name: string,
  target: string,
  type: "relation" | "belonging" = "relation",
): EntityField {
  return field(id, name, type, { relationEntityId: target });
}

function relationGroups(id: string, levelCount: number): EntityField {
  return field(id, "Стадия/отделы", "relationGroups", {
    relationGroups: {
      levels: Array.from({ length: levelCount }, (_, index) => ({
        id: `${id}-l${index}`,
        source: { kind: "entity", entityId: null, limitFieldId: null },
        displayFieldIds: [],
        defaultIds: [],
        layout: "column",
      })),
    },
  } as Partial<EntityField>);
}

function entity(
  id: string,
  name: string,
  namePlural: string,
  fields: EntityField[],
  extra: Partial<Entity> = {},
): Entity {
  return {
    id,
    name,
    namePlural,
    parentEntityId: null,
    kanbanFieldId: null,
    fields,
    records: [],
    ...extra,
  } as Entity;
}

const USERS = entity(SYSTEM_USERS_ENTITY_ID, "Пользователь", "Пользователи", [
  field("f-user-name", "Имя", "text", { locked: true }),
]);
const DEPARTMENTS = entity("ent-dept", "Отдел", "Отделы", [
  field("f-dept-name", "Название", "text", { locked: true }),
]);
const LEADS = entity("ent-lead", "Лид", "Лиды", [
  field("f-lead-name", "Название", "text", { locked: true }),
  relation("f-lead-gip", "ГИП", SYSTEM_USERS_ENTITY_ID),
]);

type World = { name: string; entities: Entity[] };

const WORLDS: World[] = [
  {
    // Names as on PROD: kanban stage, Users «ГИП», «Лид», plain dept-calc fields.
    name: "prod-like",
    entities: [
      USERS,
      DEPARTMENTS,
      LEADS,
      entity(
        "ent-tkp",
        "Разбор ТКП",
        "Разборы ТКП",
        [
          field("f-tkp-name", "Название", "text", { locked: true }),
          field("f-tkp-status", "Статус", "list"),
          field("f-tkp-stage", "Стадия", "list"),
          relation("f-tkp-gip", "ГИП", SYSTEM_USERS_ENTITY_ID),
          relation("f-tkp-lead", "Лид", "ent-lead"),
        ],
        { kanbanFieldId: "f-tkp-stage" },
      ),
      entity("ent-calc", "Расчет отдела", "Расчеты отдела", [
        field("f-calc-name", "Название", "text", { locked: true }),
        relationGroups("f-calc-groups", 2),
        relation("f-calc-manager", "Руководитель", SYSTEM_USERS_ENTITY_ID),
        relation("f-calc-performer", "Исполнитель", SYSTEM_USERS_ENTITY_ID),
        relation("f-calc-tkp", "Разбор ТКП", "ent-tkp"),
        relation("f-calc-dept", "Отдел", "ent-dept"),
      ]),
    ],
  },
  {
    // Fallbacks: stage by name, ГИП via lookup, belonging + owned parent link,
    // empty relationGroups first, plural/prefixed people names.
    name: "fallbacks",
    entities: [
      USERS,
      DEPARTMENTS,
      LEADS,
      entity(
        "ent-tkp",
        "Разборы ТКП заказчиков",
        "Разборы ТКП заказчиков",
        [
          field("f-tkp-name", "Название", "text", { locked: true }),
          field("f-tkp-kind", "Тип", "list"),
          field("f-tkp-stage", " Стадия ", "list"),
          relation("f-tkp-lead", "Лиды", "ent-lead"),
          field("f-tkp-gip-text", "ГИП комментарий", "text"),
          field("f-tkp-gip", "Гип", "lookup", {
            lookup: {
              relationFieldId: "f-tkp-lead",
              targetFieldId: "f-lead-gip",
            },
          } as Partial<EntityField>),
        ],
        { kanbanFieldId: "f-tkp-kind-missing" },
      ),
      entity(
        "ent-calc",
        "Расчёты отделов",
        "Расчёты отделов",
        [
          field("f-calc-name", "Название", "text", { locked: true }),
          relationGroups("f-calc-empty-groups", 0),
          relationGroups("f-calc-groups", 2),
          relation(
            "f-calc-head",
            "Руководители отделов",
            SYSTEM_USERS_ENTITY_ID,
          ),
          relation("f-calc-perf", "Исполнители", SYSTEM_USERS_ENTITY_ID),
          relation("f-calc-perf-2", "Исполнитель", SYSTEM_USERS_ENTITY_ID),
          relation("f-calc-owner", "Разбор", "ent-tkp", "belonging"),
          relation("f-calc-tkp-2", "Основной разбор", "ent-tkp"),
          relation("f-calc-dept", "Отдел", "ent-dept"),
          relation("f-calc-dept-owner", "Владелец", "ent-dept", "belonging"),
        ],
        { parentEntityId: "ent-tkp" },
      ),
    ],
  },
  {
    // Kanban field wins over a list named «Стадия»; a ГИП lookup that ends
    // on a text field is not a people field.
    name: "kanban-and-lookup-to-text",
    entities: [
      USERS,
      entity("ent-lead", "Лид", "Лиды", [
        field("f-lead-name", "Название", "text", { locked: true }),
      ]),
      entity(
        "ent-tkp",
        "Разбор ТКП",
        "Разборы ТКП",
        [
          field("f-tkp-stage-name", "Стадия", "list"),
          field("f-tkp-kanban", "Этап", "list"),
          relation("f-tkp-lead", "Лид", "ent-lead"),
          field("f-tkp-gip", "ГИП", "lookup", {
            lookup: {
              relationFieldId: "f-tkp-lead",
              targetFieldId: "f-lead-name",
            },
          } as Partial<EntityField>),
        ],
        { kanbanFieldId: "f-tkp-kanban" },
      ),
    ],
  },
  {
    // Calculations without TKP: parent falls back to the definition's parent.
    name: "calc-without-tkp",
    entities: [
      USERS,
      entity("ent-project", "Проект", "Проекты", [
        field("f-project-name", "Название", "text", { locked: true }),
      ]),
      entity(
        "ent-calc",
        "Расчет отдела",
        "Расчеты отдела",
        [
          relation("f-calc-project", "Проект", "ent-project"),
          relation("f-calc-user", "Руководитель", SYSTEM_USERS_ENTITY_ID),
        ],
        { parentEntityId: "ent-project" },
      ),
    ],
  },
  {
    // TKP exists, but the definition's parent is another entity: its first
    // relation is the owned link, relations to TKP are parent links too.
    name: "calc-owned-by-project",
    entities: [
      USERS,
      entity("ent-project", "Проект", "Проекты", [
        field("f-project-name", "Название", "text", { locked: true }),
      ]),
      entity("ent-tkp", "Разбор ТКП", "Разборы ТКП", [
        field("f-tkp-name", "Название", "text", { locked: true }),
      ]),
      entity(
        "ent-calc",
        "Расчет отдела",
        "Расчеты отдела",
        [
          relation("f-calc-project", "Проект", "ent-project"),
          relation("f-calc-project-2", "Второй проект", "ent-project"),
          relation("f-calc-tkp", "Разбор ТКП", "ent-tkp"),
        ],
        { parentEntityId: "ent-project" },
      ),
    ],
  },
  {
    name: "no-module-entities",
    entities: [USERS, DEPARTMENTS],
  },
];

async function seed(
  db: Awaited<ReturnType<typeof newPgLite>>,
  entities: readonly Entity[],
) {
  let offset = 0;
  for (const item of entities) {
    const definition = {
      id: item.id,
      name: item.name,
      namePlural: item.namePlural,
      parentEntityId: item.parentEntityId ?? null,
      kanbanFieldId: item.kanbanFieldId ?? null,
      fields: item.fields,
    };
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        item.id,
        JSON.stringify(definition),
        new Date(Date.UTC(2026, 0, 1, 0, 0, offset++)).toISOString(),
      ],
    );
  }
}

function expectedTkp(entities: readonly Entity[]): TkpBindings {
  const tkp = entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  if (!tkp) {
    return {
      entityId: null,
      stageFieldId: null,
      gipUserFieldId: null,
      leadFieldId: null,
    };
  }
  return {
    entityId: tkp.id,
    stageFieldId: findTkpAnalysisStageField(tkp)?.id ?? null,
    gipUserFieldId: findTkpGipUserField(tkp, entities)?.id ?? null,
    leadFieldId: findTkpLeadRelationField(tkp, entities)?.id ?? null,
  };
}

function expectedDeptCalc(entities: readonly Entity[]): DeptCalcBindings {
  const calc = entities.find((item) => isDeptCalculationsEntity(item)) ?? null;
  const tkp = entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  const common = {
    tkpEntityId: tkp?.id ?? null,
    departmentsEntityId: findDepartmentsEntity(entities)?.id ?? null,
  };
  if (!calc) {
    return {
      entityId: null,
      ...common,
      groupsFieldId: null,
      managerFieldId: null,
      performerFieldId: null,
      parentLinkFieldIds: [],
    };
  }
  const people = findDeptCalculationUserFields(calc);
  return {
    entityId: calc.id,
    ...common,
    groupsFieldId: findDeptCalculationsGroupsField(calc)?.id ?? null,
    managerFieldId: people.manager?.id ?? null,
    performerFieldId: people.performer?.id ?? null,
    parentLinkFieldIds: findDeptCalculationParentLinkFields(calc, tkp).map(
      (item) => item.id,
    ),
  };
}

async function main() {
  for (const world of WORLDS) {
    const db = await newPgLite(MIGRATIONS);
    try {
      await seed(db, world.entities);
      const tkp = await runJson<TkpBindings>(
        db,
        "SELECT public.tkp_resolve_bindings()",
      );
      assertJsonEqual(
        tkp,
        expectedTkp(world.entities),
        `${world.name}: tkp_resolve_bindings`,
      );
      const calc = await runJson<DeptCalcBindings>(
        db,
        "SELECT public.deptcalc_resolve_bindings()",
      );
      assertJsonEqual(
        calc,
        expectedDeptCalc(world.entities),
        `${world.name}: deptcalc_resolve_bindings`,
      );
    } finally {
      await db.close();
    }
  }

  // Fixtures must exercise every fallback, not only agree on nulls.
  const fallbacks = WORLDS.find((world) => world.name === "fallbacks")!;
  assertJsonEqual(
    expectedTkp(fallbacks.entities),
    {
      entityId: "ent-tkp",
      stageFieldId: "f-tkp-stage",
      gipUserFieldId: "f-tkp-gip",
      leadFieldId: "f-tkp-lead",
    },
    "fallbacks: TS reference covers stage-by-name and ГИП lookup",
  );
  assertJsonEqual(
    expectedDeptCalc(fallbacks.entities).parentLinkFieldIds,
    ["f-calc-owner", "f-calc-tkp-2", "f-calc-dept-owner"],
    "fallbacks: TS reference covers belonging and relation parent links",
  );

  const kanban = WORLDS.find(
    (world) => world.name === "kanban-and-lookup-to-text",
  )!;
  assertJsonEqual(
    expectedTkp(kanban.entities).stageFieldId,
    "f-tkp-kanban",
    "kanban-and-lookup-to-text: TS reference prefers the kanban field",
  );

  const owned = WORLDS.find((world) => world.name === "calc-owned-by-project")!;
  assertJsonEqual(
    expectedDeptCalc(owned.entities).parentLinkFieldIds,
    ["f-calc-project", "f-calc-tkp"],
    "calc-owned-by-project: TS reference covers the owned parent link",
  );

  console.log(
    `module-bindings.sql.test: PASS (${WORLDS.length} definition sets)`,
  );
}

await main();
