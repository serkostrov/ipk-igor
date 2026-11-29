import type { AutomationOutcome, AutomationTask } from "@/entities/automation";
import {
  buildTkpGipSoftFillParentRecord,
  runAsTaskFormWrite,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import type { RelatedAskGroup } from "./task-related-ask";
import {
  buildTaskFormPersistPatch,
  buildTaskRelatedPersistUpdates,
  processTriggerFieldId,
} from "./task-form-persist";
import { persistRelatedAskUpdates } from "./task-related-ask";

/** Persist host + related ask values for an open automation task form. */
export async function persistTaskFormRecords(options: {
  task: AutomationTask;
  triggerEntity: Entity;
  entities: Entity[];
  triggerRecord: EntityRecord;
  values: Record<string, string>;
  outcomes: AutomationOutcome[];
  relatedGroups?: readonly RelatedAskGroup[];
  skipUnchangedRelated?: boolean;
}): Promise<void> {
  await runAsTaskFormWrite(() => persistTaskFormRecordsUnlocked(options));
}

async function persistTaskFormRecordsUnlocked(options: {
  task: AutomationTask;
  triggerEntity: Entity;
  entities: Entity[];
  triggerRecord: EntityRecord;
  values: Record<string, string>;
  outcomes: AutomationOutcome[];
  relatedGroups?: readonly RelatedAskGroup[];
  skipUnchangedRelated?: boolean;
}): Promise<void> {
  const patch = buildTaskFormPersistPatch({
    entity: options.triggerEntity,
    outcomes: options.outcomes,
    values: options.values,
    excludeFieldIds: [processTriggerFieldId(options.task.processId)],
    recordValues: options.triggerRecord.values,
    templateFieldAccess: options.task.config.fieldAccess,
  });
  const related = await buildTaskRelatedPersistUpdates({
    entity: options.triggerEntity,
    entities: options.entities,
    outcomes: options.outcomes,
    values: options.values,
    triggerRecordId: options.triggerRecord.id,
    triggerRecordValues: options.triggerRecord.values,
    templateFieldAccess: options.task.config.fieldAccess,
    skipUnchanged: options.skipUnchangedRelated,
    relatedGroups: options.relatedGroups,
  });

  if (patch) {
    await updateEntityRecord(
      options.triggerEntity.id,
      options.triggerRecord.id,
      patch,
    );
  }

  await persistRelatedAskUpdates(related, {
    entities: options.entities,
    parentEntity: options.triggerEntity,
    parentRecord: buildTkpGipSoftFillParentRecord(
      options.triggerRecord,
      options.values,
    ),
  });
}
