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
  const requestEntity = {
    id: "entity-2b29a77b-e6a5-491d-aed7-46b209f10070",
    fields: [],
  };
  const otherEntity = { id: "entity-other", fields: [] };
  const dealField = {
    id: "field-e5598e3f-cdf3-4fd9-802d-8db1e640a529",
    type: "relation",
    relationEntityId: "entity-6a8d74cf-db2d-4374-84ae-0946f385f79e",
  } as Pick<EntityField, "id" | "type" | "relationEntityId">;
  const legacyDealField = {
    id: "field-legacy-deal-link",
    type: "relation",
    relationEntityId: "entity-6a8d74cf-db2d-4374-84ae-0946f385f79e",
  } as Pick<EntityField, "id" | "type" | "relationEntityId">;
  const projectField = {
    id: "field-171c0575-d0f8-4097-992f-e193c7a2435f",
    type: "relation",
    relationEntityId: "entity-809a36de-97f7-4c32-9379-20dd8a8120c7",
  } as Pick<EntityField, "id" | "type" | "relationEntityId">;
  const contractField = {
    id: "field-9c2b9e93-5b32-40f3-8285-ad6b534d0c5b",
    type: "relation",
    relationEntityId: "entity-6359af7a-689d-483a-9913-0246302afb08",
  } as Pick<EntityField, "id" | "type" | "relationEntityId">;

  assert(
    isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id" | "fields">,
      dealField,
    ),
    "deal field on payment request cascades",
  );
  assert(
    isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id" | "fields">,
      legacyDealField,
    ),
    "legacy deal relation on payment request cascades",
  );
  assert(
    isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id" | "fields">,
      projectField,
    ),
    "project field on payment request cascades",
  );
  assert(
    !isPaymentRequestRelationCascadeField(
      requestEntity as Pick<Entity, "id" | "fields">,
      contractField,
    ),
    "contract uses schema autofill, not cascade hook",
  );
  assert(
    !isPaymentRequestRelationCascadeField(
      otherEntity as Pick<Entity, "id" | "fields">,
      dealField,
    ),
    "other entities skip cascade",
  );

  console.log("relation-cascade.hop.test.ts: ok");
}

main();
