import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  brandLogo,
  legalEntityRecordBrand,
  userLegalEntityIds,
  type BrandLogo,
  type LegalEntityBrand,
} from "../model/legal-entity-brand";
import { findLegalEntitiesEntity } from "../model/legal-entities";
import { getEntityRecordById } from "../model/record-queries";
import { findSystemUserByAuthId } from "../model/system-entities";
import { useEntityConfig } from "./use-entity";

async function resolveCurrentUserBrand(
  entities: ReturnType<typeof useEntityConfig>["entities"],
  authUserId: string | null | undefined,
): Promise<LegalEntityBrand> {
  const profile = findSystemUserByAuthId(entities, authUserId ?? null);
  const legalIds = userLegalEntityIds(entities, profile);
  if (legalIds.length !== 1) return "ipk";
  const legalEntity = findLegalEntitiesEntity(entities);
  const record = await getEntityRecordById(legalEntity, legalIds[0]);
  return legalEntity ? legalEntityRecordBrand(legalEntity, record) : "ipk";
}

/**
 * Logo for the signed-in user. ИПК while the company is unresolved,
 * and whenever the user has no single branded legal entity.
 */
export function useCurrentUserBrandLogo(
  authUserId: string | null | undefined,
  collapsed: boolean,
): BrandLogo {
  const config = useEntityConfig();
  const brandValue = useAsyncValue(
    () => resolveCurrentUserBrand(config.entities, authUserId),
    [authUserId, config.entities],
  );
  const brand = brandValue.status === "ready" ? brandValue.value : "ipk";
  return brandLogo(brand, collapsed);
}
