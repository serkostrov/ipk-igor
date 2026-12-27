/**
 * Browse filter option helpers.
 * Run: npx --yes vite-node src/entities/entity/model/browse-filter-options.test.ts
 */
import {
  entityBrowseFacetFieldIds,
  retainBrowseFilterOptionIds,
} from "./browse-filter-options";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  entityBrowseFacetFieldIds([
    { id: "name", type: "text" },
    { id: "role", type: "list" },
    { id: "org", type: "relation" },
    { id: "dept", type: "belonging" },
    { id: "groups", type: "relationGroups" },
    { id: "manager-role", type: "lookup" },
    { id: "due", type: "datetime" },
  ]).join(",") === "role,org,dept,groups,manager-role",
  "facets cover option fields only",
);

assert(
  retainBrowseFilterOptionIds(
    [
      { id: "role-a", name: "A" },
      { id: "role-b", name: "B" },
    ],
    new Set(["role-b"]),
  )
    .map((item) => item.id)
    .join(",") === "role-b",
  "role filter keeps used options",
);

console.log("browse-filter-options.test.ts: ok");
