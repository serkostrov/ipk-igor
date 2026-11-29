/**
 * Restore step-5 «Поля ГИПа видит только на чтение» on
 * atpl-lead-dept-head-tz (viewField for proto GIP description).
 *
 * Idempotent: skips if aact-view-proto-gip-desc already present.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const TEMPLATE_ID = "atpl-lead-dept-head-tz";
const VIEW_ACTION = {
  id: "aact-view-proto-gip-desc",
  kind: "viewField",
  fieldIds: [],
  relatedFields: [
    {
      id: "rel-proto-gip-ro",
      fieldId: "field-114ed87b-6b59-48ed-a175-1220f2d55dc8",
      linkedTabId: "tab-2f1f0176-8a95-4622-acb7-c5cc4683e16c",
      relationFieldId: "",
    },
  ],
};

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

function ensureViewAction(actions) {
  const list = Array.isArray(actions) ? [...actions] : [];
  if (
    list.some(
      (a) =>
        a?.id === VIEW_ACTION.id ||
        (a?.kind === "viewField" &&
          JSON.stringify(a).includes("rel-proto-gip-ro")),
    )
  ) {
    return { actions: list, changed: false };
  }
  return { actions: [VIEW_ACTION, ...list], changed: true };
}

const [template] = await api(
  `automation_task_templates?id=eq.${TEMPLATE_ID}&select=*`,
);
if (!template) {
  console.error("Template not found");
  process.exit(1);
}

const outcomes = (template.outcomes || []).map((o, idx) => {
  if (idx !== 0) return o;
  const { actions, changed } = ensureViewAction(o.actions);
  return changed ? { ...o, actions } : o;
});
const templateNeeds =
  JSON.stringify(outcomes) !== JSON.stringify(template.outcomes);

console.log(`Template needs viewField: ${templateNeeds}`);

const openTasks = await api(
  `automation_tasks?template_id=eq.${TEMPLATE_ID}&status=in.(pending,returned)&select=id,name,status,config`,
);
console.log(`Open tasks: ${openTasks.length}`);

if (dryRun) {
  console.log("DRY_RUN=1 — no writes");
  process.exit(0);
}

if (templateNeeds) {
  await api(`automation_task_templates?id=eq.${TEMPLATE_ID}`, {
    method: "PATCH",
    body: JSON.stringify({
      outcomes,
      view_fields_placement: "beforeOutcomes",
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("Template patched");
}

for (const task of openTasks) {
  const cfg = { ...(task.config || {}) };
  const outs = Array.isArray(cfg.outcomes) ? cfg.outcomes : outcomes;
  let changed = false;
  const nextOuts = outs.map((o, idx) => {
    if (idx !== 0) return o;
    const { actions, changed: c } = ensureViewAction(o.actions);
    if (c) changed = true;
    return c ? { ...o, actions } : o;
  });
  if (cfg.viewFieldsPlacement !== "beforeOutcomes") {
    cfg.viewFieldsPlacement = "beforeOutcomes";
    changed = true;
  }
  if (!changed) {
    console.log(`  ${task.id} already ok`);
    continue;
  }
  cfg.outcomes = nextOuts;
  await api(`automation_tasks?id=eq.${task.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      config: cfg,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`  ${task.id} patched`);
}

console.log("Done.");
