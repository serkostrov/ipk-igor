/**
 * Department-head files folder denylist.
 * Run: npx --yes vite-node src/features/hardcode/tkp-review/lib/files-folder-visibility.test.ts
 */
import type { Role } from "@/entities/access";
import type { EntityTabFileEntry } from "@/entities/entity";
import {
  filterFilesTabEntriesForDepartmentHead,
  isDepartmentHeadHiddenFilesFolder,
  isManagerDocumentsFolder,
} from "./files-folder-visibility";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function folder(
  id: string,
  name: string,
  parentId: string | null = null,
): EntityTabFileEntry {
  return {
    id,
    name,
    kind: "folder",
    parentId,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function file(
  id: string,
  name: string,
  parentId: string | null,
): EntityTabFileEntry {
  return {
    id,
    name,
    kind: "file",
    parentId,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

const headRole = {
  id: "role-head",
  name: "Руководитель отдела",
  description: "",
  isSystem: false,
  permissions: {} as Role["permissions"],
} satisfies Role;

const adminRole = {
  id: "role-system-admin",
  name: "Администратор",
  description: "",
  isSystem: true,
  permissions: {} as Role["permissions"],
} satisfies Role;

assert(isManagerDocumentsFolder(folder("m", "Менеджер")), "manager exact");
assert(!isManagerDocumentsFolder(folder("m2", "Отдел менеджера")), "not fuzzy");
assert(isDepartmentHeadHiddenFilesFolder(folder("t", "ТКП")), "tkp folder");
assert(
  isDepartmentHeadHiddenFilesFolder(folder("t2", "Файлы ТКП")),
  "tkp contains",
);

const tree = [
  folder("root-mgr", "Менеджер"),
  file("f-mgr", "secret.pdf", "root-mgr"),
  folder("root-tkp", "ТКП"),
  file("f-tkp", "offer.pdf", "root-tkp"),
  folder("root-tz", "ТЗ"),
  file("f-tz", "tz.pdf", "root-tz"),
  folder("root-tech", "Технические исходные данные"),
];

const forHead = filterFilesTabEntriesForDepartmentHead(tree, headRole);
assert(
  forHead.every(
    (e) => !["root-mgr", "f-mgr", "root-tkp", "f-tkp"].includes(e.id),
  ),
  "head loses manager/tkp",
);
assert(
  forHead.some((e) => e.id === "root-tz") &&
    forHead.some((e) => e.id === "f-tz") &&
    forHead.some((e) => e.id === "root-tech"),
  "head keeps TZ/tech",
);

const forAdmin = filterFilesTabEntriesForDepartmentHead(tree, adminRole);
assert(forAdmin.length === tree.length, "admin sees all");

console.log("files-folder-visibility.test.ts: ok");
