/**
 * Seeded differential-test generator for the TS formula engine
 * (`@/entities/entity/model/formula`). Used by both `formula.sql.test.ts`
 * and the standalone CLI `gen-formula-cases.ts`.
 */
import {
  evaluateFormula,
  parseFormula,
  type FormulaParseResult,
  type FormulaValue,
} from "@/entities/entity/model/formula";

export type FormulaParityCase = {
  expr: string;
  values: Record<string, FormulaValue>;
  today: string;
  expected: FormulaValue;
  expectedCell: FormulaValue;
  parse: FormulaParseResult;
};

/** Mirrors `roundComputed` in `src/entities/entity/model/field-value.ts`. */
export function roundFormulaComputed(value: FormulaValue): FormulaValue {
  if (typeof value !== "number") return value;
  return Math.round(value * 1e8) / 1e8;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIELD_IDS = ["f1", "f2", "f3", "f4", "f5", "f6"] as const;
const VALUE_POOL: readonly FormulaValue[] = [
  null,
  0,
  1,
  2.5,
  -4.5,
  100,
  0.1,
  123456.789,
  true,
  false,
  "",
  "  ",
  "\t",
  "abc",
  "ABC",
  "Abc",
  "12",
  "3,5",
  "1 000",
  "0",
  "-4.5",
  "1e3",
  "0x10",
  "2024-05-17",
  "17.05.2024",
  "2024-05-17T10:00",
  "2024-02-29",
  "2023-12-30",
  "true",
  "false",
  "12abc",
  "999999999999",
  "0.0000001",
  "0.000001",
  "1e21",
  " 2024-01-01 ",
  "2024-13-45",
];

const FN: ReadonlyArray<readonly [string, number]> = [
  ["IF", 3],
  ["ЕСЛИ", 3],
  ["MIN", 2],
  ["МИН", 3],
  ["MAX", 2],
  ["МАКС", 1],
  ["ROUND", 2],
  ["ОКРУГЛ", 1],
  ["ABS", 1],
  ["МОДУЛЬ", 1],
  ["COALESCE", 3],
  ["ПЕРВОЕ", 2],
  ["WORKDAYS", 2],
  ["РАБДНИ", 2],
  ["WORKDAY", 2],
  ["РАБДЕНЬ", 2],
  ["DAYS", 2],
  ["ДНИ", 2],
  ["ADDDAYS", 2],
  ["КАЛДНИ", 2],
  ["TODAY", 0],
  ["СЕГОДНЯ", 0],
];

const SEP = [";", ",", "; ", " ; "] as const;
const CMP = ["=", "!=", "<>", ">", "<", ">=", "<="] as const;
const ANDS = ["AND", "И", " and "] as const;
const ORS = ["OR", "ИЛИ"] as const;
const NOTS = ["NOT", "НЕ"] as const;

const HAND_EXPRESSIONS: readonly string[] = [
  "{{f1}} + 1",
  "{{f1}}+{{f2}}*2",
  "2*-3",
  "-2^2",
  "5/0",
  "0/0",
  "{{f1}} / {{f2}}",
  'IF({{f1}} > 10; "big"; "small")',
  "IF(1;2;3) + 1",
  "ROUND(2.5;0)",
  "ROUND(-2.5;0)",
  "ROUND(1.005;2)",
  "ROUND(3.14159;9)",
  "ROUND(3.14159;-3)",
  "МИН(1;2;3)",
  'МАКС("5";3)',
  'МИН("";"abc";2)',
  'ABS("-4,5")',
  'ABS("")',
  'ПЕРВОЕ(""; " "; 0; 7)',
  'ПЕРВОЕ(""; "a"; "b")',
  'РАБДНИ("2024-05-13";"2024-05-19")',
  'РАБДНИ("2024-05-17";"2024-05-13")',
  'РАБДНИ("13.05.2024";"19.05.2024")',
  'WORKDAYS("2024-05-17";"2024-05-17")',
  'РАБДЕНЬ("2024-05-17";1)',
  'РАБДЕНЬ("2024-05-17";0)',
  'РАБДЕНЬ("2024-05-18";1)',
  'РАБДЕНЬ("2024-05-13";-1)',
  'РАБДЕНЬ("2024-05-13";10)',
  'РАБДЕНЬ("2024-05-13";5)',
  'РАБДЕНЬ("2024-05-13";7)',
  'ДНИ("2024-05-13";"2024-05-19")',
  'ДНИ("2024-05-19";"2024-05-13")',
  'КАЛДНИ("2024-05-13";20)',
  'КАЛДНИ("2024-05-13";-3)',
  "СЕГОДНЯ()",
  '"2024-05-17" + 5',
  '"2024-05-17" + 1',
  '"2024-05-17" + 0',
  '"2024-05-18" + 1',
  '"2024-05-17" + {{f1}}',
  '"2024-05-19" - "2024-05-13"',
  '"2024-05-17" - 5',
  '"2024-05-17" - 0',
  '"2024-05-17" - {{f1}}',
  '"2024-05-17" + "5"',
  '"10" > "9"',
  "10 > 9",
  '"ABC" = "abc"',
  '"abc" > 5',
  "true > false",
  "null = 0",
  '5 != "x"',
  "1 = 1 = 1",
  "НЕ {{f1}}",
  "1 И 0",
  "1 ИЛИ 0",
  'NOT " "',
  "NOT 0",
  "{{missing}}",
  "{{}}",
  "{{f1}",
  "FOO(1)",
  "IF 1",
  "1 +",
  "(1;2)",
  "1 2",
  "@",
  '"abc',
  "",
  "   ",
  "1;",
  "IF(1;2)",
  "DAYS(1;2)",
  "WORKDAYS(20240513;20240519)",
  "{{f1}}<>2",
  "2<=2",
  "3>=4",
  "1<>1",
  'IF({{f1}} = ""; 0; {{f1}} + 1)',
  "ROUND({{f1}}; 2) * 100",
  "{{f1}} + {{f2}} + {{f3}}",
  "-{{f1}}",
  "+{{f1}}",
  "--1",
  "- -1",
  "NOT NOT 1",
  "1 + 2 * 3 - 4 / 2",
  "(1 + 2) * (3 - 4) / 2",
  "2 * (3 + (4 - 1))",
  "IF(И({{f1}}; НЕ {{f2}}); 1; 0)",
];

export function generateFormulaCases(
  seed = 20261215,
  count = 4000,
): FormulaParityCase[] {
  const rnd = mulberry32(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(rnd() * items.length)]!;

  const numberLiteral = (): string =>
    pick([
      String(Math.floor(rnd() * 1000)),
      `${Math.floor(rnd() * 50)},${Math.floor(rnd() * 100)}`,
      `${Math.floor(rnd() * 50)}.${Math.floor(rnd() * 1000)}`,
      "007",
      "0",
      "1.5",
      "2",
    ]);

  const stringLiteral = (): string => {
    const raw = pick([
      "",
      "abc",
      "a b",
      "2024-05-17",
      "17.05.2024",
      "2024-05-17T10:00",
      "12",
      "3,5",
      "true",
      'x"y',
      "a\\b",
      " ",
      "Иванов И.И.",
    ]);
    return `"${raw.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  };

  const atom = (depth: number): string => {
    const r = rnd();
    if (r < 0.22) return numberLiteral();
    if (r < 0.42) return `{{${pick(FIELD_IDS)}}}`;
    if (r < 0.56) return stringLiteral();
    if (r < 0.62) return pick(["TRUE", "FALSE", "ИСТИНА", "ЛОЖЬ"]);
    const [name, arity] = pick(FN);
    const args = Array.from(
      { length: rnd() < 0.1 ? Math.max(0, arity - 1) : arity },
      () => expr(depth - 1),
    );
    return `${name}(${args.join(pick(SEP))})`;
  };

  const atomOrParen = (depth: number): string =>
    rnd() < 0.5 ? atom(depth - 1) : `(${expr(depth - 1)})`;

  const expr = (depth: number): string => {
    if (depth <= 0 || rnd() < 0.2) return atom(0);
    const r = rnd();
    if (r < 0.16) return `(${expr(depth - 1)})`;
    if (r < 0.3)
      return `${atomOrParen(depth)} ${pick(CMP)} ${atomOrParen(depth)}`;
    if (r < 0.44)
      return `${atomOrParen(depth)} ${pick(["+", "-"])} ${atomOrParen(depth)}`;
    if (r < 0.58)
      return `${atomOrParen(depth)} ${pick(["*", "/"])} ${atomOrParen(depth)}`;
    if (r < 0.66) return `${expr(depth - 1)} ${pick(ANDS)} ${expr(depth - 1)}`;
    if (r < 0.72) return `${expr(depth - 1)} ${pick(ORS)} ${expr(depth - 1)}`;
    if (r < 0.78) return `${pick(NOTS)} ${atomOrParen(depth)}`;
    if (r < 0.82) return `-${atomOrParen(depth)}`;
    if (r < 0.84) return `+${atomOrParen(depth)}`;
    const [name, n] = pick([
      ["IF", 3],
      ["ЕСЛИ", 3],
      ["MIN", 2],
      ["МАКС", 2],
      ["ROUND", 2],
      ["COALESCE", 2],
      ["ПЕРВОЕ", 3],
    ] as const);
    return `${name}(${Array.from({ length: n }, () => expr(depth - 1)).join(pick(SEP))})`;
  };

  const randomValues = (): Record<string, FormulaValue> => {
    const out: Record<string, FormulaValue> = {};
    for (const id of FIELD_IDS) if (rnd() < 0.85) out[id] = pick(VALUE_POOL);
    return out;
  };

  const randomToday = (): string => {
    const day = 1 + Math.floor(rnd() * 28);
    const month = 1 + Math.floor(rnd() * 12);
    return `2025-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };

  const cases: FormulaParityCase[] = [];

  for (const expression of HAND_EXPRESSIONS) {
    const values: Record<string, FormulaValue> = {
      f1: 7.5,
      f2: "2024-05-17",
      f3: "",
      f4: "abc",
      f5: -2,
      f6: true,
    };
    const today = "2025-06-15";
    const expected = evaluateFormula(
      expression,
      (id) => values[id] ?? null,
      today,
    );
    cases.push({
      expr: expression,
      values,
      today,
      expected,
      expectedCell: roundFormulaComputed(expected),
      parse: parseFormula(expression),
    });
  }

  for (let i = 0; i < count; i++) {
    const expression = expr(3);
    const values = randomValues();
    const today = randomToday();
    const expected = evaluateFormula(
      expression,
      (id) => values[id] ?? null,
      today,
    );
    cases.push({
      expr: expression,
      values,
      today,
      expected,
      expectedCell: roundFormulaComputed(expected),
      parse: parseFormula(expression),
    });
  }

  return cases;
}
