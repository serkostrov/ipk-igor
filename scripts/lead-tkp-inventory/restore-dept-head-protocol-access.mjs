/**
 * ТЗ: руководитель отдела видит «Протоколы запуска» своего отдела
 * (и свои как рук. ведущего отдела) — через scope=department по полю
 * «Ведущий отдел», плюс пункт в меню.
 *
 * Патчит app_documents.roles для ролей «руководитель … отдела»:
 *  - Протокол запуска → read=true, scope=department, без create/update/delete
 *  - menuItemIds ← entity id протокола (если список не «*»)
 *
 * Совпадает с «Руководитель коммерческой группы» (там уже scope=department).
 * Idempotent.
 *
 *   node scripts/lead-tkp-inventory/restore-dept-head-protocol-access.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const PROTO = "entity-7ecbb3e8-ec93-4e16-9539-7272ff979839";
const TKP = "entity-33de9416-88f2-4360-9f96-9c71d0886fbc";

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

function normalizeRoleName(name) {
  return String(name || "")
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
}

/** Same idea as `isTkpDepartmentHeadRole` (project dept heads, not commercial). */
function isProjectDepartmentHeadName(name) {
  const n = normalizeRoleName(name);
  if (n.includes("коммерч")) return false;
  return (
    n.includes("руководитель отдела") ||
    n === "руководитель" ||
    (n.includes("руковод") && n.includes("отдел"))
  );
}

function ensureProtoAccess(entities) {
  const list = Array.isArray(entities) ? [...entities] : [];
  const patch = {
    entityId: PROTO,
    read: true,
    create: false,
    update: false,
    delete: false,
    scope: "department",
    fields: "*",
    tabs: "*",
  };
  const idx = list.findIndex((item) => item?.entityId === PROTO);
  if (idx < 0) {
    list.push(patch);
    return { list, changed: true };
  }
  const prev = list[idx];
  const next = {
    ...prev,
    ...patch,
    fields: prev.fields ?? "*",
    tabs: prev.tabs ?? "*",
  };
  if (JSON.stringify(prev) === JSON.stringify(next)) {
    return { list, changed: false };
  }
  list[idx] = next;
  return { list, changed: true };
}

function ensureMenuItem(menuItemIds) {
  if (menuItemIds === "*") {
    return { menuItemIds, changed: false };
  }
  const list = Array.isArray(menuItemIds) ? [...menuItemIds] : [];
  if (list.includes(PROTO)) {
    return { menuItemIds: list, changed: false };
  }
  const tkpIdx = list.indexOf(TKP);
  if (tkpIdx >= 0) {
    list.splice(tkpIdx + 1, 0, PROTO);
  } else {
    list.push(PROTO);
  }
  return { menuItemIds: list, changed: true };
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
    if (!isProjectDepartmentHeadName(role.name)) continue;
    if (role.permissions?.entities === "*") {
      console.log(`${role.id} (${role.name}): entities=* — skip`);
      continue;
    }
    const entities = role.permissions?.entities;
    if (!Array.isArray(entities)) {
      console.log(`${role.id} (${role.name}): no entities matrix — skip`);
      continue;
    }

    const access = ensureProtoAccess(entities);
    const menu = ensureMenuItem(role.permissions?.menuItemIds);
    if (!access.changed && !menu.changed) {
      console.log(`${role.id} (${role.name}): already ok`);
      continue;
    }

    role.permissions = {
      ...role.permissions,
      entities: access.list,
      ...(menu.changed ? { menuItemIds: menu.menuItemIds } : {}),
    };
    changedRoles += 1;
    const proto = access.list.find((item) => item.entityId === PROTO);
    console.log(
      `${role.id} (${role.name}): proto scope=${proto?.scope} read=${proto?.read}; menu+=${menu.changed}`,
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
