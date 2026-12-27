const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_FILES_PER_POST = 10;

const ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "csv",
  "rtf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4",
  "m4v",
  "mov",
  "avi",
  "mkv",
  "webm",
  "mpg",
  "mpeg",
  "mpe",
  "3gp",
  "3g2",
  "ogv",
  "wmv",
  "flv",
]);

const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  mpe: "video/mpeg",
  "3gp": "video/3gpp",
  "3g2": "video/3gpp2",
  ogv: "video/ogg",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
};

const BLOCKED_EXTENSIONS = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "msi",
  "scr",
  "js",
  "vbs",
  "ps1",
  "sh",
  "dmg",
  "apk",
]);

export function getFeedFileExtension(fileName: string): string {
  const parts = fileName.trim().split(".");
  if (parts.length < 2) return "";
  return (parts.at(-1) ?? "").toLowerCase();
}

export function formatFeedFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function isFeedVideoExtension(extension: string): boolean {
  return VIDEO_EXTENSIONS.has(extension.trim().toLowerCase());
}

export function feedFileMaxBytes(extension: string): number {
  return isFeedVideoExtension(extension) ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
}

export function assertFeedFileAllowed(file: File): void {
  const extension = getFeedFileExtension(file.name);
  if (BLOCKED_EXTENSIONS.has(extension)) {
    throw new Error("Данный тип файла запрещен для загрузки");
  }
  if (
    extension &&
    !ALLOWED_EXTENSIONS.has(extension) &&
    !VIDEO_EXTENSIONS.has(extension)
  ) {
    throw new Error("Данный тип файла запрещен для загрузки");
  }
  const maxBytes = feedFileMaxBytes(extension);
  if (file.size > maxBytes) {
    throw new Error(
      isFeedVideoExtension(extension)
        ? "Видео превышает допустимый размер (100 МБ)"
        : "Файл превышает допустимый размер (25 МБ)",
    );
  }
}

export function assertFeedFilesCount(
  currentCount: number,
  adding: number,
): void {
  if (currentCount + adding > MAX_FILES_PER_POST) {
    throw new Error(`Не более ${MAX_FILES_PER_POST} вложений на публикацию`);
  }
}

export function isFeedImageAttachment(
  mimeType: string,
  extension: string,
): boolean {
  if (mimeType.startsWith("image/")) return true;
  return ["png", "jpg", "jpeg", "gif", "webp"].includes(
    extension.toLowerCase(),
  );
}

export function isFeedVideoAttachment(
  mimeType: string,
  extension: string,
): boolean {
  if (isFeedImageAttachment(mimeType, extension)) return false;
  if (mimeType.trim().toLowerCase().startsWith("video/")) return true;
  return isFeedVideoExtension(extension);
}

/** Browser file input hint: documents, images and common video containers. */
export const FEED_FILE_ACCEPT = [...ALLOWED_EXTENSIONS, ...VIDEO_EXTENSIONS]
  .map((extension) => `.${extension}`)
  .concat(["image/*", "video/*"])
  .join(",");

export function resolveFeedUploadContentType(file: File): string {
  const mime = file.type.trim();
  if (mime && mime !== "application/octet-stream") return mime;
  const extension = getFeedFileExtension(file.name);
  return VIDEO_MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

export const FEED_MAX_FILE_BYTES = MAX_FILE_BYTES;
export const FEED_MAX_VIDEO_BYTES = MAX_VIDEO_BYTES;
export const FEED_MAX_FILES_PER_POST = MAX_FILES_PER_POST;
