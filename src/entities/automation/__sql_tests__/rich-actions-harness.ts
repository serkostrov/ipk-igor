/**
 * Shared PGlite setup for `automation_apply_rich_actions` SQL tests
 * (C-09 п.3): kernel write commands, the action value resolver (C-09 п.2),
 * test doubles for notifications / assignees and the rich-action migrations.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { EntityAccess, Role } from "@/entities/access";
import type { ErViewerContext } from "@/entities/entity/model/er-types";
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  loadAutomationFunctions,
  type AutomationSqlFunction,
} from "./automation-sql";

/** Kernel with the write commands (`er_record_*_internal`). */
const KERNEL_MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261221170001_er_70c_by_ids_get.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261225200001_er_80_write_rpc.sql",
] as const;

const ACTION_VALUE_MIGRATION =
  "20261222130003_automation_resolve_action_value_paths.sql";

/** `automation_resolve_action_value` with its helpers (C-09 п.2). */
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
].map((name) => [name, ACTION_VALUE_MIGRATION] as const);

/** Rich actions in apply order: step 1, TKP defaults, step 2a (createRecord). */
const RICH_ACTION_MIGRATIONS = [
  "20261229090000_automation_apply_rich_actions_simple.sql",
  "20261229100000_tkp_analysis_create_defaults.sql",
  "20261229100001_automation_apply_rich_actions_create.sql",
] as const;

/**
 * Test doubles: notifications are captured; recipients come from
 * `resolver.ids` (the real resolver is checked by assignee-parity, C-11).
 * `automation_runs` is the baseline journal table.
 */
const TEST_DOUBLES = `
CREATE TABLE IF NOT EXISTS public.automation_runs (
  id text PRIMARY KEY,
  cause text NOT NULL,
  entity_id text NOT NULL,
  record_id text NOT NULL,
  task_id text,
  actions_log jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'ok',
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.test_notifications (
  n serial PRIMARY KEY,
  user_id text, title text, message text, source text,
  entity_id text, record_id text, show_toast boolean
);
CREATE OR REPLACE FUNCTION public.create_notification(
  p_user_id text, p_title text, p_message text,
  p_source text DEFAULT 'rule', p_rule_id text DEFAULT NULL,
  p_entity_id text DEFAULT NULL, p_record_id text DEFAULT NULL,
  p_task_id text DEFAULT NULL, p_show_toast boolean DEFAULT true
) RETURNS text LANGUAGE sql AS $$
  INSERT INTO public.test_notifications
    (user_id, title, message, source, entity_id, record_id, show_toast)
  VALUES (p_user_id, p_title, p_message, p_source, p_entity_id, p_record_id, p_show_toast)
  RETURNING n::text;
$$;
CREATE OR REPLACE FUNCTION public.automation_resolve_assignees(
  resolver jsonb, p_values jsonb, auth_user_id text DEFAULT NULL, p_record_id text DEFAULT NULL
) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(x), array[]::text[])
  FROM jsonb_array_elements_text(coalesce(resolver -> 'ids', '[]'::jsonb)) AS t(x);
$$;
`;

/** Database with the kernel and the rich-action migrations (each run twice). */
export async function newRichActionsDb(): Promise<PGlite> {
  const db = await newPgLite(KERNEL_MIGRATIONS);
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS private;
  `);
  await loadAutomationFunctions(db, ACTION_VALUE_FUNCTIONS);
  await db.exec(TEST_DOUBLES);
  // Idempotent migrations: a second run must not fail.
  for (let pass = 0; pass < 2; pass++) {
    for (const migration of RICH_ACTION_MIGRATIONS) {
      await db.exec(loadMigration(migration));
    }
  }
  return db;
}

// ---- world --------------------------------------------------------------------

export const USERS = "entity-system-users";

export type FieldSpec = {
  id: string;
  type: string;
  name?: string;
  locked?: boolean;
  required?: boolean;
  showOnCreate?: boolean;
  relationEntityId?: string;
  relationMultiple?: boolean;
  relationSpawnPerUser?: boolean;
  allowManualInput?: boolean;
  datetimeWithTime?: boolean;
  listOptions?: Array<{ id: string; name: string }>;
  defaultValue?: { kind: string; value?: string };
  formula?: { expression: string; decimals: number };
};

export type TabSpec = {
  id: string;
  name: string;
  kind: string;
  linkedEntityId?: string;
  parentLinkFieldId?: string;
};

export function entity(
  id: string,
  name: string,
  fields: FieldSpec[],
  extra: {
    namePlural?: string;
    nameTemplate?: string;
    parentEntityId?: string | null;
    kanbanFieldId?: string;
    tabs?: TabSpec[];
  } = {},
) {
  return {
    id,
    name,
    namePlural: extra.namePlural ?? name,
    nameTemplate: extra.nameTemplate ?? "",
    parentEntityId: extra.parentEntityId ?? null,
    ...(extra.kanbanFieldId ? { kanbanFieldId: extra.kanbanFieldId } : {}),
    tabs: extra.tabs ?? [],
    fields: fields.map((field) => ({ name: field.id, ...field })),
  };
}

export type RecordSpec = [id: string, entityId: string, values: object];

/** Replace the world: entities, records, tasks, captured side effects. */
export async function seedWorld(
  db: PGlite,
  entities: ReadonlyArray<{ id: string }>,
  records: readonly RecordSpec[],
): Promise<void> {
  await db.exec(`
    DELETE FROM public.entities;
    DELETE FROM public.entity_records;
    DELETE FROM public.automation_tasks;
    DELETE FROM public.automation_runs;
    DELETE FROM public.test_notifications;
    DELETE FROM private.automation_rich_action_requests;
  `);
  for (const item of entities) {
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version)
       VALUES ($1, $2::jsonb, 1)`,
      [item.id, JSON.stringify(item)],
    );
  }
  for (const [index, [id, entityId, values]] of records.entries()) {
    // Distinct created_at keeps «linked by field» order stable.
    await db.query(
      `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, updated_at, schema_version)
       VALUES ($1, $2, $3::jsonb, '2026-06-01T00:00:00Z'::timestamptz + make_interval(secs => $4), '2026-06-10T10:00:00Z', 1)`,
      [id, entityId, JSON.stringify(values), index],
    );
  }
}

