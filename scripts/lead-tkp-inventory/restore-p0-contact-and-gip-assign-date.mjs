/**
 * P0 Lead→TKP ask parity (vs ipk-new routes 1–5):
 *  - Step 2 «Заполнить обязательные поля»: restore required «Контакт»
 *    with the live field id (seed previously pointed at a deleted id).
 *  - Step 3 «Берем в работу»: restore required «Дата назначения ГИПа»
 *    (field exists; seed already asks it; live outcome drifted).
 *
 * Idempotent. Patches templates + open pending/returned task snapshots.
 *
 *   node scripts/lead-tkp-inventory/restore-p0-contact-and-gip-assign-date.mjs
 *   DRY_RUN=1 node ...
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "../..");

const LEAD_CONTACT = "field-690f1fb8-8e45-4179-bb49-044264cd8a2a";
const LEAD_CONTACT_STALE = "field-d2e21c46-caa0-4327-ab2d-8d5a4445eec9";
const LEAD_COUNTERPARTY = "field-0d7e7514-84cf-498d-8660-556ce7f8b903";
const GIP_ASSIGN_DATE = "field-lead-gip-assign-date-seed";
const GIP_COMMENT = "field-lead-gip-comment-seed";
const LEAD_GIP = "field-b27adecc-4e17-40b1-8a9e-4af03d49ce66";

const STEP2 = "atpl-lead-fill-required";
const STEP3 = "atpl-lead-chief-decision";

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

/** Insert `id` after `afterId` when present, else append. Drops stale ids. */
function ensureId(list, id, { afterId = null, drop = [] } = {}) {
  const dropSet = new Set(drop);
  const next = (list || []).filter((x) => x !== id && !dropSet.has(x));
  if (afterId) {
    const idx = next.indexOf(afterId);
    if (idx >= 0) {
      next.splice(idx + 1, 0, id);
      return next;
    }
  }
  next.push(id);
  return next;
}

function patchStep2Access(fa) {
  const next = { ...(fa || {}) };
  next.visibleFieldIds = ensureId(next.visibleFieldIds, LEAD_CONTACT, {
    afterId: LEAD_COUNTERPARTY,
    drop: [LEAD_CONTACT_STALE],
  });
  next.requiredFieldIds = ensureId(next.requiredFieldIds, LEAD_CONTACT, {
    afterId: LEAD_COUNTERPARTY,
    drop: [LEAD_CONTACT_STALE],
  });
  return next;
}

function patchStep3TakeAccess(fa) {
  const next = { ...(fa || {}) };
  next.visibleFieldIds = ensureId(next.visibleFieldIds, GIP_ASSIGN_DATE, {
    afterId: GIP_COMMENT,
  });
  // Prefer order: GIP → comment → assign date (ТЗ / seed).
  if (
    next.visibleFieldIds.includes(LEAD_GIP) &&
    next.visibleFieldIds.includes(GIP_COMMENT)
  ) {
    const rest = next.visibleFieldIds.filter(
      (id) => id !== LEAD_GIP && id !== GIP_COMMENT && id !== GIP_ASSIGN_DATE,
    );
    next.visibleFieldIds = [LEAD_GIP, GIP_COMMENT, GIP_ASSIGN_DATE, ...rest];
  }
  next.requiredFieldIds = ensureId(next.requiredFieldIds, GIP_ASSIGN_DATE, {
    afterId: GIP_COMMENT,
  });
  if (
    next.requiredFieldIds.includes(LEAD_GIP) &&
    next.requiredFieldIds.includes(GIP_COMMENT)
  ) {
    const rest = next.requiredFieldIds.filter(
      (id) => id !== LEAD_GIP && id !== GIP_COMMENT && id !== GIP_ASSIGN_DATE,
    );
    next.requiredFieldIds = [LEAD_GIP, GIP_COMMENT, GIP_ASSIGN_DATE, ...rest];
  }
  return next;
}

function accessChanged(before, after) {
  return JSON.stringify(before || {}) !== JSON.stringify(after || {});
}

