/**
 * Hierarchical DDS filter selection (SCRUM-150 + SCRUM-168):
 * - selecting a group checks its full multi-level subtree;
 * - unchecking a child removes that child AND its ancestors (ancestors become
 *   indeterminate when siblings remain, so recursive backend group expansion
 *   never brings excluded children back);
 * - unchecking the last remaining child clears the selection to [];
 * - search + «Выбрать все» only checks matching leaves without checking ancestors
 *   that have hidden unchecked siblings;
 * - summary shows the single group name when one full branch is selected.
 *
 * Run: npx --yes vite-node src/features/hardcode/dds/ui/dds-filter-tree.hop.test.ts
 */
import {
  buildHierarchicalFilterItems,
  formatHierarchicalSummary,
  getHierarchicalCheckState,
  selectHierarchicalVisible,
  toggleHierarchicalOption,
  type HierarchicalOption,
} from "./dds-filter-tree";

function assertSame(actual: unknown, expected: unknown, message: string) {
  const left = JSON.stringify(actual);
  const right = JSON.stringify(expected);
  if (left !== right) {
    throw new Error(`${message}: ${left} !== ${right}`);
  }
}

const ARTICLES: HierarchicalOption[] = [
  { id: "admin", name: "Административные расходы", parentId: null },
  { id: "office", name: "Содержание офиса", parentId: "admin" },
  { id: "rent", name: "Аренда", parentId: "office" },
  { id: "water", name: "Вода и кофе", parentId: "office" },
  { id: "bank", name: "Комиссия банка", parentId: "admin" },
  { id: "revenue", name: "Выручка", parentId: null },
];

// 1. Selecting a parent selects the parent and all nested descendants.
const afterParent = toggleHierarchicalOption(ARTICLES, [], "admin");
assertSame(
  afterParent,
  ["admin", "office", "rent", "water", "bank"],
  "checking a parent selects its entire multi-level subtree",
);
assertSame(
  formatHierarchicalSummary(ARTICLES, afterParent, "все"),
  {
    summary: "Административные расходы",
    tooltipNames: ["Административные расходы"],
  },
  "selecting one full group branch shows the group name in trigger",
);

// 2. Unchecking a single child removes that child AND its ancestors; ancestors turn indeterminate.
const afterUncheckChild = toggleHierarchicalOption(
  ARTICLES,
  afterParent,
  "rent",
);
assertSame(
  afterUncheckChild,
  ["water", "bank"],
  "unchecking one child removes the child and its ancestors so excluded child never leaks back",
);

const { items, isHierarchical } = buildHierarchicalFilterItems(ARTICLES, "");
assertSame(isHierarchical, true, "detects hierarchy");
assertSame(
  items.map((item) => [item.option.id, item.depth]),
  [
    ["admin", 0],
    ["office", 1],
    ["rent", 2],
    ["water", 2],
    ["bank", 1],
    ["revenue", 0],
  ],
  "orders items depth-first with accurate depths",
);

const selectedSet = new Set(afterUncheckChild);
assertSame(
  Object.fromEntries(
    items.map((item) => [
      item.option.id,
      getHierarchicalCheckState(item, selectedSet),
    ]),
  ),
  {
    admin: "indeterminate",
    office: "indeterminate",
    rent: "unchecked",
    water: "checked",
    bank: "checked",
    revenue: "unchecked",
  },
  "tri-state reflects partial subtree selection",
);

// 3. Re-checking the missing child automatically restores ancestors bottom-up.
const restoredViaChild = toggleHierarchicalOption(
  ARTICLES,
  afterUncheckChild,
  "rent",
);
assertSame(
  restoredViaChild,
  ["admin", "office", "rent", "water", "bank"],
  "re-checking the last missing child restores parent and grandparent",
);

// 4. Clicking an indeterminate parent completes its subtree (and ancestors if complete),
//    and clicking a fully checked parent clears the whole subtree.
const recheckedOffice = toggleHierarchicalOption(
  ARTICLES,
  afterUncheckChild,
  "office",
);
assertSame(
  recheckedOffice,
  ["admin", "office", "rent", "water", "bank"],
  "clicking indeterminate parent completes its subtree and parent chain",
);
const clearedAdmin = toggleHierarchicalOption(
  ARTICLES,
  recheckedOffice,
  "admin",
);
assertSame(
  clearedAdmin,
  [],
  "clicking fully checked parent unchecks its entire subtree",
);

// 5. Unchecking all remaining leaves clears selection cleanly (no dangling empty parent).
const afterUncheckWater = toggleHierarchicalOption(
  ARTICLES,
  afterUncheckChild,
  "water",
);
assertSame(afterUncheckWater, ["bank"], "only bank remains");
const afterUncheckBank = toggleHierarchicalOption(
  ARTICLES,
  afterUncheckWater,
  "bank",
);
assertSame(afterUncheckBank, [], "unchecking last leaf leaves empty selection");

// 6. Search keeps ancestors of a matching child and descendants of a matching parent,
//    and «Выбрать все» on search selects only matching leaves (not unchecked siblings' ancestor).
const searchChild = buildHierarchicalFilterItems(ARTICLES, "аренда");
assertSame(
  searchChild.items.map((item) => item.option.id),
  ["admin", "office", "rent"],
  "child search keeps ancestor chain",
);
assertSame(
  selectHierarchicalVisible(ARTICLES, [], searchChild.items),
  ["rent"],
  "select all on filtered child picks only matching leaf, not its ancestor group",
);
const searchParent = buildHierarchicalFilterItems(ARTICLES, "офиса");
assertSame(
  searchParent.items.map((item) => item.option.id),
  ["admin", "office", "rent", "water"],
  "parent search keeps both ancestors and descendants",
);
assertSame(
  selectHierarchicalVisible(ARTICLES, [], searchParent.items),
  ["office", "rent", "water"],
  "select all on filtered group selects that group and all its descendants, not grandparent",
);
assertSame(
  formatHierarchicalSummary(ARTICLES, ["office", "rent", "water"], "все"),
  { summary: "Содержание офиса", tooltipNames: ["Содержание офиса"] },
  "summary shows sub-group name when one sub-group is fully selected",
);

// 7. Flat options stay non-hierarchical.
const flat = buildHierarchicalFilterItems(
  [
    { id: "w1", name: "Основной" },
    { id: "w2", name: "Резервный" },
  ],
  "",
);
assertSame(flat.isHierarchical, false, "flat options stay flat");

console.log("dds-filter-tree: ok");
