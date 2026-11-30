/**
 * GIP approve task must show «Расчёты отделов» (same linked table as step 7).
 * Template previously had empty field_access — only the GIP summary hardcode
 * rendered. Restore relatedVisibleFields from deptCalcAsk(false).
 *
 * Idempotent on template + open/returned task snapshots.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const TEMPLATE_ID = "atpl-tkp-gip-final";

const DEPT_ASK = {
  relatedVisibleFields: [
    {
      id: "rel-deptcalc-deadline",
      linkedTabId: "tab-tkp-dept-calculations-seed",
      relationFieldId: "",
      fieldId: "field-deptcalc-deadline-seed",
    },
    {
      id: "rel-deptcalc-description",
      linkedTabId: "tab-tkp-dept-calculations-seed",
      relationFieldId: "",
      fieldId: "field-deptcalc-description-seed",
    },
    {
      id: "rel-deptcalc-comment",
      linkedTabId: "tab-tkp-dept-calculations-seed",
      relationFieldId: "",
      fieldId: "field-deptcalc-comment-seed",
    },
  ],
  relatedRequiredIds: [],
  relatedRecordIds: [
    "rel-deptcalc-deadline",
    "rel-deptcalc-description",
    "rel-deptcalc-comment",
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

function withDeptAsk(fieldAccess) {
  const baseAccess =
    fieldAccess && typeof fieldAccess === "object" ? { ...fieldAccess } : {};
  const current = Array.isArray(baseAccess.relatedVisibleFields)
    ? baseAccess.relatedVisibleFields
    : [];
  const hasDeadline = current.some(
    (item) =>
      item?.id === "rel-deptcalc-deadline" ||
      item?.fieldId === "field-deptcalc-deadline-seed",
  );
  if (hasDeadline) {
    return { fieldAccess: baseAccess, changed: false };
  }
  const { requireTimeTracking: _drop, ...rest } = baseAccess;
  return {
    fieldAccess: {
      ...rest,
      relatedVisibleFields: DEPT_ASK.relatedVisibleFields,
      relatedRequiredIds: DEPT_ASK.relatedRequiredIds,
      relatedRecordIds: DEPT_ASK.relatedRecordIds,
    },
    changed: true,
  };
}

const [template] = await api(
  `automation_task_templates?id=eq.${TEMPLATE_ID}&select=id,name,field_access`,
);
if (!template) {
  console.error("Template not found:", TEMPLATE_ID);
  process.exit(1);
}

const templatePatch = withDeptAsk(template.field_access);
console.log(
  `Template ${template.id}: deptAsk=${!templatePatch.changed || templatePatch.changed} changed=${templatePatch.changed}`,
);

const openTasks = await api(
  `automation_tasks?template_id=eq.${TEMPLATE_ID}&status=in.(pending,returned,open)&select=id,name,status,config`,
);
console.log(`Open tasks: ${(openTasks ?? []).length}`);

if (dryRun) {
  for (const task of openTasks ?? []) {
    const next = withDeptAsk(
      task.config?.fieldAccess ?? task.config?.field_access,
    );
    console.log(`  ${task.id} ${task.status} changed=${next.changed}`);
  }
  console.log("DRY_RUN=1 — no writes");
  process.exit(0);
}

if (templatePatch.changed) {
  await api(`automation_task_templates?id=eq.${TEMPLATE_ID}`, {
    method: "PATCH",
    body: JSON.stringify({
      field_access: templatePatch.fieldAccess,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("Template patched");
}

for (const task of openTasks ?? []) {
  const cfg = { ...(task.config || {}) };
  const next = withDeptAsk(cfg.fieldAccess ?? cfg.field_access);
  if (!next.changed) {
    console.log(`  ${task.id} already ok`);
    continue;
  }
  cfg.fieldAccess = next.fieldAccess;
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
