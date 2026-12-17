/**
 * After GIP completes «Выбрать руководителей отделов…» — copy selected
 * departments onto the linked Lead technical field.
 */

import { registerAfterAutomationTaskCompleteHook } from "@/entities/automation/lib/hardcode-hooks";
import {
  getEntityConfig,
  getEntityRecordById,
  isTkpAnalysisEntity,
  type EntityRecord,
} from "@/entities/entity";
import {
  isTkpSelectDepartmentsTask,
  syncTkpDepartmentsToLead,
} from "./sync-lead-tkp-departments";

let registered = false;

/** Idempotent — import once from hardcode barrel / app boot. */
export function registerLeadTkpDepartmentsAfterCompleteHook(): void {
  if (registered) return;
  registered = true;
  registerAfterAutomationTaskCompleteHook(
    handleLeadTkpDepartmentsAfterComplete,
    "lead-tkp-departments",
  );
}

export async function handleLeadTkpDepartmentsAfterComplete(args: {
  entityId: string;
  recordId: string;
  values: Record<string, string>;
  triggerOptionId?: string | null;
  taskName?: string | null;
  outcomeLabel?: string | null;
}): Promise<void> {
  if (!isTkpSelectDepartmentsTask(args)) return;

  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === args.entityId) ?? null;
  if (!entity || !isTkpAnalysisEntity(entity)) return;

  const live = (await getEntityRecordById(entity, args.recordId)) ?? null;
  const tkpRecord: EntityRecord = live
    ? { ...live, values: { ...live.values, ...args.values } }
    : {
        id: args.recordId,
        values: args.values,
        authUserId: null,
        createdBy: null,
        createdAt: null,
        schemaVersion: 1,
      };

  try {
    await syncTkpDepartmentsToLead({
      tkpEntity: entity,
      tkpRecord,
      entities,
      mode: "overwrite",
    });
  } catch (error: unknown) {
    console.error("[tkp-gip] sync lead departments failed", error);
  }
}
