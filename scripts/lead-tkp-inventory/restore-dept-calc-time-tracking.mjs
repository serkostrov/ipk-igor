/**
 * ТЗ step 7: «Заполнить разбор ТКП» must require time tracking like other
 * Lead→TKP tasks. Runtime uses `materials` (`requireTimeTracking`), not the
 * unused `field_access.requireTimeTracking` flag from an older seed.
 *
 * Idempotent: patches template + open/returned task snapshots.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const TEMPLATE_ID = "atpl-tkp-dept-calc";
const FLAG = "requireTimeTracking";

function loadEnvFile(path) {
  try {
    const text = readFileSync(path, "utf8");
    return Object.fromEntries(
      text
        .split("\n")
        .filter((l) => l.includes("=") && !l.trimStart().startsWith("#"))
        .map((l) => {
          const i = l.indexOf("=");
          return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
        }),
    );
  } catch {
    return {};
  }
}

const env = {
  ...loadEnvFile(resolve(root, ".env")),
  ...loadEnvFile(
    "/Users/talininigor/Downloads/ipknew-supabase-mot74f_27-11-2026_11-27/meta/.env",
  ),
};
const base = (
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  (env.SUPABASE_HOST ? `https://${env.SUPABASE_HOST}` : "") ||
  env.VITE_SUPABASE_URL ||
  ""
).replace(/\/$/, "");
const key =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  env.SERVICE_ROLE_KEY ||
  env.SUPABASE_SERVICE_ROLE_KEY;
const dryRun = process.env.DRY_RUN === "1";

if (!base || !key) {
  console.error("Missing Supabase URL / service role key");
  process.exit(1);
}

async function api(path, init = {}) {
  const res = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer:
        init.method && init.method !== "GET" ? "return=representation" : "",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(`${init.method || "GET"} ${path} → ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

function withTimeTracking(materials) {
  const list = Array.isArray(materials)
    ? materials.filter((item) => typeof item === "string")
    : [];
  if (list.includes(FLAG)) return { materials: list, changed: false };
  return { materials: [...list, FLAG], changed: true };
}

const [template] = await api(
  `automation_task_templates?id=eq.${TEMPLATE_ID}&select=id,name,materials`,
);
if (!template) {
  console.error("Template not found:", TEMPLATE_ID);
  process.exit(1);
}

const templatePatch = withTimeTracking(template.materials);
console.log(
  `Template ${template.id} (${template.name}): materialsTT=${templatePatch.materials.includes(FLAG)} changed=${templatePatch.changed}`,
);

const openTasks = await api(
  `automation_tasks?template_id=eq.${TEMPLATE_ID}&status=in.(pending,returned,open)&select=id,name,status,config`,
);
console.log(`Open tasks: ${openTasks.length}`);

if (dryRun) {
  for (const task of openTasks) {
    const next = withTimeTracking(task.config?.materials);
    console.log(
      `  ${task.id} ${task.status} changed=${next.changed} mats=${JSON.stringify(next.materials)}`,
    );
  }
  console.log("DRY_RUN=1 — no writes");
  process.exit(0);
}

if (templatePatch.changed) {
  await api(`automation_task_templates?id=eq.${TEMPLATE_ID}`, {
    method: "PATCH",
    body: JSON.stringify({
      materials: templatePatch.materials,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("Template patched");
}

for (const task of openTasks) {
  const cfg = { ...(task.config || {}) };
  const next = withTimeTracking(cfg.materials);
  if (!next.changed) {
    console.log(`  ${task.id} already ok`);
    continue;
  }
  cfg.materials = next.materials;
  await api(`automation_tasks?id=eq.${task.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      config: cfg,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`  ${task.id} patched`);
}

console.log("ok");
