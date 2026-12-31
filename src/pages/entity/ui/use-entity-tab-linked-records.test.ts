/**
 * Order and de-duplication of a tab's children (B-08, п. 5).
 * Run: npx --yes vite-node src/pages/entity/ui/use-entity-tab-linked-records.test.ts
 */
import type {
  ErLinkedResult,
  ErRecordView,
  ErRecordsByIdsResult,
} from "@/entities/entity";
import { mergeEntityTabLinkedRecords } from "./use-entity-tab-linked-records";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function view(id: string): ErRecordView {
  return {
    id,
    entityId: "entity-contract",
    values: { name: id },
    cells: {},
    cellIds: {},
    cellErrors: {},
    schemaVersion: 1,
    createdAt: null,
    updatedAt: null,
    createdBy: null,
    authUserId: null,
  };
}

function page(ids: string[]): ErLinkedResult {
  return {
    items: ids.map(view),
    total: { visible: ids.length, filtered: ids.length, hidden: 0 },
    labels: {},
    aggregates: {},
    facets: {},
    permissions: {
      read: true,
      create: false,
      update: false,
      delete: false,
      fields: {},
    },
  };
}

function byIds(ids: string[]): ErRecordsByIdsResult {
  return { records: ids.map(view), labels: {}, missingIds: [] };
}

// Link fields in their order, then the ids in their order.
{
  const records = mergeEntityTabLinkedRecords([page(["a", "b"]), page(["c"])], {
    ids: ["d", "e"],
    data: byIds(["e", "d"]),
  });
  assert(
    records.map((record) => record.id).join() === "a,b,c,d,e",
    "link fields first, then ids in their order",
  );
  assert(records[0]?.values.name === "a", "a record keeps its values");
}

// An id met twice is taken once — by the page row.
{
  const records = mergeEntityTabLinkedRecords(
    [page(["a", "b"]), page(["b", "c"])],
    { ids: ["c", "d"], data: byIds(["c", "d"]) },
  );
  assert(
    records.map((record) => record.id).join() === "a,b,c,d",
    "duplicates are dropped",
  );
}

// A page not answered yet and an id without a record change nothing.
{
  const records = mergeEntityTabLinkedRecords([page([]), undefined], {
    ids: ["gone", "kept"],
    data: byIds(["kept"]),
  });
  assert(
    records.map((record) => record.id).join() === "kept",
    "missing ids are skipped",
  );
  assert(
    mergeEntityTabLinkedRecords([], { ids: [], data: null }).length === 0,
    "nothing requested — nothing returned",
  );
}

console.log("use-entity-tab-linked-records: ok");
