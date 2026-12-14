/**
 * Cyclic VAT allow-manual formula convergence tests (SCRUM-123).
 * Run: npx --yes vite-node src/entities/entity/model/vat-soft-fill.test.ts
 */
import { PreciseDecimal } from "@/shared/lib/precise-decimal";
import { parseEntityConfig } from "../lib/parse-entity-config";
import { parseEntityDecimal } from "./field";
import {
  computeAllowManualFormulaSoftFill,
  getEntityValueContext,
} from "./field-value";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const ddsEntity = parseEntityConfig({
  entities: [
    {
      id: "dds",
      name: "ДДС",
      namePlural: "ДДС",
      views: ["table"],
      fields: [
        { id: "title", name: "Название", type: "text", locked: true },
        {
          id: "withVat",
          name: "Всего с НДС",
          type: "formula",
          allowManualInput: true,
          formula: { expression: "{{withoutVat}}+{{vat}}", decimals: 2 },
        },
        {
          id: "rate",
          name: "Ставка НДС, %",
          type: "list",
          listOptions: [
            { id: "r-none", name: "без НДС" },
            { id: "r-0", name: "0" },
            { id: "r-5", name: "5" },
            { id: "r-7", name: "7" },
            { id: "r-10", name: "10" },
            { id: "r-20", name: "20" },
            { id: "r-22", name: "22" },
          ],
        },
        {
          id: "vat",
          name: "НДС",
          type: "formula",
          allowManualInput: true,
          formula: { expression: "{{withoutVat}}/100*{{rate}}", decimals: 2 },
        },
        {
          id: "withoutVat",
          name: "Сумма без НДС",
          type: "formula",
          allowManualInput: true,
          formula: { expression: "{{withVat}}-{{vat}}", decimals: 2 },
        },
      ],
    },
  ],
}).entities[0]!;

const ctx = getEntityValueContext([ddsEntity], null);

// 1) Exact regression case from TEST DB: 25450 at 22% -> vat must be 4589.34, net 20860.66
{
  const soft = computeAllowManualFormulaSoftFill({
    ctx,
    entity: ddsEntity,
    values: { withVat: "25450", rate: "r-22" },
    recordId: "draft-1",
    anchorFieldId: "withVat",
  });
  assert(
    soft.vat === "4589,34",
    `25450 @ 22%: expected vat 4589,34, got ${soft.vat}`,
  );
  assert(
    soft.withoutVat === "20860,66",
    `25450 @ 22%: expected withoutVat 20860,66, got ${soft.withoutVat}`,
  );
}

// 2) Sweep across representative amounts and all VAT rates (5, 7, 10, 20, 22)
const rates = [
  { opt: "r-5", rate: 5 },
  { opt: "r-7", rate: 7 },
  { opt: "r-10", rate: 10 },
  { opt: "r-20", rate: 20 },
  { opt: "r-22", rate: 22 },
];
const amounts = [
  1, 50, 100, 122, 500, 1000, 1234.56, 15000, 25450, 99999.99, 100000, 250000,
  1234567.89,
];

for (const { opt, rate } of rates) {
  for (const gross of amounts) {
    const soft = computeAllowManualFormulaSoftFill({
      ctx,
      entity: ddsEntity,
      values: { withVat: String(gross), rate: opt },
      recordId: "draft-sweep",
      anchorFieldId: "withVat",
    });
    const expectedVat = PreciseDecimal.from(gross)
      .multiply(PreciseDecimal.from(rate))
      .divide(PreciseDecimal.from(100 + rate))
      .toRoundedNumber(2);
    const expectedNet = PreciseDecimal.from(gross)
      .subtract(PreciseDecimal.from(expectedVat))
      .toRoundedNumber(2);
    const gotVat = parseEntityDecimal(soft.vat ?? "");
    const gotNet = parseEntityDecimal(soft.withoutVat ?? "");
    assert(
      gotVat === expectedVat,
      `gross=${gross} rate=${rate}%: expected vat=${expectedVat}, got ${gotVat} (${soft.vat})`,
    );
    assert(
      gotNet === expectedNet,
      `gross=${gross} rate=${rate}%: expected net=${expectedNet}, got ${gotNet} (${soft.withoutVat})`,
    );
  }
}

// 3) Forward calculation when user enters withoutVat (anchor = withoutVat)
{
  const soft = computeAllowManualFormulaSoftFill({
    ctx,
    entity: ddsEntity,
    values: { withoutVat: "100000", rate: "r-22" },
    recordId: "draft-fwd",
    anchorFieldId: "withoutVat",
  });
  assert(soft.vat === "22000", `expected vat 22000, got ${soft.vat}`);
  assert(
    soft.withVat === "122000",
    `expected withVat 122000, got ${soft.withVat}`,
  );
}

console.log("vat-soft-fill.test.ts: ALL PASSED");
