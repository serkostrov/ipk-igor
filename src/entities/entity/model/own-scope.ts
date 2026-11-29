import { getEntityRelationTargetId, parseEntityRelationIds } from "./field";
import {
  getEntityValueContext,
  getRecordFieldIds,
  resolveEntityLookupTarget,
  resolveLookupUserRelationAnchor,
  type EntityValueContext,
} from "./field-value";
import { getPrimedRecords } from "./record-prime-store";
import { SYSTEM_USERS_ENTITY_ID } from "./system-entities";
import type { Entity, EntityField, EntityRecord } from "./types";

function viewerIdentityIds(options: {
  authUserId: string | null;
  currentUserRecordId: string | null;
}): Set<string> {
  const ids = new Set<string>();
  if (options.authUserId) ids.add(options.authUserId);
  if (options.currentUserRecordId) ids.add(options.currentUserRecordId);
  return ids;
}

/** Relation / belonging / lookup that resolves to the system Users entity. */
export function fieldTargetsUsers(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): boolean {
  if (field.type === "relation" || field.type === "belonging") {
    return getEntityRelationTargetId(field) === SYSTEM_USERS_ENTITY_ID;
  }
  if (field.type !== "lookup") return false;
  if (resolveLookupUserRelationAnchor(entity, field, entities)) return true;
  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) return false;
  return (
    (target.field.type === "relation" || target.field.type === "belonging") &&
    getEntityRelationTargetId(target.field) === SYSTEM_USERS_ENTITY_ID
  );
}

/**
 * Whether this field makes the viewer a participant for «Только свои».
 * Relation / belonging to Users participates unless `ownScope` is false.
 * Lookup через мост (протокол → лид → ГИП) тоже участвует.
 * Прямой lookup «связь → Имя» на этой же сущности — только с `ownScope: true`.
 */
export function fieldParticipatesInOwnScope(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): boolean {
  if (field.ownScope === false) return false;
  if (!fieldTargetsUsers(entity, field, entities)) return false;
  if (field.type === "lookup") {
    const anchor = resolveLookupUserRelationAnchor(entity, field, entities);
    if (anchor && field.lookup) {
      const bridge = entity.fields.find(
        (item) => item.id === field.lookup!.relationFieldId,
      );
      if (
        bridge &&
        anchor.entity.id === entity.id &&
        anchor.field.id === bridge.id
      ) {
        return field.ownScope === true;
      }
      return true;
    }
    return field.ownScope === true;
  }
  return field.type === "relation" || field.type === "belonging";
}

/**
 * «Только свои»: запись, где зритель указан в любом участвующем поле-связи с
 * пользователем (ГИП, менеджер, …), плюс создатель и сама карточка Users.
 */
export function recordMatchesOwnScope(
  entity: Entity,
  record: EntityRecord,
  options: {
    authUserId: string | null;
    currentUserRecordId: string | null;
    entities: readonly Entity[];
    valueContext?: EntityValueContext;
  },
): boolean {
  const viewerIds = viewerIdentityIds(options);
  if (viewerIds.size === 0) return false;

  const valueContext =
    options.valueContext ??
    getEntityValueContext(options.entities, options.currentUserRecordId);

  for (const field of entity.fields) {
    if (!fieldParticipatesInOwnScope(entity, field, options.entities)) continue;

    if (field.type === "relation" || field.type === "belonging") {
      const ids = parseEntityRelationIds(record.values[field.id]);
      if (ids.some((id) => viewerIds.has(id))) return true;
      continue;
    }

    if (field.type === "lookup") {
      const ids = getRecordFieldIds(valueContext, entity, record, field);
      if (ids.some((id) => viewerIds.has(id))) return true;
    }
  }

  if (record.createdBy && viewerIds.has(record.createdBy)) return true;
  if (record.authUserId && viewerIds.has(record.authUserId)) return true;
  if (
    options.currentUserRecordId != null &&
    record.id === options.currentUserRecordId
  ) {
    return true;
  }

  return false;
}

const OWN_SCOPE_LINK_DEPTH = 4;

function collectOwnScopeLookupBridgeIds(
  hostEntity: Entity,
  hostRecord: EntityRecord,
  field: EntityField,
  entities: readonly Entity[],
  readRecord: (entityId: string, recordId: string) => EntityRecord | undefined,
  depth: number,
  ids: Set<string>,
) {
  if (
    depth >= OWN_SCOPE_LINK_DEPTH ||
    field.type !== "lookup" ||
    !field.lookup
  ) {
    return;
  }
  const lookup = field.lookup;
  const bridge = hostEntity.fields.find(
    (item) => item.id === lookup.relationFieldId,
  );
  if (!bridge || (bridge.type !== "relation" && bridge.type !== "belonging")) {
    return;
  }

  const bridgeIds = parseEntityRelationIds(hostRecord.values[bridge.id]);
  for (const id of bridgeIds) {
    if (id) ids.add(id);
  }

  const bridgeTargetId = getEntityRelationTargetId(bridge);
  const bridgeEntity = entities.find((item) => item.id === bridgeTargetId);
  if (!bridgeEntity) return;

  const target = resolveEntityLookupTarget(hostEntity, field, entities);
  if (
    target &&
    target.entity.id === bridgeEntity.id &&
    target.field.type === "lookup"
  ) {
    for (const bridgeId of bridgeIds) {
      const nestedRecord = readRecord(bridgeEntity.id, bridgeId);
      if (!nestedRecord) continue;
      collectOwnScopeLookupBridgeIds(
        bridgeEntity,
        nestedRecord,
        target.field,
        entities,
        readRecord,
        depth + 1,
        ids,
      );
    }
  }
}

/**
 * Record ids to preload before an own-scope list pass (bridges and nested
 * lookups, e.g. протокол → лид, доп. соглашение → договор → лид).
 */
export function collectOwnScopeLinkIds(
  entity: Entity,
  records: readonly EntityRecord[],
  entities: readonly Entity[],
  readRecord?: (entityId: string, recordId: string) => EntityRecord | undefined,
): string[] {
  const ids = new Set<string>();
  const resolveRecord =
    readRecord ??
    ((entityId, recordId) => {
      const host = entities.find((item) => item.id === entityId);
      return host?.records.find((item) => item.id === recordId);
    });

  for (const record of records) {
    for (const field of entity.fields) {
      if (!fieldParticipatesInOwnScope(entity, field, entities)) continue;

      if (field.type === "relation" || field.type === "belonging") {
        for (const id of parseEntityRelationIds(record.values[field.id])) {
          if (id) ids.add(id);
        }
        continue;
      }

      if (field.type === "lookup") {
        collectOwnScopeLookupBridgeIds(
          entity,
          record,
          field,
          entities,
          resolveRecord,
          0,
          ids,
        );
      }
    }
  }
  return [...ids];
}

/** Resolver that sees store rows and primed fetches. */
export function readOwnScopeLinkedRecord(
  entities: readonly Entity[],
  entityId: string,
  recordId: string,
): EntityRecord | undefined {
  const host = entities.find((item) => item.id === entityId);
  const fromStore = host?.records.find((item) => item.id === recordId);
  if (fromStore) return fromStore;
  return getPrimedRecords(entityId).find((item) => item.id === recordId);
}
