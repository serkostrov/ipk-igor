import { fetchRecordsByIds } from "../api/entity-records-api";
import { parseEntityRelationIds } from "../model/field";
import { getEntityRecordById } from "../model/record-queries";
import type { Entity, EntityRecord } from "../model/types";
import {
  isDealOrContractEntity,
  isLeadClosed,
  isLeadStageArtifactEntity,
  isLeadsEntity,
  readLeadRelationId,
} from "./completed-lead";
import {
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
} from "./hardcode-tkp-gip";

async function loadRecord(
  entity: Entity | null | undefined,
  recordId: string | null | undefined,
): Promise<EntityRecord | null> {
  if (!entity || !recordId) return null;
  const local = await getEntityRecordById(entity, recordId);
  if (local) return local;
  const fetched = await fetchRecordsByIds([recordId]);
  return fetched.find((item) => item.id === recordId) ?? null;
}

function findLeadsEntity(entities: readonly Entity[]): Entity | null {
  return entities.find((entity) => isLeadsEntity(entity)) ?? null;
}

async function leadIsClosedById(
  leadId: string | null,
  entities: readonly Entity[],
): Promise<boolean> {
  const leadEntity = findLeadsEntity(entities);
  if (!leadEntity || !leadId) return false;
  const lead = await loadRecord(leadEntity, leadId);
  return Boolean(lead && isLeadClosed(leadEntity, lead));
}

async function resolveArtifactLeadId(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<string | null> {
  const direct = readLeadRelationId(entity, record);
  if (direct) return direct;
  if (!isDeptCalculationsEntity(entity)) return null;

  const tkpField = entity.fields.find((field) => {
    if (field.type !== "relation" && field.type !== "belonging") return false;
    const name = field.name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
    return name.includes("разбор") && name.includes("ткп");
  });
  const tkpId = tkpField
    ? (parseEntityRelationIds(record.values[tkpField.id])[0] ?? null)
    : null;
  if (!tkpId) return null;
  const tkpEntity = entities.find((item) => isTkpAnalysisEntity(item)) ?? null;
  const tkp = await loadRecord(tkpEntity, tkpId);
  return tkp && tkpEntity ? readLeadRelationId(tkpEntity, tkp) : null;
}

/**
 * Completed lead stage data stays visible and cannot be changed:
 * the lead itself, its protocol / TKP review / department calculations.
 */
export async function isLeadStageDataViewOnly(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<boolean> {
  if (isLeadClosed(entity, record)) return true;
  if (!isLeadStageArtifactEntity(entity)) return false;
  const leadId = await resolveArtifactLeadId(entity, record, entities);
  return leadIsClosedById(leadId, entities);
}

/** Host card whose related lead is closed — used to lock stage tabs. */
export async function isHostLeadClosed(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
): Promise<boolean> {
  if (isLeadClosed(entity, record)) return true;
  if (
    isLeadsEntity(entity) ||
    isDealOrContractEntity(entity) ||
    isLeadStageArtifactEntity(entity)
  ) {
    if (isLeadsEntity(entity)) return false;
    const leadId = await resolveArtifactLeadId(entity, record, entities);
    return leadIsClosedById(leadId, entities);
  }
  return false;
}
