/**
 * C-06 п.6: `tkp_sync_finance_to_hosts` and its triggers (SQL) — the former
 * browser sync of planned indicators (`syncTkpFinanceIndicatorsToHosts` after a
 * saved price revision, `ensureHostFinanceFromLinkedTkp` on a Deal/Lead card open).
 * Indicators and the number format are compared with the browser helpers
 * (`extractTkpFinanceIndicators`, `serializeEntityDecimal`).
 *
 * Run: npm run test:sql
 */
import type { PGlite } from "@electric-sql/pglite";
import { serializeEntityDecimal } from "@/entities/entity/model/field";
import {
  loadMigration,
  newPgLite,
  runJson,
} from "@/entities/entity/__sql_tests__/sql-test-utils";
import {
  createChecker,
  entity,
  errorOf,
  USERS,
  type FieldSpec,
  type RecordSpec,
} from "@/entities/automation/__sql_tests__/rich-actions-harness";
import { extractTkpFinanceIndicators } from "./sync-tkp-finance-indicators";

const MIGRATIONS = [
  "20261217203001_er_10_formula.sql",
  "20261218172001_er_20_viewer.sql",
  "20261218192001_er_30_visibility.sql",
  "20261221140000_automation_tasks_queue_visibility.sql",
  "20261221140001_er_50_cells.sql",
  "20261221150001_er_40_conditions.sql",
  "20261221161001_er_60_labels.sql",
  "20261221163001_er_70_read_rpc.sql",
  "20261221170001_er_70c_by_ids_get.sql",
  "20261222210000_formula_duration.sql",
  "20261222211000_dev_request_time_to_publish.sql",
  "20261223172000_formula_date_parts.sql",
  "20261223190001_er_50b_cells.sql",
  "20261225200001_er_80_write_rpc.sql",
] as const;
const MIGRATION = "20261231235600_tkp_sync_finance_to_hosts.sql";

// Not in the shared schema stub: only the columns the sync reads or the test updates.
const REVISIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS public.tkp_price_revisions (
    id uuid PRIMARY KEY,
    entity_id text NOT NULL,
    record_id text NOT NULL,
    revision_number integer NOT NULL,
    calculation_snapshot jsonb,
    gip_calculation_snapshot jsonb,
    created_by_name text
  );