export async function addTask(
  db: PGlite,
  id: string,
  entityId: string,
  actions: unknown[],
  extra: {
    status?: string;
    assignee?: string | null;
    recordId?: string;
    kind?: string;
  } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_tasks
       (id, process_id, scenario_id, template_id, entity_id, record_id,
        assignee_user_id, status, config)
     VALUES ($1, 'proc-1', 'scn-1', 'tpl-1', $2, $3, $4, $5, $6::jsonb)`,
    [
      id,
      entityId,
      extra.recordId ?? "lead-1",
      extra.assignee === undefined ? "user-a" : extra.assignee,
      extra.status ?? "pending",
      JSON.stringify({
        ...(extra.kind ? { kind: extra.kind } : {}),
        outcomes: [
          { id: "out-other", label: "Другое", actions: [] },
          { id: "out-1", label: "Готово", actions },
        ],
      }),
    ],
  );
}

// ---- viewers ------------------------------------------------------------------

export function access(
  entityId: string,
  extra: Partial<EntityAccess> = {},
): EntityAccess {
  return {
    entityId,
    create: true,
    read: true,
    update: true,
    delete: true,
    scope: "all",
    fields: "*",
    ...extra,
  };
}

export function viewer(
  profileId: string,
  authUserId: string,
  role: Role,
  isAdmin: boolean,
): ErViewerContext {
  return {
    authUserId,
    profile: {
      id: profileId,
      entityId: USERS,
      values: {},
      cells: {},
      cellIds: {},
      cellErrors: {},
      createdAt: "2026-06-01T00:00:00Z",
      updatedAt: "2026-06-01T00:00:00Z",
      createdBy: null,
      authUserId,
      schemaVersion: 1,
    },
    roleId: role.id,
    isAdmin,
    role,
    departmentIds: [],
    legalEntityIds: [],
    today: "2026-06-15",
    systemEntityIds: {
      users: USERS,
      departments: null,
      legalEntities: null,
      tkpAnalysis: null,
      deptCalculations: null,
      commercialGroups: [],
    },
  } as ErViewerContext;
}

// ---- calls --------------------------------------------------------------------

export type ApplyResult = {
  logs: Array<Record<string, unknown>>;
  values: Record<string, string>;
  createdRecordIds?: string[];
};

export function apply(
  db: PGlite,
  who: ErViewerContext,
  taskId: string,
  formValues: Record<string, string> = {},
  outcomeId = "out-1",
): Promise<ApplyResult> {
  return runJson<ApplyResult>(
    db,
    `SELECT public.automation_apply_rich_actions_for($1::jsonb, $2, $3, $4::jsonb, $5)`,
    [
      JSON.stringify(who),
      taskId,
      outcomeId,
      JSON.stringify(formValues),
      who.profile?.id ?? null,
    ],
  );
}

export async function errorOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

export async function recordValues(
  db: PGlite,
  recordId: string,
): Promise<Record<string, string>> {
  return (
    (await runJson<Record<string, string>>(
      db,
      "SELECT field_values FROM public.entity_records WHERE id = $1",
      [recordId],
    )) ?? {}
  );
}

// ---- checks -------------------------------------------------------------------

/** Key order does not matter (jsonb sorts keys). */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

export function createChecker(name: string) {
  const failures: string[] = [];
  let checks = 0;
  return {
    expectEqual(label: string, actual: unknown, expected: unknown): void {
      checks += 1;
      const a = JSON.stringify(canonical(actual));
      const e = JSON.stringify(canonical(expected));
      if (a !== e) failures.push(`${label}: expected ${e}, got ${a}`);
    },
    finish(): void {
      if (failures.length > 0) {
        throw new Error(
          `${name}: ${failures.length} of ${checks} check(s) failed\n${failures.join("\n")}`,
        );
      }
      console.log(`${name}.sql.test: ok (${checks} checks)`);
    },
  };
}
