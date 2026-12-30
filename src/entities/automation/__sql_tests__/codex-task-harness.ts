/**
 * PGlite setup for `codex_task_action` on the completion core (C-10 PR 3):
 * the completion database plus the codex request journal, the real codex
 * helpers the action relies on (replay, button fields) and test doubles for
 * the token session, the task binding and the step blocker.
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  loadMigration,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import { loadAutomationFunctions } from "./automation-sql";
import { newCompleteTaskDb } from "./complete-task-harness";

const CODEX_ACTION_MIGRATION = "20261231120000_codex_task_action_core.sql";
const CODEX_HELPERS_MIGRATION = "20261203190000_codex_task_management.sql";

const TEST_DOUBLES = `
CREATE TABLE IF NOT EXISTS private.codex_requests (
  request_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Token = owner's auth id; like codex_session it sets auth.uid() for the transaction.
CREATE OR REPLACE FUNCTION private.codex_require(p_token text)
RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('test.auth_uid', p_token, true);
  RETURN p_token::uuid;
END;
$$;
-- Session viewer per auth id (the kernel's er_viewer_context is tested on its own).
CREATE TABLE IF NOT EXISTS public.test_viewers (auth_uid uuid PRIMARY KEY, viewer jsonb NOT NULL);
CREATE OR REPLACE FUNCTION public.er_viewer_context()
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT viewer FROM public.test_viewers WHERE auth_uid = auth.uid();
$$;
-- The task entity is the record's entity (codex binds it in its settings).
CREATE OR REPLACE FUNCTION private.codex_task_entity_for(p_task_id text, p_entity_id text)
RETURNS public.entities LANGUAGE sql STABLE AS $$
  SELECT e.* FROM public.entities e
  JOIN public.entity_records r ON r.entity_id = e.id
  WHERE r.id = p_task_id;
$$;
CREATE OR REPLACE FUNCTION private.codex_task_record(p_task_id text)
RETURNS public.entity_records LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_record public.entity_records;
BEGIN
  SELECT * INTO v_record FROM public.entity_records WHERE id = p_task_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Задача не найдена' USING errcode = '22023';
  END IF;
  RETURN v_record;
END;
$$;
-- Blocking step (files, time tracking): reason per automation task.
CREATE TABLE IF NOT EXISTS public.test_codex_blockers (task_id text PRIMARY KEY, reason text NOT NULL);
CREATE OR REPLACE FUNCTION private.codex_task_step_blocker(
  p_def jsonb, p_record public.entity_records, p_step public.automation_tasks, p_outcome jsonb, p_user uuid
) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT reason FROM public.test_codex_blockers WHERE task_id = p_step.id;
$$;
CREATE OR REPLACE FUNCTION private.codex_check_receiving_transition(
  p_entity public.entities, p_values jsonb, p_step public.automation_tasks, p_outcome jsonb
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RETURN;
END;
$$;
CREATE OR REPLACE FUNCTION private.codex_task_summary(p_def jsonb, p_record public.entity_records)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('taskId', p_record.id);
$$;
`;

/** Completion database + codex action (its migration runs twice). */
export async function newCodexTaskDb(): Promise<PGlite> {
  const db = await newCompleteTaskDb();
  await db.exec(TEST_DOUBLES);
  await loadAutomationFunctions(db, [
    ["private.codex_field", CODEX_HELPERS_MIGRATION],
    ["private.codex_outcome_fields", CODEX_HELPERS_MIGRATION],
    ["private.codex_replay", CODEX_HELPERS_MIGRATION],
    ["private.codex_remember", CODEX_HELPERS_MIGRATION],
  ]);
  for (let pass = 0; pass < 2; pass++) {
    await db.exec(loadMigration(CODEX_ACTION_MIGRATION));
  }
  return db;
}

/** Clear the codex tables on top of `resetCompletion`. */
export async function resetCodex(db: PGlite): Promise<void> {
  await db.exec(`
    DELETE FROM private.codex_requests;
    DELETE FROM public.test_viewers;
    DELETE FROM public.test_codex_blockers;
  `);
}

export type CodexActionInput = {
  /** Token owner's auth id. */
  authUid: string;
  requestId: string;
  recordId: string;
  automationTaskId: string;
  outcomeId?: string;
  values?: Record<string, unknown>;
};

export function codexAction(
  db: PGlite,
  input: CodexActionInput,
): Promise<Record<string, unknown>> {
  return runJson<Record<string, unknown>>(
    db,
    "SELECT public.codex_task_action($1, $2::uuid, $3, $4, $5, $6::jsonb)",
    [
      input.authUid,
      input.requestId,
      input.recordId,
      input.automationTaskId,
      input.outcomeId ?? "out-1",
      JSON.stringify(input.values ?? {}),
    ],
  );
}
