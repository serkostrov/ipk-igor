/**
 * Notes JSON round-trip, including chat-style reply links.
 * Run: npx --yes vite-node src/entities/entity/model/tab-record-entries.hop.test.ts
 */
import {
  parseEntityTabRecordEntries,
  serializeEntityTabRecordEntries,
  type EntityTabRecordEntry,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function note(
  partial: Pick<EntityTabRecordEntry, "id"> & Partial<EntityTabRecordEntry>,
): EntityTabRecordEntry {
  return {
    id: partial.id,
    text: partial.text ?? "text",
    createdAt: partial.createdAt ?? "2026-01-01T00:00:00.000Z",
    authorId: partial.authorId ?? "user-1",
    editedAt: partial.editedAt ?? null,
    attachments: partial.attachments ?? [],
    links: partial.links ?? [],
    replyToId: partial.replyToId ?? null,
  };
}

function main() {
  const parent = note({ id: "n1", text: "parent" });
  const reply = note({ id: "n2", text: "reply", replyToId: "n1" });
  const parsed = parseEntityTabRecordEntries(
    serializeEntityTabRecordEntries([reply, parent]),
  );

  assert(parsed.length === 2, "round-trip keeps both notes");
  assert(parsed[0]?.replyToId === "n1", "reply keeps the parent id");
  assert(parsed[1]?.replyToId == null, "top-level note has no reply");

  const withoutReplyField = parseEntityTabRecordEntries(
    JSON.stringify([
      {
        id: "legacy",
        text: "old",
        createdAt: "2026-01-01T00:00:00.000Z",
        authorId: "user-1",
        editedAt: null,
      },
    ]),
  );
  assert(
    withoutReplyField[0]?.replyToId == null,
    "legacy notes without replyToId stay top-level",
  );

  const serialized = serializeEntityTabRecordEntries([parent]);
  assert(
    !serialized.includes("replyToId"),
    "top-level notes omit replyToId from stored JSON",
  );

  console.log("tab-record-entries.hop.test.ts: ok");
}

main();
