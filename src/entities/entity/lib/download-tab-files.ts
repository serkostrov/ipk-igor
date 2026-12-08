import { zipSync } from "fflate";
import { downloadEntityFileBytes } from "../api/entity-files-api";
import {
  downloadEntityFileFromUrl,
  resolveEntityFileUrl,
} from "./file-preview";
import { listFilesUnderFolder } from "./upload-to-files-tab";
import type { EntityTabFileEntry } from "../model/types";

/** Safe single path segment for zip entries / download filenames. */
function sanitizeFileName(name: string): string {
  const trimmed = name.trim().replace(/[\\/:*?"<>|]+/g, "_");
  return trimmed || "file";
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

/** Download one Files-tab file without opening the viewer. */
export async function downloadEntityTabFile(
  entry: EntityTabFileEntry,
): Promise<void> {
  if (entry.kind !== "file") {
    throw new Error("Можно скачать только файл");
  }
  const href = await resolveEntityFileUrl(entry);
  downloadEntityFileFromUrl(href, entry.name);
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
  if (files.length === 0) {
    throw new Error(
      folder ? `В папке «${folder.name}» нет файлов` : "В папке нет файлов",
    );
  }

  const zipEntries: Record<string, Uint8Array> = {};
  const usedPaths = new Set<string>();
  for (const item of files) {
    let path = item.relativePath.split("/").map(sanitizeFileName).join("/");
    if (!path) path = sanitizeFileName(item.entry.name);
    if (usedPaths.has(path)) {
      const dot = path.lastIndexOf(".");
      const stem = dot > 0 ? path.slice(0, dot) : path;
      const ext = dot > 0 ? path.slice(dot) : "";
      let index = 2;
      while (usedPaths.has(`${stem} ${index}${ext}`)) index += 1;
      path = `${stem} ${index}${ext}`;
    }
    usedPaths.add(path);
    zipEntries[path] = await fetchEntryBytes(item.entry);
  }

  const zipped = zipSync(zipEntries, { level: 1 });
  const blob = new Blob([zipped], { type: "application/zip" });
  const objectUrl = URL.createObjectURL(blob);
  const base = sanitizeFileName(folderName?.trim() || folder?.name || "folder");
  downloadEntityFileFromUrl(objectUrl, `${base}.zip`);
  // Defer revoke so the browser can start the download from the object URL.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
