/**
 * C-09 п.2 parity: `automation_resolve_action_value` (SQL) against
 * `resolveAutomationActionValue` (TS) on one Lead world: tokens, current and
 * created records, `{{field}}` copies, `{{rel.field}}` / `{{groups@n.field}}`
 * paths and partial templates, for text / relation / relationGroups targets.
 * TS reads records from `entity.records`, SQL from PGlite.
 *
 * Linked-tab paths (`{{tab:…}}`) are SQL-only with expected values: the TS
 * side always queries the database for tab children.
 * Also checks that the migration patches the live `complete_automation_task`.
 *
 * Run: npm run test:sql
 */
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import type {
  Entity,
  EntityField,
  EntityFieldType,
  EntityRecord,
  EntityRelationGroupsLevelSource,
  EntityTab,
} from "@/entities/entity";
import {
  functionDefinition,
  loadAutomationFunctions,
  type AutomationSqlFunction,
} from "../__sql_tests__/automation-sql";
import { resolveAutomationActionValue } from "../model/action-values";

const MIGRATION = "20261222130003_automation_resolve_action_value_paths.sql";

/** Kernel up to record labels (`er_record_label_text`), applied whole. */
const KERNEL_MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
];

/** The migration's functions; its `do` block is checked separately. */
const ACTION_VALUE_FUNCTIONS: readonly AutomationSqlFunction[] = [
  "automation_action_json_id",
  "automation_action_groups_node",
  "automation_action_groups_parse",
  "automation_action_groups_text",
  "automation_action_groups_ids",
  "automation_action_looks_like_record_id",
  "automation_action_groups_from_ids",
  "automation_action_groups_coerce",
  "automation_action_groups_merge",
  "automation_action_record_label",
  "automation_action_relation_label",
  "automation_action_groups_level_entity",
  "automation_action_tab_record_ids",
  "automation_action_copied_value",
  "automation_action_nested_value",
  "automation_action_path_value",
  "automation_resolve_action_value",
].map((name) => [name, MIGRATION] as const);

// ---- world -----------------------------------------------------------------

function field(
  id: string,
  type: EntityFieldType,
  extra: Partial<EntityField> = {},
): EntityField {
  return {
    id,
    name: id,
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
    showOnRecord: true,
    showOnCreate: true,
    ...extra,
  } as EntityField;
}

const nameField = (id: string) => field(id, "text", { locked: true });
const relation = (id: string, target: string | null, multiple = false) =>
  field(id, "relation", {
    relationEntityId: target,
    relationMultiple: multiple,
  });

function groups(
  id: string,
  sources: EntityRelationGroupsLevelSource[],
): EntityField {
  return field(id, "relationGroups", {
    relationGroups: {
      levels: sources.map((source, index) => ({
        id: `${id}-level-${index}`,
        source,
        displayFieldIds: [],
        defaultIds: [],
        layout: "column",
      })),
    },
  });
}

const fromEntity = (entityId: string): EntityRelationGroupsLevelSource => ({
  kind: "entity",
  entityId,
  limitFieldId: null,
});

function tab(
  id: string,
  kind: EntityTab["kind"],
  linkedEntityId: string | null = null,
  parentLinkFieldId: string | null = null,
): EntityTab {
  return {
    id,
    name: id,
    locked: false,
    kind,
    linkedEntityId,
    parentLinkFieldId,
    sourceRelationFieldId: null,
    sourceTabId: null,
    defaultFolders: [],
    singleRecord: false,
    tableFlat: false,
    disableCreate: false,
    showOnRecord: true,
  } as EntityTab;
}

function record(id: string, values: Record<string, string>): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  } as EntityRecord;
}

function entity(
  id: string,
  fields: EntityField[],
  records: EntityRecord[],
  tabs: EntityTab[] = [],
): Entity {
  return {
    id,
    name: id,
    namePlural: id,
    parentEntityId: null,
    kanbanFieldId: null,
    fields,
    tabs,
    records,
  } as Entity;
}

