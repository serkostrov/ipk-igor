/**
 * Assignee ids from a Users relation or a lookup that displays a user name.
 * Lookup «Главный инженер» stores the name; the user id lives on the funnel.
 */

import { parseEntityRelationIds } from "../model/field";
import { resolveLookupUserRelationAnchor } from "../model/field-value";
import {
  getEntityRecordById,
  getEntityRecordsByFieldText,
} from "../model/record-queries";
import {
  getSystemUsersEntity,
  SYSTEM_USERS_FIELD_NAME_ID,
} from "../model/system-entities";
import {
  getEntityRelationTargetId,
  type Entity,
  type EntityField,
} from "../model/types";

function unique(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of ids) {
    const value = id.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    next.push(value);
  }
  return next;
}

/** Existing user id, or the only user whose name equals the stored text. */
export async function mapAssigneeValueToUserId(
  value: string,
  entities: readonly Entity[],
): Promise<string | null> {
  const raw = value.trim();
  if (!raw) return null;
  const users = getSystemUsersEntity(entities);
  if (!users) return raw;
  const byId = await getEntityRecordById(users, raw);
  if (byId) return byId.id;
  const matches = await getEntityRecordsByFieldText(
    users,
    SYSTEM_USERS_FIELD_NAME_ID,
    raw,
  );
  if (matches.length === 1) return matches[0]?.id ?? null;
  // A display name is not an assignee id. Keep unknown record-like values.
  if (!raw.includes(" ") && raw.startsWith("record-")) return raw;
  return null;
}

export async function mapAssigneeValuesToUserIds(
  values: readonly string[],
  entities: readonly Entity[],
): Promise<string[]> {
  const mapped: string[] = [];
  for (const value of values) {
    const id = await mapAssigneeValueToUserId(value, entities);
    if (id) mapped.push(id);
  }
  return unique(mapped);
}

async function userIdsFromLookup(options: {
  entity: Entity;
  field: EntityField;
  values: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<string[]> {
  const { entity, field, values, entities } = options;
  const lookup = field.lookup;
  const bridgeId = lookup?.relationFieldId?.trim() ?? "";
  const bridge = bridgeId
    ? (entity.fields.find((item) => item.id === bridgeId) ?? null)
    : null;
  const anchor = resolveLookupUserRelationAnchor(entity, field, entities);
  if (!bridge || !anchor) return [];

  const bridgeIds = parseEntityRelationIds(values[bridge.id]);
  if (anchor.entity.id === entity.id && anchor.field.id === bridge.id) {
    return mapAssigneeValuesToUserIds(bridgeIds, entities);
  }

  const bridgeEntityId = getEntityRelationTargetId(bridge);
  const bridgeEntity = bridgeEntityId
    ? (entities.find((item) => item.id === bridgeEntityId) ?? null)
    : null;
  if (!bridgeEntity) return [];

  const ids: string[] = [];
  for (const recordId of bridgeIds) {
    const record = await getEntityRecordById(bridgeEntity, recordId);
    if (!record) continue;
    ids.push(...parseEntityRelationIds(record.values[anchor.field.id]));
  }
  return mapAssigneeValuesToUserIds(ids, entities);
}

/** User ids behind a people field: relation, lookup, or a stored display name. */
export async function resolveUserIdsFromPeopleField(options: {
  entity: Entity;
  field: EntityField;
  values: Record<string, string | undefined>;
  entities: readonly Entity[];
}): Promise<string[]> {
  if (options.field.type === "lookup") {
    const fromLookup = await userIdsFromLookup(options);
    if (fromLookup.length > 0) return fromLookup;
  }
  return mapAssigneeValuesToUserIds(
    parseEntityRelationIds(options.values[options.field.id]),
    options.entities,
  );
}
