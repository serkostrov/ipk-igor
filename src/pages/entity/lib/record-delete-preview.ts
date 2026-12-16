import {
  getEntityRecordsLinkedByField,
  getEntityTabFilesValueKey,
  getEntityTabRecordsValueKey,
  isEntityFilesTab,
  isEntityRecordsTab,
  isProjectTasksEntity,
  parseEntityTabFileEntries,
  parseEntityTabRecordEntries,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { pluralRu } from "@/shared/lib/plural";

export type RecordDeleteContent = { comments: number; files: number };

/** Comments and files kept on the card itself: they go away with the record. */
export function countRecordDeleteContent(
  entity: Entity,
  record: EntityRecord,
): RecordDeleteContent {
  let comments = 0;
  let files = 0;
  for (const tab of entity.tabs) {
    if (isEntityRecordsTab(tab)) {
      const entries = parseEntityTabRecordEntries(
        record.values[getEntityTabRecordsValueKey(tab.id)],
      );
      comments += entries.length;
      for (const entry of entries) files += entry.attachments.length;
    } else if (isEntityFilesTab(tab)) {
      files += parseEntityTabFileEntries(
        record.values[getEntityTabFilesValueKey(tab.id)],
      ).filter((entry) => entry.kind === "file").length;
    }
  }
  return { comments, files };
}

/**
 * Nested records whose parent («belonging») field does not cascade: deleting
 * the parent would leave them pointing at nothing, so the deletion waits until
 * they are moved or deleted (as the tasks API `codex_task_delete` does).
 */
export async function countRecordDetachedChildren(
  entity: Entity,
  recordId: string,
): Promise<number> {
  const parentFields = entity.fields.filter(
    (field) => field.type === "belonging" && !field.relationCascadeDelete,
  );
  const lists = await Promise.all(
    parentFields.map((field) =>
      getEntityRecordsLinkedByField(entity, field.id, recordId),
    ),
  );
  return new Set(lists.flat().map((record) => record.id)).size;
}

/** «3 подзадачи» on «Задачи», «3 вложенные записи» elsewhere. */
export function formatNestedRecordCount(
  entity: Entity | undefined,
  count: number,
): string {
  const noun =
    entity && isProjectTasksEntity(entity)
      ? pluralRu(count, "подзадача", "подзадачи", "подзадач")
      : pluralRu(
          count,
          "вложенная запись",
          "вложенные записи",
          "вложенных записей",
        );
  return `${count} ${noun}`;
}