const groupsJson = (tree: Array<[string, string[]]>) =>
  JSON.stringify(
    tree.map(([id, children]) => ({
      id,
      children: children.map((child) => ({ id: child, children: [] })),
    })),
  );

const PERSON = entity(
  "ent-person",
  [nameField("p-name")],
  [
    record("person-1", { "p-name": "Иванов" }),
    record("person-2", { "p-name": "Петров" }),
  ],
);

const DEPT = entity(
  "ent-dept",
  [nameField("d-name")],
  [
    record("dept-1", { "d-name": "ОВиК" }),
    record("dept-2", { "d-name": "ЭОМ" }),
    record("dept-3", { "d-name": "ВК" }),
  ],
);

const STAGE = entity(
  "ent-stage",
  [
    nameField("s-name"),
    relation("s-dept", "ent-dept", true),
    relation("s-person", "ent-person"),
    groups("s-groups", [fromEntity("ent-stage"), fromEntity("ent-dept")]),
  ],
  [
    record("stage-p", {
      "s-name": "П",
      "s-dept": '["dept-1","dept-2"]',
      "s-person": "person-1",
      "s-groups": groupsJson([["stage-p", ["dept-1"]]]),
    }),
    record("stage-r", {
      "s-name": "Р",
      "s-dept": "dept-2, dept-3",
      "s-person": "person-2",
      "s-groups": '["stage-r"]',
    }),
    record("stage-x", { "s-name": "record-0f3a9c" }),
  ],
);

const CUSTOMER = entity(
  "ent-customer",
  [
    nameField("c-name"),
    field("c-inn", "text"),
    relation("c-manager", "ent-person"),
  ],
  [
    record("cust-1", {
      "c-name": "ООО Ромашка",
      "c-inn": "7701",
      "c-manager": "person-2",
    }),
    record("cust-2", { "c-name": "", "c-inn": "" }),
  ],
);

/** Name from `nameTemplate` (kernel `er_record_label_text`). */
const CONTRACT: Entity = {
  ...entity(
    "ent-contract",
    [nameField("ct-name"), field("ct-number", "text")],
    [
      record("contract-1", { "ct-name": "", "ct-number": "15" }),
      record("contract-2", { "ct-name": "Рамочный", "ct-number": "16" }),
    ],
  ),
  nameTemplate: "Договор №{{ct-number}}",
};

const LEAD = entity(
  "ent-lead",
  [
    nameField("l-name"),
    field("l-note", "text"),
    relation("l-customer", "ent-customer"),
    field("l-owner", "belonging", { relationEntityId: "ent-customer" }),
    relation("l-stages", "ent-stage", true),
    groups("l-groups", [fromEntity("ent-stage"), fromEntity("ent-dept")]),
    groups("l-groups-roots", [fromEntity("ent-stage"), fromEntity("ent-dept")]),
    groups("l-groups-field", [
      fromEntity("ent-stage"),
      { kind: "field", fieldId: "s-dept" },
    ]),
    relation("l-orphan", null),
    relation("l-parent", "ent-lead"),
    relation("l-contracts", "ent-contract", true),
  ],
  [
    record("lead-0", { "l-name": "Лид Ноль" }),
    record("lead-1", {
      "l-name": "Лид Альфа",
      "l-note": "Заметка",
      "l-customer": "cust-1",
      "l-owner": "cust-2",
      "l-stages": '["stage-p","stage-r"]',
      "l-groups": groupsJson([
        ["stage-p", ["dept-1", "dept-2"]],
        ["stage-r", ["dept-3"]],
      ]),
      "l-groups-roots": groupsJson([["stage-p", []]]),
      "l-groups-field": groupsJson([["stage-r", ["dept-3"]]]),
      "l-orphan": "person-1",
      "l-parent": "lead-0",
      "l-contracts": "contract-1,contract-2",
    }),
    record("lead-2", { "l-name": "", "l-parent": "lead-1" }),
    record("lead-3", { "l-name": "Лид Три", "l-parent": "lead-1" }),
  ],
  [
    tab("tab-calcs", "entity", "ent-calc", "k-lead-hidden"),
    tab("tab-children", "entity", "ent-lead", "l-parent"),
    tab("tab-files", "files"),
    tab("tab-broken", "entity", "ent-missing"),
  ],
);

