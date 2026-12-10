import {
  getEntityTabChecklistValueKey,
  getEntityTabFilesValueKey,
  getEntityTabRecordsValueKey,
  parseEntityTabChecklistItems,
  parseEntityTabFileEntries,
  parseEntityTabRecordEntries,
  type Entity,
  type EntityField,
  type EntityTabChecklistItem,
} from "./types";

/** Stored value before/after a change (raw `field_values` strings). */
export type EntityRecordValueChange = {
  old: string | null;
  new: string | null;
};

export type EntityRecordChangeItem =
  | {
      kind: "field";
      key: string;
      field: EntityField;
      before: string;
      after: string;
    }
  | {
      kind: "notes" | "files";
      key: string;
      tabName: string;
      added: number;
      removed: number;
    }
  | {
      kind: "checklist";
      key: string;
      tabName: string;
      added: number;
      removed: number;
      completed: number;
      reopened: number;
      renamed: number;
    };

function countDiff(before: string[], after: string[]) {
  const beforeIds = new Set(before);
  const afterIds = new Set(after);
  return {
    added: after.filter((id) => !beforeIds.has(id)).length,
    removed: before.filter((id) => !afterIds.has(id)).length,
  };
}

function countChecklistToggleDiff(
  before: readonly EntityTabChecklistItem[],
  after: readonly EntityTabChecklistItem[],
) {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  let completed = 0;
  let reopened = 0;
  let renamed = 0;
  for (const item of after) {
    const prev = beforeById.get(item.id);
    if (!prev) continue;
    if (prev.isDone !== item.isDone) {
      if (item.isDone) completed += 1;
      else reopened += 1;
    }
    if (prev.title !== item.title) renamed += 1;
  }
  return { completed, reopened, renamed };
}

/** Readable changes in field order; tab payloads become add/remove counts. */
export function describeEntityRecordChanges(
  entity: Pick<Entity, "fields" | "tabs">,
  changes: Record<string, EntityRecordValueChange>,
): EntityRecordChangeItem[] {
  const items: EntityRecordChangeItem[] = [];

  for (const field of entity.fields) {
    const change = changes[field.id];
    const before = change?.old ?? "";
    const after = change?.new ?? "";
    if (!change || before === after) continue;
    items.push({ kind: "field", key: field.id, field, before, after });
  }

  for (const tab of entity.tabs) {
    const notesKey = getEntityTabRecordsValueKey(tab.id);
    const notes = changes[notesKey];
    if (notes) {
      items.push({
        kind: "notes",
        key: notesKey,
        tabName: tab.name,
        ...countDiff(
          parseEntityTabRecordEntries(notes.old ?? "").map((entry) => entry.id),
          parseEntityTabRecordEntries(notes.new ?? "").map((entry) => entry.id),
        ),
      });
    }
    const filesKey = getEntityTabFilesValueKey(tab.id);
    const files = changes[filesKey];
    if (files) {
      items.push({
        kind: "files",
        key: filesKey,
        tabName: tab.name,
        ...countDiff(
          parseEntityTabFileEntries(files.old ?? "").map((entry) => entry.id),
          parseEntityTabFileEntries(files.new ?? "").map((entry) => entry.id),
        ),
      });
    }
    const checklistKey = getEntityTabChecklistValueKey(tab.id);
    const checklist = changes[checklistKey];
    if (checklist) {
      const beforeItems = parseEntityTabChecklistItems(checklist.old ?? "");
      const afterItems = parseEntityTabChecklistItems(checklist.new ?? "");
      items.push({
        kind: "checklist",
        key: checklistKey,
        tabName: tab.name,
        ...countDiff(
          beforeItems.map((entry) => entry.id),
          afterItems.map((entry) => entry.id),
        ),
        ...countChecklistToggleDiff(beforeItems, afterItems),
      });
    }
  }

  return items;
}
