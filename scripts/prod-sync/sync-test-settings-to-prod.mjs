/**
 * Safely copy stand SETTINGS from TEST → PROD without touching entity_records.
 *
 * Default mode is additive (insert-only):
 *  - existing prod rows / definitions / documents stay as-is
 *  - only missing ids (and missing role ids) are inserted from TEST
 *
 * What it transfers:
 *  - pending SQL migrations (schema/RPC/triggers), with safety patches
 *  - public.entities.definition — INSERT missing entities only
 *  - app_documents.roles — add missing role ids only (no overwrite)
 *  - app_documents.menu — skipped unless --include-menu; existing prod menu never overwritten
 *  - automation_processes / scenarios / task_templates / notification_rules
 *    — INSERT missing ids only
 *  - timesheet_settings / dds_settings — insert only when prod row missing
 *  - remaps automation_tasks.template_id when template ids were replaced
 *    (tasks are process state, not CRM entity_records)
 *
 * What it NEVER does:
 *  - insert/update/delete public.entity_records
 *  - delete entities / overwrite existing entity definitions
 *  - overwrite existing automation rows or settings configs
 *  - overwrite prod atpl-tkp-approve-rko.assignee when prod uses conditional
 *  - call app_sync_auth_and_user_profiles() (that mutates user records)
 *  - overwrite production sidebar menu unless --include-menu is passed
 *    (TEST menu layout must not replace carefully curated PROD folders/icons)
 *
 * Usage:
 *   # dry-run (default)
 *   TEST_SERVICE_ROLE_KEY=... PROD_SERVICE_ROLE_KEY=... \
 *     node scripts/prod-sync/sync-test-settings-to-prod.mjs
 *
 *   # apply
 *   TEST_SERVICE_ROLE_KEY=... PROD_SERVICE_ROLE_KEY=... \
 *     node scripts/prod-sync/sync-test-settings-to-prod.mjs --yes
 *
 *   # apply including menu document (dangerous on production)
 *   ... sync-test-settings-to-prod.mjs --yes --include-menu
 *
 * Optional env:
 *   TEST_SUPABASE_URL  (default: VITE from .env / known test host)
 *   PROD_SUPABASE_URL  (default: https://supabase.crm-ipk.ru)
 *   DOTENV_TEST / DOTENV_PROD — env files with URL + SERVICE_ROLE_KEY
 */