const CALC = entity(
  "ent-calc",
  [
    nameField("k-name"),
    relation("k-lead", "ent-lead"),
    field("k-lead-hidden", "relation", {
      relationEntityId: "ent-lead",
      showOnRecord: false,
      showOnCreate: false,
    }),
  ],
  [
    record("calc-1", { "k-name": "Расчёт 1", "k-lead": "lead-1" }),
    record("calc-2", { "k-name": "Расчёт 2", "k-lead-hidden": "lead-1" }),
    record("calc-3", { "k-name": "Расчёт 3", "k-lead": "lead-2" }),
    record("calc-4", { "k-name": "Расчёт 4", "k-lead": '["lead-2","lead-1"]' }),
  ],
);

const PLAIN = entity(
  "ent-plain",
  [field("pl-text", "text")],
  [record("plain-1", { "pl-text": "x" })],
);

const ENTITIES = [PERSON, DEPT, STAGE, CUSTOMER, CONTRACT, LEAD, CALC, PLAIN];

// ---- cases -----------------------------------------------------------------

type Case = {
  id: string;
  value: string;
  fieldType?: EntityFieldType;
  datetimeWithTime?: boolean;
  created?: string[];
  actor?: string;
  /** Trigger record; default `lead-1`. */
  recordId?: string;
  entityId?: string;
  /** Override trigger values (default: the trigger record's values). */
  values?: Record<string, string>;
  /** Resolver called without entity context (legacy callers). */
  noContext?: boolean;
  /** Time-dependent: re-run once on a minute boundary. */
  clock?: boolean;
  /** SQL-only expectation (TS side would query the database). */
  expect?: string;
};

