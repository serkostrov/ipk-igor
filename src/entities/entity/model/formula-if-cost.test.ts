/**
 * IF unused-branch blanks must not hide a real formula number
 * (dept line «Стоимость» = IF(тип = «Часы»; часы × ставка; сумма)).
 * Run: npx --yes vite-node src/entities/entity/model/formula-if-cost.test.ts
 */
import { parseEntityConfig } from "../lib/parse-entity-config";
import type { EntityRecord } from "./types";
import {
  formatRecordFieldValue,
  getEntityValueContext,
  getRecordFieldNumber,
} from "./field-value";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(id: string, values: Record<string, string>): EntityRecord {
  return {
    id,
    values,
    authUserId: null,
    createdBy: null,
    createdAt: null,
    schemaVersion: 1,
  };
}

const lineEntity = parseEntityConfig({
  entities: [
    {
      id: "dept-line",
      name: "Строка расчёта",
      namePlural: "Строки расчёта",
      views: ["table"],
      fields: [
        { id: "title", name: "Название", type: "text", locked: true },
        {
          id: "calcType",
          name: "Тип расчёта",
          type: "list",
          listOptions: [
            { id: "hours", name: "Часы" },
            { id: "sum", name: "Сумма" },
          ],
        },
        {
          id: "hours",
          name: "Часы",
          type: "number",
          decimals: 2,
        },
        {
          id: "rate",
          name: "Ставка",
          type: "number",
          decimals: 2,
          unitSuffix: "₽",
        },
        {
          id: "sum",
          name: "Сумма",
          type: "number",
          decimals: 2,
          unitSuffix: "₽",
        },
        {
          id: "cost",
          name: "Стоимость",
          type: "formula",
          unitSuffix: "₽",
          formula: {
            decimals: 2,
            expression:
              'IF({{calcType}} = "Часы"; {{hours}} * {{rate}}; {{sum}})',
          },
        },
        {
          id: "amount",
          name: "Сумма сделки",
          type: "number",
          decimals: 2,
        },
        {
          id: "expense",
          name: "Расход",
          type: "number",
          decimals: 2,
        },
        {
          id: "net",
          name: "Итог",
          type: "formula",
          formula: {
            decimals: 2,
            expression: "{{amount}}-{{expense}}",
          },
        },
      ],
    },
  ],
}).entities[0]!;

const ctx = getEntityValueContext([lineEntity], null);
const costField = lineEntity.fields.find((field) => field.id === "cost")!;
const netField = lineEntity.fields.find((field) => field.id === "net")!;

// Hours branch: blank «Сумма» must not discard hours × rate
{
  const row = record("line-hours", {
    calcType: "hours",
    hours: "24",
    rate: "1500",
    sum: "",
  });
  const cost = getRecordFieldNumber(ctx, lineEntity, row, costField);
  assert(cost === 36000, `hours branch: expected 36000, got ${cost}`);
  const display = formatRecordFieldValue(ctx, lineEntity, row, costField);
  assert(
    display.includes("36000") || display.includes("36"),
    `hours branch display should show cost, got ${display}`,
  );
}

// Sum branch: blank hours/rate must not discard sum
{
  const row = record("line-sum", {
    calcType: "sum",
    hours: "",
    rate: "",
    sum: "50000",
  });
  const cost = getRecordFieldNumber(ctx, lineEntity, row, costField);
  assert(cost === 50000, `sum branch: expected 50000, got ${cost}`);
}

// Arithmetic with a blank operand stays empty (payment / VAT soft-fill contract)
{
  const row = record("line-incomplete", {
    amount: "100000",
    expense: "",
  });
  const net = getRecordFieldNumber(ctx, lineEntity, row, netField);
  assert(net == null, `blank expense must keep net empty, got ${net}`);
  const display = formatRecordFieldValue(ctx, lineEntity, row, netField);
  assert(display === "—", `blank expense display must be —, got ${display}`);
}

// Both arithmetic operands filled → real difference
{
  const row = record("line-complete", {
    amount: "100000",
    expense: "25000",
  });
  const net = getRecordFieldNumber(ctx, lineEntity, row, netField);
  assert(net === 75000, `complete arithmetic: expected 75000, got ${net}`);
}

console.log("formula-if-cost.test.ts: ALL PASSED");
