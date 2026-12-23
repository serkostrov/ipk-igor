/**
 * SQL formula evaluator parity tests (Stream A, A-06) on in-memory PGlite.
 * Verifies 100% parity of `er_formula_parse`, `er_formula_eval`, and
 * `er_formula_cell_value` against the TypeScript engine (`formula.ts`),
 * plus documented divergences (D-1, D-2, D-5) and `roundComputed` semantics.
 *
 * Run: npm run test:sql
 * Optional env: FORMULA_SEED=<int> FORMULA_COUNT=<int>
 */
import type { SqlTestSmokeFixture } from "../__sql_tests__/fixtures/smoke-fixture";
import {
  generateFormulaCases,
  type FormulaParityCase,
} from "../__sql_tests__/formula-parity/generate-cases";
import {
  assertJsonEqual,
  loadFixture,
  newPgLite,
  runJson,
  setTestAuthUid,
} from "../__sql_tests__/sql-test-utils";
import type { FormulaValue } from "./formula";

const FORMULA_MIGRATION = "20261217203001_er_10_formula.sql";
const FORMULA_DURATION_MIGRATION = "20261222210000_formula_duration.sql";
const FORMULA_DATE_PARTS_MIGRATION = "20261223172000_formula_date_parts.sql";
const BATCH_SIZE = 200;

type SqlParseResult =
  { ok: true; refs: string[] } | { ok: false; error: string };

type BatchRow = {
  i: number;
  expr: string;
  p: SqlParseResult;
  v: FormulaValue;
  cv: FormulaValue;
};

function sameFormulaValue(a: FormulaValue, b: FormulaValue): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
}

function assertParityCase(
  row: BatchRow,
  expectedCase: FormulaParityCase,
): string | null {
  const tsParse = expectedCase.parse;
  const sqlParse = row.p;
  if (tsParse.ok !== sqlParse.ok) {
    return `parse ok mismatch for ${JSON.stringify(row.expr)}: TS=${tsParse.ok}, SQL=${sqlParse.ok}`;
  }
  if (!tsParse.ok && !sqlParse.ok) {
    if (tsParse.error !== sqlParse.error) {
      return `parse error mismatch for ${JSON.stringify(row.expr)}: TS=${JSON.stringify(tsParse.error)}, SQL=${JSON.stringify(sqlParse.error)}`;
    }
    return null;
  }
  if (tsParse.ok && sqlParse.ok) {
    if (JSON.stringify(tsParse.refs) !== JSON.stringify(sqlParse.refs)) {
      return `refs mismatch for ${JSON.stringify(row.expr)}: TS=${JSON.stringify(tsParse.refs)}, SQL=${JSON.stringify(sqlParse.refs)}`;
    }
    if (!sameFormulaValue(expectedCase.expected, row.v)) {
      return `eval mismatch for ${JSON.stringify(row.expr)}: expected=${JSON.stringify(expectedCase.expected)}, got=${JSON.stringify(row.v)}, values=${JSON.stringify(expectedCase.values)}, today=${expectedCase.today}`;
    }
    if (!sameFormulaValue(expectedCase.expectedCell, row.cv)) {
      return `cell value mismatch for ${JSON.stringify(row.expr)}: expectedCell=${JSON.stringify(expectedCase.expectedCell)}, gotCell=${JSON.stringify(row.cv)}, values=${JSON.stringify(expectedCase.values)}, today=${expectedCase.today}`;
    }
  }
  return null;
}

