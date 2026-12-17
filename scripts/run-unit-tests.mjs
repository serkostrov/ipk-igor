import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "src");
const CONCURRENCY = 6;

async function collectTests(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".test.ts")) continue;
    if (entry.name.endsWith(".sql.test.ts")) continue;
    const parent = entry.parentPath ?? entry.path ?? dir;
    files.push(path.relative(ROOT, path.join(parent, entry.name)));
  }
  return files.sort();
}

function runTestFile(relFile) {
  return new Promise((resolve) => {
    const child = spawn("npx", ["--yes", "vite-node", relFile], {
      cwd: ROOT,
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("close", (code) => {
      resolve({ file: relFile, ok: code === 0, code: code ?? 1, output });
    });
  });
}

async function main() {
  const files = await collectTests(SRC_DIR);
  if (files.length === 0) {
    console.log("No unit tests found.");
    return;
  }

  let nextIndex = 0;
  let passed = 0;
  const failures = [];

  async function worker() {
    while (nextIndex < files.length) {
      const file = files[nextIndex++];
      const result = await runTestFile(file);
      const display = file.replaceAll("\\", "/");
      if (result.ok) {
        passed++;
        console.log(`PASS ${display}`);
      } else {
        failures.push(result);
        console.error(`FAIL ${display} (exit ${result.code})`);
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(CONCURRENCY, files.length) },
    () => worker(),
  );
  await Promise.all(workers);

  if (failures.length > 0) {
    console.error("\n--- Failure details ---");
    for (const f of failures) {
      console.error(`\n[${f.file.replaceAll("\\", "/")}]\n${f.output.trim()}`);
    }
    console.error(`\nUnit tests: ${passed}/${files.length} passed.`);
    process.exit(1);
  }

  console.log(`\nUnit tests: ${passed}/${files.length} passed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
