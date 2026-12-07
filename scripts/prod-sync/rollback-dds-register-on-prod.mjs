/**
 * Roll back the DDS register RPC cutover on PROD only.
 *
 * Keeps entity_records intact. Drops register-specific tables/triggers/functions,
 * restores the previous dashboard RPC surface from checked-in migrations, and
 * removes the register migration version from schema_migrations.
 *
 * Usage:
 *   node scripts/prod-sync/rollback-dds-register-on-prod.mjs          # dry-run
 *   node scripts/prod-sync/rollback-dds-register-on-prod.mjs --yes    # apply
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const outDir = join(__dirname, "out");
mkdirSync(outDir, { recursive: true });
const yes = process.argv.includes("--yes");

const SAFE_ENTITY_ID = "entity-03a67737-ebab-4017-932a-9ea6be42c89c";
const REGISTER_VERSION = "20261207200000";

function loadEnvFile(path) {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.includes("=") && !l.trimStart().startsWith("#"))
      .map((l) => {
        const i = l.indexOf("=");
        return [
          l.slice(0, i).trim(),
          l
            .slice(i + 1)
            .trim()
            .replace(/^["']|["']$/g, ""),
        ];
      }),
  );
}

function pickProd() {
  const prodFile = loadEnvFile(join(outDir, "prod.env"));
  const url = (
    process.env.PROD_SUPABASE_URL ||
    prodFile.SUPABASE_URL ||
    prodFile.VITE_SUPABASE_URL ||
    "https://supabase.crm-ipk.ru"
  ).replace(/\/$/, "");
  const key =
    process.env.PROD_SERVICE_ROLE_KEY ||
    prodFile.SUPABASE_SERVICE_ROLE_KEY ||
    prodFile.SERVICE_ROLE_KEY ||
    "";
  if (!key)
    throw new Error(
      "Missing PROD_SERVICE_ROLE_KEY / scripts/prod-sync/out/prod.env",
    );
  return { url, key };
}

async function pgQuery(baseUrl, serviceKey, sql, timeouts = {}) {
  const url = new URL(`${baseUrl}/pg/query`);
  if (timeouts.statementTimeoutSecs) {
    url.searchParams.set(
      "statementTimeoutSecs",
      String(timeouts.statementTimeoutSecs),
    );
  }
  if (timeouts.queryTimeoutSecs) {
    url.searchParams.set("queryTimeoutSecs", String(timeouts.queryTimeoutSecs));
  }
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      apikey: serviceKey,
      authorization: `Bearer ${serviceKey}`,
    },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message =
      typeof data === "object" && data
        ? data.error || data.message || JSON.stringify(data)
        : text;
    throw new Error(`pg/query ${res.status}: ${message}`);
  }
  return data;
}

function buildDropSql(fnRows) {
  const drops = [
    "drop trigger if exists dds_operation_level_stamp on public.entity_records;",
    "drop trigger if exists dds_operation_links_guard on public.entity_records;",
    "drop table if exists public.dds_operation_links cascade;",
    "drop table if exists public.dds_operation_levels cascade;",
  ];
  for (const row of fnRows || []) {
    drops.push(
      `drop function if exists public.${row.name}(${row.args}) cascade;`,
    );
  }
  return drops.join("\n");
}

async function main() {
  const prod = pickProd();
  console.log(`Mode: ${yes ? "APPLY" : "DRY-RUN"}`);
  console.log(`PROD ${prod.url}`);

  const beforeRecords = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::bigint as n from public.entity_records`,
  );
  const beforeN = beforeRecords?.[0]?.n ?? null;

  const fnRows = await pgQuery(
    prod.url,
    prod.key,
    `
select p.proname as name,
       pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and (
    p.proname like 'dds\\_%' escape '\\'
    or p.proname = 'opiu_report_slices'
  )
order by p.proname, 2;
`,
  );

  const safeCount = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::int as n from public.entity_records where entity_id = '${SAFE_ENTITY_ID}'`,
  );
  const safeN = safeCount?.[0]?.n ?? 0;

  const dropSql = buildDropSql(fnRows);
  const restoreSql = [
    readFileSync(
      join(root, "supabase/migrations/20261129120000_dds_dashboard_rpc.sql"),
      "utf8",
    ),
    readFileSync(
      join(root, "supabase/migrations/20261129140000_dds_article_kinds.sql"),
      "utf8",
    ),
  ].join("\n\n");

  const cleanupSql = [
    `delete from supabase_migrations.schema_migrations where version = '${REGISTER_VERSION}';`,
    safeN === 0
      ? `delete from public.entities where id = '${SAFE_ENTITY_ID}' and not exists (select 1 from public.entity_records r where r.entity_id = '${SAFE_ENTITY_ID}');`
      : `-- keep entity ${SAFE_ENTITY_ID}: ${safeN} records`,
  ].join("\n");

  const report = {
    mode: yes ? "apply" : "dry-run",
    startedAt: new Date().toISOString(),
    prodUrl: prod.url,
    entityRecordsBefore: beforeN,
    functionsToDrop: (fnRows || []).map((r) => `${r.name}(${r.args})`),
    safeEntityRecords: safeN,
    willDeleteSafeEntity: safeN === 0,
  };

  if (!yes) {
    console.log(JSON.stringify(report, null, 2));
    console.log("\nDry-run only. Re-run with --yes to apply.");
    return;
  }

  console.log(
    `Dropping ${fnRows.length} DDS/opiu functions + register tables...`,
  );
  await pgQuery(prod.url, prod.key, `begin;\n${dropSql}\ncommit;`, {
    statementTimeoutSecs: 300,
    queryTimeoutSecs: 330,
  });

  console.log("Restoring previous DDS dashboard RPCs...");
  await pgQuery(prod.url, prod.key, `begin;\n${restoreSql}\ncommit;`, {
    statementTimeoutSecs: 300,
    queryTimeoutSecs: 330,
  });

  console.log("Cleaning migration marker / empty Сейф definition...");
  await pgQuery(prod.url, prod.key, `begin;\n${cleanupSql}\ncommit;`);

  const afterRecords = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::bigint as n from public.entity_records`,
  );
  const afterN = afterRecords?.[0]?.n ?? null;
  if (String(beforeN) !== String(afterN)) {
    throw new Error(
      `ABORT safety: entity_records count changed ${beforeN} → ${afterN}`,
    );
  }

  // Smoke: dashboard RPC must exist again; register page must be gone.
  const checks = {};
  for (const rpc of ["dds_dashboard_slices", "dds_registry_page"]) {
    const res = await fetch(`${prod.url}/rest/v1/rpc/${rpc}`, {
      method: "POST",
      headers: {
        apikey: prod.key,
        Authorization: `Bearer ${prod.key}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    checks[rpc] =
      res.status === 404 ? "MISSING" : `present(http ${res.status})`;
  }

  report.entityRecordsAfter = afterN;
  report.verify = checks;
  report.finishedAt = new Date().toISOString();
  if (checks.dds_dashboard_slices === "MISSING") {
    throw new Error("dds_dashboard_slices missing after restore");
  }
  if (checks.dds_registry_page !== "MISSING") {
    throw new Error("dds_registry_page still present after rollback");
  }

  const reportPath = join(outDir, `dds-register-rollback-${Date.now()}.json`);
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`\nReport: ${reportPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
