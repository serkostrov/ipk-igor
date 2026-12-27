/**
 * «Стадия/отделы» is filled when every stage has at least one nested department,
 * including a sole «ГИП».
 * Run: npx --yes vite-node src/entities/entity/model/relation-groups.filled.test.ts
 */
import {
  isEntityRelationGroupsFilled,
  serializeEntityRelationGroups,
} from "./relation-groups";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const onlyGip = serializeEntityRelationGroups([
  { id: "stage-p", children: [{ id: "dept-gip", children: [] }] },
]);
assert(
  isEntityRelationGroupsFilled(onlyGip, "nested", 2),
  "stage with only GIP is filled in nested mode",
);

const emptyNested = serializeEntityRelationGroups([
  { id: "stage-p", children: [] },
]);
assert(
  !isEntityRelationGroupsFilled(emptyNested, "nested", 2),
  "stage without a department stays empty",
);

const twoStages = serializeEntityRelationGroups([
  { id: "stage-p", children: [{ id: "dept-gip", children: [] }] },
  { id: "stage-r", children: [{ id: "dept-ar", children: [] }] },
]);
assert(
  isEntityRelationGroupsFilled(twoStages, "nested", 2),
  "each stage may keep its own department",
);
