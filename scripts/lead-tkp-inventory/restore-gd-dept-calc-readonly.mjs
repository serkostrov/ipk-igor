/**
 * ТЗ: генеральный директор видит «Расчёты отделов» в заданиях только на
 * просмотр — без create/update/delete (как у главного инженера).
 *
 * Patches app_documents.roles for GD roles:
 *  - entity-dept-calculations-seed → read=true, create/update/delete=false, scope=all
 *  - entity-dept-calc-lines-seed → same (fields/tabs «*»)
 *
 * Idempotent.
 *
 *   node scripts/lead-tkp-inventory/restore-gd-dept-calc-readonly.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const GD_ROLE_ID = "role-general-director";
const DEPT_CALC = "entity-dept-calculations-seed";
const LINES = "entity-dept-calc-lines-seed";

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

function isGeneralDirectorRole(role) {
  if (role?.id === GD_ROLE_ID) return true;
  const n = String(role?.name || "")
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  return n.includes("генеральн") && n.includes("директор");
}

function ensureReadonlyAccess(entities, entityId) {
  const list = Array.isArray(entities) ? [...entities] : [];
  const patch = {
    entityId,
    read: true,
    create: false,
    update: false,
    delete: false,
    scope: "all",
    fields: "*",
    tabs: "*",
  };
  const idx = list.findIndex((item) => item?.entityId === entityId);
  if (idx < 0) {
    list.push(patch);
    return { list, changed: true };
  }
  const prev = list[idx];
  const next = { ...prev, ...patch };
  if (JSON.stringify(prev) === JSON.stringify(next)) {
    return { list, changed: false };
  }
  list[idx] = next;
  return { list, changed: true };
}

async function main() {
  if (!base || !key)
    throw new Error("Missing SUPABASE URL or service role key");
  const rows = await api("app_documents?key=eq.roles&select=key,value");
  if (!rows?.[0]?.value) throw new Error("app_documents.roles missing");
  const doc = structuredClone(rows[0].value);
  const roles = Array.isArray(doc.roles) ? doc.roles : [];
  let changedRoles = 0;

  for (const role of roles) {
    if (!isGeneralDirectorRole(role)) continue;
    if (role.permissions?.entities === "*") {
      console.log(`${role.id} (${role.name}): entities=* — skip`);
      continue;
    }
    const entities = role.permissions?.entities;
    if (!Array.isArray(entities)) {
      console.log(`${role.id} (${role.name}): no entities matrix — skip`);
      continue;
    }
    let next = entities;
    let changed = false;
    for (const entityId of [DEPT_CALC, LINES]) {
      const result = ensureReadonlyAccess(next, entityId);
      next = result.list;
      if (result.changed) changed = true;
    }
    if (!changed) {
      console.log(`${role.id} (${role.name}): already ok`);
      continue;
    }
    role.permissions = { ...role.permissions, entities: next };
    changedRoles += 1;
    const dept = next.find((item) => item.entityId === DEPT_CALC);
    console.log(
      `${role.id} (${role.name}): deptCalc read=${dept?.read} create=${dept?.create} update=${dept?.update} scope=${dept?.scope}`,
    );
  }

  if (changedRoles === 0) {
    console.log("Nothing to do.");
    return;
  }
  if (dryRun) {
    console.log(`[dry-run] would update ${changedRoles} role(s)`);
    return;
  }
  await api("app_documents?key=eq.roles", {
    method: "PATCH",
    body: JSON.stringify({
      value: doc,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
