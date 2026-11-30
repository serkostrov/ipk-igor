/**
 * List / upload TKP files bound to a price revision (`priceHistoryId`).
 * Reuses the entity files tab + «ТКП» folder (same target as submit-for-approval).
 */

import {
  getEntityRecordById,
  DEFAULT_ENTITY_FOLDER_COLOR,
  deleteEntityFileObject,
  getEntityConfig,
  getEntityTabFilesValueKey,
  normalizeListColor,
  parseEntityTabFileEntries,
  serializeEntityTabFileEntries,
  updateEntityRecord,
  uploadEntityFile,
  type Entity,
  type EntityRecord,
  type EntityTab,
  type EntityTabFileEntry,
} from "@/entities/entity";
import {
  BIND_PRICE_REVISION_KEY,
  isTkpDocumentsFolder,
  PENDING_NEW_PRICE_KEY,
  resolveTkpFolderAncestorId,
} from "./tkp-file-bind";
import {
  findPreferredTkpFilesTab,
  listNativeFilesTabs,
  resolveTkpDocumentFilesTarget,
} from "./resolve-tkp-files-target";
import { findOpenCommercialFormTask } from "./find-open-commercial-form-task";
import {
  resolveTkpApproveGipStatusOptionId,
  TKP_APPROVAL_REVISION_KEY,
  TKP_APPROVAL_SUBMITTED_AT_KEY,
} from "./tkp-approval";
import { buildTkpApprovalResubmitPatch } from "./tkp-approval-progress";

