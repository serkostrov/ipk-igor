/**
 * Sidebar brand follows the signed-in user's «Юрлицо».
 * One known company gets its mark; several companies, none, or a company
 * without its own mark keep the current Центр ИПК logo.
 */

import { parseEntityRelationIds } from "./field";
import {
  findLegalEntitiesEntity,
  getLegalEntityLinkFields,
} from "./legal-entities";
import { getSystemUsersEntity } from "./system-entities";
import type { Entity, EntityRecord } from "./types";

export type LegalEntityBrand = "ipk" | "sapr" | "pbk" | "riskoff";

export type BrandLogo = {
  src: string;
  alt: string;
  /** Short mark for the collapsed rail, where a wide wordmark cannot be read. */
  compactLabel: string | null;
};

const BRAND_LOGOS: Record<
  LegalEntityBrand,
  { full: string; mini: string; alt: string; compactLabel: string | null }
> = {
  ipk: {
    full: "/logo-light.png",
    mini: "/logo-mini-light.png",
    alt: "Центр ИПК",
    compactLabel: null,
  },
  sapr: {
    full: "/logo-sapr.png",
    mini: "/logo-sapr.png",
    alt: "САПР",
    compactLabel: "САПР",
  },
  pbk: {
    full: "/logo-pbk.png",
    mini: "/logo-pbk.png",
    alt: "Центр ПБК",
    compactLabel: "ПБК",
  },
  riskoff: {
    full: "/logo-riskoff.png",
    mini: "/logo-riskoff.png",
    alt: "Центр Рискофф",
    compactLabel: "Рискофф",
  },
};

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** Brand for a legal-entity catalog name. Unknown names stay on ИПК. */
export function legalEntityBrandFromName(name: string): LegalEntityBrand {
  const normalized = normalizeName(name);
  if (!normalized) return "ipk";
  if (
    normalized.includes("сапр") ||
    (normalized.includes("автоматизац") && normalized.includes("проектир"))
  ) {
    return "sapr";
  }
  if (normalized.includes("пбк") || normalized.includes("поддержки бизнеса")) {
    return "pbk";
  }
  if (normalized.includes("рискофф") || normalized.includes("riskoff")) {
    return "riskoff";
  }
  return "ipk";
}

/**
 * Exactly one legal entity selects the brand.
 * Empty or multiple memberships use ИПК.
 */
export function resolveUserLegalEntityBrand(
  legalEntityIds: readonly string[],
  legalEntityName: string | null | undefined,
): LegalEntityBrand {
  if (legalEntityIds.length !== 1) return "ipk";
  return legalEntityBrandFromName(legalEntityName ?? "");
}

export function brandLogo(
  brand: LegalEntityBrand,
  collapsed: boolean,
): BrandLogo {
  const logo = BRAND_LOGOS[brand];
  return {
    src: collapsed ? logo.mini : logo.full,
    alt: logo.alt,
    compactLabel: collapsed ? logo.compactLabel : null,
  };
}

function legalEntityRecordNames(
  entity: Pick<Entity, "fields" | "headerFieldId">,
  record: Pick<EntityRecord, "values">,
): string[] {
  const names: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim() ?? "";
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  const shortName = entity.fields.find(
    (field) => normalizeName(field.name) === "наименование",
  );
  if (shortName) push(record.values[shortName.id]);
  const headerId = entity.headerFieldId?.trim() ?? "";
  if (headerId) push(record.values[headerId]);
  const fullName = entity.fields.find(
    (field) => normalizeName(field.name) === "наименование полное",
  );
  if (fullName) push(record.values[fullName.id]);
  return names;
}

/** Brand of one legal-entity record: short name, header, then full name. */
export function legalEntityRecordBrand(
  entity: Pick<Entity, "fields" | "headerFieldId">,
  record: Pick<EntityRecord, "values"> | null | undefined,
): LegalEntityBrand {
  if (!record) return "ipk";
  for (const name of legalEntityRecordNames(entity, record)) {
    const brand = legalEntityBrandFromName(name);
    if (brand !== "ipk") return brand;
  }
  return "ipk";
}

/** Legal-entity ids on the Users card. */
export function userLegalEntityIds(
  entities: readonly Entity[],
  profile: Pick<EntityRecord, "values"> | null | undefined,
): string[] {
  if (!profile) return [];
  const users = getSystemUsersEntity(entities);
  const legal = findLegalEntitiesEntity(entities);
  if (!users || !legal) return [];
  const ids = new Set<string>();
  for (const field of getLegalEntityLinkFields(users, legal.id)) {
    for (const id of parseEntityRelationIds(profile.values[field.id])) {
      ids.add(id);
    }
  }
  return [...ids];
}
