/**
 * «Категория расходов» depends on «Тип расчёта»:
 * - Часы → Трудозатраты
 * - Сумма → expense categories (not labor)
 *
 * Fixes the dialog error when type is «Сумма» but template left «Трудозатраты».
 * Patches Подзадачи отделов + Шаблоны работ on the stand.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const CALC_HOURS = "list-worktpl-calc-hours";
const CALC_SUM = "list-worktpl-calc-sum";
const PARENT_BY_CATEGORY = {
  "list-worktpl-cat-labor": CALC_HOURS,
  "list-worktpl-cat-contract": CALC_SUM,
  "list-worktpl-cat-manager": CALC_SUM,
  "list-worktpl-cat-travel": CALC_SUM,
  "list-worktpl-cat-survey": CALC_SUM,
  "list-worktpl-cat-expertise": CALC_SUM,
  "list-worktpl-cat-other-coeff": CALC_SUM,
  "list-worktpl-cat-other-plain": CALC_SUM,
};

const TARGETS = [
  {
    entityId: "entity-dept-calc-lines-seed",
    calcTypeFieldId: "field-deptline-calc-type-seed",
    categoryFieldId: "field-deptline-category-seed",
    hint: "Для «Часы» — трудозатраты; для «Сумма» — категория расходов. Подряд: ещё налоговый статус и налог %",
  },
  {
    entityId: "entity-work-templates-seed",
    calcTypeFieldId: "field-worktpl-calc-type-seed",
    categoryFieldId: "field-worktpl-category-seed",
    hint: null,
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

function patchCategoryField(field, calcTypeFieldId, hint) {
  if (!field || field.type !== "list") return { field, changed: false };
  let changed = false;
  const next = { ...field };
  if (next.listDependsOnFieldId !== calcTypeFieldId) {
    next.listDependsOnFieldId = calcTypeFieldId;
    changed = true;
  }
  if (hint != null && next.hint !== hint) {
    next.hint = hint;
    changed = true;
  }
  const options = Array.isArray(next.listOptions) ? [...next.listOptions] : [];
  next.listOptions = options.map((opt) => {
    const parent = PARENT_BY_CATEGORY[opt.id];
    if (!parent) return opt;
    if (opt.parentOptionId === parent) return opt;
    changed = true;
    return { ...opt, parentOptionId: parent };
  });
  return { field: next, changed };
}

for (const target of TARGETS) {
  const [row] = await api(
    `entities?id=eq.${target.entityId}&select=id,definition`,
  );
  if (!row?.definition) {
    console.error("Entity not found:", target.entityId);
    process.exit(1);
  }
  const definition = structuredClone(row.definition);
  const fields = definition.fields || [];
  const idx = fields.findIndex((f) => f.id === target.categoryFieldId);
  if (idx < 0) {
    console.error("Category field missing on", target.entityId);
    process.exit(1);
  }
  const { field, changed } = patchCategoryField(
    fields[idx],
    target.calcTypeFieldId,
    target.hint,
  );
  console.log(
    `${target.entityId}: category dependsOn=${field.listDependsOnFieldId} changed=${changed}`,
  );
  if (!changed) continue;
  if (dryRun) continue;
  fields[idx] = field;
  definition.fields = fields;
  await api(`entities?id=eq.${target.entityId}`, {
    method: "PATCH",
    body: JSON.stringify({
      definition,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("  patched");
}

if (dryRun) console.log("DRY_RUN=1 — no writes");
else console.log("ok");
