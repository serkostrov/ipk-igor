/**
 * PGlite setup for `automation_change_record_stage` (C-12): the completion
 * database (kernel writes, processes / scenarios / templates, stage-gate
 * scenario picker, `automation_complete_stage_resolution`) plus the real
 * stage-leave triggers and test doubles for task spawning.
 *
 * Real: `automation_assert_no_blocking_on_stage_leave` and
 * `automation_gate_stage_transitions` (BEFORE UPDATE, in production order).
 * Doubles: `automation_spawn_on_record_change` (AFTER UPDATE: one task per
 * onEnter template of the new stage) and `automation_ensure_before_enter_prep`
 * (one task per beforeEnter template of the destination, stored on the
 * current stage) — the production spawner needs the full schema.
 */
import type { PGlite } from "@electric-sql/pglite";
import { loadMigration } from "@/entities/entity/__sql_tests__/sql-test-utils";
import { loadAutomationFunctions } from "./automation-sql";
import { newCompleteTaskDb } from "./complete-task-harness";

const STAGE_CHANGE_MIGRATION =
  "20261231130000_automation_change_record_stage.sql";

const TEST_DOUBLES = `
ALTER TABLE public.automation_task_templates
  ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_blocking boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS launch_phase text NOT NULL DEFAULT 'onEnter',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION public.test_spawn_template(
  p_template public.automation_task_templates, p_record public.entity_records,
  p_field text, p_stage text
) RETURNS text LANGUAGE sql AS $$
  INSERT INTO public.automation_tasks
    (id, process_id, scenario_id, template_id, entity_id, record_id, trigger_field_id,
     trigger_option_id, assignee_user_id, status, is_blocking, step_order, name, config)
  VALUES (
    'task-' || p_template.id || '-' || (SELECT count(*) FROM public.automation_tasks),
    'proc-1', p_template.scenario_id, p_template.id, p_record.entity_id, p_record.id,
    p_field, p_stage, 'user-ann', 'pending', p_template.is_blocking, p_template.step_order,
    p_template.name,
    jsonb_build_object('kind', p_template.kind, 'launchPhase', p_template.launch_phase,
      'triggerOptionId', p_template.trigger_option_id)
  )
  RETURNING id;
$$;

CREATE OR REPLACE FUNCTION public.automation_spawn_on_record_change()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_field text;
  v_old text;
  v_new text;
  v_template public.automation_task_templates;
BEGIN
  SELECT trigger_field_id INTO v_field FROM public.automation_processes
  WHERE entity_id = NEW.entity_id AND enabled LIMIT 1;
  IF v_field IS NULL THEN RETURN NEW; END IF;
  v_old := public.automation_complete_stage_id(OLD.field_values ->> v_field);
  v_new := public.automation_complete_stage_id(NEW.field_values ->> v_field);
  IF v_new = '' OR v_new = v_old THEN RETURN NEW; END IF;
  FOR v_template IN
    SELECT * FROM public.automation_task_templates
    WHERE trigger_option_id = v_new AND launch_phase = 'onEnter' AND enabled
    ORDER BY step_order, id
  LOOP
    PERFORM public.test_spawn_template(v_template, NEW, v_field, v_new);
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.automation_ensure_before_enter_prep(
  p_record_id text, p_to_option_id text
) RETURNS SETOF public.automation_tasks LANGUAGE plpgsql AS $$
DECLARE
  v_record public.entity_records;
  v_field text;
  v_from text;
  v_template public.automation_task_templates;
BEGIN
  SELECT * INTO v_record FROM public.entity_records WHERE id = p_record_id;
  SELECT trigger_field_id INTO v_field FROM public.automation_processes
  WHERE entity_id = v_record.entity_id AND enabled LIMIT 1;
  v_from := public.automation_complete_stage_id(v_record.field_values ->> v_field);
  FOR v_template IN
    SELECT * FROM public.automation_task_templates t
    WHERE t.trigger_option_id = p_to_option_id AND t.launch_phase = 'beforeEnter' AND t.enabled
      AND NOT EXISTS (
        SELECT 1 FROM public.automation_tasks x
        WHERE x.record_id = p_record_id AND x.template_id = t.id
          AND x.status IN ('pending', 'returned', 'completed')
      )
    ORDER BY t.step_order, t.id
  LOOP
    PERFORM public.test_spawn_template(v_template, v_record, v_field, v_from);
  END LOOP;
  RETURN QUERY
  SELECT t.* FROM public.automation_tasks t
  WHERE t.record_id = p_record_id AND t.status IN ('pending', 'returned')
    AND (t.config ->> 'launchPhase' = 'beforeEnter' OR t.trigger_option_id = p_to_option_id);
END;
$$;

DROP TRIGGER IF EXISTS trg_automation_assert_blocking_stage_leave ON public.entity_records;
CREATE TRIGGER trg_automation_assert_blocking_stage_leave
  BEFORE UPDATE OF field_values ON public.entity_records
  FOR EACH ROW EXECUTE FUNCTION public.automation_assert_no_blocking_on_stage_leave();
DROP TRIGGER IF EXISTS trg_automation_gate_stage_transitions ON public.entity_records;
CREATE TRIGGER trg_automation_gate_stage_transitions
  BEFORE UPDATE ON public.entity_records
  FOR EACH ROW EXECUTE FUNCTION public.automation_gate_stage_transitions();
DROP TRIGGER IF EXISTS trg_automation_spawn_on_record_change ON public.entity_records;
CREATE TRIGGER trg_automation_spawn_on_record_change
  AFTER UPDATE OF field_values ON public.entity_records
  FOR EACH ROW EXECUTE FUNCTION public.automation_spawn_on_record_change();
`;

/** Completion database + stage triggers + the command (its migration runs twice). */
export async function newStageChangeDb(): Promise<PGlite> {
  const db = await newCompleteTaskDb();
  await loadAutomationFunctions(db, [
    [
      "automation_assert_no_blocking_on_stage_leave",
      "20261129180000_lead_tkp_parity_hardening.sql",
    ],
    [
      "automation_gate_stage_transitions",
      "20261207023000_fix_stage_gate_evaluate_on_else.sql",
    ],
  ]);
  await db.exec(TEST_DOUBLES);
  for (let pass = 0; pass < 2; pass++) {
    await db.exec(loadMigration(STAGE_CHANGE_MIGRATION));
  }
  return db;
}

/** Clear the stage-change journal on top of `resetCompletion`. */
export async function resetStageChange(db: PGlite): Promise<void> {
  await db.exec("DELETE FROM private.automation_stage_change_requests;");
}
