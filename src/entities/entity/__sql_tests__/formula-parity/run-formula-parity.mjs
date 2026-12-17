/**
 * Standalone differential parity runner for `20261217203001_er_10_formula.sql`.
 * Reads JSON cases produced by `gen-formula-cases.ts` and verifies 100% parity
 * of `er_formula_parse`, `er_formula_eval`, and `er_formula_cell_value` on PGlite.
 *
 * Usage (from repo root):
 *   node src/entities/entity/__sql_tests__/formula-parity/run-formula-parity.mjs [maxShownFails]
 * Env vars: FORMULA_CASES, FORMULA_MIGRATION.
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATION_FILE =
  process.env.FORMULA_MIGRATION ?? "20261217203001_er_10_formula.sql";
const CASES_PATH =
  process.env.FORMULA_CASES ??
  fileURLToPath(new URL("./cases.json", import.meta.url));

const db = new PGlite();
const sqlPath = path.join(
  process.cwd(),
  "supabase",
  "migrations",
  MIGRATION_FILE,
);
const sqlText = readFileSync(sqlPath, "utf8");

try {
  await db.exec(sqlText);
} catch (err) {
  const at = Number(err?.position) || 0;
  console.error(
    "SQL ERROR:",
    err?.message,
    "| code",
    err?.code,
    "| near:",
    JSON.stringify(sqlText.slice(Math.max(0, at - 200), at + 60)),
  );
  await db.close();
  process.exit(1);
}

const cases = JSON.parse(readFileSync(CASES_PATH, "utf8"));
const rows = [];
const chunk = 200;

for (let i = 0; i < cases.length; i += chunk) {
  const slice = cases.slice(i, i + chunk);
  try {
    const r = await db.query(
      `select
         c->>'expr' as expr,
         c->'expected' as expected,
         c->'expectedCell' as expected_cell,
         c->'parse' as parse,
         er_formula_parse(c->>'expr') as p,
         er_formula_eval(c->>'expr', c->'values', c->>'today') as v,
         er_formula_cell_value(c->>'expr', c->'values', c->>'today') as cv,
         ordinality as i
       from jsonb_array_elements($1::jsonb) with ordinality as t(c, ordinality)`,
      [JSON.stringify(slice)],
    );
    rows.push(...r.rows.map((x) => ({ ...x, i: Number(x.i) - 1 + i })));
  } catch {
    for (let j = i; j < Math.min(i + chunk, cases.length); j++) {
      try {
        const r = await db.query(
          `select
             er_formula_parse($1) as p,
             er_formula_eval($1, $2::jsonb, $3) as v,
             er_formula_cell_value($1, $2::jsonb, $3) as cv`,
          [cases[j].expr, JSON.stringify(cases[j].values), cases[j].today],
        );
        rows.push({
          i: j,
          expr: cases[j].expr,
          expected: cases[j].expected,
          expected_cell: cases[j].expectedCell,
          parse: cases[j].parse,
          p: r.rows[0].p,
          v: r.rows[0].v,
          cv: r.rows[0].cv,
        });
      } catch (e2) {
        rows.push({
          i: j,
          expr: cases[j].expr,
          expected: cases[j].expected,
          expected_cell: cases[j].expectedCell,
          parse: cases[j].parse,
          p: {
            ok: cases[j].parse.ok,
            refs: cases[j].parse.refs,
            error: cases[j].parse.error,
          },
          v: `__SQL_ERROR__ ${e2?.message ?? String(e2)}`,
          cv: null,
          sqlError: true,
        });
      }
    }
  }
}

const kindOf = (v) => (v === null ? "null" : typeof v);
const same = (a, b) => {
  const ka = kindOf(a);
  const kb = kindOf(b);
  if (ka !== kb) return false;
  if (ka === "null") return true;
  if (ka === "number") {
    return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  return a === b;
};

let ok = 0;
const fails = [];
for (const r of rows) {
  const i = r.i;
  const p = r.parse;
  const q = r.p;
  const parseOk =
    p.ok === q.ok &&
    (p.ok
      ? JSON.stringify(p.refs) === JSON.stringify(q.refs)
      : p.error === q.error);
  const valOk = p.ok ? same(r.expected, r.v) : true;
  const cellOk =
    p.ok && r.expected_cell !== undefined ? same(r.expected_cell, r.cv) : true;
  if (parseOk && valOk && cellOk) {
    ok += 1;
  } else {
    fails.push({
      i,
      expr: r.expr,
      parse: p,
      gotParse: q,
      expected: r.expected,
      got: r.v,
      expectedCell: r.expected_cell,
      gotCell: r.cv,
      values: cases[i].values,
      today: cases[i].today,
      sqlError: Boolean(r.sqlError),
    });
  }
}

console.log(`cases ${rows.length}, ok ${ok}, FAIL ${fails.length}`);
const byKind = {};
for (const f of fails) {
  const refsEq =
    f.parse.ok &&
    f.gotParse.ok &&
    JSON.stringify(f.parse.refs) === JSON.stringify(f.gotParse.refs);
  const k = f.sqlError
    ? "sql-error"
    : f.parse.ok !== f.gotParse.ok
      ? "parse-ok-flag"
      : !f.parse.ok
        ? `parse-error-text: TS«${f.parse.error}» vs SQL«${f.gotParse.error}»`
        : !refsEq
          ? "refs"
          : !same(f.expected, f.got)
            ? "value"
            : "cell-value";
  byKind[k] = (byKind[k] || 0) + 1;
}
if (fails.length > 0) console.log(byKind);

const show = Number(process.argv[2] || 25);
for (const f of fails.slice(0, show)) {
  console.log(
    JSON.stringify({
      expr: f.expr,
      expected: f.expected,
      got: f.got,
      expectedCell: f.expectedCell,
      gotCell: f.gotCell,
      values: f.values,
      today: f.today,
      ...(f.parse.ok ? {} : { parse: f.parse, gotParse: f.gotParse }),
    }),
  );
}

await db.close();
if (fails.length > 0) process.exit(1);
