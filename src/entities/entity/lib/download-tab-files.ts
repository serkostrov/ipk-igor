import { zipSync } from "fflate";
import { downloadBlobAsFile } from "@/shared/lib/download-file";
import { downloadEntityFileBytes } from "../api/entity-files-api";
import { downloadEntityStoredFile } from "./file-preview";
import {
  listFilesUnderFolder,
  type UploadTargetFileItem,
} from "./upload-to-files-tab";
import type { EntityTabFileEntry } from "../model/types";

/** Safe single path segment for zip entries / download filenames. */
export function sanitizeEntityTabFileName(name: string): string {
  const trimmed = name.trim().replace(/[\\/:*?"<>|]+/g, "_");
  return trimmed || "file";
}

/** Unique zip paths: keep folders, suffix duplicates as `name 2.ext`. */
export function planEntityTabZipPaths(
  files: readonly { relativePath: string; name?: string }[],
): string[] {
  const usedPaths = new Set<string>();
  return files.map((item) => {
    let path = item.relativePath
      .split("/")
      .map(sanitizeEntityTabFileName)
      .join("/");
    if (!path) path = sanitizeEntityTabFileName(item.name ?? "file");
    if (usedPaths.has(path)) {
      const slash = path.lastIndexOf("/");
      const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
      const base = slash >= 0 ? path.slice(slash + 1) : path;
      const dot = base.lastIndexOf(".");
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : "";
      let index = 2;
      while (usedPaths.has(`${dir}${stem} ${index}${ext}`)) index += 1;
      path = `${dir}${stem} ${index}${ext}`;
    }
    usedPaths.add(path);
    return path;
  });
}

function decodeDataUrl(href: string, fileName: string): Uint8Array {
  const comma = href.indexOf(",");
  if (comma < 0) throw new Error(`Файл «${fileName}» недоступен`);
  const meta = href.slice(0, comma);
  const payload = href.slice(comma + 1);
  if (meta.includes(";base64")) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

async function fetchEntryBytes(entry: EntityTabFileEntry): Promise<Uint8Array> {
  const dataUrl = entry.dataUrl?.trim();
  if (dataUrl) return decodeDataUrl(dataUrl, entry.name);

  const storagePath = entry.storagePath?.trim();
  if (storagePath) {
    try {
      return await downloadEntityFileBytes(storagePath);
    } catch (error: unknown) {
      const detail =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : "ошибка хранилища";
      throw new Error(`Не удалось скачать «${entry.name}»: ${detail}`, {
        cause: error,
      });
    }
  }

  throw new Error(`Файл «${entry.name}» недоступен`);
}

async function zipFilesAndDownload(
  files: readonly UploadTargetFileItem[],
  archiveName: string,
  emptyMessage: string,
): Promise<void> {
  if (files.length === 0) {
    throw new Error(emptyMessage);
  }

  const paths = planEntityTabZipPaths(
    files.map((item) => ({
      relativePath: item.relativePath,
      name: item.entry.name,
    })),
  );
  const zipEntries: Record<string, Uint8Array> = {};
  for (let index = 0; index < files.length; index += 1) {
    const item = files[index];
    const path = paths[index];
    if (!item || !path) continue;
    zipEntries[path] = await fetchEntryBytes(item.entry);
  }

  const zipped = zipSync(zipEntries, { level: 1 });
  const blob = new Blob([zipped], { type: "application/zip" });
  downloadBlobAsFile(blob, `${sanitizeEntityTabFileName(archiveName)}.zip`);
}

/** Download one Files-tab file without opening the viewer. */
export async function downloadEntityTabFile(
  entry: EntityTabFileEntry,
): Promise<void> {
  if (entry.kind !== "file") {
    throw new Error("Можно скачать только файл");
  }
  await downloadEntityStoredFile(entry);
}

/**
 * Zip every file under a Files-tab folder (nested structure preserved) and
 * trigger a browser download. Empty folders throw.
 */
export async function downloadEntityTabFolder(
  entries: readonly EntityTabFileEntry[],
  folderId: string,
  folderName?: string,
): Promise<void> {
  const folder = entries.find(
    (entry) => entry.id === folderId && entry.kind === "folder",
  );
  const files = listFilesUnderFolder([...entries], folderId);
  await zipFilesAndDownload(
    files,
    folderName?.trim() || folder?.name || "folder",
    folder ? `В папке «${folder.name}» нет файлов` : "В папке нет файлов",
  );
}

/**
 * Zip every file in the given Files-tab entries (folder tree preserved)
 * and trigger a browser download.
 */
export async function downloadEntityTabFiles(
  entries: readonly EntityTabFileEntry[],
  archiveName = "Файлы",
): Promise<void> {
  const files = listFilesUnderFolder([...entries], null);
  await zipFilesAndDownload(files, archiveName, "Нет файлов для скачивания");
}