function patchOutcomes(outcomes, label, patchFa) {
  let changed = false;
  const next = (outcomes || []).map((o) => {
    if (o?.label !== label) return o;
    const before = o.fieldAccess || {};
    const fieldAccess = patchFa(before);
    if (!accessChanged(before, fieldAccess)) return o;
    changed = true;
    return { ...o, fieldAccess };
  });
  return { outcomes: next, changed };
}

async function patchTemplate(templateId, label, patchFa) {
  const [template] = await api(
    `automation_task_templates?id=eq.${templateId}&select=*`,
  );
  if (!template) throw new Error(`Template ${templateId} not found`);

  const { outcomes, changed: outChanged } = patchOutcomes(
    template.outcomes,
    label,
    patchFa,
  );
  if (!outChanged) {
    console.log(`${templateId}: already ok`);
    return { template, patched: false };
  }

  console.log(
    `${templateId}: will patch outcome «${label}»` +
      (dryRun ? " [dry-run]" : ""),
  );
  const sample = outcomes.find((o) => o.label === label)?.fieldAccess;
  console.log("  visible:", sample?.visibleFieldIds);
  console.log("  required:", sample?.requiredFieldIds);

  if (!dryRun) {
    await api(`automation_task_templates?id=eq.${templateId}`, {
      method: "PATCH",
      body: JSON.stringify({
        outcomes,
        updated_at: new Date().toISOString(),
      }),
    });
  }
  return { template: { ...template, outcomes }, patched: true };
}

async function patchOpenTasks(templateId, label, patchFa) {
  const tasks = await api(
    `automation_tasks?template_id=eq.${templateId}&status=in.(pending,returned)&select=id,name,status,config`,
  );
  let n = 0;
  for (const task of tasks || []) {
    const cfg = task.config || {};
    const sourceOutcomes = Array.isArray(cfg.outcomes) ? cfg.outcomes : null;
    if (!sourceOutcomes) continue;
    const { outcomes, changed } = patchOutcomes(sourceOutcomes, label, patchFa);
    if (!changed) continue;
    n += 1;
    console.log(
      `  task ${task.id} (${task.status})` + (dryRun ? " [dry-run]" : ""),
    );
    if (!dryRun) {
      await api(`automation_tasks?id=eq.${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          config: { ...cfg, outcomes },
          updated_at: new Date().toISOString(),
        }),
      });
    }
  }
  console.log(`${templateId}: open tasks patched ${n}/${(tasks || []).length}`);
}

async function assertLeadFields() {
  const rows = await api(`entities?select=definition&definition->>name=eq.Лид`);
  // PostgREST filter on jsonb may differ — fall back to scan.
  let fields = rows?.[0]?.definition?.fields;
  if (!fields) {
    const all = await api(`entities?select=id,definition`);
    const lead = (all || []).find((e) => e.definition?.name === "Лид");
    fields = lead?.definition?.fields || [];
  }
  const byId = new Map(fields.map((f) => [f.id, f]));
  if (!byId.has(LEAD_CONTACT)) {
    throw new Error(`Lead missing Контакт field ${LEAD_CONTACT}`);
  }
  if (!byId.has(GIP_ASSIGN_DATE)) {
    throw new Error(`Lead missing Дата назначения ГИПа ${GIP_ASSIGN_DATE}`);
  }
  console.log(
    `Lead fields ok: Контакт=${byId.get(LEAD_CONTACT).name}, assign=${byId.get(GIP_ASSIGN_DATE).name}`,
  );
}

async function main() {
  if (!base || !key)
    throw new Error("Missing SUPABASE URL or service role key");
  await assertLeadFields();
  await patchTemplate(STEP2, "Готово", patchStep2Access);
  await patchOpenTasks(STEP2, "Готово", patchStep2Access);
  await patchTemplate(STEP3, "Берем в работу", patchStep3TakeAccess);
  await patchOpenTasks(STEP3, "Берем в работу", patchStep3TakeAccess);
  console.log(dryRun ? "dry-run done" : "ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
