/**
 * Ensure «Расчёты отделов» has host fields required by step-7 asks / ТЗ:
 * deadline, description, comment (+ status/dept if missing).
 *
 * Idempotent upsert by field id. Prefer full merge via seed-dept-work-templates
 * for rate/rollups; this script only restores the ask-facing host fields.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");
const DEPT_CALC = "entity-dept-calculations-seed";
const DEPT = "entity-8e7a618c-64f8-4385-a8d7-302e29161701";

const IDS = {
  dcDept: "field-deptcalc-dept-seed",
  dcDeadline: "field-deptcalc-deadline-seed",
  dcDescription: "field-deptcalc-description-seed",
  dcComment: "field-deptcalc-comment-seed",
  dcStatus: "field-deptcalc-status-seed",
};

const OPT = {
  stWait: "list-deptcalc-status-wait",
  stWork: "list-deptcalc-status-work",
  stApprove: "list-deptcalc-status-approve",
  stDone: "list-deptcalc-status-done",
  stRework: "list-deptcalc-status-rework",
  stReject: "list-deptcalc-status-reject",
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

function baseField(partial) {
  return {
    hint: "",
    required: false,
    locked: false,
    hidden: false,
    colSpan: 2,
    showOnCreate: true,
    showOnRecord: true,
    showInTable: true,
    showInFilters: false,
    tableOrder: 0,
    listOptions: [],
    listMultiple: false,
    listUseColors: true,
    relationMultiple: false,
    relationEntityId: null,
    relationDisplayFieldId: null,
    visibilityConditions: [],
    defaultValue: null,
    unitSuffix: null,
    decimals: null,
    ...partial,
  };
}

function listOpt(id, name, color, extra = {}) {
  return {
    id,
    name,
    color,
    isFinal: false,
    isRejected: false,
    isSuccessful: false,
    ...extra,
  };
}

function upsertField(fields, field) {
  const idx = fields.findIndex((f) => f.id === field.id);
  if (idx >= 0) {
    fields[idx] = { ...fields[idx], ...field };
    return false;
  }
  fields.push(field);
  return true;
}

async function main() {
  if (!base || !key)
    throw new Error("Missing SUPABASE URL or service role key");
  const rows = await api(`entities?id=eq.${DEPT_CALC}&select=id,definition`);
  if (!rows?.[0]) throw new Error(`Entity ${DEPT_CALC} not found`);
  const def = rows[0].definition;
  const fields = Array.isArray(def.fields) ? [...def.fields] : [];
  let added = 0;

  const statusOpts = [
    listOpt(OPT.stWait, "Ожидание", "#6b7280"),
    listOpt(OPT.stWork, "В работе", "#3b82f6"),
    listOpt(OPT.stApprove, "На согласовании", "#f59e0b"),
    listOpt(OPT.stDone, "Согласован", "#22c55e", { isFinal: true }),
    listOpt(OPT.stRework, "Возвращён на доработку", "#f97316"),
    listOpt(OPT.stReject, "Отклонён", "#ef4444", { isFinal: true }),
  ];

  const wanted = [
    baseField({
      id: IDS.dcDept,
      name: "Отдел",
      type: "relation",
      relationEntityId: DEPT,
      tableOrder: 6,
      showInFilters: true,
    }),
    baseField({
      id: IDS.dcDeadline,
      name: "Срок выполнения работы, раб. дни",
      type: "number",
      unitSuffix: "раб. дн.",
      tableOrder: 10,
      decimals: 0,
      required: true,
    }),
    baseField({
      id: IDS.dcDescription,
      name: "Описание работ",
      type: "textarea",
      tableOrder: 11,
      colSpan: 4,
    }),
    baseField({
      id: IDS.dcComment,
      name: "Комментарий",
      type: "textarea",
      tableOrder: 12,
      colSpan: 4,
      showInTable: false,
    }),
    baseField({
      id: IDS.dcStatus,
      name: "Статус",
      type: "list",
      tableOrder: 13,
      listOptions: statusOpts,
      defaultValue: { kind: "literal", value: OPT.stWait },
    }),
  ];

  for (const field of wanted) {
    if (upsertField(fields, field)) added += 1;
  }

  const hasDeadline = fields.some((f) => f.id === IDS.dcDeadline);
  console.log(
    dryRun
      ? `[dry-run] would upsert host fields (new=${added}, hasDeadline=${hasDeadline})`
      : `upserted host fields (new=${added}, hasDeadline=${hasDeadline})`,
  );

  if (dryRun) return;
  def.fields = fields;
  await api(`entities?id=eq.${DEPT_CALC}`, {
    method: "PATCH",
    body: JSON.stringify({
      definition: def,
      updated_at: new Date().toISOString(),
    }),
  });
  console.log("ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