`;

// ---- world -----------------------------------------------------------------

const TKP = "entity-tkp";
const LEADS = "entity-leads";
const DEALS = "entity-deals";

type NumberFieldSpec = FieldSpec & { decimals?: number };

const COST = { type: "number", name: "Плановая себестоимость" };
const DEAL_FIELDS: NumberFieldSpec[] = [
  { id: "f-d-name", type: "text", name: "Название", locked: true },
  { id: "f-d-lead", type: "relation", name: "Лид", relationEntityId: LEADS },
  { id: "f-d-cost", ...COST, decimals: 0 },
  { id: "f-d-hours", type: "number", name: "  плановые   ЧАСЫ ", decimals: 1 },
  { id: "f-d-amount", type: "number", name: "Сумма без НДС" },
  { id: "f-d-frozen", type: "boolean", name: "Заморожено" },
];
const ENTITIES = [
  entity(USERS, "Пользователи", [
    { id: "f-u-name", type: "text", name: "ФИО", locked: true },
  ]),
  entity(LEADS, "Лид", [
    { id: "f-l-name", type: "text", name: "Название", locked: true },
    { id: "f-l-cost", ...COST },
    // Computed: the sync must not write it.
    { id: "f-l-hours", type: "formula", name: "Плановые часы" },
    { id: "f-l-amount", type: "number", name: "Сумма (без НДС)" },
  ]),
  entity(DEALS, "Сделка", DEAL_FIELDS, { namePlural: "Сделки" }),
  entity(
    TKP,
    "Разбор ТКП",
    [
      { id: "f-t-name", type: "text", name: "Название", locked: true },
      {
        id: "f-t-lead",
        type: "relation",
        name: "Лид",
        relationEntityId: LEADS,
      },
      {
        id: "f-t-deal",
        type: "relation",
        name: "Сделка",
        relationEntityId: DEALS,
      },
    ],
    { namePlural: "Разборы ТКП" },
  ),
];

const RECORDS: RecordSpec[] = [
  ["lead-1", LEADS, {}],
  ["lead-2", LEADS, {}],
  ["deal-a", DEALS, { "f-d-lead": "lead-1" }],
  ["deal-b", DEALS, { "f-d-lead": "lead-1", "f-d-amount": "500,00" }],
  ["deal-direct", DEALS, {}],
  ["deal-frozen", DEALS, { "f-d-lead": "lead-1", "f-d-frozen": "true" }],
  ["deal-other", DEALS, { "f-d-lead": "lead-2" }],
  ["tkp-1", TKP, { "f-t-lead": "lead-1", "f-t-deal": "deal-direct" }],
  ["tkp-old", TKP, { "f-t-lead": "lead-2" }],
  ["tkp-new", TKP, { "f-t-lead": "lead-2" }],
  ["tkp-free", TKP, {}],
];

const GIP = { totalHours: 120.25, costWithFixed: 98765.4321 };
const CALC = { costWithFixed: 1, totalBeforeVat: 150000.5 };

async function seed(db: PGlite): Promise<void> {
  await db.exec(`
    DELETE FROM public.tkp_price_revisions;
    DELETE FROM public.entities;
    DELETE FROM public.entity_records;
  `);
  for (const [index, item] of ENTITIES.entries()) {
    await db.query(
      `INSERT INTO public.entities (id, definition, published_version, created_at)
       VALUES ($1, $2::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz + make_interval(secs => $3))`,
      [item.id, JSON.stringify(item), index],
    );
  }
  for (const [index, [id, entityId, values]] of RECORDS.entries()) {
    await insertRecord(db, id, entityId, values, index);
  }
}

function insertRecord(
  db: PGlite,
  id: string,
  entityId: string,
  values: object,
  index = 100,
) {
  return db.query(
    `INSERT INTO public.entity_records (id, entity_id, field_values, created_at, updated_at, schema_version)
     VALUES ($1, $2, $3::jsonb, '2026-06-01T00:00:00Z'::timestamptz + make_interval(secs => $4), '2026-06-10T10:00:00Z', 1)`,
    [id, entityId, JSON.stringify(values), index],
  );
}

let revisionSeq = 0;
function addRevision(
  db: PGlite,
  recordId: string,
  revisionNumber: number,
  calculation: object | null,
  gip: object | null,
) {
  revisionSeq += 1;
  const id = `00000000-0000-4000-8000-${String(revisionSeq).padStart(12, "0")}`;
  return db.query(
    `INSERT INTO public.tkp_price_revisions
       (id, entity_id, record_id, revision_number, calculation_snapshot, gip_calculation_snapshot)
     VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [
      id,
      TKP,
      recordId,
      revisionNumber,
      calculation && JSON.stringify(calculation),
      gip && JSON.stringify(gip),
    ],
  );
}

async function values(db: PGlite, id: string): Promise<Record<string, string>> {
  return runJson<Record<string, string>>(
    db,
    "SELECT field_values FROM public.entity_records WHERE id = $1",
    [id],
  );
}

async function patchRecord(db: PGlite, id: string, patch: object) {
  await db.query(
    `UPDATE public.entity_records SET field_values = field_values || $2::jsonb WHERE id = $1`,
    [id, JSON.stringify(patch)],
  );
}

function pick(
  row: Record<string, string>,
  keys: string[],
): Record<string, string | null> {
  return Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));
}

const LEAD_KEYS = ["f-l-cost", "f-l-hours", "f-l-amount"];
const DEAL_KEYS = ["f-d-cost", "f-d-hours", "f-d-amount"];

// ---- run ---------------------------------------------------------------------

