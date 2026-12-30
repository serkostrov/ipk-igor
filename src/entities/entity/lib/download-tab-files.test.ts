/**
 * Zip path planning for Files-tab archive download.
 * Run: npx --yes vite-node src/entities/entity/lib/download-tab-files.test.ts
 */
import {
  planEntityTabZipPaths,
  sanitizeEntityTabFileName,
} from "./download-tab-files";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(
  sanitizeEntityTabFileName(' ТЗ: "ПИРы"/к.512.pdf ') === "ТЗ_ _ПИРы_к.512.pdf",
  "unsafe filename characters become underscores",
);
assert(sanitizeEntityTabFileName("   ") === "file", "blank names fall back");

const nested = planEntityTabZipPaths([
  { relativePath: "Менеджер/Письмо.pdf" },
  { relativePath: "Технические исходные данные/spec.pdf" },
  { relativePath: "readme.txt" },
]);
assert(
  nested.join("|") ===
    "Менеджер/Письмо.pdf|Технические исходные данные/spec.pdf|readme.txt",
  "nested folders stay in the archive",
);

const duplicates = planEntityTabZipPaths([
  { relativePath: "ТЗ/file.pdf" },
  { relativePath: "ТЗ/file.pdf" },
  { relativePath: "ТЗ/file.pdf" },
]);
assert(
  duplicates.join("|") === "ТЗ/file.pdf|ТЗ/file 2.pdf|ТЗ/file 3.pdf",
  "duplicate names in the same folder get a numeric suffix",
);

console.log("download-tab-files.test.ts: ok");
