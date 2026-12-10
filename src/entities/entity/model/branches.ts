import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityRelationIds,
} from "./field";
import { getEntityRecords } from "./record-queries";
import { getSystemUsersEntity } from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

const BRANCH_ENTITY_NAMES = [
  "Филиалы",
  "Филиал",
  "Офисы",
  "Офис",
  "Branches",
  "Branch",
  "Offices",
  "Office",
] as const;

const BRANCH_FIELD_KEYS = [
  "филиал",
  "филиалы",
  "офис",
  "офисы",
  "branch",
  "branches",
  "office",
  "offices",
] as const;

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

function fieldLooksLikeBranch(field: EntityField): boolean {
  const name = normalizeName(getEntityFieldDisplayName(field));
  return BRANCH_FIELD_KEYS.some((key) => name === key || name.includes(key));
}

function entityById(
  entities: readonly Entity[],
  id: string,
): Entity | undefined {
  return entities.find((item) => item.id === id);
}

/** Catalog entity «Филиалы» (by name, or via Users.«Филиал» relation target). */
export function findBranchesEntity(entities: readonly Entity[]): Entity | null {
  const byName =
    entities.find((entity) => entityNameMatches(entity, BRANCH_ENTITY_NAMES)) ??
    null;
  if (byName) return byName;

  const users = getSystemUsersEntity(entities);
  if (!users) return null;
  for (const field of users.fields) {
    if (!fieldLooksLikeBranch(field)) continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entityById(entities, targetId);
    if (target) return target;
  }
  return null;
}

/** Relation / belonging fields that target the branches catalog. */
export function getBranchLinkFields(
  entity: Pick<Entity, "fields">,
  branchesEntityId: string,
) {
  return entity.fields.filter(
    (field) => getEntityRelationTargetId(field) === branchesEntityId,
  );
}

function getNamedBranchLinkFields(
  entity: Pick<Entity, "fields">,
  branchesEntityId: string,
) {
  const links = getBranchLinkFields(entity, branchesEntityId);
  const named = links.filter((field) => fieldLooksLikeBranch(field));
  return named.length > 0 ? named : links;
}

/** Branch record ids linked on a Users row. */
export function collectUserBranchIds(
  userRecord: EntityRecord,
  usersEntity: Entity,
  branchesEntity: Entity,
): string[] {
  const found = new Set<string>();
  const fields = getNamedBranchLinkFields(usersEntity, branchesEntity.id);
  for (const field of fields) {
    for (const id of parseEntityRelationIds(userRecord.values[field.id])) {
      if (id) found.add(id);
    }
  }
  return [...found];
}

/**
 * Auth user ids whose CRM user record is linked to any of `branchIds`.
 */
export async function collectAuthUserIdsForBranches(
  entities: readonly Entity[],
  branchIds: readonly string[],
): Promise<string[]> {
  const allowed = new Set(branchIds.map((id) => id.trim()).filter(Boolean));
  if (allowed.size === 0) return [];
  const users = getSystemUsersEntity(entities);
  const branches = findBranchesEntity(entities);
  if (!users || !branches) return [];

  const { ensureEntityRecords, getEntityConfig } =
    await import("../store/entity-store");
  await ensureEntityRecords(users.id);
  const liveUsers =
    getEntityConfig().entities.find((item) => item.id === users.id) ?? users;

  const authIds = new Set<string>();
  for (const record of await getEntityRecords(liveUsers)) {
    const authUserId = record.authUserId?.trim();
    if (!authUserId) continue;
    const linked = collectUserBranchIds(record, liveUsers, branches);
    if (linked.some((id) => allowed.has(id))) authIds.add(authUserId);
  }
  return [...authIds];
}
