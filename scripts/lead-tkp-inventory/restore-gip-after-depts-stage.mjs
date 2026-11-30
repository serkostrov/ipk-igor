/**
 * ТЗ: после заполнения всеми руководителями отделов этап «Заполнить разбор ТКП»
 * сразу завершается; ГИП получает отдельное задание на стадии «На заполнении ГИПа»
 * («Проверить и утвердить итоговый расчет ТКП»), а не параллельно с отделами.
 *
 * Runtime excludes «ГИП» linked children from dept-calc fanOut
 * (client `resolve-assignee` + SQL `automation_resolve_assignees`).
 *
 * This restore:
 * 1) Puts `requireTimeTracking` on `atpl-tkp-gip-final` materials (seed source of truth).
 * 2) Cancels open dept-calc tasks whose assignee only covers ГИП rows.
 * 3) When no non-ГИП dept-calc siblings remain open, advances the TKP to
 *    «На заполнении ГИПа» so fieldEnter spawns the GIP approve task.
 *
 * Idempotent. DRY_RUN=1 prints actions without writes.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const DEPT_CALC_TEMPLATE = "atpl-tkp-dept-calc";
const GIP_FINAL_TEMPLATE = "atpl-tkp-gip-final";
const DEPT_CALC_ENTITY = "entity-dept-calculations-seed";
const PARENT_FIELD = "field-deptcalc-parent-tkp-seed";
const GROUPS_FIELD = "field-deptcalc-groups-seed";
const MANAGER_FIELD = "field-deptcalc-manager-seed";
const TKP_STATUS_FIELD = "field-ebd4459c-2cc4-463a-80f5-cbbc35a95a82";
const TKP_LEAD_FIELD = "field-9fe24291-44ca-4031-b47f-cb99898564bc";
const LEAD_GIP_FIELD = "field-b27adecc-4e17-40b1-8a9e-4af03d49ce66";
const GIP_FILL_STAGE = "list-2940589b-616a-4975-a3c0-a0110a72558c";
const DEPTS_STAGE = "list-a2770d1f-b9f5-4d3a-bbc8-8285f985ffcd";
const GIP_DEPT_ID = "record-470693cf-ff9d-4b87-905e-be7b72a09243";
const TT_FLAG = "requireTimeTracking";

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
  if (list.includes(TT_FLAG)) return { materials: list, changed: false };
  return { materials: [...list, TT_FLAG], changed: true };
}

function parseRelationIds(raw) {
  if (!raw || typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) =>
          typeof item === "string"
            ? item
            : item && typeof item === "object" && item.id
              ? String(item.id)
              : "",
        )
        .filter(Boolean);
    }
  } catch {
    /* scalar id */
  }
  return [trimmed];
}

function groupsSelectGip(groupsRaw) {
  if (!groupsRaw || typeof groupsRaw !== "string") return false;
  return groupsRaw.includes(GIP_DEPT_ID);
}

function collectLeafIds(nodes, out = []) {
  if (!Array.isArray(nodes)) return out;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const id = typeof node.id === "string" ? node.id : "";
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 0) {
      if (id) out.push(id);
    } else {
      collectLeafIds(children, out);
    }
  }
  return out;
}

function childIsGip(child) {
  const groups = child.field_values?.[GROUPS_FIELD] ?? "";
  if (groupsSelectGip(groups)) return true;
  try {
    const leaves = collectLeafIds(JSON.parse(groups || "[]"));
    return leaves.includes(GIP_DEPT_ID);
  } catch {
    return false;
  }
}

async function loadChildrenByParent(parentId) {
  return (
    (await api(
      `entity_records?entity_id=eq.${DEPT_CALC_ENTITY}&field_values->>${PARENT_FIELD}=eq.${parentId}&select=id,field_values`,
    )) ?? []
  );
}

function assigneeOnlyOwnsGipRows(assigneeId, children, leadGipId) {
  const mine = children.filter((child) =>
    parseRelationIds(child.field_values?.[MANAGER_FIELD] ?? "").includes(
      assigneeId,
    ),
  );
  if (mine.length > 0) {
    return mine.every(childIsGip);
  }
  // Remapped via resolveTkpGipAssigneeUserIds: task for lead GIP without a
  // non-ГИП manager row — cancel so the stage can advance.
  if (!leadGipId || assigneeId !== leadGipId) return false;
  return children.some(childIsGip);
}

async function leadGipUserId(tkpValues) {
  const leadId = parseRelationIds(tkpValues?.[TKP_LEAD_FIELD] ?? "")[0];
  if (!leadId) return null;
  const [lead] = await api(
    `entity_records?id=eq.${leadId}&select=id,field_values`,
  );
  if (!lead) return null;
  return parseRelationIds(lead.field_values?.[LEAD_GIP_FIELD] ?? "")[0] ?? null;
}

function stageOf(values) {
  const raw = values?.[TKP_STATUS_FIELD] ?? "";
  const ids = parseRelationIds(raw);
  return ids[0] ?? String(raw).trim();
}

