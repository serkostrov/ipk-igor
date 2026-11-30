/**
 * «Заполнить разбор ТКП»: keep view-only «Срок расчёта», drop comment fields
 * from «Для просмотра» (руководителя / ГИПу / менеджера).
 *
 * Idempotent on template + open/returned task snapshots.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const TEMPLATE_ID = "atpl-tkp-dept-calc";
const DEADLINE_FIELD = "field-tkp-calc-deadline-seed";
const DROP_FIELD_IDS = new Set([
  "field-tkp-heads-comment-seed",
  "field-lead-gip-comment-seed",
  "field-17cec197-f54e-41fc-97e8-ad6c2f8d205b",
]);
const VIEW_ACTION_ID = "aact-dept-calc-view-deadline";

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

function cleanViewFieldAction(action) {
  if (!action || action.kind !== "viewField") {
    return { action, changed: false };
  }
  const fieldIds = (action.fieldIds || []).filter(
    (id) => typeof id === "string" && id && !DROP_FIELD_IDS.has(id),
  );
  const relatedFields = (action.relatedFields || []).filter(
    (item) => item?.fieldId && !DROP_FIELD_IDS.has(item.fieldId),
  );
  const hadDrop =
    (action.fieldIds || []).some((id) => DROP_FIELD_IDS.has(id)) ||
    (action.relatedFields || []).some((item) =>
      DROP_FIELD_IDS.has(item?.fieldId),
    );
  const hasDeadline = fieldIds.includes(DEADLINE_FIELD);
  const nextFieldIds = hasDeadline ? fieldIds : [DEADLINE_FIELD, ...fieldIds];
  const next = {
    ...action,
    fieldIds: nextFieldIds,
    relatedFields,
  };
  const changed =
    hadDrop ||
    !hasDeadline ||
    JSON.stringify(next.fieldIds) !== JSON.stringify(action.fieldIds || []) ||
    JSON.stringify(next.relatedFields) !==
      JSON.stringify(action.relatedFields || []);
  return { action: next, changed };
}

function ensureDeadlineView(actions) {
  const list = Array.isArray(actions) ? [...actions] : [];
  let changed = false;
  const next = [];
  let sawViewField = false;
  for (const action of list) {
    if (action?.kind !== "viewField") {
      next.push(action);
      continue;
    }
    sawViewField = true;
    const cleaned = cleanViewFieldAction(action);
    if (cleaned.changed) changed = true;
    // Drop empty viewField after stripping comments (deadline kept above).
    if (
      (cleaned.action.fieldIds || []).length === 0 &&
      (cleaned.action.relatedFields || []).length === 0
    ) {
      changed = true;
      continue;
    }
    next.push(cleaned.action);
  }
  if (!sawViewField) {
    next.unshift({
      id: VIEW_ACTION_ID,
      kind: "viewField",
      fieldIds: [DEADLINE_FIELD],
      relatedFields: [],
    });
    changed = true;
  }
  return { actions: next, changed };
}

const [template] = await api(
  `automation_task_templates?id=eq.${TEMPLATE_ID}&select=id,name,actions`,
);
if (!template) {
  console.error("Template not found:", TEMPLATE_ID);
  process.exit(1);
}

const templateNext = ensureDeadlineView(template.actions);
console.log(
  `Template ${template.id}: changed=${templateNext.changed}`,
  JSON.stringify(
    (templateNext.actions || []).filter((a) => a?.kind === "viewField"),
    null,
    2,
  ),
);

const openTasks = await api(
  `automation_tasks?template_id=eq.${TEMPLATE_ID}&status=in.(pending,returned,open)&select=id,name,status,config`,
);
console.log(`Open tasks: ${openTasks.length}`);

if (dryRun) {
  for (const task of openTasks) {
    const next = ensureDeadlineView(task.config?.actions);
    console.log(`  ${task.id} changed=${next.changed}`);
  }
  console.log("DRY_RUN=1 — no writes");
  process.exit(0);
}

if (templateNext.changed) {
  await api(`automation_task_templates?id=eq.${TEMPLATE_ID}`, {
    method: "PATCH",
    body: JSON.stringify({
      actions: templateNext.actions,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("Template patched");
}

for (const task of openTasks) {
  const cfg = { ...(task.config || {}) };
  const next = ensureDeadlineView(cfg.actions);
  if (!next.changed) {
    console.log(`  ${task.id} already ok`);
    continue;
  }
  cfg.actions = next.actions;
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
