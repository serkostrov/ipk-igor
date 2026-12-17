/**
 * Standalone CLI generator: writes formula parity cases JSON evaluated with
 * the TS formula engine (`@/entities/entity/model/formula`).
 *
 * Usage (from repo root):
 *   npx --yes vite-node src/entities/entity/__sql_tests__/formula-parity/gen-formula-cases.ts
 * Env vars: FORMULA_SEED, FORMULA_COUNT, FORMULA_OUT.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateFormulaCases } from "./generate-cases";

const seed = Number(process.env.FORMULA_SEED ?? 20261215);
const count = Number(process.env.FORMULA_COUNT ?? 4000);
const outPath =
  process.env.FORMULA_OUT ??
  fileURLToPath(new URL("./cases.json", import.meta.url));

const cases = generateFormulaCases(seed, count);
writeFileSync(outPath, JSON.stringify(cases));
const ok = cases.filter((c) => c.parse.ok).length;
console.log(
  `seed=${seed} cases=${cases.length}, parse ok=${ok}, parse errors=${cases.length - ok} -> ${outPath}`,
);
