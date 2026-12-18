/**
 * Hierarchical DDS filter selection (SCRUM-150): selecting a parent checks its
 * full subtree; unchecking one child excludes only that child; unchecking a
 * fully checked parent clears the whole subtree; search preserves context.
 * Run: npx --yes vite-node src/features/hardcode/dds/ui/dds-filter-tree.hop.test.ts
 */
import {
  buildHierarchicalFilterItems,
  getHierarchicalCheckState,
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

// 2. Unchecking a single child excludes only that child; ancestors turn indeterminate.
const afterUncheckChild = toggleHierarchicalOption(
  ARTICLES,
  afterParent,
  "rent",
);
assertSame(
  afterUncheckChild,
  ["admin", "office", "water", "bank"],
  "unchecking one child removes only that child",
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

// 3. Clicking an indeterminate parent selects the missing child, then next click clears the subtree.
const recheckedOffice = toggleHierarchicalOption(
  ARTICLES,
  afterUncheckChild,
  "office",
);
assertSame(
  recheckedOffice.sort(),
  ["admin", "bank", "office", "rent", "water"],
  "clicking indeterminate parent completes its subtree",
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

// 4. Search keeps ancestors of a matching child and descendants of a matching parent.
const searchChild = buildHierarchicalFilterItems(ARTICLES, "аренда");
assertSame(
  searchChild.items.map((item) => item.option.id),
  ["admin", "office", "rent"],
  "child search keeps ancestor chain",
);
const searchParent = buildHierarchicalFilterItems(ARTICLES, "офиса");
assertSame(
  searchParent.items.map((item) => item.option.id),
  ["admin", "office", "rent", "water"],
  "parent search keeps both ancestors and descendants",
);

// 5. Flat options stay non-hierarchical.
const flat = buildHierarchicalFilterItems(
  [
    { id: "w1", name: "Основной" },
    { id: "w2", name: "Резервный" },
  ],
  "",
);
assertSame(flat.isHierarchical, false, "flat options stay flat");

console.log("dds-filter-tree: ok");