const CASES: Case[] = [
  // literals
  { id: "literal-option", value: "opt-1" },
  { id: "literal-untrimmed", value: "  как есть  " },
  { id: "literal-empty", value: "" },
  { id: "literal-blank", value: "   " },
  {
    id: "literal-record-id",
    value: "record-12345678-aaaa",
    fieldType: "relation",
  },
  // tokens
  { id: "today", value: "__today__", clock: true },
  { id: "tomorrow", value: "__tomorrow__", clock: true },
  { id: "time-now", value: "__timeNow__", clock: true },
  { id: "now-text", value: "__now__", clock: true },
  { id: "now-time", value: "__now__", fieldType: "time", clock: true },
  {
    id: "now-date-only",
    value: "__now__",
    fieldType: "datetime",
    datetimeWithTime: false,
    clock: true,
  },
  {
    id: "now-datetime",
    value: "__now__",
    fieldType: "datetime",
    datetimeWithTime: true,
    clock: true,
  },
  { id: "current-user-actor", value: "__currentUser__", actor: " person-7 " },
  // current record
  {
    id: "current-record-relation",
    value: "__currentRecord__",
    fieldType: "relation",
  },
  {
    id: "current-record-dependencies",
    value: "__currentRecord__",
    fieldType: "dependencies",
  },
  { id: "current-record-text", value: "__currentRecord__" },
  {
    id: "current-record-unnamed",
    value: "__currentRecord__",
    recordId: "lead-2",
  },
  {
    id: "current-record-no-name-field",
    value: "__currentRecord__",
    entityId: "ent-plain",
    recordId: "plain-1",
  },
  { id: "current-record-none", value: "__currentRecord__", recordId: "" },
  // created
  { id: "created-last", value: "{{created}}", created: ["rec-a", "rec-b"] },
  {
    id: "created-relation",
    value: "{{created}}",
    created: ["rec-a"],
    fieldType: "relation",
  },
  { id: "created-bare", value: "created", created: ["rec-a", "rec-c"] },
  { id: "created-none", value: "{{created}}" },
  // copied fields
  { id: "copy-text", value: "{{l-note}}" },
  { id: "copy-spaced-key", value: "{{ l-note }}" },
  { id: "copy-relation-label", value: "{{l-customer}}" },
  { id: "copy-relation-ids", value: "{{l-customer}}", fieldType: "relation" },
  { id: "copy-unnamed-label", value: "{{l-owner}}" },
  {
    id: "copy-missing-record",
    value: "{{l-customer}}",
    values: { "l-customer": "cust-404" },
  },
  {
    id: "copy-partly-missing",
    value: "{{l-stages}}",
    values: { "l-stages": '["stage-p","stage-404"]' },
  },
  {
    id: "copy-template-names",
    value: "{{l-contracts}}",
  },
  { id: "path-template-names", value: "{{l-contracts.__record__}}" },
  {
    id: "copy-record-of-other-entity",
    value: "{{l-customer}}",
    values: { "l-customer": "person-1" },
  },
  {
    id: "copy-into-groups",
    value: "{{l-stages}}",
    fieldType: "relationGroups",
  },
  {
    id: "copy-groups-into-groups",
    value: "{{l-groups}}",
    fieldType: "relationGroups",
  },
  { id: "copy-groups-text", value: "{{l-groups}}" },
  { id: "copy-missing-field", value: "{{l-missing}}" },
  // relation paths
  { id: "path-scalar", value: "{{l-customer.c-inn}}" },
  { id: "path-nested-label", value: "{{l-customer.c-manager}}" },
  {
    id: "path-nested-ids",
    value: "{{l-customer.c-manager}}",
    fieldType: "relation",
  },
  { id: "path-multi-labels", value: "{{l-stages.s-person}}" },
  {
    id: "path-multi-ids",
    value: "{{l-stages.s-dept}}",
    fieldType: "relation",
  },
  { id: "path-multi-text", value: "{{l-stages.s-dept}}" },
  {
    id: "path-multi-into-groups",
    value: "{{l-stages.s-dept}}",
    fieldType: "relationGroups",
  },
  {
    id: "path-groups-union",
    value: "{{l-stages.s-groups}}",
    fieldType: "relationGroups",
  },
  { id: "path-record-labels", value: "{{l-stages.__record__}}" },
  {
    id: "path-record-ids",
    value: "{{l-stages.__record__}}",
    fieldType: "relation",
  },
  {
    id: "path-record-groups",
    value: "{{l-stages.__record__}}",
    fieldType: "relationGroups",
  },
  { id: "path-belonging-empty", value: "{{l-owner.c-name}}" },
  { id: "path-belonging-record", value: "{{l-owner.__record__}}" },
  {
    id: "path-name-like-id",
    value: "{{l-stages.s-name}}",
    values: { "l-stages": "stage-x" },
  },
  { id: "path-owner-fallback", value: "{{l-orphan.p-name}}" },
  { id: "path-text-bridge", value: "{{l-note.c-inn}}" },
  { id: "path-missing-bridge", value: "{{l-missing.c-inn}}" },
  { id: "path-empty-bridge", value: "{{l-customer.c-inn}}", values: {} },
  // relationGroups paths
  { id: "groups-depth-0", value: "{{l-groups@0.s-name}}" },
  { id: "groups-depth-1", value: "{{l-groups@1.d-name}}" },
  { id: "groups-leaf", value: "{{l-groups.d-name}}" },
  { id: "groups-depth-2", value: "{{l-groups@2.d-name}}" },
  {
    id: "groups-depth-1-records",
    value: "{{l-groups@1.__record__}}",
    fieldType: "relationGroups",
  },
  {
    id: "groups-roots-are-leaves",
    value: "{{l-groups-roots.__record__}}",
    fieldType: "relation",
  },
  { id: "groups-field-level", value: "{{l-groups-field@1.__record__}}" },
  {
    id: "groups-field-level-ids",
    value: "{{l-groups-field@1.__record__}}",
    fieldType: "relation",
  },
  // partial templates
  {
    id: "partial-text",
    value:
      "Лид: {{l-name}}, клиент {{l-customer}}, {{l-customer.c-inn}} / {{created}}",
    created: ["rec-a", "rec-b"],
  },
  {
    id: "partial-relation",
    value: "{{l-customer}};{{l-orphan}}",
    fieldType: "relation",
  },
  // no entity context (legacy callers)
  { id: "no-context-path", value: "{{l-customer.c-inn}}", noContext: true },
  { id: "no-context-copy", value: "{{l-customer}}", noContext: true },
  // linked-entity tab paths (SQL-only)
  {
    id: "tab-records",
    value: "{{tab:tab-calcs.__record__}}",
    fieldType: "relation",
    expect: "calc-1,calc-4,calc-2",
  },
  {
    id: "tab-nested",
    value: "{{tab:tab-calcs.k-name}}",
    expect: "Расчёт 1, Расчёт 4, Расчёт 2",
  },
  {
    id: "tab-self-ref",
    value: "{{tab:tab-children.__record__}}",
    fieldType: "relation",
    expect: "lead-2,lead-3,lead-0",
  },
  {
    id: "tab-self-ref-labels",
    value: "{{tab:tab-children.__record__}}",
    expect: "Без названия, Лид Три, Лид Ноль",
  },
  { id: "tab-not-entity", value: "{{tab:tab-files.k-name}}", expect: "" },
  { id: "tab-broken", value: "{{tab:tab-broken.k-name}}", expect: "" },
  { id: "tab-missing", value: "{{tab:tab-none.k-name}}", expect: "" },
  {
    id: "tab-no-record",
    value: "{{tab:tab-calcs.k-name}}",
    recordId: "",
    expect: "",
  },
];

