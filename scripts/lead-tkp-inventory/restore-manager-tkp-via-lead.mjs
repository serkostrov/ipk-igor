/**
 * ТЗ: менеджер проекта видит «Разбор ТКП», где он указан на связанном лиде.
 *
 * Runtime hop: `isTkpLeadManagerUser` (Разбор ТКП → Лид → Менеджер).
 * This restore also adds a Users lookup «Менеджер» on TKP (mirror of «ГИП»)
 * so «Только свои» can match natively when lead records are primed.
 *
 * Idempotent.
 *
 *   node scripts/lead-tkp-inventory/restore-manager-tkp-via-lead.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const TKP = "entity-33de9416-88f2-4360-9f96-9c71d0886fbc";
const TKP_LEAD = "field-9fe24291-44ca-4031-b47f-cb99898564bc";
const LEAD_MANAGER = "field-d8ec5a44-6c39-4a73-8a38-103b271f3e17";
const USER_NAME = "field-system-users-name";
const LOOKUP_ID = "field-tkp-manager-user-seed";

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

function isManagerUserLookup(field) {
  if (!field || field.type !== "lookup") return false;
  const name = String(field.name || "")
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  if (name !== "менеджер" && name !== "менеджеры") return false;
  const lookup = field.lookup || {};
  return (
    lookup.relationFieldId === TKP_LEAD &&
    lookup.viaFieldId === LEAD_MANAGER &&
    lookup.targetFieldId === USER_NAME
  );
}

async function main() {
  if (!base || !key)
    throw new Error("Missing SUPABASE URL or service role key");
  const rows = await api(`entities?id=eq.${TKP}&select=id,definition`);
  const entity = rows?.[0];
  if (!entity?.definition) throw new Error(`Entity missing: ${TKP}`);
  const def = structuredClone(entity.definition);
  const fields = Array.isArray(def.fields) ? [...def.fields] : [];

  const existing = fields.find(
    (field) => field.id === LOOKUP_ID || isManagerUserLookup(field),
  );
  if (existing) {
    console.log(`Lookup already present: ${existing.id} (${existing.name})`);
    return;
  }

  const gipIdx = fields.findIndex(
    (field) =>
      field.type === "lookup" &&
      String(field.name || "")
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е") === "гип",
  );
  const lookup = {
    id: LOOKUP_ID,
    name: "Менеджер",
    hint: "",
    type: "lookup",
    group: "",
    tabId: "overview",
    required: false,
    locked: false,
    systemKey: null,
    showInTable: true,
    showInFilters: true,
    showOnRecord: true,
    showOnCreate: false,
    visibilityConditions: [],
    includeInTotal: false,
    tableOrder: 0,
    relationEntityId: null,
    relationMultiple: false,
    relationSpawnPerUser: false,
    relationCascadeDelete: false,
    unitSuffix: null,
    decimals: 2,
    sumFieldIds: [],
    listOptions: [],
    listSourceFieldId: null,
    listFixed: false,
    listMultiple: false,
    listAllowOther: false,
    listDependsOnFieldId: null,
    listUseColors: false,
    listShowEmptyValue: true,
    datetimeWithTime: false,
    booleanInline: false,
    colSpan: 1,
    rowSpan: 1,
    lookup: {
      relationFieldId: TKP_LEAD,
      viaFieldId: LEAD_MANAGER,
      targetFieldId: USER_NAME,
    },
  };

  if (gipIdx >= 0) fields.splice(gipIdx, 0, lookup);
  else fields.push(lookup);
  def.fields = fields;

  console.log(`Would add ${LOOKUP_ID} «Менеджер» lookup on TKP`);
  if (dryRun) {
    console.log("[dry-run] no writes");
    return;
  }
  await api(`entities?id=eq.${TKP}`, {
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
