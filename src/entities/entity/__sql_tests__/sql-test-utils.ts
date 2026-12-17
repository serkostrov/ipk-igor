import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");
const SQL_TESTS_DIR = path.join(
  ROOT,
  "src",
  "entities",
  "entity",
  "__sql_tests__",
);

/** Read a SQL migration file from `supabase/migrations/`. */
export function loadMigration(fileName: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, fileName), "utf8");
}

/** Read the minimal PGlite schema stub matching core tables and `auth.uid()`. */
export function loadSchemaStub(): string {
  return readFileSync(path.join(SQL_TESTS_DIR, "schema-stub.sql"), "utf8");
}

/**
 * Boot an in-memory PGlite instance with `schema-stub.sql` applied,
 * followed by any requested migration filenames from `supabase/migrations/`.
 */
export async function newPgLite(
  migrations: readonly string[] = [],
): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(loadSchemaStub());
  for (const fileName of migrations) {
    await db.exec(loadMigration(fileName));
  }
  return db;
}

/** Set or clear the `test.auth_uid` session GUC used by `auth.uid()`. */
export async function setTestAuthUid(
  db: PGlite,
  uid: string | null,
): Promise<void> {
  await db.query("SELECT set_config('test.auth_uid', $1, false)", [uid ?? ""]);
}

/**
 * Execute a SQL query returning a single JSON/scalar value in the first column
 * of the first row. Returns `null` when no rows are returned.
 */
export async function runJson<T = unknown>(
  db: PGlite,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  const result = await db.query<Record<string, unknown>>(sql, params);
  const row = result.rows[0];
  if (!row) return null as T;
  const firstKey = Object.keys(row)[0];
  return (firstKey !== undefined ? row[firstKey] : null) as T;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = canonicalize(item);
    }
    return out;
  }
  return value;
}

/** Assert canonical JSON equality with a readable error message. */
export function assertJsonEqual(
  actual: unknown,
  expected: unknown,
  message?: string,
): void {
  const left = JSON.stringify(canonicalize(actual));
  const right = JSON.stringify(canonicalize(expected));
  if (left !== right) {
    throw new Error(
      message
        ? `${message}:\n  actual:   ${left}\n  expected: ${right}`
        : `JSON mismatch:\n  actual:   ${left}\n  expected: ${right}`,
    );
  }
}

/** Load a TS fixture module from `__sql_tests__/fixtures/<name>.ts`. */
export async function loadFixture<T = unknown>(name: string): Promise<T> {
  const cleanName = name.endsWith(".ts") ? name : `${name}.ts`;
  const fileUrl = pathToFileURL(
    path.join(SQL_TESTS_DIR, "fixtures", cleanName),
  ).href;
  const mod = (await import(fileUrl)) as { default?: T };
  return (mod.default ?? (mod as unknown)) as T;
}