// --- gip-final materials ---
const [gipTemplate] = await api(
  `automation_task_templates?id=eq.${GIP_FINAL_TEMPLATE}&select=id,name,materials`,
);
if (!gipTemplate) {
  console.error("Template not found:", GIP_FINAL_TEMPLATE);
  process.exit(1);
}
const gipMats = withTimeTracking(gipTemplate.materials);
console.log(
  `Template ${gipTemplate.id}: materialsTT=${gipMats.materials.includes(TT_FLAG)} changed=${gipMats.changed}`,
);

const openGipTasks = await api(
  `automation_tasks?template_id=eq.${GIP_FINAL_TEMPLATE}&status=in.(pending,returned,open)&select=id,status,config`,
);
console.log(`Open gip-final tasks: ${(openGipTasks ?? []).length}`);

const openDeptTasks = await api(
  `automation_tasks?template_id=eq.${DEPT_CALC_TEMPLATE}&status=in.(pending,returned)&select=id,name,status,assignee_user_id,record_id,process_id`,
);
console.log(`Open dept-calc tasks: ${(openDeptTasks ?? []).length}`);

/** @type {Map<string, object[]>} */
const childrenCache = new Map();
async function childrenFor(recordId) {
  if (!childrenCache.has(recordId)) {
    childrenCache.set(recordId, await loadChildrenByParent(recordId));
  }
  return childrenCache.get(recordId);
}

/** @type {Array<{id:string, record_id:string, reason:string}>} */
const toCancel = [];
for (const task of openDeptTasks ?? []) {
  const children = await childrenFor(task.record_id);
  const [tkp] = await api(
    `entity_records?id=eq.${task.record_id}&select=id,field_values`,
  );
  const gipUser = await leadGipUserId(tkp?.field_values ?? {});
  const onlyGip = assigneeOnlyOwnsGipRows(
    task.assignee_user_id,
    children,
    gipUser,
  );
  if (!onlyGip) {
    console.log(`  keep ${task.id} assignee=${task.assignee_user_id}`);
    continue;
  }
  console.log(`  cancel ${task.id} (GIP-only dept-fill / parallel GIP)`);
  toCancel.push({
    id: task.id,
    record_id: task.record_id,
    reason: "gip-only-dept-fill",
  });
}

/** @type {Set<string>} */
const maybeAdvance = new Set(toCancel.map((item) => item.record_id));

if (dryRun) {
  console.log("DRY_RUN=1 — no writes");
  console.log(
    JSON.stringify(
      {
        gipMats,
        cancel: toCancel.map((t) => t.id),
        maybeAdvance: [...maybeAdvance],
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (gipMats.changed) {
  await api(`automation_task_templates?id=eq.${GIP_FINAL_TEMPLATE}`, {
    method: "PATCH",
    body: JSON.stringify({
      materials: gipMats.materials,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("gip-final template materials patched");
}

for (const task of openGipTasks ?? []) {
  const cfg = { ...(task.config || {}) };
  const next = withTimeTracking(cfg.materials);
  if (!next.changed) continue;
  cfg.materials = next.materials;
  // Drop stale field_access.requireTimeTracking if materials owns it.
  if (cfg.field_access && typeof cfg.field_access === "object") {
    const { requireTimeTracking: _drop, ...rest } = cfg.field_access;
    cfg.field_access = rest;
  }
  await api(`automation_tasks?id=eq.${task.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      config: cfg,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`  gip-final task ${task.id} materials patched`);
}

for (const item of toCancel) {
  await api(`automation_tasks?id=eq.${item.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      status: "cancelled",
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`cancelled ${item.id}`);
}

for (const recordId of maybeAdvance) {
  const stillOpen =
    (await api(
      `automation_tasks?template_id=eq.${DEPT_CALC_TEMPLATE}&record_id=eq.${recordId}&status=in.(pending,returned)&select=id`,
    )) ?? [];
  if (stillOpen.length > 0) {
    console.log(
      `skip advance ${recordId}: ${stillOpen.length} non-cancelled dept-calc still open`,
    );
    continue;
  }
  const [tkp] = await api(
    `entity_records?id=eq.${recordId}&select=id,field_values`,
  );
  if (!tkp) continue;
  const stage = stageOf(tkp.field_values);
  if (stage === GIP_FILL_STAGE) {
    console.log(`already on gipFill ${recordId}`);
    continue;
  }
  if (stage && stage !== DEPTS_STAGE) {
    console.log(`skip advance ${recordId}: stage=${stage}`);
    continue;
  }
  const nextValues = {
    ...tkp.field_values,
    [TKP_STATUS_FIELD]: GIP_FILL_STAGE,
  };
  await api(`entity_records?id=eq.${recordId}`, {
    method: "PATCH",
    body: JSON.stringify({
      field_values: nextValues,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log(`advanced ${recordId} → gipFill`);
}

console.log("ok");
