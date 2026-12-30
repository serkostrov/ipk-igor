import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  isDealOrContractEntity,
  isHostLeadClosed,
  isLeadClosed,
  isLeadStageArtifactEntity,
  isLeadStageDataViewOnly,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";

/** Closed lead or its stage artifact: keep showing data, block edits. */
export function useLeadStageViewOnly(
  entity: Entity | null | undefined,
  record: EntityRecord | null | undefined,
): boolean {
  const { entities } = useEntityConfig();
  const closedLead = Boolean(entity && record && isLeadClosed(entity, record));
  const needsLookup = Boolean(
    entity && record && !closedLead && isLeadStageArtifactEntity(entity),
  );
  const lookup = useAsyncValue(async () => {
    if (!entity || !record || !needsLookup) return false;
    return isLeadStageDataViewOnly(entity, record, entities);
  }, [entities, entity, needsLookup, record]);

  if (!entity || !record) return false;
  if (closedLead) return true;
  if (!needsLookup) return false;
  if (lookup.status !== "ready") return true;
  return lookup.value;
}

/** Related lead of a deal, contract, TKP or protocol is closed. */
export function useHostLeadClosed(
  entity: Entity | null | undefined,
  record: EntityRecord | null | undefined,
): boolean {
  const { entities } = useEntityConfig();
  const closedLead = Boolean(entity && record && isLeadClosed(entity, record));
  const lookup = useAsyncValue(async () => {
    if (!entity || !record || closedLead) return closedLead;
    return isHostLeadClosed(entity, record, entities);
  }, [closedLead, entities, entity, record]);

  if (!entity || !record) return false;
  if (closedLead) return true;
  if (lookup.status !== "ready") {
    return isDealOrContractEntity(entity) || isLeadStageArtifactEntity(entity);
  }
  return lookup.value;
}
