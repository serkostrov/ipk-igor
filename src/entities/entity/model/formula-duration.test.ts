/**
 * Run: npx --yes vite-node src/entities/entity/model/formula-duration.test.ts
 */
import { evaluateFormula, parseFormula } from "./formula";
import {
  formatFormulaDuration,
  formatFormulaDurationBetween,
  parseFormulaStamp,
} from "./formula-duration";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const exampleStart = parseFormulaStamp("2026-12-16T10:00");
const exampleEnd = parseFormulaStamp("2026-12-17T13:00");
assert(exampleStart?.hasTime === true, "example start has time");
assert(exampleEnd?.hasTime === true, "example end has time");
assert(
  formatFormulaDuration(exampleStart!.ms, exampleEnd!.ms) === "1 день 3 часа",
  "acceptance example: 16 Dec 10:00 → 17 Dec 13:00",
);

assert(
  formatFormulaDurationBetween("2026-12-16T10:00", "2026-12-17T13:00") ===
    "1 день 3 часа",
  "duration between stamps",
);

const friday = parseFormulaStamp("2026-12-18T18:00");
const monday = parseFormulaStamp("2026-12-21T10:00");
assert(
  formatFormulaDuration(friday!.ms, monday!.ms) === "2 дня 16 часов",
  "weekends count as calendar time",
);

assert(
  formatFormulaDurationBetween("2026-12-16T10:00", "2026-12-16T11:59") ===
    "0 дней 1 час",
  "minutes are not rounded up",
);

assert(
  formatFormulaDurationBetween("2026-12-16", "2026-12-17") === "1 день 0 часов",
  "date-only stamps use whole days",
);

assert(
  formatFormulaDurationBetween("2026-12-16T10:00", "2026-12-17") ===
    "1 день 0 часов",
  "mixed date-only publication does not invent hours",
);

assert(
  formatFormulaDurationBetween("2026-12-16T10:00", "2026-12-16T10:00") ===
    "0 дней 0 часов",
  "same stamp",
);

assert(
  formatFormulaDuration(
    parseFormulaStamp("2026-12-01T00:00")!.ms,
    parseFormulaStamp("2026-12-22T01:00")!.ms,
  ) === "21 день 1 час",
  "plural forms for 21",
);

const parsed = parseFormula(
  'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")',
);
assert(parsed.ok, "duration formula parses");

const values: Record<string, string> = {
  assigned: "2026-12-16T10:00",
  published: "2026-12-17T13:00",
};
assert(
  evaluateFormula(
    parsed.ok
      ? 'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")'
      : "",
    (id) => values[id] ?? null,
    "2026-12-22",
  ) === "1 день 3 часа",
  "formula returns acceptance duration",
);

assert(
  evaluateFormula(
    'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")',
    (id) => (id === "assigned" ? "2026-12-16T10:00" : null),
    "2026-12-22",
  ) === "Не опубликовано",
  "empty publication",
);

assert(
  evaluateFormula(
    'IF({{published}}; IF({{assigned}}; DURATION({{assigned}}; {{published}}); "Нет даты назначения"); "Не опубликовано")',
    (id) => (id === "published" ? "2026-12-17T13:00" : null),
    "2026-12-22",
  ) === "Нет даты назначения",
  "published without assignment",
);

const alias = parseFormula("СРОК({{assigned}}; {{published}})");
assert(alias.ok, "Russian alias parses");

console.log("formula-duration.test.ts OK");
