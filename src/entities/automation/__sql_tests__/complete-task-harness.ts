/**
 * PGlite setup for `automation_complete_task` (C-10 PR 1): the rich-action
 * database (C-09) plus process / scenario / template tables, the stage-gate
 * scenario picker and test doubles for the completion core.
 *
 * `complete_automation_task` itself (order, setField, spawn, notify) is the
 * existing SQL core and needs the full schema; the double records the call
 * and the record values the core would see, so the command steps before it
 * can be checked.
 */
import type { PGlite } from "@electric-sql/pglite";
import type { ErViewerContext } from "@/entities/entity/model/er-types";
import {
  loadMigration,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  AUTOMATION_CONDITION_FUNCTIONS,
  loadAutomationFunctions,
} from "./automation-sql";
import { newRichActionsDb } from "./rich-actions-harness";

/** PR 1 (command) and PR 2 (related-record fields), in apply order. */
const COMPLETE_TASK_MIGRATIONS = [
  "20261231100000_automation_complete_task.sql",
  "20261231110000_automation_complete_task_related.sql",
] as const;

const TEST_DOUBLES = `
CREATE TABLE IF NOT EXISTS public.automation_processes (
  id text PRIMARY KEY,
  entity_id text NOT NULL,
  trigger_field_id text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.automation_scenarios (
  id text PRIMARY KEY,
  process_id text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  entry_conditions jsonb NOT NULL DEFAULT '{"version":1,"match":"all","rules":[]}'::jsonb,
  priority integer NOT NULL DEFAULT 0,
  stage_transitions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.automation_task_templates (
  id text PRIMARY KEY,
  scenario_id text NOT NULL,
  trigger_option_id text NOT NULL DEFAULT '',
  step_order integer NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'decision',
  enabled boolean NOT NULL DEFAULT true,
  field_access jsonb NOT NULL DEFAULT '{}'::jsonb
);
-- Lookups are not part of these worlds: values pass through.
CREATE OR REPLACE FUNCTION public.automation_enrich_lookup_values(p_entity_id text, p_values jsonb)
RETURNS jsonb LANGUAGE sql AS $$ SELECT p_values; $$;

-- Production create_notification has tab / comment ids (11 arguments).
ALTER TABLE public.test_notifications ADD COLUMN IF NOT EXISTS tab_id text;
ALTER TABLE public.test_notifications ADD COLUMN IF NOT EXISTS comment_id text;
DROP FUNCTION IF EXISTS public.create_notification(text, text, text, text, text, text, text, text, boolean);
CREATE OR REPLACE FUNCTION public.create_notification(
  p_user_id text, p_title text, p_message text,
  p_source text DEFAULT 'rule', p_rule_id text DEFAULT NULL,
  p_entity_id text DEFAULT NULL, p_record_id text DEFAULT NULL,
  p_task_id text DEFAULT NULL, p_show_toast boolean DEFAULT true,
  p_tab_id text DEFAULT NULL, p_comment_id text DEFAULT NULL
) RETURNS text LANGUAGE sql AS $$
  INSERT INTO public.test_notifications
    (user_id, title, message, source, entity_id, record_id, show_toast, tab_id, comment_id)
  VALUES (p_user_id, p_title, p_message, p_source, p_entity_id, p_record_id, p_show_toast, p_tab_id, p_comment_id)
  RETURNING n::text;
$$;

-- Completion core double: what it was called with and saw.
CREATE TABLE IF NOT EXISTS public.test_complete_calls (
  n serial PRIMARY KEY,
  task_id text, outcome_id text, actor text, record_values jsonb
);
CREATE OR REPLACE FUNCTION public.complete_automation_task(
  p_task_id text, p_outcome_id text, p_actor_user_id text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_task public.automation_tasks;
  v_values jsonb;
BEGIN
  SELECT * INTO v_task FROM public.automation_tasks WHERE id = p_task_id FOR UPDATE;
  IF v_task.status NOT IN ('pending', 'returned') THEN
    RAISE EXCEPTION 'Task is not pending';
  END IF;
  SELECT field_values INTO v_values FROM public.entity_records WHERE id = v_task.record_id;
  INSERT INTO public.test_complete_calls (task_id, outcome_id, actor, record_values)
  VALUES (p_task_id, p_outcome_id, p_actor_user_id, v_values);
  UPDATE public.automation_tasks
  SET status = 'completed', outcome_id = p_outcome_id, completed_at = now()
  WHERE id = p_task_id;
  RETURN jsonb_build_object(
    'taskId', p_task_id, 'runId', 'arun-core', 'outcomeId', p_outcome_id,
    'actionsLog', '[]'::jsonb, 'nextTaskId', null,
    'waitingForAssignees', false, 'fieldValues', coalesce(v_values, '{}'::jsonb)
  );
END;
$$;
`;

