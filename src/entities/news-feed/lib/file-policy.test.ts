/**
 * Feed attachment policy: documents stay at 25 MB, video containers are allowed
 * up to 100 MB.
 * Run: npx --yes vite-node src/entities/news-feed/lib/file-policy.test.ts
 */
import {
  assertFeedFileAllowed,
  feedFileMaxBytes,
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

assert(feedFileMaxBytes("pdf") === 25 * 1024 * 1024, "document limit");
assert(feedFileMaxBytes("webm") === 100 * 1024 * 1024, "video limit");

assertFeedFileAllowed(file("clip.mp4", 1024, "video/mp4"));
assertFeedFileAllowed(file("clip.AVI", 1024));

let blocked = false;
try {
  assertFeedFileAllowed(file("clip.mp4", 100 * 1024 * 1024 + 1, "video/mp4"));
} catch (error) {
  blocked = error instanceof Error && error.message.includes("100 МБ");
}
assert(blocked, "oversized video");

blocked = false;
try {
  assertFeedFileAllowed(
    file("notes.pdf", 25 * 1024 * 1024 + 1, "application/pdf"),
  );
} catch (error) {
  blocked = error instanceof Error && error.message.includes("25 МБ");
}
assert(blocked, "oversized document");

blocked = false;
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

console.log("file-policy.test.ts ok");