// ---- runners ---------------------------------------------------------------

function caseEntityId(item: Case) {
  return item.entityId ?? LEAD.id;
}

function caseRecordId(item: Case) {
  return item.recordId ?? "lead-1";
}

function caseValues(item: Case): Record<string, string> {
  if (item.values) return item.values;
  const owner = ENTITIES.find((e) => e.id === caseEntityId(item));
  return (
    owner?.records.find((row) => row.id === caseRecordId(item))?.values ?? {}
  );
}

async function runTs(item: Case): Promise<string> {
  const values = caseValues(item);
  return resolveAutomationActionValue(item.value, values, {
    createdRecordIds: item.created,
    actorUserId: item.actor ?? null,
    fieldType: item.fieldType,
    datetimeWithTime: item.datetimeWithTime,
    ...(item.noContext
      ? {}
      : {
          entities: ENTITIES,
          triggerEntityId: caseEntityId(item),
          triggerRecordId: caseRecordId(item),
          values,
        }),
  });
}

async function runSql(
  db: Awaited<ReturnType<typeof newPgLite>>,
  item: Case,
): Promise<string> {
  try {
    return await runJson<string>(
      db,
      `SELECT public.automation_resolve_action_value(
         $1, $2::jsonb, $3, $4, $5, $6,
         CASE WHEN $7::jsonb IS NULL THEN NULL
           ELSE ARRAY(SELECT jsonb_array_elements_text($7::jsonb)) END,
         $8
       )`,
      [
        item.value,
        JSON.stringify(caseValues(item)),
        item.actor ?? null,
        item.noContext ? null : caseEntityId(item),
        item.noContext ? null : caseRecordId(item),
        item.fieldType ?? null,
        item.created ? JSON.stringify(item.created) : null,
        item.datetimeWithTime ?? null,
      ],
    );
  } catch (error) {
    return `error: ${(error as Error).message}`;
  }
}

