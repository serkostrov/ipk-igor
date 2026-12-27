#!/usr/bin/env node
/**
 * Safe Supabase migration runner and status checker over `/pg/query`.
 *
 * Uses local credential files ignored by Git:
 *   - scripts/prod-sync/out/test.env  (--env test)
 *   - scripts/prod-sync/out/prod.env  (--env prod)
 *
 * Commands:
 *   node scripts/apply-migration.mjs status --env test|prod
 *   node scripts/apply-migration.mjs apply <file-or-version> --env test|prod [--confirm-prod] [--force]
 *   node scripts/apply-migration.mjs mark-applied <file-or-version|--all> --env test|prod [--confirm-prod]
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");
const ENV_FILES = {
  test: path.join(ROOT, "scripts", "prod-sync", "out", "test.env"),
  prod: path.join(ROOT, "scripts", "prod-sync", "out", "prod.env"),
};

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const name = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags.set(name, next);
        i++;
      } else {
        flags.set(name, true);
      }
    } else {
      positional.push(token);
    }
  }
  return { command: positional[0] ?? "", target: positional[1] ?? "", flags };
}

function usage() {
  console.log(`Usage:
  node scripts/apply-migration.mjs status --env <test|prod>
  node scripts/apply-migration.mjs apply <file-or-version> --env <test|prod> [--confirm-prod] [--force]
  node scripts/apply-migration.mjs mark-applied <file-or-version|--all> --env <test|prod> [--confirm-prod]`);
}

function loadEnvFile(envName) {
  const filePath = ENV_FILES[envName];
  if (!filePath || !existsSync(filePath)) {
    throw new Error(`Env file not found for --env ${envName}: ${filePath}`);
  }
  const env = {};
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const eq = trimmed.indexOf("=");
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    env[key] = val;
  }
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL)?.replace(/\/$/, "");
  const serviceKey = env.SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      `Missing SUPABASE_URL/VITE_SUPABASE_URL or SERVICE_ROLE_KEY in ${path.relative(ROOT, filePath)}`,
    );
  }
  return { url, serviceKey };
}

async function pgQuery(creds, sql) {
  const res = await fetch(`${creds.url}/pg/query`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: creds.serviceKey,
      Authorization: `Bearer ${creds.serviceKey}`,
    },
    body: JSON.stringify({ query: sql }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return res.json();
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function listLocalMigrations() {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  const byVersion = new Map();
  const parsed = [];
  for (const file of files) {
    const match = /^(\d{14})_(.+)\.sql$/.exec(file);
    if (!match) {
      throw new Error(
        `Invalid migration filename (expected <14-digits>_<name>.sql): ${file}`,
      );
    }
    const version = match[1];
    const name = match[2];
    const bucket = byVersion.get(version) ?? [];
    bucket.push(file);
    byVersion.set(version, bucket);
    parsed.push({
      file,
      version,
      name,
      fullPath: path.join(MIGRATIONS_DIR, file),
    });
  }
  const duplicates = [...byVersion.entries()].filter(
    ([, list]) => list.length > 1,
  );
  return { migrations: parsed, duplicates };
}

async function hasMigrationsTable(creds) {
  const rows = await pgQuery(
    creds,
    `select to_regclass('supabase_migrations.schema_migrations') is not null as exists`,
  );
  return rows[0]?.exists === true;
}

async function ensureMigrationsTable(creds) {
  await pgQuery(
    creds,
    `create schema if not exists supabase_migrations;
     create table if not exists supabase_migrations.schema_migrations (
       version text primary key,
       statements text[],
       name text
     );`,
  );
}

async function readAppliedVersions(creds) {
  if (!(await hasMigrationsTable(creds))) return null;
  const rows = await pgQuery(
    creds,
    `select version, name from supabase_migrations.schema_migrations order by version`,
  );
  return new Map(rows.map((r) => [String(r.version), String(r.name ?? "")]));
}

async function recordMigration(creds, migration) {
  await pgQuery(
    creds,
    `insert into supabase_migrations.schema_migrations (version, name)
     values (${sqlLiteral(migration.version)}, ${sqlLiteral(migration.name)})
     on conflict (version) do update set name = excluded.name;`,
  );
}

function resolveTargetMigration(migrations, target) {
  if (!target) {
    throw new Error("Specify a migration file path or 14-digit version.");
  }
  const base = path.basename(target);
  const found = migrations.find(
    (m) =>
      m.file === base ||
      m.version === target ||
      m.fullPath === path.resolve(target),
  );
  if (!found) {
    throw new Error(`Migration not found in supabase/migrations/: ${target}`);
  }
  return found;
}

function requireProdConfirmation(envName, flags) {
  if (envName === "prod" && flags.get("confirm-prod") !== true) {
    throw new Error(
      "Refusing to mutate PROD without explicit --confirm-prod flag.",
    );
  }
}

async function main() {
  const { command, target, flags } = parseArgs(process.argv.slice(2));
  if (!command || flags.get("help") === true) {
    usage();
    return;
  }

  const envName = flags.get("env");
  if (envName !== "test" && envName !== "prod") {
    throw new Error(
      "Missing or invalid --env flag (must be 'test' or 'prod').",
    );
  }

  const { migrations, duplicates } = listLocalMigrations();
  if (duplicates.length > 0) {
    const details = duplicates
      .map(([v, list]) => `  ${v}: ${list.join(", ")}`)
      .join("\n");
    throw new Error(
      `Duplicate 14-digit migration prefixes detected:\n${details}`,
    );
  }

  const creds = loadEnvFile(envName);

  if (command === "status") {
    const applied = await readAppliedVersions(creds);
    if (!applied) {
      console.log(
        `[${envName.toUpperCase()}] supabase_migrations.schema_migrations table does not exist yet.`,
      );
      console.log(
        `Local migrations: ${migrations.length} files (0 duplicate prefixes).`,
      );
      return;
    }
    const pending = migrations.filter((m) => !applied.has(m.version));
    const localVersions = new Set(migrations.map((m) => m.version));
    const extraInDb = [...applied.entries()].filter(
      ([v]) => !localVersions.has(v),
    );
    console.log(
      `[${envName.toUpperCase()}] Local: ${migrations.length} | Recorded: ${applied.size} | Pending: ${pending.length} | Extra in DB: ${extraInDb.length}`,
    );
    if (pending.length > 0) {
      console.log("\nPending (not recorded in schema_migrations):");
      for (const m of pending) console.log(`  - ${m.file}`);
    }
    if (extraInDb.length > 0) {
      console.log("\nRecorded in DB but missing in supabase/migrations/:");
      for (const [v, name] of extraInDb) {
        console.log(`  - ${v}${name ? `_${name}` : ""}`);
      }
    }
    return;
  }

  if (command === "apply") {
    requireProdConfirmation(envName, flags);
    const migration = resolveTargetMigration(migrations, target);
    await ensureMigrationsTable(creds);
    const applied = (await readAppliedVersions(creds)) ?? new Map();
    if (applied.has(migration.version) && flags.get("force") !== true) {
      console.log(
        `[${envName.toUpperCase()}] Already applied: ${migration.file} (pass --force to re-run).`,
      );
      return;
    }
    const sql = readFileSync(migration.fullPath, "utf8");
    await pgQuery(creds, sql);
    await recordMigration(creds, migration);
    console.log(
      `[${envName.toUpperCase()}] Applied & recorded: ${migration.file}`,
    );
    return;
  }

  if (command === "mark-applied") {
    requireProdConfirmation(envName, flags);
    await ensureMigrationsTable(creds);
    if (flags.get("all") === true) {
      const valuesSql = migrations
        .map((m) => `(${sqlLiteral(m.version)}, ${sqlLiteral(m.name)})`)
        .join(",\n");
      await pgQuery(
        creds,
        `insert into supabase_migrations.schema_migrations (version, name)
         values ${valuesSql}
         on conflict (version) do nothing;`,
      );
      console.log(
        `[${envName.toUpperCase()}] Marked ${migrations.length} migrations as applied (no SQL executed).`,
      );
      return;
    }
    const migration = resolveTargetMigration(migrations, target);
    await recordMigration(creds, migration);
    console.log(
      `[${envName.toUpperCase()}] Marked as applied (no SQL executed): ${migration.file}`,
    );
    return;
  }

  usage();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error("ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
