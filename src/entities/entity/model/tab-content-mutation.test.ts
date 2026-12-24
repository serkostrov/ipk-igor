/**
 * Checklist / files patches stay separate from card field edits.
 * Run: npx --yes vite-node src/entities/entity/model/tab-content-mutation.test.ts
 */
import { tabContentEditTabIds } from "./tab-content-mutation";
import type { Entity, EntityRecord } from "./types";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const entity = {
  tabs: [
    { id: "tab-check", kind: "checklist" },
    { id: "tab-files", kind: "files" },
    { id: "tab-notes", kind: "records" },
  ],
} as Pick<Entity, "tabs">;

const record = {
  values: {
    title: "Задача",
    "__tab_checklist__:tab-check": "[]",
    "__tab_files__:tab-files": "[]",
  },
} as Pick<EntityRecord, "values">;

assert(
  tabContentEditTabIds(entity, record, {
    ...record.values,
    "__tab_checklist__:tab-check": '[{"id":"1"}]',
  })?.join(",") === "tab-check",
  "checklist-only patch",
);

assert(
  tabContentEditTabIds(entity, record, {
    ...record.values,
    "__tab_files__:tab-files": '[{"id":"f"}]',
  })?.join(",") === "tab-files",
  "files-only patch",
);

assert(
  tabContentEditTabIds(entity, record, {
    ...record.values,
    title: "Другое",
    "__tab_files__:tab-files": "[]",
  }) == null,
  "card field change is not a tab-content patch",
);

assert(
  tabContentEditTabIds(entity, record, record.values) == null,
  "unchanged patch is ignored",
);

assert(
  tabContentEditTabIds(entity, record, {
    "__tab_records__:tab-notes": "[]",
  }) == null,
  "comments stay on their own rule",
);

console.log("tab-content-mutation.test.ts: ok");
