/**
 * Sidebar brand from the user's legal entity.
 * Run: npx --yes vite-node src/entities/entity/model/legal-entity-brand.test.ts
 */
import {
  brandLogo,
  legalEntityBrandFromName,
  legalEntityRecordBrand,
  resolveUserLegalEntityBrand,
  userLegalEntityIds,
} from "./legal-entity-brand";
import type { Entity, EntityField, EntityRecord } from "./types";
import { SYSTEM_USERS_ENTITY_ID } from "./system-entities";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

assert(legalEntityBrandFromName('ООО "САПР"') === "sapr", "sapr name");
assert(legalEntityBrandFromName('ООО "Центр ПБК"') === "pbk", "pbk name");
assert(
  legalEntityBrandFromName('ООО "Центр Рискофф"') === "riskoff",
  "riskoff name",
);
assert(legalEntityBrandFromName('ООО "Центр ИПК"') === "ipk", "ipk name");
assert(legalEntityBrandFromName('ООО "Центр АИ"') === "ipk", "cai falls back");
assert(legalEntityBrandFromName("") === "ipk", "empty name");
assert(
  legalEntityBrandFromName("Центр поддержки бизнеса и консалтинга") === "pbk",
  "pbk full name",
);
assert(
  legalEntityBrandFromName("Системы автоматизации в проектировании") === "sapr",
  "sapr full name",
);
assert(
  legalEntityBrandFromName("Центр инжиниринга, проектирования, консалтинга") ===
    "ipk",
  "ipk full name stays ipk",
);

assert(
  resolveUserLegalEntityBrand(["one"], 'ООО "САПР"') === "sapr",
  "single sapr membership",
);
assert(
  resolveUserLegalEntityBrand(["one", "two"], 'ООО "САПР"') === "ipk",
  "several companies use ipk",
);
assert(resolveUserLegalEntityBrand([], null) === "ipk", "no company uses ipk");

assert(
  brandLogo("pbk", false).src === "/logo-pbk.png" &&
    brandLogo("ipk", true).src === "/logo-mini-light.png" &&
    brandLogo("pbk", true).compactLabel === "ПБК" &&
    brandLogo("pbk", false).compactLabel == null,
  "logo paths",
);

const legalField = {
  id: "field-user-legal",
  name: "Юрлицо",
  type: "relation",
  relationEntityId: "entity-legal",
} as EntityField;

const users = {
  id: SYSTEM_USERS_ENTITY_ID,
  name: "Пользователь",
  namePlural: "Пользователи",
  fields: [legalField],
} as unknown as Entity;
const legal = {
  id: "entity-legal",
  name: "Юрлицо",
  namePlural: "Юрлица",
  fields: [],
} as unknown as Entity;
const profile = {
  values: { "field-user-legal": "legal-a,legal-b" },
} as unknown as EntityRecord;

assert(
  userLegalEntityIds([users, legal], profile).join(",") === "legal-a,legal-b",
  "reads multi legal entity ids",
);

const namedLegal = {
  headerFieldId: "field-legal-name",
  fields: [
    { id: "field-legal-name", name: "Наименование" },
    { id: "field-legal-full", name: "Наименование полное" },
  ],
} as unknown as Entity;
assert(
  legalEntityRecordBrand(namedLegal, {
    values: {
      "field-legal-name": "",
      "field-legal-full": "Центр поддержки бизнеса и консалтинга",
    },
  } as unknown as EntityRecord) === "pbk",
  "full name selects pbk when short name is empty",
);

console.log("legal-entity-brand.test.ts: ok");