async function main() {
  const seed = Number(process.env.FORMULA_SEED ?? 20261215);
  const count = Number(process.env.FORMULA_COUNT ?? 1500);

  const fixture = await loadFixture<SqlTestSmokeFixture>("smoke-fixture");
  const db = await newPgLite([
    FORMULA_MIGRATION,
    FORMULA_DURATION_MIGRATION,
    FORMULA_DATE_PARTS_MIGRATION,
  ]);

  try {
    // 1. Harness smoke assertions (from A-05).
    await setTestAuthUid(db, fixture.authUid);
    const uid = await runJson<string>(db, "SELECT auth.uid()::text");
    assertJsonEqual(uid, fixture.authUid, "auth.uid() reads test.auth_uid GUC");

    await db.query(
      "INSERT INTO public.entities (id, definition) VALUES ($1, $2::jsonb)",
      [
        fixture.entityId,
        JSON.stringify({ id: fixture.entityId, name: "Smoke" }),
      ],
    );
    await db.query(
      "INSERT INTO public.entity_records (id, entity_id, field_values) VALUES ($1, $2, $3::jsonb)",
      [fixture.recordId, fixture.entityId, JSON.stringify(fixture.fieldValues)],
    );
    const loaded = await runJson<Record<string, string>>(
      db,
      "SELECT field_values FROM public.entity_records WHERE id = $1",
      [fixture.recordId],
    );
    assertJsonEqual(
      loaded,
      fixture.fieldValues,
      "entity_records round-trip in PGlite",
    );

    // 2. Explicit `er_formula_cell_value` rounding & passthrough tests.
    const cellChecks: Array<{
      label: string;
      expr: string;
      values?: Record<string, FormulaValue>;
      today?: string;
      expected: FormulaValue;
    }> = [
      { label: "0.1 + 0.2 -> 0.3", expr: "0.1 + 0.2", expected: 0.3 },
      {
        label: "rounds 9th decimal up",
        expr: "1 + 0.000000005",
        expected: 1.00000001,
      },
      {
        label: "rounds negative half toward +inf like Math.round",
        expr: "-1 - 0.000000005",
        expected: -1,
      },
      {
        label: "truncates 9th decimal below half",
        expr: "1 + 0.000000004",
        expected: 1,
      },
      {
        label: "string result passes through unchanged",
        expr: 'IF(1; "2024-05-17"; "other")',
        expected: "2024-05-17",
      },
      {
        label: "boolean result passes through unchanged",
        expr: "10 > 5",
        expected: true,
      },
      {
        label: "division by zero returns null",
        expr: "10 / 0",
        expected: null,
      },
      {
        label: "invalid formula returns null",
        expr: "1 + (",
        expected: null,
      },
      {
        label: "small number formats in decimal like JS String(7e-6)",
        expr: '"2024-01-01" < (7 * 0.000001)',
        expected: false,
      },
    ];

    for (const check of cellChecks) {
      const actual = await runJson<FormulaValue>(
        db,
        "SELECT er_formula_cell_value($1, $2::jsonb, $3)",
        [
          check.expr,
          JSON.stringify(check.values ?? {}),
          check.today ?? "2025-06-15",
        ],
      );
      assertJsonEqual(
        actual,
        check.expected,
        `er_formula_cell_value: ${check.label}`,
      );
    }

    // 3. Documented divergences §13 (D-1, D-2, D-5).
    // D-1: date ± huge/infinite shift returns null in SQL instead of hanging TS.
    const d1Cases = [
      '"2024-05-17" + 99999999',
      '"2024-05-17" - 99999999',
      'WORKDAY("2024-05-17"; 99999999)',
      'WORKDAY("2024-05-17"; -99999999)',
    ];
    for (const expression of d1Cases) {
      const actual = await runJson<FormulaValue>(
        db,
        "SELECT er_formula_eval($1, '{}'::jsonb, '2025-06-15')",
        [expression],
      );
      assertJsonEqual(actual, null, `D-1 out-of-range shift: ${expression}`);
    }
    // D-1 note: ADDDAYS with out-of-range/NaN shift mirrors JS "NaN-NaN-NaN".
    const addDaysOverflow = await runJson<FormulaValue>(
      db,
      `SELECT er_formula_eval('ADDDAYS("2024-05-17"; 99999999)', '{}'::jsonb, '2025-06-15')`,
    );
    assertJsonEqual(
      addDaysOverflow,
      "NaN-NaN-NaN",
      "D-1 ADDDAYS overflow mirrors JS NaN-NaN-NaN",
    );

    // D-2: WORKDAY with NaN shift keeps the original date.
    const d2Workday = await runJson<FormulaValue>(
      db,
      `SELECT er_formula_eval('WORKDAY("2024-05-17"; "abc")', '{}'::jsonb, '2025-06-15')`,
    );
    assertJsonEqual(
      d2Workday,
      "2024-05-17",
      "D-2 WORKDAY NaN shift keeps date",
    );

    // D-5: JS rollover for invalid calendar date "2024-13-45" -> 2025-02-14.
    const d5Rollover = await runJson<FormulaValue>(
      db,
      `SELECT er_formula_eval('ADDDAYS("2024-13-45"; 0)', '{}'::jsonb, '2025-06-15')`,
    );
    assertJsonEqual(
      d5Rollover,
      "2025-02-14",
      "D-5 invalid date rolls over like JS Date",
    );

    // 4. Full differential parity suite (hand-picked + seeded random cases).
    const cases = generateFormulaCases(seed, count);
    const failures: string[] = [];

    for (let offset = 0; offset < cases.length; offset += BATCH_SIZE) {
      const batch = cases.slice(offset, offset + BATCH_SIZE).map((c) => ({
        expr: c.expr,
        values: c.values,
        today: c.today,
      }));
      const res = await db.query<BatchRow>(
        `SELECT
           (ordinality::int - 1) AS i,
           c->>'expr' AS expr,
           er_formula_parse(c->>'expr') AS p,
           er_formula_eval(c->>'expr', c->'values', c->>'today') AS v,
           er_formula_cell_value(c->>'expr', c->'values', c->>'today') AS cv
         FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(c, ordinality)`,
        [JSON.stringify(batch)],
      );
      for (const row of res.rows) {
        const expectedCase = cases[offset + row.i]!;
        const err = assertParityCase(row, expectedCase);
        if (err) failures.push(err);
      }
    }

    if (failures.length > 0) {
      const preview = failures.slice(0, 15).join("\n  ");
      throw new Error(
        `Formula SQL parity failed (${failures.length}/${cases.length} mismatches, seed=${seed}):\n  ${preview}`,
      );
    }

    const durationCases = [
      {
        expr: 'DURATION({{start}}; {{end}})',
        values: { start: "2026-12-16T10:00", end: "2026-12-17T13:00" },
        expected: "1 день 3 часа",
      },
      {
        expr: 'СРОК({{start}}; {{end}})',
        values: { start: "2026-12-18T18:00", end: "2026-12-21T10:00" },
        expected: "2 дня 16 часов",
      },
      {
        expr: 'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")',
        values: { assigned: "2026-12-16T10:00" },
        expected: "Не опубликовано",
      },
      {
        expr: 'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")',
        values: { published: "2026-12-17T13:00" },
        expected: "Нет даты назначения",
      },
    ] as const;
    for (const item of durationCases) {
      const sqlValue = await runJson<FormulaValue>(
        db,
        `select er_formula_eval($1, $2::jsonb, $3)`,
        [item.expr, JSON.stringify(item.values), "2026-12-22"],
      );
      if (sqlValue !== item.expected) {
        throw new Error(
          `DURATION mismatch for ${item.expr}: SQL=${JSON.stringify(sqlValue)}, expected=${JSON.stringify(item.expected)}`,
        );
      }
    }

    const dateCases = [
      { expr: "YEAR(TODAY())", expected: 2026 },
      { expr: "MONTH(TODAY())", expected: 12 },
      { expr: "DAY(TODAY())", expected: 23 },
      { expr: "DATE(2026; 12; 15)", expected: "2026-12-15" },
      { expr: "EOMONTH(TODAY())", expected: "2026-12-31" },
      { expr: "КОНЕЦМЕСЯЦА(ДАТА(2027; 2; 1))", expected: "2027-02-28" },
      { expr: "DATE(2026; 2; 30)", expected: null },
    ] as const;
    for (const item of dateCases) {
      const sqlValue = await runJson<FormulaValue>(
        db,
        `select er_formula_eval($1, '{}'::jsonb, $2)`,
        [item.expr, "2026-12-23"],
      );
      if (sqlValue !== item.expected) {
        throw new Error(
          `DATE mismatch for ${item.expr}: SQL=${JSON.stringify(sqlValue)}, expected=${JSON.stringify(item.expected)}`,
        );
      }
    }

    console.log(
      `formula.sql.test: PASS (${cases.length} parity cases, seed=${seed}, 0 mismatches)`,
    );
  } finally {
    await db.close();
  }
}

await main();
