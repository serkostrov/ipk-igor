/**
 * Protocol stages stay on «Стадия/отделы» even when some roots already exist.
 * Run: npx --yes vite-node src/features/hardcode/tkp-gip/heal-tkp-stage-roots.test.ts
 */
import { mergeProtocolStageRoots } from "./heal-tkp-stage-roots";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const existing = [
  {
    id: "list-osk",
    children: [
      { id: "dept-osk", children: [] },
      { id: "dept-gip", children: [] },
    ],
  },
  {
    id: "record-ii",
    children: [{ id: "dept-cai", children: [] }],
  },
];

const merged = mergeProtocolStageRoots(
  existing,
  ["list-otr", "list-osk", "record-ii"],
  new Map([
    ["list-osk", "list-osk"],
    ["record-ii", "record-ii"],
  ]),
);

assert(merged.length === 3, "missing protocol stage is restored");
assert(merged[0]?.id === "list-otr", "protocol order puts ОТР first");
assert(merged[0]?.children.length === 0, "restored stage has no guessed department");
assert(
  merged[1]?.children.map((child) => child.id).join(",") === "dept-osk,dept-gip",
  "ОСК departments stay",
);
assert(
  merged[2]?.children.map((child) => child.id).join(",") === "dept-cai",
  "ИИ departments stay",
);

const remapped = mergeProtocolStageRoots(
  [
    {
      id: "proto-otr",
      children: [{ id: "dept-a", children: [] }],
    },
  ],
  ["catalog-otr", "catalog-osk"],
  new Map([["proto-otr", "catalog-otr"]]),
);
assert(remapped[0]?.id === "catalog-otr", "protocol option remaps to catalog stage");
assert(remapped[0]?.children[0]?.id === "dept-a", "remap keeps departments");
assert(remapped[1]?.id === "catalog-osk", "unselected protocol stage is appended");

const relatedOnly = mergeProtocolStageRoots(
  [
    {
      id: "stage-osk",
      children: [{ id: "dept-osk", children: [] }],
    },
  ],
  ["stage-osk"],
  new Map([["stage-osk", "stage-osk"]]),
);
assert(relatedOnly.length === 1, "related lead keeps only the parent stage");
assert(relatedOnly[0]?.id === "stage-osk", "related lead stage stays ОСК");

console.log("heal-tkp-stage-roots.test.ts ok");
