/**
 * Default seed: set automationTasksScope=own for General Director roles so
 * the inbox only loads tasks assigned to the signed-in user.
 *
 * Scope is editable in Role Editor (not a runtime hardcode). This script only
 * aligns the stand document when the role was left on «Все задания».
 *
 * Targets:
 *  - role-general-director
 *  - any role whose name matches «генеральн…директор»
 *
 * Idempotent.
 *
 *   node scripts/lead-tkp-inventory/restore-gd-automation-tasks-own.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const GD_ROLE_ID = "role-general-director";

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
    const prev = role.permissions?.automationTasksScope;
    const canAccess = role.permissions?.canAccessAutomationTasks === true;
    if (
      prev === "own" &&
      canAccess &&
      role.permissions?.automationTasksScopeEntityId == null &&
      (role.permissions?.automationTasksScopeFilter == null ||
        role.permissions?.automationTasksScopeFilter?.length === 0)
    ) {
      console.log(`${role.id} (${role.name}): already own`);
      continue;
    }
    role.permissions = {
      ...role.permissions,
      canAccessAutomationTasks: true,
      automationTasksScope: "own",
      automationTasksScopeEntityId: undefined,
      automationTasksScopeFilter: undefined,
    };
    changedRoles += 1;
    console.log(
      `${role.id} (${role.name}): automationTasksScope ${prev ?? "∅"} → own`,
    );
  }

  if (changedRoles === 0) {
    console.log("Nothing to do.");
    return;
  }
  if (dryRun) {
    console.log(`DRY_RUN: would update ${changedRoles} role(s)`);
    return;
  }
  await api("app_documents?key=eq.roles", {
    method: "PATCH",
    body: JSON.stringify({ value: doc }),
  });
  console.log(`Updated ${changedRoles} role(s).`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
