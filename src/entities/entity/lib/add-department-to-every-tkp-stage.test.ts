/**
 * Run: npx --yes vite-node src/entities/entity/lib/add-department-to-every-tkp-stage.test.ts
 */
import {
  addDepartmentToEveryTkpStage,
  addDepartmentToTkpStages,
} from "./hardcode-tkp-gip";
import {
  parseEntityRelationGroups,
  serializeEntityRelationGroups,
} from "../model/relation-groups";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const tree = serializeEntityRelationGroups([
  {
    id: "stage-rd",
    children: [{ id: "dept-aso", children: [] }],
  },
  { id: "stage-tr", children: [] },
]);

const added = addDepartmentToEveryTkpStage(tree, "dept-mro");
assert(added.addedStageIds.join(",") === "stage-rd,stage-tr", "adds to every stage");
const roots = parseEntityRelationGroups(added.value);
assert(roots.length === 2, "keeps both stages");
assert(
  roots[0]?.children.map((child) => child.id).join(",") === "dept-aso,dept-mro",
  "keeps the existing department on the first stage",
);
assert(
  roots[1]?.children.map((child) => child.id).join(",") === "dept-mro",
  "adds the department to an empty stage",
);

const again = addDepartmentToEveryTkpStage(added.value, "dept-mro");
assert(again.addedStageIds.length === 0, "second add is a no-op");
assert(again.value === added.value, "second add keeps the same tree");

const empty = addDepartmentToEveryTkpStage("", "dept-mro");
assert(empty.addedStageIds.length === 0, "no stages means nothing to add");

const partial = addDepartmentToTkpStages(tree, "dept-mro", ["stage-tr"]);
assert(partial.addedStageIds.join(",") === "stage-tr", "adds only to chosen stages");
const partialRoots = parseEntityRelationGroups(partial.value);
assert(
  partialRoots[0]?.children.map((child) => child.id).join(",") === "dept-aso",
  "leaves unselected stages unchanged",
);
assert(
  partialRoots[1]?.children.map((child) => child.id).join(",") === "dept-mro",
  "adds the department to the chosen empty stage",
);

console.log("add-department-to-every-tkp-stage: ok");
