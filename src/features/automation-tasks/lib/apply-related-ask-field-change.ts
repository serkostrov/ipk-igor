import { relatedAskValueKey } from "@/entities/automation";
import {
  applyEntityFieldValue,
  applyTkpGipDepartmentUsers,
  findDeptCalculationsGroupsField,
  getEntityRecordById,
  isDeptCalculationsEntity,
  runAsTaskFormWrite,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import type { RelatedAskGroup } from "./task-related-ask";

/**
 * Apply a related-ask field edit: soft-fill dependents, then TKP/ГИП hardcode
 * for «Расчёты отделов». Returns next form values; may persist overridden
 * user fields that are not part of the ask list.
 */
/** In-flight related-record persists — await before task complete (ТЗ §10 п.7). */
const pendingRelatedPersists = new Set<Promise<void>>();

export async function flushRelatedAskPersists(): Promise<void> {
  if (pendingRelatedPersists.size === 0) return;
  const pending = [...pendingRelatedPersists];
  await Promise.all(pending);
}

export async function applyRelatedAskFieldChange(options: {
  groups: RelatedAskGroup[];
  valueKey: string;
  value: string;
  formValues: Record<string, string>;
  triggerEntity: Entity;
  triggerRecord: EntityRecord;
  entities: readonly Entity[];
}): Promise<Record<string, string>> {
  const {
    groups,
    valueKey,
    value,
    formValues,
    triggerEntity,
    triggerRecord,
    entities,
  } = options;

  const group = groups.find((item) =>
    item.fields.some((row) => row.valueKey === valueKey),
  );
  const row = group?.fields.find((item) => item.valueKey === valueKey);
  if (!group || !row) {
    return { ...formValues, [valueKey]: value };
  }

  const relatedRecord = await getEntityRecordById(
    group.relatedEntity,
    group.relatedRecordId,
  );
  const relatedMerged: Record<string, string> = {
    ...(relatedRecord?.values ?? {}),
  };
  for (const item of group.fields) {
    relatedMerged[item.field.id] = formValues[item.valueKey] ?? "";
  }
  relatedMerged[row.field.id] = value;

  let nextRelated = applyEntityFieldValue(
    group.relatedEntity,
    relatedMerged,
    row.field.id,
    value,
    entities,
  );

  const groupsField = findDeptCalculationsGroupsField(group.relatedEntity);

  const gip = await applyTkpGipDepartmentUsers({
    childEntity: group.relatedEntity,
    childValues: nextRelated,
    entities,
    parentEntity: triggerEntity,
    parentRecord: triggerRecord,
    changedFieldId: row.field.id,
  });
  nextRelated = gip.values;

  // Prefer values after soft-fill / GIP ensure (may differ from raw `value`).
  let nextForm = {
    ...formValues,
    [valueKey]: nextRelated[row.field.id] ?? value,
  };
  for (const item of group.fields) {
    const nextValue = nextRelated[item.field.id] ?? "";
    if (item.valueKey === valueKey) continue;
    if ((formValues[item.valueKey] ?? "") === nextValue) continue;
    nextForm = { ...nextForm, [item.valueKey]: nextValue };
  }

  // Collapsed «Расчёты отделов» UI edits one merged tree on the primary row.
  // Drop stale sibling «Стадия/отделы» keys so autosave does not fan-out the
  // merged tree and then overwrite siblings with old single-pair drafts.
  if (
    groupsField &&
    row.field.id === groupsField.id &&
    isDeptCalculationsEntity(group.relatedEntity)
  ) {
    for (const sibling of groups) {
      if (sibling.relatedEntity.id !== group.relatedEntity.id) continue;
      if (sibling.relatedRecordId === group.relatedRecordId) continue;
      const siblingRow = sibling.fields.find(
        (item) => item.field.id === groupsField.id,
      );
      if (!siblingRow || !(siblingRow.valueKey in nextForm)) continue;
      nextForm = { ...nextForm };
      delete nextForm[siblingRow.valueKey];
    }
  }

  // Soft-fill / GIP may set руководитель·исполнитель outside the ask list —
  // keep them on the related record immediately.
  if (gip.overriddenFieldIds.length > 0) {
    const patch: Record<string, string> = {};
    for (const fieldId of gip.overriddenFieldIds) {
      patch[fieldId] = nextRelated[fieldId] ?? "";
      const askKey = relatedAskValueKey(
        group.relationFieldId,
        group.relatedRecordId,
        fieldId,
      );
      nextForm = { ...nextForm, [askKey]: patch[fieldId]! };
    }
    const persist = runAsTaskFormWrite(() =>
      updateEntityRecord(group.relatedEntity.id, group.relatedRecordId, patch),
    )
      .catch((error: unknown) => {
        console.error("[hardcode/tkp-gip] persist user fields failed", error);
        throw error instanceof Error
          ? error
          : new Error("Не удалось сохранить руководителей отделов");
      })
      .finally(() => {
        pendingRelatedPersists.delete(persist);
      });
    pendingRelatedPersists.add(persist);
  }

  return nextForm;
}