async function main(): Promise<void> {
  const db = await newPgLite(MIGRATIONS);
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;
  `);
  await db.exec(REVISIONS_TABLE);
  // Idempotent: a second run must not fail.
  for (let pass = 0; pass < 2; pass++) await db.exec(loadMigration(MIGRATION));

  const check = createChecker("tkp-sync-finance");

  // ---- indicators = extractTkpFinanceIndicators ----
  for (const [label, calc, gip] of [
    ["both", CALC, GIP],
    ["commercial only", CALC, null],
    ["gip only", null, GIP],
    ["gip without cost", CALC, { totalHours: 8 }],
    ["strings are not numbers", { totalBeforeVat: "5" }, { totalHours: "8" }],
    ["empty", {}, {}],
  ] as const) {
    const sql = await runJson(
      db,
      "SELECT public.tkp_fin_extract($1::jsonb, $2::jsonb)",
      [JSON.stringify(calc), gip && JSON.stringify(gip)],
    );
    check.expectEqual(
      `extract: ${label}`,
      sql,
      extractTkpFinanceIndicators({
        commercial: calc as never,
        gipCalculation: gip as never,
      }),
    );
  }

  // ---- number format = serializeEntityDecimal ----
  for (const value of [1234.5678, 0, 1000000, -15.25, 7.5, -7.5, 0.125]) {
    for (const decimals of [undefined, 0, 1, 2, 3, 12, -1, 2.7]) {
      const sql = await runJson<string>(
        db,
        "SELECT to_jsonb(public.tkp_fin_decimal($1::numeric, $2::jsonb))",
        [value, decimals === undefined ? null : JSON.stringify(decimals)],
      );
      check.expectEqual(
        `decimal ${value} / ${decimals}`,
        sql,
        serializeEntityDecimal(value, decimals as never),
      );
    }
  }

  // ---- a saved price revision overwrites ----
  await seed(db);
  await addRevision(db, "tkp-1", 1, CALC, GIP);
  check.expectEqual(
    "revision: lead (computed hours skipped, empty amount filled)",
    pick(await values(db, "lead-1"), LEAD_KEYS),
    { "f-l-cost": "98765,43", "f-l-hours": null, "f-l-amount": "150000,50" },
  );
  check.expectEqual(
    "revision: the deal of the TKP",
    pick(await values(db, "deal-direct"), DEAL_KEYS),
    { "f-d-cost": "98765", "f-d-hours": "120,3", "f-d-amount": "150000,50" },
  );
  check.expectEqual(
    "revision: a deal of the lead",
    pick(await values(db, "deal-a"), DEAL_KEYS),
    { "f-d-cost": "98765", "f-d-hours": "120,3", "f-d-amount": "150000,50" },
  );
  check.expectEqual(
    "revision: the amount is kept when filled",
    pick(await values(db, "deal-b"), DEAL_KEYS),
    { "f-d-cost": "98765", "f-d-hours": "120,3", "f-d-amount": "500,00" },
  );
  check.expectEqual(
    "revision: a frozen deal is not changed",
    pick(await values(db, "deal-frozen"), DEAL_KEYS),
    { "f-d-cost": null, "f-d-hours": null, "f-d-amount": null },
  );
  check.expectEqual(
    "revision: a deal of another lead is not changed",
    pick(await values(db, "deal-other"), DEAL_KEYS),
    { "f-d-cost": null, "f-d-hours": null, "f-d-amount": null },
  );

  await addRevision(
    db,
    "tkp-1",
    2,
    { totalBeforeVat: 9 },
    { totalHours: 10, costWithFixed: 20 },
  );
  check.expectEqual(
    "revision 2: overwrites cost and hours, keeps the amount",
    pick(await values(db, "deal-a"), DEAL_KEYS),
    { "f-d-cost": "20", "f-d-hours": "10,0", "f-d-amount": "150000,50" },
  );
  await db.query(
    `UPDATE public.tkp_price_revisions SET gip_calculation_snapshot = '{"totalHours": 11, "costWithFixed": 21}'::jsonb
     WHERE record_id = 'tkp-1' AND revision_number = 2`,
  );
  check.expectEqual(
    "revision edited: overwrites",
    pick(await values(db, "deal-a"), DEAL_KEYS),
    { "f-d-cost": "21", "f-d-hours": "11,0", "f-d-amount": "150000,50" },
  );
  await patchRecord(db, "deal-a", { "f-d-cost": "1" });
  await db.query(
    `UPDATE public.tkp_price_revisions SET created_by_name = 'x' WHERE record_id = 'tkp-1'`,
  );
  check.expectEqual(
    "revision: another column does not sync",
    (await values(db, "deal-a"))["f-d-cost"],
    "1",
  );
  await addRevision(db, "tkp-1", 3, {}, {});
  check.expectEqual(
    "revision without indicators: nothing written",
    (await values(db, "deal-a"))["f-d-cost"],
    "1",
  );

  // ---- a new deal / its «Лид» changed: fill only empty ----
  await seed(db);
  await addRevision(db, "tkp-old", 1, CALC, GIP);
  await addRevision(db, "tkp-new", 1, null, {
    totalHours: 5,
    costWithFixed: 6,
  });
  await insertRecord(db, "deal-new", DEALS, {
    "f-d-lead": "lead-2",
    "f-d-cost": "777",
  });
  check.expectEqual(
    "new deal: empty fields from the newest TKP of its lead",
    pick(await values(db, "deal-new"), DEAL_KEYS),
    { "f-d-cost": "777", "f-d-hours": "5,0", "f-d-amount": null },
  );
  // The newest TKP's latest revision has no indicators.
  await addRevision(db, "tkp-new", 2, {}, {});
  await insertRecord(db, "deal-new-2", DEALS, { "f-d-lead": "lead-2" });
  check.expectEqual(
    "new deal: a newer TKP without indicators is skipped",
    pick(await values(db, "deal-new-2"), DEAL_KEYS),
    { "f-d-cost": "98765", "f-d-hours": "120,3", "f-d-amount": "150000,50" },
  );
  await insertRecord(db, "deal-new-3", DEALS, {});
  check.expectEqual(
    "new deal without a lead: nothing written",
    pick(await values(db, "deal-new-3"), DEAL_KEYS),
    { "f-d-cost": null, "f-d-hours": null, "f-d-amount": null },
  );
  await patchRecord(db, "deal-new-3", { "f-d-name": "x" });
  check.expectEqual(
    "deal: another field changed — nothing written",
    (await values(db, "deal-new-3"))["f-d-cost"] ?? null,
    null,
  );
  await patchRecord(db, "deal-new-3", { "f-d-lead": "lead-2" });
  check.expectEqual(
    "deal: «Лид» set — filled",
    (await values(db, "deal-new-3"))["f-d-cost"],
    "98765",
  );
  // A TKP linked to the deal itself wins over the TKP of its lead.
  await addRevision(db, "tkp-free", 1, null, {
    totalHours: 1,
    costWithFixed: 2,
  });
  await patchRecord(db, "tkp-free", { "f-t-deal": "deal-new-4" });
  await insertRecord(db, "deal-new-4", DEALS, { "f-d-lead": "lead-2" });
  check.expectEqual(
    "new deal: its own TKP first",
    (await values(db, "deal-new-4"))["f-d-cost"],
    "2",
  );

  // ---- TKP links changed: fill only empty ----
  await seed(db);
  await addRevision(db, "tkp-free", 1, CALC, GIP);
  await patchRecord(db, "deal-other", { "f-d-cost": "5" });
  await patchRecord(db, "tkp-free", { "f-t-name": "renamed" });
  check.expectEqual(
    "tkp: another field changed — nothing written",
    pick(await values(db, "lead-2"), LEAD_KEYS),
    { "f-l-cost": null, "f-l-hours": null, "f-l-amount": null },
  );
  await patchRecord(db, "tkp-free", { "f-t-lead": "lead-2" });
  check.expectEqual(
    "tkp: «Лид» set — the lead filled",
    pick(await values(db, "lead-2"), LEAD_KEYS),
    { "f-l-cost": "98765,43", "f-l-hours": null, "f-l-amount": "150000,50" },
  );
  check.expectEqual(
    "tkp: «Лид» set — a deal of the lead keeps its values",
    pick(await values(db, "deal-other"), DEAL_KEYS),
    { "f-d-cost": "5", "f-d-hours": "120,3", "f-d-amount": "150000,50" },
  );
  await patchRecord(db, "tkp-free", { "f-t-deal": "deal-direct" });
  check.expectEqual(
    "tkp: «Сделка» set — the deal filled",
    (await values(db, "deal-direct"))["f-d-cost"],
    "98765",
  );

  // ---- the command itself ----
  await seed(db);
  await addRevision(db, "tkp-1", 1, CALC, GIP);
  await patchRecord(db, "deal-a", { "f-d-cost": "1" });
  await db.query(
    "SELECT public.tkp_sync_finance_to_hosts('tkp-1', 'fill-empty')",
  );
  check.expectEqual(
    "command: fill-empty keeps values",
    (await values(db, "deal-a"))["f-d-cost"],
    "1",
  );
  await db.query(
    "SELECT public.tkp_sync_finance_to_hosts('tkp-1', 'overwrite')",
  );
  check.expectEqual(
    "command: overwrite",
    (await values(db, "deal-a"))["f-d-cost"],
    "98765",
  );
  await db.query(
    "SELECT public.tkp_sync_finance_to_hosts('lead-1', 'overwrite')",
  );
  check.expectEqual(
    "command: not a TKP — no-op",
    (await values(db, "deal-a"))["f-d-cost"],
    "98765",
  );
  for (const mode of ["merge", null]) {
    check.expectEqual(
      `command: mode ${mode}`,
      (
        await errorOf(() =>
          db.query("SELECT public.tkp_sync_finance_to_hosts('tkp-1', $1)", [
            mode,
          ]),
        )
      ).includes("Invalid p_mode"),
      true,
    );
  }

  // ---- a sync failure does not block the source ----
  await seed(db);
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.tkp_fin_latest_indicators(p_entity_id text, p_record_id text)
    RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
  `);
  await addRevision(db, "tkp-1", 1, CALC, GIP);
  await patchRecord(db, "tkp-free", { "f-t-lead": "lead-2" });
  await insertRecord(db, "deal-new", DEALS, { "f-d-lead": "lead-1" });
  check.expectEqual(
    "failure: the revision, the TKP and the deal are saved",
    await runJson(
      db,
      `SELECT jsonb_build_object(
         'revisions', (SELECT count(*) FROM public.tkp_price_revisions),
         'tkpLead', (SELECT field_values ->> 'f-t-lead' FROM public.entity_records WHERE id = 'tkp-free'),
         'deal', (SELECT count(*) FROM public.entity_records WHERE id = 'deal-new'))`,
    ),
    { revisions: 1, tkpLead: "lead-2", deal: 1 },
  );
  await db.exec(loadMigration(MIGRATION));

  // ---- grants ----
  check.expectEqual(
    "grants: no direct calls",
    await runJson(
      db,
      `SELECT jsonb_build_object(
         'auth', has_function_privilege('authenticated', 'public.tkp_sync_finance_to_hosts(text, text)', 'execute'),
         'anon', has_function_privilege('anon', 'public.tkp_sync_finance_to_hosts(text, text)', 'execute'),
         'apply', has_function_privilege('authenticated', 'public.tkp_fin_apply(text, text, jsonb, text)', 'execute'))`,
    ),
    { auth: false, anon: false, apply: false },
  );

  check.finish();
}

await main();
