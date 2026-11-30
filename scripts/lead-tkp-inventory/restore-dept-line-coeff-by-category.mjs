/**
 * Show «Коэффициент» / «Сумма с коэффициентом» only for sum lines whose
 * category uses a coefficient — hide for «Прочие без коэффициента» etc.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const ENTITY_ID = "entity-dept-calc-lines-seed";
const CALC_TYPE = "field-deptline-calc-type-seed";
const CATEGORY = "field-deptline-category-seed";
const CALC_SUM = "list-worktpl-calc-sum";
const COEFF_CATEGORIES = [
  "list-worktpl-cat-survey",
  "list-worktpl-cat-expertise",
  "list-worktpl-cat-other-coeff",
  "list-worktpl-cat-contract",
];

const COEFF_VISIBILITY = [
  {
    id: "condition-vis-list-worktpl-calc-sum",
    fieldId: CALC_TYPE,
    operator: "in",
    values: [CALC_SUM],
  },
  {
    id: "condition-line-coeff-category",
    fieldId: CATEGORY,
    operator: "in",
    values: COEFF_CATEGORIES,
  },
];

const COST_COEFF_VISIBILITY = [
  {
    id: "condition-vis-list-worktpl-calc-sum",
    fieldId: CALC_TYPE,
    operator: "in",
    values: [CALC_SUM],
  },
  {
    id: "condition-line-cost-coeff-category",
    fieldId: CATEGORY,
    operator: "in",
    values: COEFF_CATEGORIES,
  },
];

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

function sameVis(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b);
}

const [row] = await api(`entities?id=eq.${ENTITY_ID}&select=id,definition`);
if (!row?.definition) {
  console.error("Entity not found");
  process.exit(1);
}

const definition = structuredClone(row.definition);
let changed = false;
for (const field of definition.fields || []) {
  if (field.id === "field-deptline-coeff-seed") {
    if (!sameVis(field.visibilityConditions, COEFF_VISIBILITY)) {
      field.visibilityConditions = COEFF_VISIBILITY;
      changed = true;
      console.log("coeff visibility updated");
    }
  }
  if (field.id === "field-deptline-cost-coeff-seed") {
    if (!sameVis(field.visibilityConditions, COST_COEFF_VISIBILITY)) {
      field.visibilityConditions = COST_COEFF_VISIBILITY;
      changed = true;
      console.log("cost-coeff visibility updated");
    }
  }
}

if (!changed) {
  console.log("already ok");
  process.exit(0);
}
if (dryRun) {
  console.log("DRY_RUN=1 — no writes");
  process.exit(0);
}

await api(`entities?id=eq.${ENTITY_ID}`, {
  method: "PATCH",
  body: JSON.stringify({
    definition,
    updated_at: new Date().toISOString(),
  }),
});
console.log("ok");