async function seed(db: Awaited<ReturnType<typeof newPgLite>>) {
  let offset = 0;
  const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, offset++)).toISOString();
  for (const item of ENTITIES) {
    await db.query(
      "INSERT INTO public.entities (id, definition, created_at) VALUES ($1, $2::jsonb, $3::timestamptz)",
      [
        item.id,
        JSON.stringify({
          id: item.id,
          fields: item.fields,
          tabs: item.tabs,
          nameTemplate: item.nameTemplate,
        }),
        at(),
      ],
    );
    for (const row of item.records) {
      await db.query(
        "INSERT INTO public.entity_records (id, entity_id, field_values, created_at) VALUES ($1, $2, $3::jsonb, $4::timestamptz)",
        [row.id, item.id, JSON.stringify(row.values), at()],
      );
    }
  }
}

/** `do $$ … $$;` blocks of a migration, in order. */
function doBlocks(fileName: string): string[] {
  return [...loadMigration(fileName).matchAll(/^do \$\$[\s\S]*?^\$\$;/gm)].map(
    (match) => match[0],
  );
}

/**
 * The setField patch applies on the live definition (stored with LF or CRLF,
 * depending on the machine that applied the baseline) and is idempotent.
 */
async function checkCompleteTaskPatch(
  db: Awaited<ReturnType<typeof newPgLite>>,
  eol: "\n" | "\r\n",
): Promise<string[]> {
  const withEol = (sql: string) => sql.replace(/\r?\n/g, eol);
  await db.exec(
    withEol(
      functionDefinition(
        "complete_automation_task",
        "20260930000000_baseline.sql",
      ),
    ),
  );
  for (const block of doBlocks(
    "20261207104500_complete_task_return_post_gate_values.sql",
  )) {
    await db.exec(withEol(block));
  }
  const patch = doBlocks(MIGRATION);
  if (patch.length !== 1) {
    return [`patch: expected 1 do-block, got ${patch.length}`];
  }
  await db.exec(patch[0]!);
  await db.exec(patch[0]!);
  const def = await runJson<string>(
    db,
    "SELECT pg_get_functiondef('public.complete_automation_task(text, text, text)'::regprocedure)",
  );
  const calls = def.split("automation_resolve_action_value(").length - 1;
  const failures: string[] = [];
  const label = JSON.stringify(eol);
  if (calls !== 1) failures.push(`patch ${label}: ${calls} resolver calls`);
  if (!def.replace(/\r\n/g, "\n").includes("rec.entity_id,\n        rec.id,")) {
    failures.push(`patch ${label}: record context not passed`);
  }
  return failures;
}

async function main() {
  const db = await newPgLite(KERNEL_MIGRATIONS);
  const failures: string[] = [];
  try {
    await seed(db);
    await loadAutomationFunctions(db, ACTION_VALUE_FUNCTIONS);
    for (const item of CASES) {
      let sql = await runSql(db, item);
      let expected = item.expect ?? (await runTs(item));
      if (item.clock && sql !== expected) {
        sql = await runSql(db, item);
        expected = await runTs(item);
      }
      if (sql !== expected) {
        failures.push(
          `${item.id}: expected ${JSON.stringify(expected)} sql ${JSON.stringify(sql)}`,
        );
      }
    }
    failures.push(...(await checkCompleteTaskPatch(db, "\n")));
    failures.push(...(await checkCompleteTaskPatch(db, "\r\n")));
  } finally {
    await db.close();
  }
  if (failures.length > 0) {
    throw new Error(
      `action-values parity: ${failures.length} case(s) differ\n${failures.join("\n")}`,
    );
  }
  console.log(`action-values.sql.test: ok (${CASES.length} cases + patch)`);
}

await main();
