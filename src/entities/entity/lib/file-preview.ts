import { downloadBytesAsFile } from "@/shared/lib/download-file";
import {
  downloadEntityFileBytes,
  getEntityFileDownloadUrl,
} from "../api/entity-files-api";

/** Minimal file shape the in-app viewer can open. */
export type EntityFileViewerItem = {
  id: string;
  name: string;
  mimeType?: string;
  size?: number;
  storagePath?: string;
  dataUrl?: string;
  /**
   * Custom URL resolver for non-entity buckets (mail / messenger / feed).
   * Preferred over `storagePath` when set.
   */
  resolveUrl?: () => Promise<string>;
};

export type EntityFilePreviewKind =
  "image" | "pdf" | "video" | "audio" | "text" | "office" | "unknown";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|heif)$/i;
const PDF_EXT = /\.pdf$/i;
const VIDEO_EXT = /\.(mp4|webm|ogg|mov|m4v)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|aac|flac)$/i;
const OFFICE_EXT = /\.docx?$/i;
const TEXT_EXT =
  /\.(txt|md|csv|json|xml|log|tsv|yml|yaml|ini|env|ts|tsx|js|jsx|css|html|svg)$/i;

const OFFICE_MIME = new Set([
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

/** Soft cap for in-viewer text fetch (bytes). */
export const ENTITY_FILE_TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

export function getEntityFilePreviewKind(file: {
  name: string;
  mimeType?: string;
}): EntityFilePreviewKind {
  const mime = file.mimeType?.trim().toLowerCase() ?? "";
  const name = file.name.trim();

  if (mime.startsWith("image/") || IMAGE_EXT.test(name)) return "image";
  if (
    mime === "application/pdf" ||
    mime.includes("pdf") ||
    PDF_EXT.test(name)
  ) {
    return "pdf";
  }
  if (mime.startsWith("video/") || VIDEO_EXT.test(name)) return "video";
  if (mime.startsWith("audio/") || AUDIO_EXT.test(name)) return "audio";
  if (OFFICE_MIME.has(mime) || OFFICE_EXT.test(name)) return "office";
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    TEXT_EXT.test(name)
  ) {
    return "text";
  }
  return "unknown";
}

/** Microsoft Office Online embed URL for a publicly reachable file URL. */
export function buildOfficeOnlineEmbedUrl(fileUrl: string): string {
  return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(fileUrl)}`;
}

export function isEntityFilePreviewable(file: {
  name: string;
  mimeType?: string;
}): boolean {
  return getEntityFilePreviewKind(file) !== "unknown";
}

/** Resolve a temporary URL for display / download (signed or data URL). */
export async function resolveEntityFileUrl(
  file: {
    storagePath?: string;
    dataUrl?: string;
    resolveUrl?: () => Promise<string>;
  },
  options?: { downloadAs?: string },
): Promise<string> {
  if (typeof file.resolveUrl === "function") {
    const resolved = await file.resolveUrl();
    const url = resolved.trim();
    if (!url) throw new Error("Файл недоступен");
    return url;
  }
  if (file.dataUrl?.trim()) return file.dataUrl.trim();
  const path = file.storagePath?.trim();
  if (!path) throw new Error("Файл недоступен");
  return getEntityFileDownloadUrl(path, {
    downloadAs: options?.downloadAs,
  });
}

/**
 * Trigger download from a same-origin URL (`blob:` / `data:`).
 * Cross-origin signed URLs ignore `download` — use {@link downloadEntityStoredFile}.
 */
export function downloadEntityFileFromUrl(url: string, fileName: string) {
  const name = fileName.trim() || "file";
  if (url.startsWith("blob:") || url.startsWith("data:")) {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  // Legacy / unexpected remote URL — open without relying on `download`.
  window.open(url, "_blank", "noopener,noreferrer");
}

/**
 * Download a stored entity file under its original display name.
 * Reads bytes via the Storage API and saves through a `blob:` URL so Cyrillic
 * (and other non-ASCII) names are preserved. Do not use for in-app preview.
 */
export async function downloadEntityStoredFile(file: {
  name: string;
  storagePath?: string;
  dataUrl?: string;
  mimeType?: string;
  resolveUrl?: () => Promise<string>;
}): Promise<void> {
  const fileName = file.name.trim() || "file";
  if (typeof file.resolveUrl === "function") {
    const url = await resolveEntityFileUrl(file);
    const response = await fetch(url);
    if (!response.ok) throw new Error("Не удалось скачать файл");
    const bytes = new Uint8Array(await response.arrayBuffer());
    downloadBytesAsFile(
      bytes,
      fileName,
      file.mimeType?.trim() ||
        response.headers.get("content-type") ||
        "application/octet-stream",
    );
    return;
  }

  const dataUrl = file.dataUrl?.trim();
  if (dataUrl) {
    downloadEntityFileFromUrl(dataUrl, fileName);
    return;
  }

  const path = file.storagePath?.trim();
  if (!path) throw new Error("Файл недоступен");

  const bytes = await downloadEntityFileBytes(path);
  downloadBytesAsFile(
    bytes,
    fileName,
    file.mimeType?.trim() || "application/octet-stream",
  );
}
