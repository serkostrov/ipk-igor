import type { AutomationOutcome, AutomationTask } from "@/entities/automation";
import {
  buildTkpGipSoftFillParentRecord,
  findDeptCalculationsGroupsField,
  isTkpAnalysisEntity,
  runAsTaskFormWrite,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { maybeEnsureDeptCalculationGipForParent } from "@/features/hardcode/tkp-gip/gip-filling-phase";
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

/**
 * After host «Стадия/отделы» is saved, sync «Расчёты отделов» immediately
 * (add on select, prune on uncheck). Do not wait for a React `record` refresh
 * — deploy builds often skip that effect path.
 */
async function syncDeptCalcRowsAfterHostPersist(options: {
  triggerEntity: Entity;
  triggerRecord: EntityRecord;
  values: Record<string, string>;
  patch: Record<string, string> | null;
  entities: readonly Entity[];
}): Promise<void> {
  const { triggerEntity, triggerRecord, values, patch, entities } = options;
  if (!isTkpAnalysisEntity(triggerEntity)) return;
  const groupsField =
    findDeptCalculationsGroupsField(triggerEntity) ??
    triggerEntity.fields.find(
      (field) =>
        field.type === "relationGroups" &&
        Boolean(field.relationGroups?.levels.length),
    ) ??
    null;
  if (!groupsField) return;
  const draft = values[groupsField.id];
  if (draft === undefined) return;
  const persisted = patch?.[groupsField.id] !== undefined;
  const changedVsRecord =
    (triggerRecord.values[groupsField.id] ?? "") !== draft;
  if (!persisted && !changedVsRecord) return;

  await maybeEnsureDeptCalculationGipForParent({
    parentEntity: triggerEntity,
    parentRecord: {
      ...triggerRecord,
      values: {
        ...triggerRecord.values,
        ...values,
        [groupsField.id]: draft,
      },
    },
    entities,
    force: true,
  });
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

  await syncDeptCalcRowsAfterHostPersist({
    triggerEntity: options.triggerEntity,
    triggerRecord: options.triggerRecord,
    values: options.values,
    patch,
    entities: options.entities,
  });
}
