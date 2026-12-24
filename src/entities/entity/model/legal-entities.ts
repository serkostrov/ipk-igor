import { getEntityRelationTargetId, parseEntityRelationIds } from "./field";
import { getEntityRecordById } from "./record-queries";
import {
  SYSTEM_ENTITY_KEY_USERS,
  SYSTEM_USERS_ENTITY_ID,
} from "./system-entities";
import type { Entity, EntityRecord } from "./types";

const LEGAL_ENTITY_NAMES = ["Юрлица", "Юрлицо", "Юридические лица"] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru");
}

function entityNameMatches(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  keys: readonly string[],
): boolean {
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean);
  return keys.some((key) =>
    candidates.some((value) => normalizeName(value) === normalizeName(key)),
  );
}

/** Catalog entity «Юрлица» (by Russian name — not a system entity). */
export function findLegalEntitiesEntity(
  entities: readonly Entity[],
): Entity | null {
  return (
    entities.find((entity) => entityNameMatches(entity, LEGAL_ENTITY_NAMES)) ??
    null
  );
}

function entityById(
  entities: readonly Entity[],
  id: string,
): Entity | undefined {
  return entities.find((item) => item.id === id);
}

/**
 * People catalogs must not define a record’s юрлицо.
 * Lead → Manager → User.Юрлицо would otherwise leak CIPK/SAPR visibility onto
 * Riskoff (and every other) leads.
 */
function isLegalEntityHopBlocked(targetEntityId: string): boolean {
  return targetEntityId === SYSTEM_USERS_ENTITY_ID;
}

/** Direct relation / belonging fields that target the Юрлица entity. */
export function getLegalEntityLinkFields(
  entity: Pick<Entity, "fields">,
  legalEntitiesEntityId: string,
) {
  return entity.fields.filter(
    (field) => getEntityRelationTargetId(field) === legalEntitiesEntityId,
  );
}

/**
 * Whether this entity can be tied to a юрлицо — directly or via belonging /
 * a short relation hop to an entity that has a direct link.
 * Never via Users (employer of a person ≠ юрлицо of the record).
 */
export function entityCanLinkToLegalEntities(
  entity: Entity,
  legalEntitiesEntityId: string,
  entities: readonly Entity[],
  depth = 0,
  seen = new Set<string>(),
): boolean {
  if (entity.id === legalEntitiesEntityId) return true;
  if (depth > 3 || seen.has(entity.id)) return false;
  seen.add(entity.id);

  if (getLegalEntityLinkFields(entity, legalEntitiesEntityId).length > 0) {
    return true;
  }

  for (const field of entity.fields) {
    const targetId = getEntityRelationTargetId(field);
    if (!targetId || targetId === legalEntitiesEntityId) continue;
    if (isLegalEntityHopBlocked(targetId)) continue;
    // Prefer belonging and single relations — skip multi-user noise.
    if (field.type !== "belonging" && field.type !== "relation") continue;
    if (field.type === "relation" && field.relationMultiple) continue;
    const target = entityById(entities, targetId);
    if (!target) continue;
    if (
      entityCanLinkToLegalEntities(
        target,
        legalEntitiesEntityId,
        entities,
        depth + 1,
        seen,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Collect юрлицо record ids linked to this record.
 * Entities with their own «Юрлицо» field use only that field (empty → none).
 * Otherwise follow short hops, never through Users.
 */
export async function collectRecordLegalEntityIds(
  entity: Entity,
  record: EntityRecord,
  legalEntitiesEntityId: string,
  entities: readonly Entity[],
  depth = 0,
  visited = new Set<string>(),
): Promise<string[]> {
  const key = `${entity.id}:${record.id}`;
  if (depth > 3 || visited.has(key)) return [];
  visited.add(key);

  if (entity.id === legalEntitiesEntityId) return [record.id];

  const directFields = getLegalEntityLinkFields(entity, legalEntitiesEntityId);
  if (directFields.length > 0) {
    const found = new Set<string>();
    for (const field of directFields) {
      for (const id of parseEntityRelationIds(record.values[field.id])) {
        if (id) found.add(id);
      }
    }
    return [...found];
  }

  const found = new Set<string>();

  for (const field of entity.fields) {
    const targetId = getEntityRelationTargetId(field);
    if (!targetId || targetId === legalEntitiesEntityId) continue;
    if (isLegalEntityHopBlocked(targetId)) continue;
    if (field.type !== "belonging" && field.type !== "relation") continue;
    if (field.type === "relation" && field.relationMultiple) continue;
    const target = entityById(entities, targetId);
    if (!target) continue;
    if (
      !entityCanLinkToLegalEntities(
        target,
        legalEntitiesEntityId,
        entities,
        0,
        new Set([entity.id]),
      )
    ) {
      continue;
    }
    for (const relatedId of parseEntityRelationIds(record.values[field.id])) {
      const related = await getEntityRecordById(target, relatedId);
      if (!related) continue;
      for (const id of await collectRecordLegalEntityIds(
        target,
        related,
        legalEntitiesEntityId,
        entities,
        depth + 1,
        visited,
      )) {
        found.add(id);
      }
    }
  }

  return [...found];
}

/**
 * Role «вижу только» юрлица: empty allowedIds → no restriction.
 * Entities without a path to Юрлица stay visible.
 * Records already linked to a юрлицо must intersect allowedIds.
 * Unassigned (empty) юрлицо stays visible — otherwise drafts (лиды
 * «Черновик» without юрлицо) disappear for managers who have the
 * restriction, even though Role Editor says it applies only to records
 * linked to a legal entity.
 */
export async function recordMatchesLegalEntityScope(
  entity: Entity,
  record: EntityRecord,
  allowedLegalEntityIds: readonly string[],
  legalEntitiesEntity: Entity | null,
  entities: readonly Entity[],
): Promise<boolean> {
  if (allowedLegalEntityIds.length === 0) return true;
  if (!legalEntitiesEntity) return true;
  // Users are a shared directory: everyone sees everyone, regardless of юрлицо.
  if (
    entity.systemKey === SYSTEM_ENTITY_KEY_USERS ||
    entity.id === SYSTEM_USERS_ENTITY_ID
  ) {
    return true;
  }

  if (!entityCanLinkToLegalEntities(entity, legalEntitiesEntity.id, entities)) {
    return true;
  }

  const linked = await collectRecordLegalEntityIds(
    entity,
    record,
    legalEntitiesEntity.id,
    entities,
  );
  // Not linked yet — restriction does not apply (create/draft funnel).
  if (linked.length === 0) return true;
  const allowed = new Set(allowedLegalEntityIds);
  return linked.some((id) => allowed.has(id));
}