import {
  readFileSync,
  readdirSync,
  existsSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const outDir = join(__dirname, "out");
mkdirSync(outDir, { recursive: true });

const yes = process.argv.includes("--yes");
const dryRun = !yes;
const includeMenu = process.argv.includes("--include-menu");

const RKO_TEMPLATE_ID = "atpl-tkp-approve-rko";
const COMMERCIAL_GROUPS_ENTITY = "entity-commercial-groups";

/** Templates that were recreated on test with new ids (prod still has old ids). */
const TASK_TEMPLATE_REMAP = [
  // process «Задача»
  {
    from: "atpl-a597bf2d-816d-4809-8a49-f3164edef704",
    to: "atpl-683d6a1a-3051-411b-9449-b73d10e17e33",
    name: "Взять в работу",
  },
  {
    from: "atpl-f912d08a-af4e-43b8-8660-fe85144fbbe3",
    to: "atpl-c9aff1ae-86ba-4760-9548-da1f5ca5c59d",
    name: "Создать подзадачи отделам",
  },
  {
    from: "atpl-42ddfbed-2961-4535-b25a-750d3cb968da",
    to: "atpl-e4e5ea59-2773-42eb-8021-bf9cc3832ee0",
    name: "Принять задачу",
  },
  {
    from: "atpl-81ab844d-35f1-4a41-97b8-97137f9ae283",
    to: "atpl-7c4b979f-51b6-49f6-bc36-c544f162ed53",
    name: "Отправить на проверку ГИПа",
  },
  // TKP customer decision
  {
    from: "atpl-48d0a528-c295-4646-afc3-9ec67c93e825",
    to: "atpl-7dc5b2b0-2719-4f9e-8c58-0fce42fb62d9",
    name: "Решение заказчика",
  },
];

const PENDING_MIGRATIONS = [
  "20261124140000_drop_commercial_groups.sql",
  "20261124150000_project_timesheet_rpc.sql",
  "20261125120000_entity_record_events_rpc.sql",
  "20261125140000_automation_gate_stage_transitions.sql",
  "20261125150000_automation_notify_only_with_rules.sql",
  "20261125160000_automation_gate_allow_free_stage_moves.sql",
  "20261125210000_sync_auth_and_user_profiles.sql",
  "20261126120000_payment_allocations.sql",
  "20261126130000_guard_user_role_field.sql",
  "20261128190000_payment_allocation_integrity.sql",
  "20261129120000_dds_dashboard_rpc.sql",
  "20261129140000_dds_article_kinds.sql",
  "20261129180000_lead_tkp_parity_hardening.sql",
  "20261129200000_fix_lead_fill_dup_and_step4_asks.sql",
  "20261130120000_skip_gip_in_dept_fill_fanout.sql",
  "20261130140000_update_tkp_price_revision.sql",
  "20261130150000_fix_update_tkp_price_revision_uuid.sql",
  // Stage-transition gateway parity with test (function replaces only).
  "20261204160000_fix_stage_transition_branches_and_optional_assignee.sql",
  "20261205120000_stage_gate_lookup_enrich_and_branches.sql",
  // Dec 7 settings / schema (no entity_records rewrites on apply).
  "20261207020000_fix_payment_request_project_viewfield.sql",
  "20261207023000_fix_stage_gate_evaluate_on_else.sql",
  "20261207030000_disable_duplicate_empty_automation_processes.sql",
  "20261207040000_user_entity_table_prefs.sql",
  "20261207104500_complete_task_return_post_gate_values.sql",
  // Patched below: template/task config only; entity_records UPDATE stripped.
  "20261207120000_fix_subtask_accept_stage_gateway.sql",
  "20261207133000_fix_empty_condition_group_match.sql",
  "20261207150000_bind_stage_acceptance_on_details.sql",
  "20261207170000_fix_payment_request_manager_project_gateway.sql",
  // Skipped on purpose (unsafe for prod data / out of CRM settings scope):
  // - 20261207200000_dds_register_rpc.sql (rolled back on prod; keep pre-register DDS)
  // - 20261203* payment_details* that INSERT/UPDATE entity_records or rewrite
  //   app_documents in place
  // - 20261207160000_fix_pbk_task_status_by_acceptor_empty.sql (rewrites records)
  // - all Codex migrations (news/tasks/founder access)
];

function loadEnvFile(path) {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  return Object.fromEntries(
    text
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

function pickEnv() {
  const rootEnv = loadEnvFile(join(root, ".env"));
  const testFile = loadEnvFile(
    process.env.DOTENV_TEST || join(outDir, "test.env"),
  );
  const prodFile = loadEnvFile(
    process.env.DOTENV_PROD || join(outDir, "prod.env"),
  );

  const testUrl = (
    process.env.TEST_SUPABASE_URL ||
    testFile.SUPABASE_URL ||
    testFile.VITE_SUPABASE_URL ||
    rootEnv.VITE_SUPABASE_URL ||
    "https://ipknew-supabase-83e863-89-111-171-225.sslip.io"
  ).replace(/\/$/, "");

  const prodUrl = (
    process.env.PROD_SUPABASE_URL ||
    prodFile.SUPABASE_URL ||
    prodFile.VITE_SUPABASE_URL ||
    "https://supabase.crm-ipk.ru"
  ).replace(/\/$/, "");

  const testKey =
    process.env.TEST_SERVICE_ROLE_KEY ||
    testFile.SUPABASE_SERVICE_ROLE_KEY ||
    testFile.SERVICE_ROLE_KEY ||
    "";

  const prodKey =
    process.env.PROD_SERVICE_ROLE_KEY ||
    prodFile.SUPABASE_SERVICE_ROLE_KEY ||
    prodFile.SERVICE_ROLE_KEY ||
    "";

  return { testUrl, prodUrl, testKey, prodKey };
}

function sqlLiteral(value) {
  if (value.includes("\0")) throw new Error("SQL literal contains a null byte");
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlJson(value) {
  return `${sqlLiteral(JSON.stringify(value))}::jsonb`;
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

async function rest(baseUrl, serviceKey, path, init = {}) {
  const res = await fetch(`${baseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer:
        init.method && init.method !== "GET"
          ? init.headers?.Prefer || "return=representation"
          : init.headers?.Prefer || "",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init.method || "GET"} ${path} → ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function patchMigrationSql(filename, sql) {
  let out = sql;

  if (filename.includes("drop_commercial_groups")) {
    // Never cascade-delete CRM records. Keep entity if it has rows; only drop
    // trigger/function and leave a soft-skip delete.
    out = out.replace(
      /-- Cascade removes entity_records for this entity\.\s*\ndelete from public\.entities\nwhere id = 'entity-commercial-groups';/m,
      `-- SAFETY: do not delete entity-commercial-groups (would cascade entity_records).
-- Drop catalog only when it has zero records.
delete from public.entities e
where e.id = 'entity-commercial-groups'
  and not exists (
    select 1 from public.entity_records r where r.entity_id = e.id
  );`,
    );
  }

  if (filename.includes("sync_auth_and_user_profiles")) {
    // Creating functions/triggers is fine; one-shot sync mutates user records.
    out = out.replace(
      /-- One-shot sync for current data\.\s*\nselect public\.app_sync_auth_and_user_profiles\(\);/m,
      `-- SAFETY: skipped one-shot app_sync_auth_and_user_profiles() (mutates entity_records).`,
    );
  }

  if (filename.includes("fix_subtask_accept_stage_gateway")) {
    // Keep template/task outcome redirect; never rewrite CRM records on prod.
    out = out.replace(
      /\n  -- Records stuck on FROM after a completed no-op accept[\s\S]*?;\nend;/m,
      `\n  -- SAFETY: skipped entity_records status realignment (prod data intact).\nend;`,
    );
  }

  return out;
}

async function ensureMigrationTable(prod) {
  await pgQuery(
    prod.url,
    prod.key,
    `
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key,
  statements text[] not null default '{}',
  name text,
  inserted_at timestamptz not null default now()
);
`,
  );
}

async function readAppliedVersions(prod) {
  try {
    const rows = await pgQuery(
      prod.url,
      prod.key,
      `select version from supabase_migrations.schema_migrations order by version`,
    );
    return new Set((rows || []).map((r) => r.version));
  } catch (e) {
    const msg = String(e.message || e);
    if (msg.includes("schema_migrations") || msg.includes("does not exist")) {
      return new Set();
    }
    throw e;
  }
}

async function applyMigrations(prod, report) {
  await ensureMigrationTable(prod);
  const applied = await readAppliedVersions(prod);
  for (const file of PENDING_MIGRATIONS) {
    const version = file.slice(0, 14);
    const name = file.replace(/^\d+_/, "").replace(/\.sql$/, "");
    if (applied.has(version)) {
      report.migrations.push({ file, status: "already_applied" });
      continue;
    }
    const raw = readFileSync(join(root, "supabase/migrations", file), "utf8");
    const sql = patchMigrationSql(file, raw).trim();
    const tracking = [
      "insert into supabase_migrations.schema_migrations(version, statements, name)",
      `values (${sqlLiteral(version)}, ARRAY[${sqlLiteral(sql)}]::text[], ${sqlLiteral(name)})`,
      "on conflict (version) do nothing",
    ].join("\n");

    if (dryRun) {
      report.migrations.push({
        file,
        status: "would_apply",
        bytes: sql.length,
      });
      continue;
    }

    console.log(`Applying ${file}...`);
    await pgQuery(
      prod.url,
      prod.key,
      `begin;\n${sql};\n${tracking};\ncommit;`,
      { statementTimeoutSecs: 300, queryTimeoutSecs: 330 },
    );
    report.migrations.push({ file, status: "applied" });
    console.log(`Applied ${file}`);
  }
}

async function syncEntities(test, prod, report) {
  const testEntities = await rest(
    test.url,
    test.key,
    "entities?select=id,definition,updated_at",
  );
  const prodEntities = await rest(
    prod.url,
    prod.key,
    "entities?select=id,definition,updated_at",
  );
  const prodById = new Map(prodEntities.map((e) => [e.id, e]));

  // Count records per entity on prod (read-only) for safety gates.
  const counts = await pgQuery(
    prod.url,
    prod.key,
    `select entity_id, count(*)::int as n from public.entity_records group by entity_id`,
  );
  const countById = new Map((counts || []).map((r) => [r.entity_id, r.n]));

  const inserts = [];
  for (const te of testEntities) {
    if (te.id === COMMERCIAL_GROUPS_ENTITY) {
      report.entities.push({
        id: te.id,
        status: "skip_commercial_groups",
        prodRecords: countById.get(te.id) || 0,
      });
      continue;
    }
    const pe = prodById.get(te.id);
    if (pe) {
      report.entities.push({
        id: te.id,
        name: te.definition?.name,
        status: "exists_left_intact",
        prodRecords: countById.get(te.id) || 0,
      });
      continue;
    }
    inserts.push(te);
    report.entities.push({
      id: te.id,
      name: te.definition?.name,
      status: dryRun ? "would_insert_definition" : "insert_definition",
      prodRecords: 0,
    });
  }

  // Entities only on prod that test deleted (commercial groups) — leave alone.
  for (const pe of prodEntities) {
    if (!testEntities.some((t) => t.id === pe.id)) {
      report.entities.push({
        id: pe.id,
        name: pe.definition?.name,
        status: "prod_only_left_intact",
        prodRecords: countById.get(pe.id) || 0,
      });
    }
  }

  if (dryRun || inserts.length === 0) return;

  // Insert missing definitions only (never overwrite existing).
  for (const chunk of chunkArray(inserts, 20)) {
    await rest(prod.url, prod.key, "entities?on_conflict=id", {
      method: "POST",
      headers: {
        Prefer: "resolution=ignore-duplicates,return=minimal",
      },
      body: JSON.stringify(
        chunk.map((e) => ({
          id: e.id,
          definition: e.definition,
          updated_at: new Date().toISOString(),
        })),
      ),
    });
  }
}

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function mergeRolesAdditive(prodValue, testValue) {
  const prodRoles = Array.isArray(prodValue?.roles) ? prodValue.roles : [];
  const testRoles = Array.isArray(testValue?.roles) ? testValue.roles : [];
  const byId = new Map(
    prodRoles
      .filter((r) => r && typeof r.id === "string")
      .map((r) => [r.id, r]),
  );
  const added = [];
  for (const role of testRoles) {
    if (!role || typeof role.id !== "string") continue;
    if (byId.has(role.id)) continue;
    byId.set(role.id, role);
    added.push(role.id);
  }
  return {
    // Keep prod document shape; only append missing role ids from test.
    value: { ...prodValue, roles: [...byId.values()] },
    addedRoleIds: added,
  };
}

async function syncAppDocument(test, prod, key, report) {
  const [tRows, pRows] = await Promise.all([
    rest(
      test.url,
      test.key,
      `app_documents?key=eq.${key}&select=key,value,updated_at`,
    ),
    rest(
      prod.url,
      prod.key,
      `app_documents?key=eq.${key}&select=key,value,updated_at`,
    ),
  ]);
  const t = tRows?.[0];
  const p = pRows?.[0];
  if (!t) {
    report.documents.push({ key, status: "missing_on_test" });
    return;
  }

  // Menu layout is stand-specific — never overwrite an existing prod menu.
  if (key === "menu" && p) {
    report.documents.push({
      key,
      status: "exists_left_intact",
      prodUpdatedAt: p.updated_at,
    });
    return;
  }

  // Roles: add missing role ids only; keep existing prod role payloads.
  if (key === "roles" && p) {
    const { value, addedRoleIds } = mergeRolesAdditive(p.value, t.value);
    if (addedRoleIds.length === 0) {
      report.documents.push({ key, status: "unchanged_additive" });
      return;
    }
    report.documents.push({
      key,
      status: dryRun ? "would_add_roles" : "add_roles",
      addedRoleIds,
      testUpdatedAt: t.updated_at,
      prodUpdatedAt: p.updated_at,
    });
    if (dryRun) return;
    await pgQuery(
      prod.url,
      prod.key,
      `
update public.app_documents
set value = ${sqlJson(value)},
    updated_at = now()
where key = ${sqlLiteral(key)};
`,
    );
    return;
  }

  if (p) {
    report.documents.push({
      key,
      status: "exists_left_intact",
      prodUpdatedAt: p.updated_at,
    });
    return;
  }

  report.documents.push({
    key,
    status: dryRun ? "would_insert" : "insert",
    testUpdatedAt: t.updated_at,
    prodUpdatedAt: null,
  });
  if (dryRun) return;
  await pgQuery(
    prod.url,
    prod.key,
    `
insert into public.app_documents(key, value, updated_at)
values (${sqlLiteral(key)}, ${sqlJson(t.value)}, now())
on conflict (key) do nothing;
`,
  );
}

async function syncTableById(
  test,
  prod,
  table,
  reportKey,
  report,
  options = {},
) {
  const [tRows, pRows] = await Promise.all([
    rest(test.url, test.key, `${table}?select=*&order=id.asc`),
    rest(prod.url, prod.key, `${table}?select=*&order=id.asc`),
  ]);
  const prodById = new Map(pRows.map((r) => [r.id, r]));
  const testIds = new Set(tRows.map((r) => r.id));

  const toInsert = [];
  let skippedExisting = 0;
  for (const row of tRows) {
    if (prodById.has(row.id)) {
      skippedExisting += 1;
      continue;
    }
    let next = { ...row };
    if (options.transform) next = options.transform(next, undefined);
    toInsert.push(next);
  }

  const prodOnly = pRows.filter((r) => !testIds.has(r.id)).map((r) => r.id);

  report[reportKey] = {
    testCount: tRows.length,
    prodCount: pRows.length,
    insertCount: toInsert.length,
    skippedExisting,
    prodOnlyIdsLeftIntact: prodOnly,
    sampleInsertIds: toInsert.slice(0, 15).map((r) => r.id),
  };

  if (dryRun || toInsert.length === 0) return;

  for (const chunk of chunkArray(toInsert, 25)) {
    await rest(prod.url, prod.key, `${table}?on_conflict=id`, {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify(chunk),
    });
  }
}

function stripVolatile(row) {
  const { created_at, updated_at, ...rest } = row;
  return rest;
}

function preserveProdRkoAssignee(testRow, prodRow) {
  if (testRow.id !== RKO_TEMPLATE_ID) return testRow;
  const prodType = prodRow?.assignee?.type;
  if (prodType === "conditional") {
    return {
      ...testRow,
      assignee: prodRow.assignee,
      // keep prod name if it was customized for conditional routing
      name: prodRow.name || testRow.name,
    };
  }
  return testRow;
}

async function syncSettingsRow(test, prod, table, report) {
  // Table may be missing on prod before migrations.
  let tRows;
  try {
    tRows = await rest(test.url, test.key, `${table}?select=*`);
  } catch (e) {
    report.settings.push({
      table,
      status: "missing_on_test",
      error: String(e.message || e),
    });
    return;
  }
  let pRows = [];
  try {
    pRows = await rest(prod.url, prod.key, `${table}?select=*`);
  } catch (e) {
    report.settings.push({
      table,
      status: dryRun ? "would_need_migration_first" : "missing_on_prod",
      error: String(e.message || e),
    });
    if (dryRun) return;
    throw e;
  }
  const t = tRows?.[0];
  if (!t) {
    report.settings.push({ table, status: "empty_on_test" });
    return;
  }
  if (pRows?.[0]) {
    report.settings.push({ table, status: "exists_left_intact" });
    return;
  }
  report.settings.push({
    table,
    status: dryRun ? "would_insert" : "insert",
  });
  if (dryRun) return;
  const id = t.id || "default";
  await pgQuery(
    prod.url,
    prod.key,
    `
insert into public.${table}(id, config, updated_at)
values (${sqlLiteral(id)}, ${sqlJson(t.config)}, now())
on conflict (id) do nothing;
`,
  );
}

async function remapAutomationTaskTemplates(prod, report) {
  const actions = [];
  for (const map of TASK_TEMPLATE_REMAP) {
    const countRows = await pgQuery(
      prod.url,
      prod.key,
      `select count(*)::int as n from public.automation_tasks where template_id = ${sqlLiteral(map.from)}`,
    );
    const n = countRows?.[0]?.n ?? 0;
    actions.push({
      ...map,
      tasks: n,
      status: n ? (dryRun ? "would_remap" : "remap") : "none",
    });
    if (!dryRun && n > 0) {
      // Ensure target template exists before remap.
      const exists = await pgQuery(
        prod.url,
        prod.key,
        `select 1 from public.automation_task_templates where id = ${sqlLiteral(map.to)} limit 1`,
      );
      if (!exists?.length) {
        throw new Error(
          `Cannot remap ${map.from} → ${map.to}: target template missing. Sync templates first.`,
        );
      }
      await pgQuery(
        prod.url,
        prod.key,
        `update public.automation_tasks
         set template_id = ${sqlLiteral(map.to)}, updated_at = now()
         where template_id = ${sqlLiteral(map.from)}`,
      );
    }
  }
  report.taskRemaps = actions;
}

async function verify(prod, report) {
  const checks = {};
  for (const table of [
    "timesheet_settings",
    "dds_settings",
    "payment_allocations",
  ]) {
    try {
      await rest(prod.url, prod.key, `${table}?select=id&limit=1`);
      checks[table] = "present";
    } catch (e) {
      checks[table] = `missing: ${String(e.message || e).slice(0, 120)}`;
    }
  }
  for (const rpc of [
    "project_timesheet_slices",
    "dds_dashboard_slices",
    "entity_record_events_page",
    "update_tkp_price_revision",
  ]) {
    try {
      const res = await fetch(`${prod.url}/rest/v1/rpc/${rpc}`, {
        method: "POST",
        headers: {
          apikey: prod.key,
          Authorization: `Bearer ${prod.key}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      // 400/401 with function found ≠ 404
      checks[`rpc:${rpc}`] =
        res.status === 404 ? "MISSING" : `present(http ${res.status})`;
    } catch (e) {
      checks[`rpc:${rpc}`] = String(e.message || e).slice(0, 120);
    }
  }
  // entity_records must be untouched by this script — record count snapshot
  const counts = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::bigint as n from public.entity_records`,
  );
  checks.entity_records_count = counts?.[0]?.n ?? null;
  report.verify = checks;
}

async function main() {
  const { testUrl, prodUrl, testKey, prodKey } = pickEnv();
  if (!testKey || !prodKey) {
    console.error(`Missing SERVICE_ROLE keys.

Create files:
  scripts/prod-sync/out/test.env
  scripts/prod-sync/out/prod.env

Each file needs:
  VITE_SUPABASE_URL=...
  SUPABASE_SERVICE_ROLE_KEY=...

Or pass:
  TEST_SERVICE_ROLE_KEY / PROD_SERVICE_ROLE_KEY
  (optional TEST_SUPABASE_URL / PROD_SUPABASE_URL)

Then re-run:
  node scripts/prod-sync/sync-test-settings-to-prod.mjs          # dry-run
  node scripts/prod-sync/sync-test-settings-to-prod.mjs --yes    # apply
`);
    process.exit(1);
  }

  const test = { url: testUrl, key: testKey };
  const prod = { url: prodUrl, key: prodKey };

  console.log(`Mode: ${dryRun ? "DRY-RUN" : "APPLY"}`);
  console.log(`TEST ${test.url}`);
  console.log(`PROD ${prod.url}`);

  // Connectivity + privilege check (entities require service/authenticated).
  const testEnt = await rest(test.url, test.key, "entities?select=id&limit=1");
  const prodEnt = await rest(prod.url, prod.key, "entities?select=id&limit=1");
  console.log(`TEST entities readable: ${Array.isArray(testEnt)}`);
  console.log(`PROD entities readable: ${Array.isArray(prodEnt)}`);

  // Confirm /pg/query works on prod.
  await pgQuery(prod.url, prod.key, "select 1 as ok");
  console.log("PROD /pg/query: ok");

  const report = {
    mode: dryRun ? "dry-run" : "apply",
    startedAt: new Date().toISOString(),
    testUrl,
    prodUrl,
    migrations: [],
    entities: [],
    documents: [],
    settings: [],
  };

  // Snapshot record count before
  const before = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::bigint as n from public.entity_records`,
  );
  report.entityRecordsBefore = before?.[0]?.n ?? null;

  await applyMigrations(prod, report);
  await syncEntities(test, prod, report);
  await syncAppDocument(test, prod, "roles", report);
  if (includeMenu) {
    await syncAppDocument(test, prod, "menu", report);
  } else {
    report.documents.push({
      key: "menu",
      status: "skipped_use_include_menu_flag",
    });
  }
  await syncTableById(test, prod, "automation_processes", "processes", report);
  await syncTableById(test, prod, "automation_scenarios", "scenarios", report);
  await syncTableById(
    test,
    prod,
    "automation_task_templates",
    "templates",
    report,
    { transform: preserveProdRkoAssignee },
  );
  await syncTableById(
    test,
    prod,
    "automation_notification_rules",
    "automationNotificationRules",
    report,
  );
  await syncSettingsRow(test, prod, "timesheet_settings", report);
  await syncSettingsRow(test, prod, "dds_settings", report);

  // Remap after templates synced so targets exist.
  await remapAutomationTaskTemplates(prod, report);

  // Optional: deactivate prod-only obsolete templates that were remapped away
  // (do not delete — keeps history FK safe). Skip in dry-run reporting only.
  if (!dryRun) {
    for (const map of TASK_TEMPLATE_REMAP) {
      await pgQuery(
        prod.url,
        prod.key,
        `update public.automation_task_templates
         set enabled = false, updated_at = now()
         where id = ${sqlLiteral(map.from)}
           and not exists (
             select 1 from public.automation_tasks t where t.template_id = ${sqlLiteral(map.from)}
           )`,
      );
    }
  }

  const after = await pgQuery(
    prod.url,
    prod.key,
    `select count(*)::bigint as n from public.entity_records`,
  );
  report.entityRecordsAfter = after?.[0]?.n ?? null;
  if (
    report.entityRecordsBefore != null &&
    report.entityRecordsAfter != null &&
    String(report.entityRecordsBefore) !== String(report.entityRecordsAfter)
  ) {
    throw new Error(
      `ABORT safety: entity_records count changed ${report.entityRecordsBefore} → ${report.entityRecordsAfter}`,
    );
  }

  await verify(prod, report);
  report.finishedAt = new Date().toISOString();

  const reportPath = join(
    outDir,
    `sync-report-${dryRun ? "dryrun" : "apply"}-${Date.now()}.json`,
  );
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${reportPath}`);
  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        migrations: report.migrations.filter(
          (m) => m.status !== "already_applied",
        ),
        entityChanges: report.entities.filter(
          (e) =>
            e.status !== "unchanged" &&
            e.status !== "exists_left_intact" &&
            e.status !== "prod_only_left_intact",
        ),
        documents: report.documents,
        settings: report.settings,
        processes: report.processes,
        scenarios: report.scenarios,
        templates: report.templates,
        taskRemaps: report.taskRemaps,
        entityRecordsBefore: report.entityRecordsBefore,
        entityRecordsAfter: report.entityRecordsAfter,
        verify: report.verify,
      },
      null,
      2,
    ),
  );

  if (dryRun) {
    console.log("\nDry-run only. Re-run with --yes to apply.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
