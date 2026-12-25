/**
 * Hierarchy groups follow the sorted record order.
 * Run: npx --yes vite-node src/entities/entity/model/table-hierarchy-order.test.ts
 */
import {
  flattenEntityTableHierarchyRows,
  orderEntityTableHierarchyRowsByRecordIds,
} from "./table-hierarchy";
import type { EntityField, EntityRecord } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const parentField = {
  id: "parent",
  name: "Задачи",
  type: "relation",
  relationMultiple: false,
} as EntityField;

function record(id: string, parent: string): EntityRecord {
  return {
    id,
    values: { parent },
    authUserId: null,
    createdBy: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    schemaVersion: 1,
  };
}

const records = [
  record("overdue-late-parent", "task-b"),
  record("overdue-early-parent", "task-a"),
  record("open", "task-c"),
];

const collapsed = flattenEntityTableHierarchyRows(
  records,
  parentField,
  new Set(),
);
const orderedCollapsed = orderEntityTableHierarchyRowsByRecordIds(
  collapsed,
  records,
  parentField,
);
assert(
  orderedCollapsed
    .map((row) => (row.kind === "group" ? row.id : ""))
    .join(",") === "task-b,task-a,task-c",
  `collapsed groups follow record order, got ${orderedCollapsed
    .map((row) => (row.kind === "group" ? row.id : row.record.id))
    .join(",")}`,
);

const expanded = flattenEntityTableHierarchyRows(
  records,
  parentField,
  new Set(["task-a", "task-b", "task-c"]),
);
const orderedExpanded = orderEntityTableHierarchyRowsByRecordIds(
  expanded,
  records,
  parentField,
);
const expandedIds = orderedExpanded.map((row) =>
  row.kind === "group" ? row.id : row.record.id,
);
assert(
  expandedIds.join(",") ===
    "task-b,overdue-late-parent,task-a,overdue-early-parent,task-c,open",
  `expanded groups keep children with their parent, got ${expandedIds.join(",")}`,
);

console.log("table-hierarchy-order.test.ts: ok");
