import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityListValueIds,
  parseEntityRelationIds,
} from "./field";
import { getSystemUsersEntity } from "./system-entities";
import {
  getEntityFieldListOptions,
  getRelationRecordOptions,
  type Entity,
  type EntityField,
  type EntityRecord,
  type RelationRecordOption,
} from "./types";

const CITY_ENTITY_NAMES = ["Города", "Город", "Cities", "City"] as const;

const CITY_FIELD_KEYS = ["город", "города", "city", "cities"] as const;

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

function fieldLooksLikeCity(field: EntityField): boolean {
  const name = normalizeName(getEntityFieldDisplayName(field));
  return CITY_FIELD_KEYS.some((key) => name === key || name.includes(key));
}

function entityById(
  entities: readonly Entity[],
  id: string,
): Entity | undefined {
  return entities.find((item) => item.id === id);
}

/** Catalog entity «Города» (by name, or via Users.«Город» relation target). */
export function findCitiesEntity(entities: readonly Entity[]): Entity | null {
  const byName =
    entities.find((entity) => entityNameMatches(entity, CITY_ENTITY_NAMES)) ??
    null;
  if (byName) return byName;

  const users = getSystemUsersEntity(entities);
  if (!users) return null;
  for (const field of users.fields) {
    if (!fieldLooksLikeCity(field)) continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entityById(entities, targetId);
    if (target) return target;
  }
  return null;
}

/** Users field that stores the employee city (relation / belonging / list). */
export function findUserCityField(
  entities: readonly Entity[],
): EntityField | null {
  const users = getSystemUsersEntity(entities);
  if (!users) return null;
  const named = users.fields.filter(fieldLooksLikeCity);
  if (named.length === 0) return null;
  const cities = findCitiesEntity(entities);
  if (cities) {
    const linked = named.find(
      (field) => getEntityRelationTargetId(field) === cities.id,
    );
    if (linked) return linked;
  }
  const list = named.find((field) => field.type === "list");
  if (list) return list;
  return named[0] ?? null;
}

/** City ids linked on a Users row (relation ids or list option ids). */
export function collectUserCityIds(
  userRecord: EntityRecord,
  cityField: EntityField,
): string[] {
  const raw = userRecord.values[cityField.id];
  if (cityField.type === "list") {
    return parseEntityListValueIds(raw);
  }
  return parseEntityRelationIds(raw);
}

/**
 * Options for compose pickers: Users.«Город» list first, else Cities catalog.
 */
export function getFeedCityOptions(
  entities: readonly Entity[],
): RelationRecordOption[] {
  const field = findUserCityField(entities);
  if (field?.type === "list") {
    return getEntityFieldListOptions(field, entities).map((option) => ({
      id: option.id,
      label: option.name,
    }));
  }

  const cities = findCitiesEntity(entities);
  if (cities) {
    return getRelationRecordOptions(cities, entities);
  }

  return [];
}
