import {
  resolveAskRelatedTarget,
  type AutomationOutcome,
  type AutomationOutcomeFieldAccess,
  type AutomationTask,
} from "@/entities/automation";
import type { Entity } from "@/entities/entity";
import type { TaskFormMutationAllowance } from "@/entities/entity";
import {
  collectTaskFormPersistFieldIds,
  processTriggerFieldId,
} from "./task-form-persist";

function relatedAskIdsToPersist(
  access: AutomationOutcomeFieldAccess,
): Set<string> {
  return new Set([
    ...access.relatedRecordIds,
    ...access.relatedRequiredIds,
    ...access.relatedVisibleFields.map((item) => item.id),
  ]);
}

function allowanceKey(entityId: string, recordId: string) {
  return `${entityId}\0${recordId}`;
}

/**
 * Writable targets while an automation task form is open: only fields
 * configured on the template / outcomes, resolved to concrete record ids.
 */
export async function buildTaskFormMutationAllowances(options: {
  task: AutomationTask;
  triggerEntity: Entity;
  entities: readonly Entity[];
  triggerRecordId: string;
  values: Record<string, string>;
  outcomes: AutomationOutcome[];
}): Promise<TaskFormMutationAllowance[]> {
  const byTarget = new Map<string, Set<string>>();
  const add = (entityId: string, recordId: string, fieldId: string) => {
    if (!entityId || !recordId || !fieldId) return;
    const key = allowanceKey(entityId, recordId);
    const set = byTarget.get(key) ?? new Set<string>();
    set.add(fieldId);
    byTarget.set(key, set);
  };

  const hostFieldIds = collectTaskFormPersistFieldIds(options.outcomes, {
    excludeFieldIds: [processTriggerFieldId(options.task.processId)],
    templateFieldAccess: options.task.config.fieldAccess,
  });
  for (const fieldId of hostFieldIds) {
    add(options.triggerEntity.id, options.triggerRecordId, fieldId);
  }

  const accesses = [
    options.task.config.fieldAccess,
    ...options.outcomes.map((item) => item.fieldAccess),
  ].filter((item): item is AutomationOutcomeFieldAccess => item != null);

  for (const access of accesses) {
    const persistAskIds = relatedAskIdsToPersist(access);
    for (const ask of access.relatedVisibleFields) {
      if (!persistAskIds.has(ask.id)) continue;
      const resolved = await resolveAskRelatedTarget({
        triggerEntity: options.triggerEntity,
        entities: options.entities,
        ask,
        triggerRecordId: options.triggerRecordId,
        triggerValues: options.values,
      });
      if (!resolved) continue;
      if (
        !resolved.relatedEntity.fields.some((field) => field.id === ask.fieldId)
      ) {
        continue;
      }
      for (const relatedRecordId of resolved.relatedRecordIds) {
        add(resolved.relatedEntity.id, relatedRecordId, ask.fieldId);
      }
    }
  }

  return [...byTarget.entries()].map(([key, fieldIds]) => {
    const sep = key.indexOf("\0");
    return {
      entityId: key.slice(0, sep),
      recordId: key.slice(sep + 1),
      fieldIds,
    };
  });
}

export function mergeTaskFormMutationAllowances(
  ...sources: readonly (
    | readonly TaskFormMutationAllowance[]
    | Array<{
        entityId: string;
        recordId: string;
        patch: Record<string, string>;
      }>
  )[]
): TaskFormMutationAllowance[] {
  const byTarget = new Map<string, Set<string>>();
  const add = (entityId: string, recordId: string, fieldId: string) => {
    if (!entityId || !recordId || !fieldId) return;
    const key = allowanceKey(entityId, recordId);
    const set = byTarget.get(key) ?? new Set<string>();
    set.add(fieldId);
    byTarget.set(key, set);
  };

  for (const source of sources) {
    if (source.length === 0) continue;
    const sample = source[0];
    if (
      sample &&
      "patch" in sample &&
      typeof sample.patch === "object" &&
      sample.patch != null
    ) {
      for (const item of source as Array<{
        entityId: string;
        recordId: string;
        patch: Record<string, string>;
      }>) {
        for (const fieldId of Object.keys(item.patch)) {
          add(item.entityId, item.recordId, fieldId);
        }
      }
      continue;
    }
    for (const item of source as readonly TaskFormMutationAllowance[]) {
      for (const fieldId of item.fieldIds) {
        add(item.entityId, item.recordId, fieldId);
      }
    }
  }

  return [...byTarget.entries()].map(([key, fieldIds]) => {
    const sep = key.indexOf("\0");
    return {
      entityId: key.slice(0, sep),
      recordId: key.slice(sep + 1),
      fieldIds,
    };
  });
}
