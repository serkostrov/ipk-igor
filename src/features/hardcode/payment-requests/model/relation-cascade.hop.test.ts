/**
 * Payment-request relation cascade: deal → unique contract autofill.
 * Run: npx --yes vite-node src/features/hardcode/payment-requests/model/relation-cascade.hop.test.ts
 */
import { isPaymentRequestRelationCascadeField } from "./relation-cascade";
import type { Entity, EntityField } from "@/entities/entity";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function main() {
  const requestEntity = { id: "entity-2b29a77b-e6a5-491d-aed7-46b209f10070" };
  const otherEntity = { id: "entity-other" };
  const dealField = {
    id: "field-e5598e3f-cdf3-4fd9-802d-8db1e640a529",
  } as Pick<EntityField, "id">;
  const projectField = {
    id: "field-171c0575-d0f8-4097-992f-e193c7a2435f",
  } as Pick<EntityField, "id">;
  const contractField = {
    id: "field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b",
  } as Pick<EntityField, "id">;

  assert(
    isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id">,
      dealField,
    ),
    "deal field on payment request cascades",
  );
  assert(
    isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id">,
      projectField,
    ),
    "project field on payment request cascades",
  );
  assert(
    !isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id">,
      contractField,
    ),
    "contract uses schema autofill, not cascade hook",
  );
  assert(
    !isPaymentRequestRelationCascadeField(
      otherEntity as Pick<Entity, "id">,
      dealField,
    ),
    "other entities skip cascade",
  );

  console.log("relation-cascade.hop.test.ts: ok");
}

main();
