/**
 * relationGroups labels must include filled stage roots, not only leaves.
 * Run: npx --yes vite-node src/entities/entity/model/relation-groups-label-ids.sql.test.ts
 */
import {
  assertJsonEqual,
  newPgLite,
  runJson,
} from "../__sql_tests__/sql-test-utils";

const CONDITIONS_MIGRATION = "20261221150001_er_40_conditions.sql";
const LABEL_IDS_MIGRATION = "20261228220000_relation_groups_label_all_ids.sql";

const filledTree = JSON.stringify([
  {
    id: "stage-rd",
    children: [{ id: "dept-gp", children: [] }],
  },
  { id: "stage-tr", children: [] },
]);

const db = await newPgLite([CONDITIONS_MIGRATION, LABEL_IDS_MIGRATION]);

const leafIds = await runJson<string[]>(
  db,
  "SELECT public.er_collect_relation_group_leaf_ids($1::jsonb)",
  [filledTree],
);
assertJsonEqual(
  [...leafIds].sort(),
  ["dept-gp", "stage-tr"],
  "condition leaf ids still omit a filled stage root",
);

const allIds = await runJson<string[]>(
  db,
  "SELECT public.er_collect_relation_group_all_ids($1::jsonb)",
  [filledTree],
);
assertJsonEqual(
  [...allIds].sort(),
  ["dept-gp", "stage-rd", "stage-tr"],
  "label ids include filled stage roots and nested departments",
);

console.log("relation-groups-label-ids.sql.test.ts ok");
await db.close();
