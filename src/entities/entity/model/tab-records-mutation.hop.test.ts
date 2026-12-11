/**
 * Own-notes patch detection for comment ACL carve-out.
 * Run: npx --yes vite-node src/entities/entity/model/tab-records-mutation.hop.test.ts
 */
import { isOwnTabRecordsOnlyPatch } from "./tab-records-mutation";
import {
  getEntityTabRecordsValueKey,
  serializeEntityTabRecordEntries,
  type EntityRecord,
  type EntityTabRecordEntry,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function note(
  partial: Pick<EntityTabRecordEntry, "id" | "authorId"> &
    Partial<EntityTabRecordEntry>,
): EntityTabRecordEntry {
  return {
    id: partial.id,
    text: partial.text ?? "text",
    createdAt: partial.createdAt ?? "2026-01-01T00:00:00.000Z",
    authorId: partial.authorId,
    editedAt: partial.editedAt ?? null,
    attachments: partial.attachments ?? [],
    links: partial.links ?? [],
  };
}

function recordWithNotes(
  key: string,
  entries: EntityTabRecordEntry[],
): EntityRecord {
  return {
    id: "rec-1",
    values: {
      "field-title": "Task",
      [key]: serializeEntityTabRecordEntries(entries),
    },
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

function main() {
  const key = getEntityTabRecordsValueKey("tab-comments");
  const mine = note({ id: "n1", authorId: "user-hr", text: "mine" });
  const theirs = note({ id: "n2", authorId: "user-other", text: "theirs" });
  const record = recordWithNotes(key, [mine, theirs]);

  assert(
    isOwnTabRecordsOnlyPatch(record, record.values, "user-hr") === false,
    "no-op patch is not a notes write",
  );

  assert(
    isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          { ...mine, text: "edited", editedAt: "2026-01-02T00:00:00.000Z" },
          theirs,
        ]),
      },
      "user-hr",
    ),
    "author may edit own note",
  );

  assert(
    !isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          mine,
          { ...theirs, text: "hijack", editedAt: "2026-01-02T00:00:00.000Z" },
        ]),
      },
      "user-hr",
    ),
    "author may not edit someone else's note",
  );

  assert(
    isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          note({ id: "n3", authorId: "user-hr", text: "new" }),
          mine,
          theirs,
        ]),
      },
      "user-hr",
    ),
    "author may add own note",
  );

  assert(
    !isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          note({ id: "n3", authorId: "user-other", text: "spoof" }),
          mine,
          theirs,
        ]),
      },
      "user-hr",
    ),
    "may not add note as another author",
  );

  assert(
    isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([theirs]),
      },
      "user-hr",
    ),
    "author may remove own note",
  );

  assert(
    !isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([mine]),
      },
      "user-hr",
    ),
    "may not remove someone else's note",
  );

  assert(
    !isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          { ...mine, text: "edited", editedAt: "2026-01-02T00:00:00.000Z" },
          theirs,
        ]),
        "field-title": "Changed title",
      },
      "user-hr",
    ),
    "notes carve-out rejects mixed field patches",
  );

  assert(
    !isOwnTabRecordsOnlyPatch(
      record,
      {
        ...record.values,
        [key]: serializeEntityTabRecordEntries([
          { ...mine, text: "edited", editedAt: "2026-01-02T00:00:00.000Z" },
          theirs,
        ]),
      },
      null,
    ),
    "anonymous viewer cannot use own-notes carve-out",
  );

  console.log("tab-records-mutation.hop.test.ts: ok");
}

main();
