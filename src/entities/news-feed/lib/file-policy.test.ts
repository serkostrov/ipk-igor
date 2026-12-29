/**
 * Feed attachment policy: allowed types and blocked extensions.
 * Run: npx --yes vite-node src/entities/news-feed/lib/file-policy.test.ts
 */
import {
  assertFeedFileAllowed,
  formatFeedFileSize,
  isFeedVideoAttachment,
  resolveFeedUploadContentType,
} from "./file-policy";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function file(name: string, size: number, type = ""): File {
  const value = new File([], name, { type });
  Object.defineProperty(value, "size", { value: size });
  return value;
}

assert(isFeedVideoAttachment("video/mp4", "mp4"), "mp4 mime");
assert(isFeedVideoAttachment("", "MKV"), "mkv extension");
assert(isFeedVideoAttachment("video/quicktime", "mov"), "mov");
assert(!isFeedVideoAttachment("image/png", "png"), "image is not video");
assert(!isFeedVideoAttachment("application/pdf", "pdf"), "pdf is not video");

assertFeedFileAllowed(file("clip.mp4", 1024, "video/mp4"));
assertFeedFileAllowed(file("clip.AVI", 1024));
assertFeedFileAllowed(file("clip.mp4", 500 * 1024 * 1024, "video/mp4"));
assertFeedFileAllowed(file("notes.pdf", 80 * 1024 * 1024, "application/pdf"));

let blocked = false;
try {
  assertFeedFileAllowed(file("script.exe", 16));
} catch {
  blocked = true;
}
assert(blocked, "blocked extension");

assert(
  resolveFeedUploadContentType(file("clip.mkv", 8)) === "video/x-matroska",
  "mkv content type",
);
assert(
  resolveFeedUploadContentType(file("clip.mp4", 8, "video/mp4")) ===
    "video/mp4",
  "keeps browser mime",
);

assert(formatFeedFileSize(2765.1 * 1024 * 1024) === "2.7 ГБ", "gigabyte size");

console.log("file-policy.test.ts ok");
