/**
 * Checklist tab payload parse/serialize.
 * Run: npx --yes vite-node src/entities/entity/model/checklist.hop.test.ts
 */
import {
  getEntityTabChecklistProgress,
  getEntityTabChecklistValueKey,
  parseEntityTabChecklistItems,
  serializeEntityTabChecklistItems,
  type EntityTabChecklistItem,
} from "./types";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  assert(
    getEntityTabChecklistValueKey("tab-1") === "__tab_checklist__:tab-1",
    "value key shape",
  );

  assert(
    parseEntityTabChecklistItems(undefined).length === 0,
    "empty undefined",
  );
  assert(parseEntityTabChecklistItems("").length === 0, "empty string");
  assert(parseEntityTabChecklistItems("not-json").length === 0, "bad json");
  assert(parseEntityTabChecklistItems("{}").length === 0, "non-array");

  const raw: EntityTabChecklistItem[] = [
    {
      id: "b",
      title: "Second",
      isDone: true,
      sortOrder: 2,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: null,
    },
    {
      id: "a",
      title: "  First  ",
      isDone: false,
      sortOrder: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
      doneById: "user-1",
    },
  ];
  // Simulate stored JSON with unsorted order and padded title.
  const stored = JSON.stringify([
    {
      id: "b",
      title: "Second",
      isDone: true,
      sortOrder: 2,
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: null,
    },
    {
      id: "a",
      title: "  First  ",
      isDone: false,
      sortOrder: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
      doneById: "user-1",
    },
  ]);
  const parsed = parseEntityTabChecklistItems(stored);
  assert(parsed.length === 2, "two items");
  assert(
    parsed[0]!.id === "a" && parsed[0]!.title === "First",
    "sorted + trim",
  );
  assert(parsed[1]!.id === "b" && parsed[1]!.isDone === true, "second item");
  assert(parsed[0]!.doneById === "user-1", "doneById kept");

  const roundTrip = parseEntityTabChecklistItems(
    serializeEntityTabChecklistItems(raw),
  );
  assert(roundTrip[0]!.title === "First", "serialize trims via parse path");
  assert(
    getEntityTabChecklistProgress(roundTrip).done === 1 &&
      getEntityTabChecklistProgress(roundTrip).total === 2,
    "progress",
  );

  assert(
    parseEntityTabChecklistItems(
      JSON.stringify([
        { id: "x", title: "", createdAt: "2026-01-01T00:00:00.000Z" },
      ]),
    ).length === 0,
    "empty title dropped",
  );

  console.log("checklist.hop.test.ts: ok");
}

main();