export function uniqueTkpFileName(
  base: string,
  existing: readonly string[],
): string {
  const names = new Set(existing.map((name) => name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let index = 2;
  while (names.has(`${stem} ${index}${ext}`.toLowerCase())) index += 1;
  return `${stem} ${index}${ext}`;
}

export function ensureTkpDocumentsFolder(entries: EntityTabFileEntry[]): {
  entries: EntityTabFileEntry[];
  folderId: string;
} {
  const existing = entries.find(
    (entry) => entry.kind === "folder" && isTkpDocumentsFolder(entry),
  );
  if (existing) {
    return { entries, folderId: existing.id };
  }

  const folder: EntityTabFileEntry = {
    id: crypto.randomUUID(),
    name: "ТКП",
    kind: "folder",
    parentId: null,
    createdAt: new Date().toISOString(),
    color: normalizeListColor(DEFAULT_ENTITY_FOLDER_COLOR),
  };
  return { entries: [...entries, folder], folderId: folder.id };
}

/** Preferred native «Файлы» tab — does not create one. */
export function findTkpFilesTab(entity: Entity): EntityTab | null {
  return findPreferredTkpFilesTab(entity);
}

/**
 * Entries for revision-file UI: prefer «Файлы», but also include other native
 * files tabs (e.g. legacy «Документы ТКП») so older uploads stay visible.
 */
export function readTkpDocumentFileEntries(input: {
  entity: Entity;
  record: EntityRecord;
}): EntityTabFileEntry[] {
  const preferred = findPreferredTkpFilesTab(input.entity);
  const tabs = listNativeFilesTabs(input.entity);
  if (tabs.length === 0) return [];

  const ordered = preferred
    ? [preferred, ...tabs.filter((tab) => tab.id !== preferred.id)]
    : tabs;

  const byId = new Map<string, EntityTabFileEntry>();
  for (const tab of ordered) {
    const valueKey = getEntityTabFilesValueKey(tab.id);
    for (const entry of parseEntityTabFileEntries(
      input.record.values[valueKey],
    )) {
      if (!byId.has(entry.id)) byId.set(entry.id, entry);
    }
  }
  return [...byId.values()];
}

function isBoundToRevisionUnderTkpFolder(
  entries: readonly EntityTabFileEntry[],
  entry: EntityTabFileEntry,
  revisionId: string,
): boolean {
  if (entry.kind !== "file") return false;
  if (entry.priceHistoryId !== revisionId) return false;
  const hasTkpFolder = entries.some(
    (item) => item.kind === "folder" && isTkpDocumentsFolder(item),
  );
  if (!hasTkpFolder) return true;
  return resolveTkpFolderAncestorId(entries, entry.parentId) != null;
}

/** Files bound to a specific price revision (under «ТКП» when that folder exists). */
export function listTkpRevisionFiles(
  entries: readonly EntityTabFileEntry[],
  revisionId: string,
): EntityTabFileEntry[] {
  return entries.filter((entry) =>
    isBoundToRevisionUnderTkpFolder(entries, entry, revisionId),
  );
}

/** Count of bound files per `tkp_price_revisions.id`. */
export function countTkpRevisionFilesById(
  entries: readonly EntityTabFileEntry[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const hasTkpFolder = entries.some(
    (item) => item.kind === "folder" && isTkpDocumentsFolder(item),
  );

  for (const entry of entries) {
    if (entry.kind !== "file") continue;
    const revisionId = entry.priceHistoryId?.trim();
    if (!revisionId) continue;
    if (
      hasTkpFolder &&
      resolveTkpFolderAncestorId(entries, entry.parentId) == null
    ) {
      continue;
    }
    counts.set(revisionId, (counts.get(revisionId) ?? 0) + 1);
  }
  return counts;
}

export type UploadTkpRevisionFilesResult = {
  uploadedCount: number;
  filesTabName: string;
  createdFilesTab: boolean;
  approvalStarted?: boolean;
};

export async function uploadTkpRevisionFiles(input: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  revisionId: string;
  files: readonly File[];
}): Promise<UploadTkpRevisionFilesResult> {
  if (input.files.length === 0) {
    return {
      uploadedCount: 0,
      filesTabName: "Файлы",
      createdFilesTab: false,
      approvalStarted: false,
    };
  }

  const target = await resolveTkpDocumentFilesTarget({
    entity: input.entity,
    record: input.record,
    entities: input.entities,
  });

  const valueKey = getEntityTabFilesValueKey(target.tab.id);
  // Always read the live store row — task UI may pass a form overlay whose
  // values still include the process stage and would trip AUTOMATION_BLOCKED
  // if spread into updateEntityRecord as a full snapshot.
  const liveValues =
    (
      await getEntityRecordById(
        getEntityConfig().entities.find((item) => item.id === target.entity.id),
        target.record.id,
      )
    )?.values ?? target.record.values;

  let entries = parseEntityTabFileEntries(liveValues[valueKey]);
  const ensured = ensureTkpDocumentsFolder(entries);
  entries = ensured.entries;
  const folderId = ensured.folderId;

  const siblingNames = entries
    .filter((entry) => entry.parentId === folderId && entry.kind === "file")
    .map((entry) => entry.name);

  for (const file of input.files) {
    const entryId = crypto.randomUUID();
    const fileName = uniqueTkpFileName(file.name || "Файл", siblingNames);
    siblingNames.push(fileName);

    const uploaded = await uploadEntityFile({
      entityId: target.entity.id,
      recordId: target.record.id,
      tabId: target.tab.id,
      entryId,
      file,
    });

    entries = [
      ...entries,
      {
        id: entryId,
        name: fileName,
        kind: "file",
        parentId: folderId,
        createdAt: new Date().toISOString(),
        mimeType: file.type || undefined,
        size: file.size,
        storagePath: uploaded.storagePath,
        dataUrl: uploaded.dataUrl,
        priceHistoryId: input.revisionId,
      },
    ];
  }

  const wasNewPriceVersion =
    liveValues[PENDING_NEW_PRICE_KEY] === "1" ||
    Boolean((liveValues[BIND_PRICE_REVISION_KEY] ?? "").trim());

  // Patch only files + bind keys (same pattern as task files-tab upload).
  // Never spread a full form overlay — that rewrites stage → AUTOMATION_BLOCKED.
  const patch: Record<string, string> = {
    [valueKey]: serializeEntityTabFileEntries(entries),
    [PENDING_NEW_PRICE_KEY]: "",
    [BIND_PRICE_REVISION_KEY]: "",
  };

  let approvalStarted = false;

  // After new price version + file: kick approval only when there is no open
  // «Сформировать ТКП». Soft keys alone would lock the price UI while the
  // form task is still open/returned — do not set them until Status moves.
  if (wasNewPriceVersion && input.files.length > 0) {
    const openFormTask = await findOpenCommercialFormTask(
      target.entity.id,
      target.record.id,
    );
    if (!openFormTask) {
      patch[TKP_APPROVAL_REVISION_KEY] = input.revisionId;
      patch[TKP_APPROVAL_SUBMITTED_AT_KEY] = new Date().toISOString();
      Object.assign(
        patch,
        buildTkpApprovalResubmitPatch({
          values: liveValues,
          revisionId: input.revisionId,
        }),
      );
      const approve = resolveTkpApproveGipStatusOptionId(
        target.entity,
        input.entities,
      );
      if (approve) {
        patch[approve.fieldId] = approve.optionId;
        approvalStarted = true;
      }
    }
  }

  await updateEntityRecord(target.entity.id, target.record.id, patch);

  return {
    uploadedCount: input.files.length,
    filesTabName: target.tab.name.trim() || "Файлы",
    createdFilesTab: target.createdTab,
    approvalStarted,
  };
}

async function readLiveTkpFilesEntries(input: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
}): Promise<{
  entity: Entity;
  recordId: string;
  valueKey: string;
  entries: EntityTabFileEntry[];
}> {
  const target = await resolveTkpDocumentFilesTarget({
    entity: input.entity,
    record: input.record,
    entities: input.entities,
  });
  const valueKey = getEntityTabFilesValueKey(target.tab.id);
  const liveValues =
    (
      await getEntityRecordById(
        getEntityConfig().entities.find((item) => item.id === target.entity.id),
        target.record.id,
      )
    )?.values ?? target.record.values;
  return {
    entity: target.entity,
    recordId: target.record.id,
    valueKey,
    entries: parseEntityTabFileEntries(liveValues[valueKey]),
  };
}

/** Remove one file bound to a revision (storage + tab entry). */
export async function deleteTkpRevisionFile(input: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  revisionId: string;
  entryId: string;
}): Promise<void> {
  const live = await readLiveTkpFilesEntries(input);
  const entry = live.entries.find((item) => item.id === input.entryId);
  if (!entry || entry.kind !== "file") {
    throw new Error("Файл не найден");
  }
  if (entry.priceHistoryId !== input.revisionId) {
    throw new Error("Файл не принадлежит этой ревизии");
  }
  if (entry.storagePath) {
    await deleteEntityFileObject(entry.storagePath);
  }
  const next = live.entries.filter((item) => item.id !== entry.id);
  await updateEntityRecord(live.entity.id, live.recordId, {
    [live.valueKey]: serializeEntityTabFileEntries(next),
  });
}

/**
 * Replace one revision file: delete the old object, upload a new one with the
 * same priceHistoryId (keeps folder / bind semantics).
 */
export async function replaceTkpRevisionFile(input: {
  entity: Entity;
  record: EntityRecord;
  entities: readonly Entity[];
  revisionId: string;
  entryId: string;
  file: File;
}): Promise<void> {
  await deleteTkpRevisionFile({
    entity: input.entity,
    record: input.record,
    entities: input.entities,
    revisionId: input.revisionId,
    entryId: input.entryId,
  });
  await uploadTkpRevisionFiles({
    entity: input.entity,
    record: input.record,
    entities: input.entities,
    revisionId: input.revisionId,
    files: [input.file],
  });
}
