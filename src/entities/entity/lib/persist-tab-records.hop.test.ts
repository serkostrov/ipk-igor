/**
 * Notes persist as a single-key patch so a task form overlay cannot rewrite
 * the process stage.
 * Run: npx --yes vite-node src/entities/entity/lib/persist-tab-records.hop.test.ts
 */
import {
  getEntityTabRecordsValueKey,
  parseEntityTabRecordEntries,
  serializeEntityTabRecordEntries,
  type EntityRecord,
  type EntityTabRecordEntry,
} from "../model/types";
import {
  entityTabRecordsPatch,
  isOwnTabRecordsOnlyPatch,
} from "../model/tab-records-mutation";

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

function main() {
  const tabId = "tab-comments";
  const key = getEntityTabRecordsValueKey(tabId);
  const mine = note({ id: "n1", authorId: "user-hr", text: "mine" });
  const added = note({ id: "n2", authorId: "user-hr", text: "from task" });
  const patch = entityTabRecordsPatch(tabId, [added, mine]);

  assert(
    Object.keys(patch).length === 1 && key in patch,
    "notes persist writes only the tab records key",
  );
  assert(
    !("field-stage" in patch),
    "notes persist does not include the process stage",
  );
  assert(
    parseEntityTabRecordEntries(patch[key])
      .map((entry) => entry.id)
      .join(",") === "n2,n1",
    "notes persist serializes the next entries",
  );

  const record: EntityRecord = {
    id: "rec-1",
    values: {
      "field-stage": "opt-blocked",
      [key]: serializeEntityTabRecordEntries([mine]),
    },
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };

  assert(
    isOwnTabRecordsOnlyPatch(record, patch, "user-hr"),
    "notes-only patch is enough for the own-notes ACL carve-out",
  );

  console.log("persist-tab-records.hop.test.ts: ok");
}

main();
