/**
 * Department heads must not see commercial folders «Менеджер» / «ТКП»
 * on lead and TKP files tabs (card, mirror, and later automation tasks).
 */

import type { Role } from "@/entities/access";
import type { EntityTabFileEntry } from "@/entities/entity";
import { isTkpDocumentsFolder } from "./tkp-file-bind";
import { isTkpDepartmentHeadRole } from "../model/visibility";

function normalizeFolderName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** Root folder named exactly «Менеджер» (commercial manager docs). */
export function isManagerDocumentsFolder(entry: EntityTabFileEntry): boolean {
  if (entry.kind !== "folder") return false;
  return normalizeFolderName(entry.name) === "менеджер";
}

/** Folders рукО must not see on lead / TKP files tabs. */
export function isDepartmentHeadHiddenFilesFolder(
  entry: EntityTabFileEntry,
): boolean {
  return isManagerDocumentsFolder(entry) || isTkpDocumentsFolder(entry);
}

/**
 * Strip «Менеджер» / «ТКП» folders (and descendants) for department heads.
 * Other roles get the entries unchanged. Admin never matches as head.
 */
export function filterFilesTabEntriesForDepartmentHead(
  entries: readonly EntityTabFileEntry[],
  role: Role | null | undefined,
): EntityTabFileEntry[] {
  if (!isTkpDepartmentHeadRole(role)) return [...entries];
  if (entries.length === 0) return [];

  const hiddenRoots = entries.filter(isDepartmentHeadHiddenFilesFolder);
  if (hiddenRoots.length === 0) return [...entries];

  const hidden = new Set(hiddenRoots.map((folder) => folder.id));
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of entries) {
      if (
        entry.parentId &&
        hidden.has(entry.parentId) &&
        !hidden.has(entry.id)
      ) {
        hidden.add(entry.id);
        grew = true;
      }
    }
  }
  return entries.filter((entry) => !hidden.has(entry.id));
}
