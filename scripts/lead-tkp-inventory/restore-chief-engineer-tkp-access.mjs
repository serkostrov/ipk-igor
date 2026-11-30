/**
 * ТЗ: «Главный инженер» sees «Разбор ТКП» where they are listed as chief on
 * the linked lead (runtime `isTkpLeadChiefUser`, same idea as GIP filter).
 * Also needs read on department calculations / lines for the review table.
 *
 * Patches app_documents.roles for every role whose name matches
 * «главн…инженер»:
 *  - Разбор ТКП → read/create/update (keeps existing scope — visibility via lead)
 *  - Расчёты отделов → scope=all, read=true, create/update/delete=false
 *  - Подзадачи отдела → scope=all, read=true, create/update/delete=false
 *
 * Idempotent.
 *
 *   node scripts/lead-tkp-inventory/restore-chief-engineer-tkp-access.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const TKP = "entity-33de9416-88f2-4360-9f96-9c71d0886fbc";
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

function isChiefEngineerName(name) {
  const n = String(name || "")
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  return n.includes("главн") && n.includes("инженер");
}

function ensureEntityAccess(entities, patch, { preserveScope = false } = {}) {
  const list = Array.isArray(entities) ? [...entities] : [];
  const idx = list.findIndex((item) => item?.entityId === patch.entityId);
  if (idx < 0) {
    list.push({
      entityId: patch.entityId,
      read: true,
      create: false,
      update: false,
      delete: false,
      scope: patch.scope ?? "own",
      fields: "*",
      tabs: "*",
      ...patch,
    });
    return { list, changed: true };
  }
  const prev = list[idx];
  const next = {
    ...prev,
    ...patch,
    // Keep explicit field/tab matrices when present.
    fields: prev.fields ?? "*",
    tabs: prev.tabs ?? "*",
    ...(preserveScope && prev.scope ? { scope: prev.scope } : {}),
  };
  const same = JSON.stringify(prev) === JSON.stringify(next);
  if (!same) list[idx] = next;
  return { list, changed: !same };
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
    if (!isChiefEngineerName(role.name)) continue;
    if (role.permissions?.entities === "*") {
      console.log(`${role.id} (${role.name}): entities=* — skip`);
      continue;
    }
    const entities = role.permissions?.entities;
    if (!Array.isArray(entities)) {
      console.log(`${role.id} (${role.name}): no entities matrix — skip`);
      continue;
    }
    let changed = false;
    let next = entities;
    const patches = [
      {
        patch: {
          entityId: TKP,
          read: true,
          create: true,
          update: true,
          delete: false,
        },
        // Keep department/own/filter — runtime opens TKPs where chief is on the lead.
        preserveScope: true,
      },
      {
        patch: {
          entityId: DEPT_CALC,
          read: true,
          create: false,
          update: false,
          delete: false,
          scope: "all",
        },
      },
      {
        patch: {
          entityId: LINES,
          read: true,
          create: false,
          update: false,
          delete: false,
          scope: "all",
        },
      },
    ];
    for (const { patch, preserveScope } of patches) {
      const result = ensureEntityAccess(next, patch, { preserveScope });
      next = result.list;
      if (result.changed) changed = true;
    }
    if (!changed) {
      console.log(`${role.id} (${role.name}): already ok`);
      continue;
    }
    role.permissions = { ...role.permissions, entities: next };
    changedRoles += 1;
    const tkp = next.find((item) => item.entityId === TKP);
    const dept = next.find((item) => item.entityId === DEPT_CALC);
    console.log(
      `${role.id} (${role.name}): TKP scope=${tkp?.scope} read=${tkp?.read}; deptCalc read=${dept?.read}`,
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
