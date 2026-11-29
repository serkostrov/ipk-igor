/**
 * Restore missing related asks on «Выбрать ведущий отдел…».
 *
 * Source of ask list: automation-export.json (stand before step-4 strip).
 * Field definitions verified against backup entity «Протокол запуска».
 *
 * Keeps current ТЗ required asks. Does not re-add planned dates as editable
 * (they stay viewField-only). Only appends asks whose fieldId is absent.
 *
 * Usage:
 *   node scripts/lead-tkp-inventory/_restore_choose_dept_asks_from_stand_export.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const TEMPLATE_ID = "atpl-lead-choose-lead-dept";
const PROTO_TAB = "tab-2f1f0176-8a95-4622-acb7-c5cc4683e16c";
const VIEW_ONLY_FIELD_IDS = new Set([
  "field-eafffa9c-6943-4675-9b2b-ace6c3a0cf22", // Срок старта проекта
  "field-e8969e6d-7ade-4a46-ba75-7720fcc13a46", // Срок выдачи документации
]);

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

if (!key) {
  console.error("Missing SERVICE_ROLE_KEY");
  process.exit(1);
}

const exportJson = JSON.parse(
  readFileSync(resolve(__dirname, "automation-export.json"), "utf8"),
);
const exported = exportJson.templates.find((t) => t.id === TEMPLATE_ID);
if (!exported) {
  console.error("Template not found in automation-export.json");
  process.exit(1);
}
const exportedAsks =
  exported.outcomes?.[0]?.fieldAccess?.relatedVisibleFields ?? [];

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
  if (!res.ok) {
    throw new Error(`${init.method || "GET"} ${path} → ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function asksToAdd(currentVisible) {
  const have = new Set((currentVisible || []).map((a) => a.fieldId));
  const add = [];
  for (const v of exportedAsks) {
    if (!v?.fieldId || VIEW_ONLY_FIELD_IDS.has(v.fieldId)) continue;
    if (have.has(v.fieldId)) continue;
    add.push({
      id: v.id,
      fieldId: v.fieldId,
      linkedTabId: v.linkedTabId || PROTO_TAB,
      relationFieldId: v.relationFieldId || "",
    });
    have.add(v.fieldId);
  }
  return add;
}

function mergeAccess(fa, extra) {
  const next = { ...(fa || {}) };
  const visible = [...(next.relatedVisibleFields || [])];
  const have = new Set(visible.map((a) => a.fieldId));
  for (const a of extra) {
    if (have.has(a.fieldId)) continue;
    visible.push(a);
    have.add(a.fieldId);
  }
  next.relatedVisibleFields = visible;
  next.relatedRequiredIds = [...(next.relatedRequiredIds || [])];
  next.relatedRecordIds = visible.map((a) => a.id);
  return next;
}

const [template] = await api(
  `automation_task_templates?id=eq.${TEMPLATE_ID}&select=*`,
);
if (!template) {
  console.error("Live template not found");
  process.exit(1);
}

const outcome0 = template.outcomes?.[0];
if (!outcome0) {
  console.error("Template has no outcomes");
  process.exit(1);
}

const extra = asksToAdd(outcome0.fieldAccess?.relatedVisibleFields);
console.log(
  `Missing optional asks to restore: ${extra.length}` +
    (extra.length
      ? `\n${extra.map((a) => `  ${a.id} → ${a.fieldId}`).join("\n")}`
      : ""),
);

if (extra.length === 0) {
  console.log("Nothing to do.");
  process.exit(0);
}

const nextOutcomes = template.outcomes.map((o, idx) => {
  if (idx !== 0) return o;
  return {
    ...o,
    fieldAccess: mergeAccess(o.fieldAccess, extra),
  };
});
const nextFieldAccess = mergeAccess(template.field_access, extra);

const openTasks = await api(
  `automation_tasks?template_id=eq.${TEMPLATE_ID}&status=in.(pending,returned)&select=id,name,status,config`,
);

console.log(`Open tasks to patch: ${openTasks.length}`);

if (dryRun) {
  console.log("DRY_RUN=1 — no writes.");
  process.exit(0);
}

await api(`automation_task_templates?id=eq.${TEMPLATE_ID}`, {
  method: "PATCH",
  body: JSON.stringify({
    outcomes: nextOutcomes,
    field_access: nextFieldAccess,
    updated_at: new Date().toISOString(),
  }),
});
console.log("Template updated.");

for (const task of openTasks) {
  const cfg = task.config || {};
  const outcomes = Array.isArray(cfg.outcomes) ? cfg.outcomes : nextOutcomes;
  const patchedOutcomes = outcomes.map((o, idx) => {
    if (idx !== 0) return o;
    return {
      ...o,
      fieldAccess: mergeAccess(o.fieldAccess || outcome0.fieldAccess, extra),
    };
  });
  const patched = {
    ...cfg,
    outcomes: patchedOutcomes,
    fieldAccess: mergeAccess(
      cfg.fieldAccess || cfg.field_access || template.field_access,
      extra,
    ),
  };
  await api(`automation_tasks?id=eq.${task.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      config: patched,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`  task ${task.id} (${task.status}) patched`);
}

console.log("Done.");