/** Rich-action database + completion command (its migrations run twice). */
export async function newCompleteTaskDb(): Promise<PGlite> {
  const db = await newRichActionsDb();
  await db.exec(TEST_DOUBLES);
  await loadAutomationFunctions(db, [
    ...AUTOMATION_CONDITION_FUNCTIONS,
    [
      "automation_pick_scenario_for_stage_gate",
      "20261125140000_automation_gate_stage_transitions.sql",
    ],
  ]);
  for (let pass = 0; pass < 2; pass++) {
    for (const migration of COMPLETE_TASK_MIGRATIONS) {
      await db.exec(loadMigration(migration));
    }
  }
  return db;
}

/** Clear the completion tables on top of `seedWorld`. */
export async function resetCompletion(db: PGlite): Promise<void> {
  await db.exec(`
    DELETE FROM public.automation_processes;
    DELETE FROM public.automation_scenarios;
    DELETE FROM public.automation_task_templates;
    DELETE FROM public.test_complete_calls;
    DELETE FROM private.automation_complete_requests;
  `);
}

export type CompleteResult = {
  taskId: string;
  outcomeId: string;
  fieldValues: Record<string, string>;
};

export function complete(
  db: PGlite,
  who: ErViewerContext,
  taskId: string,
  formValues: Record<string, string> = {},
  outcomeId = "out-1",
): Promise<CompleteResult> {
  return runJson<CompleteResult>(
    db,
    `SELECT public.automation_complete_task_for($1::jsonb, $2, $3, $4::jsonb, $5)`,
    [
      JSON.stringify(who),
      taskId,
      outcomeId,
      JSON.stringify(formValues),
      who.profile?.id ?? null,
    ],
  );
}

export type CompleteCall = {
  task_id: string;
  outcome_id: string;
  actor: string | null;
  record_values: Record<string, string>;
};

export async function completeCalls(db: PGlite): Promise<CompleteCall[]> {
  const result = await db.query<CompleteCall>(
    "SELECT task_id, outcome_id, actor, record_values FROM public.test_complete_calls ORDER BY n",
  );
  return result.rows;
}

// ---- world ------------------------------------------------------------------

export type CompleteTaskSpec = {
  outcome: Record<string, unknown>;
  fieldAccess?: Record<string, unknown>;
  /** Task entity and record; default «entity-leads» / «lead-1». */
  entityId?: string;
  recordId?: string;
  stage?: string;
  status?: string;
  kind?: string;
  createdAt?: string;
  processId?: string;
  highlightNote?: Record<string, unknown> | null;
  assignee?: string | null;
};

/** Task of process «proc-1» / scenario «scn-1» on the stage field «f-stage». */
export async function addTask(
  db: PGlite,
  id: string,
  spec: CompleteTaskSpec,
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_tasks
       (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_field_id,
        trigger_option_id, assignee_user_id, status, config, created_at, highlight_note)
     VALUES ($1, $2, 'scn-1', 'tpl-' || $1, $3, $4, 'f-stage', $5, $6, $7, $8::jsonb,
             coalesce($9::timestamptz, now()), $10::jsonb)`,
    [
      id,
      spec.processId ?? "proc-1",
      spec.entityId ?? "entity-leads",
      spec.recordId ?? "lead-1",
      spec.stage ?? "st-2",
      spec.assignee === undefined ? "user-ann" : spec.assignee,
      spec.status ?? "pending",
      JSON.stringify({
        kind: spec.kind ?? "single",
        triggerOptionId: spec.stage ?? "st-2",
        ...(spec.fieldAccess ? { fieldAccess: spec.fieldAccess } : {}),
        outcomes: [
          { id: "out-other", label: "Другое", actions: [] },
          { id: "out-1", label: "Готово", actions: [], ...spec.outcome },
        ],
      }),
      spec.createdAt ?? null,
      spec.highlightNote ? JSON.stringify(spec.highlightNote) : null,
    ],
  );
}

/** Step template of scenario «scn-1» on `stage`. */
export async function addTemplate(
  db: PGlite,
  id: string,
  stage: string,
  fieldAccess: Record<string, unknown>,
  extra: { kind?: string; enabled?: boolean } = {},
): Promise<void> {
  await db.query(
    `INSERT INTO public.automation_task_templates (id, scenario_id, trigger_option_id, kind, enabled, field_access)
     VALUES ($1, 'scn-1', $2, $3, $4, $5::jsonb)`,
    [
      id,
      stage,
      extra.kind ?? "single",
      extra.enabled ?? true,
      JSON.stringify(fieldAccess),
    ],
  );
}

export async function taskRow(db: PGlite, id: string) {
  return runJson<{
    status: string;
    highlight_note: Record<string, unknown> | null;
  }>(
    db,
    "SELECT jsonb_build_object('status', status, 'highlight_note', highlight_note) FROM public.automation_tasks WHERE id = $1",
    [id],
  );
}

export async function notifications(db: PGlite) {
  const result = await db.query<{
    user_id: string;
    title: string;
    message: string;
    tab_id: string | null;
  }>(
    "SELECT user_id, title, message, tab_id FROM public.test_notifications ORDER BY n",
  );
  return result.rows;
}
